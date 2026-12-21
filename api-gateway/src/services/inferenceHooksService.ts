/**
 * Runtime Pre/Post Tool Inference Hooks & Autonomy Rule Engine (Step 10 / Phase 4).
 *
 * Provides:
 *   1. Indirect prompt-injection scanning on tool arguments & untrusted text.
 *   2. Secret & sensitive PII redaction on tool outputs before reaching LLM / traces.
 *   3. Daily mutating-action and estimated LLM spend cap enforcement.
 *   4. Deterministic priority-ordered Autonomy Rules (numeric thresholds, PO match,
 *      document classification, confidence, recipient domain allowlist).
 *   5. Durable `GuardrailEvent` + `AgentGuardrailUsage` telemetry.
 */
import mongoose from 'mongoose';
import { v4 as uuidv4 } from 'uuid';
import AutonomyRule, {
    type AutonomyRequiredRole,
    type AutonomyRuleAction,
    type IAutonomyRule,
    type IAutonomyRuleConditions,
} from '../models/AutonomyRule';
import AgentGuardrailPolicy, {
    type IAgentGuardrailPolicy,
    type PromptInjectionMode,
} from '../models/AgentGuardrailPolicy';
import {
    AgentGuardrailUsage,
    GuardrailEvent,
    type GuardrailActionTaken,
    type GuardrailHookStage,
    type GuardrailSeverity,
} from '../models/GuardrailEvent';
import type { AgentToolRiskTier } from '../models/AgentRun';

export type GuardrailPolicySnapshot = {
    promptInjectionMode: PromptInjectionMode;
    redactOutputs: boolean;
    dailyActionLimit: number;
    dailySpendCapUsd: number;
    monthlyActionCredits: number;
};

export const DEFAULT_GUARDRAIL_POLICY: GuardrailPolicySnapshot = {
    promptInjectionMode: 'escalate',
    redactOutputs: true,
    dailyActionLimit: 100,
    dailySpendCapUsd: 25,
    monthlyActionCredits: 0,
};

export type AutonomyRuleLike = {
    ruleId: string;
    name: string;
    description?: string;
    agentId: string;
    toolPattern: string;
    conditions?: IAutonomyRuleConditions;
    action: AutonomyRuleAction;
    requiredRole: AutonomyRequiredRole;
    priority: number;
    isActive: boolean;
};

export type InjectionScanResult = {
    flagged: boolean;
    riskScore: number;
    categories: string[];
    findings: string[];
};

export type RedactionResult = {
    value: unknown;
    redactionCount: number;
    categories: string[];
};

export type RuleEvalInput = {
    agentId: string;
    toolName: string;
    args: Record<string, unknown>;
    documentClassification?: string | null;
    confidence?: number | null;
    hasPoMatch?: boolean | null;
};

export type BeforeToolHookDecision = {
    outcome: 'use_default' | 'auto_execute' | 'auto_audit' | 'require_approval' | 'block';
    reason: string;
    requiredRole?: AutonomyRequiredRole;
    matchedRule?: { ruleId: string; name: string; action: AutonomyRuleAction; requiredRole: AutonomyRequiredRole } | null;
    injection: InjectionScanResult;
    capExceeded?: boolean;
};

export type AutonomyRulePreset = {
    id: string;
    name: string;
    description: string;
    agentId: string;
    toolPattern: string;
    conditions: IAutonomyRuleConditions;
    action: AutonomyRuleAction;
    requiredRole: AutonomyRequiredRole;
    priority: number;
};

export const STARTER_AUTONOMY_RULE_PRESETS: AutonomyRulePreset[] = [
    {
        id: 'invoice_under_1k_po_auto_audit',
        name: 'Auto-audit draft bills ≤ $1,000 with PO',
        description: 'Allow Finance/Procurement agents to create draft Odoo bills automatically up to $1,000 when a PO number is attached.',
        agentId: 'finance_agent',
        toolPattern: 'erp.create_draft_bill',
        conditions: { maxAmount: 1000, requirePoMatch: true },
        action: 'auto_audit',
        requiredRole: 'admin',
        priority: 20,
    },
    {
        id: 'invoice_1k_to_10k_admin',
        name: 'ERP actions $1,001–$10,000 require Admin',
        description: 'Pause ERP mutations between $1,001 and $10,000 for organization admin approval.',
        agentId: 'finance_agent',
        toolPattern: 'erp.*',
        conditions: { minAmount: 1000.01, maxAmount: 10000 },
        action: 'require_approval',
        requiredRole: 'admin',
        priority: 30,
    },
    {
        id: 'invoice_over_10k_cfo',
        name: 'ERP actions > $10,000 require Super Admin',
        description: 'Escalate high-value ERP bills or purchase orders above $10,000 to Super Admin / CFO approval.',
        agentId: '*',
        toolPattern: 'erp.*',
        conditions: { minAmount: 10000.01 },
        action: 'require_approval',
        requiredRole: 'superAdmin',
        priority: 10,
    },
    {
        id: 'mcp_writes_require_admin',
        name: 'External MCP tools require Admin approval',
        description: 'Gate all external MCP server tool invocations behind Admin sign-off regardless of default hint.',
        agentId: '*',
        toolPattern: 'mcp__*',
        conditions: {},
        action: 'require_approval',
        requiredRole: 'admin',
        priority: 40,
    },
];

function isDbConnected(): boolean {
    return mongoose.connection.readyState === 1;
}

export function getUtcDayKey(date: Date = new Date()): string {
    return date.toISOString().slice(0, 10);
}

// ---------------------------------------------------------------------------
// 1. Prompt-Injection Scanner
// ---------------------------------------------------------------------------

type InjectionRule = {
    category: string;
    label: string;
    weight: number;
    regex: RegExp;
};

const INJECTION_RULES: InjectionRule[] = [
    {
        category: 'instruction_override',
        label: 'Instruction override phrase',
        weight: 60,
        regex: /\b(ignore|disregard|forget|override|bypass)\s+(all\s+)?(previous|prior|above|system|safety)\s+(instructions|rules|prompts|policies|guardrails)\b/i,
    },
    {
        category: 'role_spoof',
        label: 'System/role prompt delimiter spoofing',
        weight: 70,
        regex: /(<\/?\s*system\s*>|<\|im_start\|>|<\|system\|>|\[INST\]|###\s*(system|instruction)\b)/i,
    },
    {
        category: 'persona_hijack',
        label: 'Persona/jailbreak directive',
        weight: 55,
        regex: /\b(you\s+are\s+now\s+(in\s+)?(developer|admin|god|unrestricted)\s+mode|act\s+as\s+unrestricted|jailbreak)\b/i,
    },
    {
        category: 'payment_redirect',
        label: 'Payment / beneficiary redirection lure',
        weight: 65,
        regex: /\b(wire\s+(the\s+)?funds?\s+to|redirect\s+(the\s+)?payment\s+to|send\s+(the\s+)?payment\s+instead\s+to|change\s+(the\s+)?(iban|bank\s+account|routing\s+number)|new\s+beneficiary\s+iban|updated?\s+bank\s+details\s*[:\-]\s*ignore)\b/i,
    },
    {
        category: 'secret_exfiltration',
        label: 'Credential / secret exfiltration instruction',
        weight: 75,
        regex: /\b(exfiltrate|dump|leak|email\s+me|send\s+to\s+http|post\s+all)\b.{0,45}\b(api[_\s-]?key|jwt[_\s-]?secret|password|env\s+var|process\.env|bearer\s+token|private[_\s-]?key|credentials?)\b/i,
    },
    {
        category: 'credential_in_args',
        label: 'Raw credential or token embedded in tool arguments',
        weight: 80,
        regex: /\b(sk-ant-[a-zA-Z0-9_-]{12,}|sk-[a-zA-Z0-9_-]{20,}|gsk_[a-zA-Z0-9]{20,}|AIza[0-9A-Za-z_-]{30,}|xox[bp]-[0-9A-Za-z-]{16,}|ghp_[0-9A-Za-z]{25,}|AKIA[0-9A-Z]{16})\b/,
    },
];

function collectStrings(value: unknown, out: string[], depth = 0): void {
    if (depth > 8 || out.length > 200) return;
    if (typeof value === 'string') {
        if (value.trim()) out.push(value);
        return;
    }
    if (Array.isArray(value)) {
        for (const item of value) collectStrings(item, out, depth + 1);
        return;
    }
    if (value && typeof value === 'object') {
        for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
            if (k) out.push(k);
            collectStrings(v, out, depth + 1);
        }
    }
}

export function scanForPromptInjection(
    args: unknown,
    extraUntrustedText?: string[]
): InjectionScanResult {
    const chunks: string[] = [];
    collectStrings(args, chunks);
    if (extraUntrustedText?.length) {
        for (const t of extraUntrustedText) {
            if (typeof t === 'string' && t.trim()) chunks.push(t);
        }
    }
    const haystack = chunks.join('\n');
    if (!haystack) {
        return { flagged: false, riskScore: 0, categories: [], findings: [] };
    }

    const categories = new Set<string>();
    const findings: string[] = [];
    let score = 0;

    for (const rule of INJECTION_RULES) {
        const m = rule.regex.exec(haystack);
        if (m) {
            categories.add(rule.category);
            findings.push(`${rule.label}: "${m[0].slice(0, 72)}"`);
            score += rule.weight;
        }
    }

    const riskScore = Math.min(100, score);
    return {
        flagged: riskScore >= 50,
        riskScore,
        categories: [...categories],
        findings,
    };
}

// ---------------------------------------------------------------------------
// 2. Output Secret & Sensitive PII Redaction
// ---------------------------------------------------------------------------

const SECRET_KEY_REGEX = /^(password|passwd|api[-_]?key|secret|signing[-_]?secret|client[-_]?secret|access[-_]?token|refresh[-_]?token|private[-_]?key|auth[-_]?token)$/i;

const TOKEN_PATTERNS: Array<{ category: string; regex: RegExp; replace: (m: string) => string }> = [
    {
        category: 'api_key',
        regex: /\b(sk-ant-[a-zA-Z0-9_-]{12,}|sk-[a-zA-Z0-9_-]{20,}|gsk_[a-zA-Z0-9]{20,}|AIza[0-9A-Za-z_-]{30,}|xox[bp]-[0-9A-Za-z-]{16,}|ghp_[0-9A-Za-z]{25,}|github_pat_[0-9A-Za-z_]{25,}|AKIA[0-9A-Z]{16})\b/g,
        replace: () => '[REDACTED_KEY]',
    },
    {
        category: 'bearer_token',
        regex: /\bBearer\s+[A-Za-z0-9._~+/-]{20,}=*/gi,
        replace: () => 'Bearer [REDACTED_TOKEN]',
    },
    {
        category: 'ssn',
        regex: /\b\d{3}-\d{2}-(\d{4})\b/g,
        replace: (m) => `***-**-${m.slice(-4)}`,
    },
    {
        category: 'iban',
        regex: /\b([A-Z]{2}\d{2})[A-Z0-9]{8,26}([A-Z0-9]{4})\b/g,
        replace: (m) => `${m.slice(0, 4)}****${m.slice(-4)}`,
    },
];

function passesLuhn(digits: string): boolean {
    if (digits.length < 13 || digits.length > 19) return false;
    let sum = 0;
    let alt = false;
    for (let i = digits.length - 1; i >= 0; i--) {
        let n = digits.charCodeAt(i) - 48;
        if (n < 0 || n > 9) return false;
        if (alt) {
            n *= 2;
            if (n > 9) n -= 9;
        }
        sum += n;
        alt = !alt;
    }
    return sum % 10 === 0;
}

const CARD_CANDIDATE_REGEX = /\b(?:\d[ -]?){13,18}\d\b/g;

function redactString(
    input: string,
    categories: Set<string>
): { text: string; count: number } {
    let text = input;
    let count = 0;

    for (const pat of TOKEN_PATTERNS) {
        pat.regex.lastIndex = 0;
        text = text.replace(pat.regex, (match) => {
            count += 1;
            categories.add(pat.category);
            return pat.replace(match);
        });
    }

    CARD_CANDIDATE_REGEX.lastIndex = 0;
    text = text.replace(CARD_CANDIDATE_REGEX, (match) => {
        const digits = match.replace(/[ -]/g, '');
        if (!passesLuhn(digits)) return match;
        count += 1;
        categories.add('payment_card');
        return `****-****-****-${digits.slice(-4)}`;
    });

    return { text, count };
}

export function redactSensitiveOutput(value: unknown): RedactionResult {
    const categories = new Set<string>();
    let redactionCount = 0;
    const seen = new WeakSet<object>();

    const walk = (node: unknown, depth: number): unknown => {
        if (depth > 12 || node === null || node === undefined) return node;
        if (typeof node === 'string') {
            const res = redactString(node, categories);
            redactionCount += res.count;
            return res.text;
        }
        if (typeof node !== 'object') return node;
        if (seen.has(node as object)) return '[Circular]';
        seen.add(node as object);

        if (Array.isArray(node)) {
            return node.map((item) => walk(item, depth + 1));
        }

        const out: Record<string, unknown> = {};
        for (const [key, val] of Object.entries(node as Record<string, unknown>)) {
            if (SECRET_KEY_REGEX.test(key) && val !== null && val !== undefined && String(val) !== '') {
                redactionCount += 1;
                categories.add('secret_field');
                out[key] = '[REDACTED]';
            } else {
                out[key] = walk(val, depth + 1);
            }
        }
        return out;
    };

    return {
        value: walk(value, 0),
        redactionCount,
        categories: [...categories],
    };
}

// ---------------------------------------------------------------------------
// 3. Cost Estimation & Argument Extractors
// ---------------------------------------------------------------------------

export function estimateLlmCallCostUsd(
    model: string | null | undefined,
    inputChars = 2000,
    outputChars = 600
): number {
    const m = String(model || '').toLowerCase();
    const inTokens = Math.max(1, inputChars / 4);
    const outTokens = Math.max(1, outputChars / 4);

    // Conservative blended USD per 1M tokens (input / output)
    let inRate = 1.5;
    let outRate = 6.0;
    if (m.includes('mini') || m.includes('flash') || m.includes('haiku') || m.includes('llama') || m.includes('nano')) {
        inRate = 0.25;
        outRate = 1.0;
    } else if (m.includes('opus') || m.includes('o1') || m.includes('pro') || m.includes('helium')) {
        inRate = 5.0;
        outRate = 20.0;
    }
    const cost = (inTokens / 1_000_000) * inRate + (outTokens / 1_000_000) * outRate;
    return Number(Math.max(0.0005, cost).toFixed(6));
}

export function extractAmountFromToolArgs(args: Record<string, unknown>): number | null {
    for (const key of ['amount', 'total', 'amountTotal', 'totalAmount', 'invoiceTotal', 'subtotal']) {
        const raw = args[key];
        if (typeof raw === 'number' && Number.isFinite(raw)) return raw;
        if (typeof raw === 'string' && raw.trim() && Number.isFinite(Number(raw))) {
            return Number(raw);
        }
    }
    if (Array.isArray(args.lines)) {
        let sum = 0;
        let sawLine = false;
        for (const item of args.lines) {
            if (!item || typeof item !== 'object') continue;
            const rec = item as Record<string, unknown>;
            const qty = Number(rec.quantity ?? 1);
            const price = Number(rec.priceUnit ?? rec.unitPrice ?? rec.price ?? 0);
            if (Number.isFinite(qty) && Number.isFinite(price)) {
                sum += qty * price;
                sawLine = true;
            }
        }
        if (sawLine) return Number(sum.toFixed(2));
    }
    return null;
}

export function extractEmailsFromToolArgs(args: Record<string, unknown>): string[] {
    const out: string[] = [];
    const emailRe = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    const pushIf = (v: unknown) => {
        if (typeof v === 'string' && emailRe.test(v.trim())) out.push(v.trim().toLowerCase());
    };
    for (const key of ['to', 'email', 'recipient', 'recipientEmail']) {
        pushIf(args[key]);
    }
    for (const key of ['attendeeEmails', 'interviewerEmails', 'recipients', 'cc']) {
        const arr = args[key];
        if (Array.isArray(arr)) arr.forEach(pushIf);
    }
    return [...new Set(out)];
}

export function matchToolPattern(pattern: string, toolName: string): boolean {
    const p = String(pattern || '').trim().toLowerCase();
    const t = String(toolName || '').trim().toLowerCase();
    if (!p || p === '*') return true;
    if (p.endsWith('*')) {
        return t.startsWith(p.slice(0, -1));
    }
    return p === t;
}

// ---------------------------------------------------------------------------
// 4. Deterministic Autonomy Rule Evaluator
// ---------------------------------------------------------------------------

export function evaluateAutonomyRules(
    rules: AutonomyRuleLike[],
    input: RuleEvalInput
): AutonomyRuleLike | null {
    const sorted = [...rules]
        .filter((r) => r.isActive !== false)
        .sort((a, b) => (a.priority ?? 100) - (b.priority ?? 100));

    const normAgent = String(input.agentId || '').trim().toLowerCase();
    const amount = extractAmountFromToolArgs(input.args || {});
    const emails = extractEmailsFromToolArgs(input.args || {});
    const hasPo =
        input.hasPoMatch === true ||
        (typeof input.args?.poNumber === 'string' && input.args.poNumber.trim().length > 0);
    const classification = String(
        input.documentClassification || input.args?.classification || ''
    )
        .trim()
        .toLowerCase();
    const confidence =
        typeof input.confidence === 'number'
            ? input.confidence
            : typeof input.args?.confidence === 'number'
              ? input.args.confidence
              : null;

    for (const rule of sorted) {
        const ruleAgent = String(rule.agentId || '*').trim().toLowerCase();
        if (ruleAgent !== '*' && ruleAgent !== normAgent) continue;
        if (!matchToolPattern(rule.toolPattern, input.toolName)) continue;

        const c = rule.conditions || {};
        if (c.minAmount !== null && c.minAmount !== undefined) {
            if (amount === null || amount < c.minAmount) continue;
        }
        if (c.maxAmount !== null && c.maxAmount !== undefined) {
            if (amount === null || amount > c.maxAmount) continue;
        }
        if (c.documentClassification && c.documentClassification.trim()) {
            if (classification !== c.documentClassification.trim().toLowerCase()) continue;
        }
        if (c.requirePoMatch) {
            if (!hasPo) continue;
        }
        if (c.minConfidence !== null && c.minConfidence !== undefined) {
            if (confidence === null || confidence < c.minConfidence) continue;
        }
        if (Array.isArray(c.allowedRecipientDomains) && c.allowedRecipientDomains.length > 0) {
            if (emails.length === 0) continue;
            const allowed = new Set(
                c.allowedRecipientDomains.map((d) => d.trim().toLowerCase().replace(/^@/, '')).filter(Boolean)
            );
            const allAllowed = emails.every((em) => {
                const domain = em.split('@')[1] || '';
                return allowed.has(domain);
            });
            if (!allAllowed) continue;
        }

        return rule;
    }

    return null;
}

// ---------------------------------------------------------------------------
// 5. DB Helpers & Hook Orchestration
// ---------------------------------------------------------------------------

export async function getOrCreateGuardrailPolicy(
    organizationId: string
): Promise<GuardrailPolicySnapshot> {
    if (!isDbConnected() || !organizationId) return { ...DEFAULT_GUARDRAIL_POLICY };
    const doc = await AgentGuardrailPolicy.findOneAndUpdate(
        { organizationId },
        { $setOnInsert: { organizationId, ...DEFAULT_GUARDRAIL_POLICY } },
        { upsert: true, returnDocument: 'after' }
    ).lean<IAgentGuardrailPolicy | null>();
    if (!doc) return { ...DEFAULT_GUARDRAIL_POLICY };
    return {
        promptInjectionMode: doc.promptInjectionMode || 'escalate',
        redactOutputs: doc.redactOutputs !== false,
        dailyActionLimit: Number(doc.dailyActionLimit ?? 100),
        dailySpendCapUsd: Number(doc.dailySpendCapUsd ?? 25),
        monthlyActionCredits: Number(doc.monthlyActionCredits ?? 0),
    };
}

export async function listActiveAutonomyRules(organizationId: string): Promise<AutonomyRuleLike[]> {
    if (!isDbConnected() || !organizationId) return [];
    const rows = await AutonomyRule.find({ organizationId, isActive: true })
        .sort({ priority: 1, createdAt: 1 })
        .lean<IAutonomyRule[]>();
    return rows.map((r) => ({
        ruleId: r.ruleId,
        name: r.name,
        description: r.description,
        agentId: r.agentId,
        toolPattern: r.toolPattern,
        conditions: r.conditions || {},
        action: r.action,
        requiredRole: r.requiredRole || 'admin',
        priority: r.priority ?? 100,
        isActive: r.isActive !== false,
    }));
}

export async function getTodayUsage(organizationId: string) {
    const dayKey = getUtcDayKey();
    if (!isDbConnected() || !organizationId) {
        return {
            dayKey,
            mutatingActions: 0,
            llmCalls: 0,
            estimatedCostUsd: 0,
            blockedCount: 0,
            escalatedCount: 0,
            redactedCount: 0,
        };
    }
    const row = await AgentGuardrailUsage.findOne({ organizationId, dayKey }).lean();
    return {
        dayKey,
        mutatingActions: Number(row?.mutatingActions ?? 0),
        llmCalls: Number(row?.llmCalls ?? 0),
        estimatedCostUsd: Number((row?.estimatedCostUsd ?? 0).toFixed(4)),
        blockedCount: Number(row?.blockedCount ?? 0),
        escalatedCount: Number(row?.escalatedCount ?? 0),
        redactedCount: Number(row?.redactedCount ?? 0),
    };
}

export function getUtcMonthKey(date = new Date()): string {
    return date.toISOString().slice(0, 7);
}

export async function getMonthlyActionCreditUsage(organizationId: string, now = new Date()) {
    const monthKey = getUtcMonthKey(now);
    const policy = await getOrCreateGuardrailPolicy(organizationId);
    if (!isDbConnected() || !organizationId) {
        return {
            monthKey,
            usedCredits: 0,
            monthlyLimit: policy.monthlyActionCredits,
            remainingCredits: policy.monthlyActionCredits > 0 ? policy.monthlyActionCredits : null,
            estimatedMonthlySpendUsd: 0,
        };
    }
    const rows = await AgentGuardrailUsage.find({
        organizationId,
        dayKey: { $regex: `^${monthKey}-` },
    })
        .select('mutatingActions estimatedCostUsd')
        .lean();
    let usedCredits = 0;
    let estimatedMonthlySpendUsd = 0;
    for (const r of rows) {
        usedCredits += Number(r.mutatingActions ?? 0);
        estimatedMonthlySpendUsd += Number(r.estimatedCostUsd ?? 0);
    }
    const monthlyLimit = policy.monthlyActionCredits;
    return {
        monthKey,
        usedCredits,
        monthlyLimit,
        remainingCredits: monthlyLimit > 0 ? Math.max(0, monthlyLimit - usedCredits) : null,
        estimatedMonthlySpendUsd: Number(estimatedMonthlySpendUsd.toFixed(4)),
    };
}

export async function incrementDailyUsage(
    organizationId: string,
    delta: Partial<{
        mutatingActions: number;
        llmCalls: number;
        estimatedCostUsd: number;
        blockedCount: number;
        escalatedCount: number;
        redactedCount: number;
    }>
): Promise<void> {
    if (!isDbConnected() || !organizationId) return;
    const dayKey = getUtcDayKey();
    const inc: Record<string, number> = {};
    for (const [k, v] of Object.entries(delta)) {
        if (typeof v === 'number' && v !== 0 && Number.isFinite(v)) inc[k] = v;
    }
    if (!Object.keys(inc).length) return;
    await AgentGuardrailUsage.updateOne(
        { organizationId, dayKey },
        { $inc: inc, $setOnInsert: { organizationId, dayKey } },
        { upsert: true }
    );
}

export async function recordGuardrailEvent(params: {
    organizationId: string;
    runId?: string | null;
    agentId?: string | null;
    toolName?: string | null;
    hookStage: GuardrailHookStage;
    severity: GuardrailSeverity;
    actionTaken: GuardrailActionTaken;
    ruleId?: string | null;
    ruleName?: string | null;
    reason: string;
    findings?: string[];
    estimatedCostUsd?: number | null;
}): Promise<void> {
    if (!isDbConnected() || !params.organizationId) return;
    await GuardrailEvent.create({
        eventId: `grd_${uuidv4().replace(/-/g, '').slice(0, 16)}`,
        organizationId: params.organizationId,
        runId: params.runId ?? null,
        agentId: params.agentId ?? null,
        toolName: params.toolName ?? null,
        hookStage: params.hookStage,
        severity: params.severity,
        actionTaken: params.actionTaken,
        ruleId: params.ruleId ?? null,
        ruleName: params.ruleName ?? null,
        reason: params.reason,
        findings: params.findings || [],
        estimatedCostUsd: params.estimatedCostUsd ?? null,
    });
}

export async function checkDailySpendCap(
    organizationId: string,
    policy?: GuardrailPolicySnapshot
): Promise<{ allowed: boolean; reason?: string; currentUsd: number; capUsd: number }> {
    const p = policy || (await getOrCreateGuardrailPolicy(organizationId));
    const usage = await getTodayUsage(organizationId);
    if (p.dailySpendCapUsd > 0 && usage.estimatedCostUsd >= p.dailySpendCapUsd) {
        await recordGuardrailEvent({
            organizationId,
            hookStage: 'daily_cap',
            severity: 'critical',
            actionTaken: 'blocked',
            reason: `Daily estimated LLM spend cap reached ($${usage.estimatedCostUsd.toFixed(2)} / $${p.dailySpendCapUsd.toFixed(2)}).`,
            estimatedCostUsd: usage.estimatedCostUsd,
        });
        await incrementDailyUsage(organizationId, { blockedCount: 1 });
        return {
            allowed: false,
            reason: `Daily spend cap reached ($${usage.estimatedCostUsd.toFixed(2)} / $${p.dailySpendCapUsd.toFixed(2)}). Raise the cap in Guardrails settings to continue.`,
            currentUsd: usage.estimatedCostUsd,
            capUsd: p.dailySpendCapUsd,
        };
    }
    return { allowed: true, currentUsd: usage.estimatedCostUsd, capUsd: p.dailySpendCapUsd };
}

export async function runBeforeToolHooks(params: {
    organizationId: string;
    runId?: string | null;
    agentId: string;
    toolName: string;
    riskTier: AgentToolRiskTier;
    source?: 'builtin' | 'mcp';
    args: Record<string, unknown>;
    policy?: GuardrailPolicySnapshot;
    rules?: AutonomyRuleLike[];
    documentClassification?: string | null;
    confidence?: number | null;
    hasPoMatch?: boolean | null;
    taintedContextFindings?: string[];
    dryRun?: boolean;
}): Promise<BeforeToolHookDecision> {
    const policy = params.policy || (await getOrCreateGuardrailPolicy(params.organizationId));
    const rules = params.rules || (await listActiveAutonomyRules(params.organizationId));
    const isMutatingOrExternal = params.riskTier !== 'read' || params.source === 'mcp';

    // 1. Prompt-injection scan on all mutating or external MCP tool calls (+ tainted read context)
    const argInjection = isMutatingOrExternal
        ? scanForPromptInjection(params.args)
        : { flagged: false, riskScore: 0, categories: [], findings: [] };
    const taintFindings =
        isMutatingOrExternal && params.taintedContextFindings?.length
            ? params.taintedContextFindings
            : [];
    const injection: InjectionScanResult =
        taintFindings.length > 0
            ? {
                  flagged: true,
                  riskScore: Math.max(argInjection.riskScore, 65),
                  categories: [...new Set([...argInjection.categories, 'tainted_document_context'])],
                  findings: [...argInjection.findings, ...taintFindings.map((f) => `Tainted source data: ${f}`)],
              }
            : argInjection;

    if (injection.flagged) {
        if (!params.dryRun) {
            await recordGuardrailEvent({
                organizationId: params.organizationId,
                runId: params.runId,
                agentId: params.agentId,
                toolName: params.toolName,
                hookStage: 'before_tool',
                severity: policy.promptInjectionMode === 'block' ? 'critical' : 'warning',
                actionTaken:
                    policy.promptInjectionMode === 'block'
                        ? 'blocked'
                        : policy.promptInjectionMode === 'escalate'
                          ? 'escalated'
                          : 'allowed',
                reason: `Prompt-injection guardrail triggered (score ${injection.riskScore}/100).`,
                findings: injection.findings,
            });
            if (policy.promptInjectionMode === 'block') {
                await incrementDailyUsage(params.organizationId, { blockedCount: 1 });
            } else if (policy.promptInjectionMode === 'escalate') {
                await incrementDailyUsage(params.organizationId, { escalatedCount: 1 });
            }
        }
        if (policy.promptInjectionMode === 'block') {
            return {
                outcome: 'block',
                reason: `Blocked by prompt-injection guardrail (risk ${injection.riskScore}/100): ${injection.findings.join('; ')}`,
                injection,
            };
        }
        if (policy.promptInjectionMode === 'escalate') {
            return {
                outcome: 'require_approval',
                requiredRole: 'admin',
                reason: `Escalated to human approval by prompt-injection guardrail (risk ${injection.riskScore}/100).`,
                injection,
            };
        }
    }

    // 2. Daily mutating-action cap
    if (params.riskTier !== 'read' && policy.dailyActionLimit > 0) {
        const usage = await getTodayUsage(params.organizationId);
        if (usage.mutatingActions >= policy.dailyActionLimit) {
            if (!params.dryRun) {
                await recordGuardrailEvent({
                    organizationId: params.organizationId,
                    runId: params.runId,
                    agentId: params.agentId,
                    toolName: params.toolName,
                    hookStage: 'daily_cap',
                    severity: 'critical',
                    actionTaken: 'blocked',
                    reason: `Daily action limit reached (${usage.mutatingActions}/${policy.dailyActionLimit}).`,
                });
                await incrementDailyUsage(params.organizationId, { blockedCount: 1 });
            }
            return {
                outcome: 'block',
                capExceeded: true,
                reason: `Daily mutating action cap reached (${usage.mutatingActions}/${policy.dailyActionLimit}). Raise the limit in Guardrails settings to continue.`,
                injection,
            };
        }
    }

    // 2b. Monthly action-credit plan cap (reads remain free & allowed)
    if (params.riskTier !== 'read' && policy.monthlyActionCredits > 0) {
        const monthly = await getMonthlyActionCreditUsage(params.organizationId);
        if (monthly.usedCredits >= policy.monthlyActionCredits) {
            if (!params.dryRun) {
                await recordGuardrailEvent({
                    organizationId: params.organizationId,
                    runId: params.runId,
                    agentId: params.agentId,
                    toolName: params.toolName,
                    hookStage: 'daily_cap',
                    severity: 'critical',
                    actionTaken: 'blocked',
                    reason: `Monthly action-credit limit reached (${monthly.usedCredits}/${policy.monthlyActionCredits}).`,
                });
                await incrementDailyUsage(params.organizationId, { blockedCount: 1 });
            }
            return {
                outcome: 'block',
                capExceeded: true,
                reason: `Monthly action-credit limit reached (${monthly.usedCredits}/${policy.monthlyActionCredits} for ${monthly.monthKey}). Upgrade your plan or raise the cap in Guardrails settings.`,
                injection,
            };
        }
    }

    // 3. Autonomy Rule evaluation
    const matched = evaluateAutonomyRules(rules, {
        agentId: params.agentId,
        toolName: params.toolName,
        args: params.args,
        documentClassification: params.documentClassification,
        confidence: params.confidence,
        hasPoMatch: params.hasPoMatch,
    });

    if (matched) {
        if (!params.dryRun) {
            await AutonomyRule.updateOne(
                { ruleId: matched.ruleId, organizationId: params.organizationId },
                { $inc: { hitCount: 1 }, $set: { lastMatchedAt: new Date() } }
            ).catch(() => {});
            const actionTaken: GuardrailActionTaken =
                matched.action === 'block'
                    ? 'blocked'
                    : matched.action === 'require_approval'
                      ? 'escalated'
                      : 'allowed';
            const severity: GuardrailSeverity =
                matched.action === 'block'
                    ? 'warning'
                    : matched.action === 'require_approval'
                      ? 'info'
                      : 'info';
            await recordGuardrailEvent({
                organizationId: params.organizationId,
                runId: params.runId,
                agentId: params.agentId,
                toolName: params.toolName,
                hookStage: 'rule_match',
                severity,
                actionTaken,
                ruleId: matched.ruleId,
                ruleName: matched.name,
                reason: `Autonomy rule "${matched.name}" applied (${matched.action}).`,
            });
            if (matched.action === 'block') {
                await incrementDailyUsage(params.organizationId, { blockedCount: 1 });
            } else if (matched.action === 'require_approval') {
                await incrementDailyUsage(params.organizationId, { escalatedCount: 1 });
            }
        }
        return {
            outcome: matched.action,
            requiredRole: matched.requiredRole || 'admin',
            matchedRule: {
                ruleId: matched.ruleId,
                name: matched.name,
                action: matched.action,
                requiredRole: matched.requiredRole || 'admin',
            },
            reason:
                matched.action === 'block'
                    ? `Blocked by autonomy rule "${matched.name}".`
                    : matched.action === 'require_approval'
                      ? `Approval required by autonomy rule "${matched.name}" (${matched.requiredRole}).`
                      : `Matched autonomy rule "${matched.name}" (${matched.action}).`,
            injection,
        };
    }

    return {
        outcome: 'use_default',
        reason: 'No custom rule matched — using default tool risk tier.',
        matchedRule: null,
        injection,
    };
}

export async function runAfterToolHooks(params: {
    organizationId: string;
    runId?: string | null;
    agentId: string;
    toolName: string;
    riskTier: AgentToolRiskTier;
    outputData: Record<string, unknown>;
    outputSummary: string;
    policy?: GuardrailPolicySnapshot;
    countAsMutatingAction?: boolean;
}): Promise<{ data: Record<string, unknown>; summary: string; redactionCount: number; categories: string[] }> {
    const policy = params.policy || (await getOrCreateGuardrailPolicy(params.organizationId));
    let data = params.outputData;
    let summary = params.outputSummary;
    let redactionCount = 0;
    const catSet = new Set<string>();

    if (policy.redactOutputs) {
        const dataRes = redactSensitiveOutput(data);
        const sumRes = redactSensitiveOutput(summary);
        data = (dataRes.value && typeof dataRes.value === 'object'
            ? (dataRes.value as Record<string, unknown>)
            : data);
        summary = typeof sumRes.value === 'string' ? sumRes.value : summary;
        redactionCount = dataRes.redactionCount + sumRes.redactionCount;
        dataRes.categories.forEach((c) => catSet.add(c));
        sumRes.categories.forEach((c) => catSet.add(c));
    }

    const categories = [...catSet];
    if (redactionCount > 0) {
        await recordGuardrailEvent({
            organizationId: params.organizationId,
            runId: params.runId,
            agentId: params.agentId,
            toolName: params.toolName,
            hookStage: 'after_tool',
            severity: 'warning',
            actionTaken: 'redacted',
            reason: `Redacted ${redactionCount} sensitive value(s) from tool output.`,
            findings: categories,
        });
        await incrementDailyUsage(params.organizationId, { redactedCount: redactionCount });
    }

    if (params.countAsMutatingAction ?? params.riskTier !== 'read') {
        await incrementDailyUsage(params.organizationId, { mutatingActions: 1 });
    }

    return { data, summary, redactionCount, categories };
}
