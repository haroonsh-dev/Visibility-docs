import { Request, Response, NextFunction } from 'express';
import { v4 as uuidv4 } from 'uuid';
import AutonomyRule, {
    type AutonomyRequiredRole,
    type AutonomyRuleAction,
    type IAutonomyRuleConditions,
} from '../models/AutonomyRule';
import AgentGuardrailPolicy, { type PromptInjectionMode } from '../models/AgentGuardrailPolicy';
import { GuardrailEvent } from '../models/GuardrailEvent';
import { recordActivityFromReq } from '../services/activityLog';
import {
    getMonthlyActionCreditUsage,
    getOrCreateGuardrailPolicy,
    getTodayUsage,
    runBeforeToolHooks,
    STARTER_AUTONOMY_RULE_PRESETS,
} from '../services/inferenceHooksService';
import { getTool } from '../agentRuntime/toolRegistry';

const ALLOWED_AGENTS = new Set([
    '*',
    'finance_agent',
    'hr_agent',
    'compliance_agent',
    'procurement_agent',
    'legal_agent',
    'other_agent',
]);

const ALLOWED_ACTIONS = new Set<AutonomyRuleAction>([
    'auto_execute',
    'auto_audit',
    'require_approval',
    'block',
]);

const ALLOWED_ROLES = new Set<AutonomyRequiredRole>(['any', 'admin', 'superAdmin']);
const ALLOWED_INJECTION_MODES = new Set<PromptInjectionMode>(['escalate', 'block', 'monitor']);

function getOrgId(req: Request): string {
    return String(req.user?.organizationId || `personal_${req.user?.userId || 'anon'}`);
}

function isAdminRole(role?: string): boolean {
    return role === 'admin' || role === 'superAdmin';
}

function sanitizeConditions(raw: unknown): IAutonomyRuleConditions {
    const obj = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
    const toNum = (v: unknown): number | null => {
        if (v === null || v === undefined || v === '') return null;
        const n = Number(v);
        return Number.isFinite(n) ? n : null;
    };
    const minConfidenceRaw = toNum(obj.minConfidence);
    const minConfidence =
        minConfidenceRaw !== null ? Math.min(1, Math.max(0, minConfidenceRaw)) : null;

    let allowedRecipientDomains: string[] = [];
    if (Array.isArray(obj.allowedRecipientDomains)) {
        allowedRecipientDomains = [
            ...new Set(
                obj.allowedRecipientDomains
                    .map((d) => String(d || '').trim().toLowerCase().replace(/^@/, ''))
                    .filter(Boolean)
            ),
        ];
    } else if (typeof obj.allowedRecipientDomains === 'string' && obj.allowedRecipientDomains.trim()) {
        allowedRecipientDomains = [
            ...new Set(
                obj.allowedRecipientDomains
                    .split(',')
                    .map((d) => d.trim().toLowerCase().replace(/^@/, ''))
                    .filter(Boolean)
            ),
        ];
    }

    return {
        minAmount: toNum(obj.minAmount),
        maxAmount: toNum(obj.maxAmount),
        documentClassification: obj.documentClassification
            ? String(obj.documentClassification).trim().toLowerCase()
            : null,
        requirePoMatch: Boolean(obj.requirePoMatch),
        minConfidence,
        allowedRecipientDomains,
    };
}

export const getGovernanceOverview = async (req: Request, res: Response, next: NextFunction) => {
    try {
        const organizationId = getOrgId(req);
        const [policy, rules, usageToday, monthlyCredits, recentEvents] = await Promise.all([
            getOrCreateGuardrailPolicy(organizationId),
            AutonomyRule.find({ organizationId }).sort({ priority: 1, createdAt: 1 }).lean(),
            getTodayUsage(organizationId),
            getMonthlyActionCreditUsage(organizationId),
            GuardrailEvent.find({ organizationId }).sort({ createdAt: -1 }).limit(30).lean(),
        ]);

        res.json({
            success: true,
            data: {
                policy,
                rules,
                presets: STARTER_AUTONOMY_RULE_PRESETS,
                usageToday,
                monthlyCredits,
                recentEvents,
            },
        });
    } catch (err) {
        next(err);
    }
};

export const getActionCredits = async (req: Request, res: Response, next: NextFunction) => {
    try {
        const organizationId = getOrgId(req);
        const [usageToday, monthlyCredits, policy] = await Promise.all([
            getTodayUsage(organizationId),
            getMonthlyActionCreditUsage(organizationId),
            getOrCreateGuardrailPolicy(organizationId),
        ]);
        res.json({
            success: true,
            data: {
                ...monthlyCredits,
                dailyUsed: usageToday.mutatingActions,
                dailyLimit: policy.dailyActionLimit,
            },
        });
    } catch (err) {
        next(err);
    }
};

export const updateGuardrailPolicy = async (req: Request, res: Response, next: NextFunction) => {
    try {
        if (!isAdminRole(req.user?.role)) {
            return res.status(403).json({
                success: false,
                message: 'Only admins can modify organization guardrail policies.',
            });
        }
        const organizationId = getOrgId(req);
        const current = await getOrCreateGuardrailPolicy(organizationId);

        const rawMode = String(req.body?.promptInjectionMode ?? current.promptInjectionMode).toLowerCase();
        const promptInjectionMode: PromptInjectionMode = ALLOWED_INJECTION_MODES.has(
            rawMode as PromptInjectionMode
        )
            ? (rawMode as PromptInjectionMode)
            : current.promptInjectionMode;

        const redactOutputs =
            req.body?.redactOutputs !== undefined
                ? Boolean(req.body.redactOutputs)
                : current.redactOutputs;

        const rawActionLimit =
            req.body?.dailyActionLimit !== undefined
                ? Number(req.body.dailyActionLimit)
                : current.dailyActionLimit;
        if (!Number.isFinite(rawActionLimit) || rawActionLimit < 0 || rawActionLimit > 100000) {
            return res.status(400).json({
                success: false,
                message: 'dailyActionLimit must be between 0 and 100000.',
            });
        }

        const rawSpendCap =
            req.body?.dailySpendCapUsd !== undefined
                ? Number(req.body.dailySpendCapUsd)
                : current.dailySpendCapUsd;
        if (!Number.isFinite(rawSpendCap) || rawSpendCap < 0 || rawSpendCap > 100000) {
            return res.status(400).json({
                success: false,
                message: 'dailySpendCapUsd must be between 0 and 100000.',
            });
        }

        const rawMonthlyCredits =
            req.body?.monthlyActionCredits !== undefined
                ? Number(req.body.monthlyActionCredits)
                : current.monthlyActionCredits;
        if (!Number.isFinite(rawMonthlyCredits) || rawMonthlyCredits < 0 || rawMonthlyCredits > 1000000) {
            return res.status(400).json({
                success: false,
                message: 'monthlyActionCredits must be between 0 and 1000000.',
            });
        }

        const updated = await AgentGuardrailPolicy.findOneAndUpdate(
            { organizationId },
            {
                $set: {
                    promptInjectionMode,
                    redactOutputs,
                    dailyActionLimit: Math.round(rawActionLimit),
                    dailySpendCapUsd: Number(rawSpendCap.toFixed(2)),
                    monthlyActionCredits: Math.round(rawMonthlyCredits),
                    updatedBy: req.user.userId,
                },
            },
            { upsert: true, returnDocument: 'after' }
        ).lean();

        await recordActivityFromReq(req, {
            action: 'governance.policy.update',
            category: 'security',
            outcome: 'success',
            resourceType: 'guardrail_policy',
            resourceId: organizationId,
            metadata: {
                promptInjectionMode,
                redactOutputs,
                dailyActionLimit: Math.round(rawActionLimit),
                dailySpendCapUsd: Number(rawSpendCap.toFixed(2)),
                monthlyActionCredits: Math.round(rawMonthlyCredits),
            },
        });

        res.json({ success: true, data: { policy: updated } });
    } catch (err) {
        next(err);
    }
};

export const createAutonomyRule = async (req: Request, res: Response, next: NextFunction) => {
    try {
        if (!isAdminRole(req.user?.role)) {
            return res.status(403).json({
                success: false,
                message: 'Only admins can create autonomy rules.',
            });
        }
        const organizationId = getOrgId(req);
        const name = String(req.body?.name || '').trim();
        const toolPattern = String(req.body?.toolPattern || '*').trim();
        if (!name || !toolPattern) {
            return res.status(400).json({
                success: false,
                message: 'name and toolPattern are required.',
            });
        }

        const rawAgent = String(req.body?.agentId || '*').trim().toLowerCase();
        const agentId = ALLOWED_AGENTS.has(rawAgent) ? rawAgent : '*';

        const rawAction = String(req.body?.action || 'require_approval').trim() as AutonomyRuleAction;
        if (!ALLOWED_ACTIONS.has(rawAction)) {
            return res.status(400).json({
                success: false,
                message: 'Invalid action. Use auto_execute, auto_audit, require_approval, or block.',
            });
        }

        const rawRole = String(req.body?.requiredRole || 'admin').trim() as AutonomyRequiredRole;
        const requiredRole: AutonomyRequiredRole = ALLOWED_ROLES.has(rawRole) ? rawRole : 'admin';

        const priority = Math.max(1, Math.min(9999, Math.round(Number(req.body?.priority ?? 100) || 100)));
        const conditions = sanitizeConditions(req.body?.conditions);
        if (
            conditions.minAmount !== null &&
            conditions.minAmount !== undefined &&
            conditions.maxAmount !== null &&
            conditions.maxAmount !== undefined &&
            conditions.minAmount > conditions.maxAmount
        ) {
            return res.status(400).json({
                success: false,
                message: 'minAmount cannot be greater than maxAmount.',
            });
        }

        const ruleId = `rule_${uuidv4().replace(/-/g, '').slice(0, 16)}`;
        const created = await AutonomyRule.create({
            ruleId,
            organizationId,
            name,
            description: String(req.body?.description || '').trim(),
            agentId,
            toolPattern,
            conditions,
            action: rawAction,
            requiredRole,
            priority,
            isActive: req.body?.isActive !== false,
            createdBy: req.user.userId,
        });

        await recordActivityFromReq(req, {
            action: 'governance.rule.create',
            category: 'security',
            outcome: 'success',
            resourceType: 'autonomy_rule',
            resourceId: ruleId,
            metadata: { name, agentId, toolPattern, ruleAction: rawAction, requiredRole, priority },
        });

        res.status(201).json({ success: true, data: { rule: created } });
    } catch (err) {
        next(err);
    }
};

export const updateAutonomyRule = async (req: Request, res: Response, next: NextFunction) => {
    try {
        if (!isAdminRole(req.user?.role)) {
            return res.status(403).json({
                success: false,
                message: 'Only admins can modify autonomy rules.',
            });
        }
        const organizationId = getOrgId(req);
        const ruleId = String(req.params.ruleId || '');
        const doc = await AutonomyRule.findOne({ ruleId, organizationId });
        if (!doc) {
            return res.status(404).json({ success: false, message: 'Autonomy rule not found.' });
        }

        if (req.body?.name !== undefined) {
            const name = String(req.body.name || '').trim();
            if (!name) return res.status(400).json({ success: false, message: 'name cannot be empty.' });
            doc.name = name;
        }
        if (req.body?.description !== undefined) {
            doc.description = String(req.body.description || '').trim();
        }
        if (req.body?.agentId !== undefined) {
            const a = String(req.body.agentId || '*').trim().toLowerCase();
            if (ALLOWED_AGENTS.has(a)) doc.agentId = a;
        }
        if (req.body?.toolPattern !== undefined) {
            const p = String(req.body.toolPattern || '').trim();
            if (!p) return res.status(400).json({ success: false, message: 'toolPattern cannot be empty.' });
            doc.toolPattern = p;
        }
        if (req.body?.action !== undefined) {
            const a = String(req.body.action || '').trim() as AutonomyRuleAction;
            if (!ALLOWED_ACTIONS.has(a)) {
                return res.status(400).json({ success: false, message: 'Invalid rule action.' });
            }
            doc.action = a;
        }
        if (req.body?.requiredRole !== undefined) {
            const r = String(req.body.requiredRole || '').trim() as AutonomyRequiredRole;
            if (ALLOWED_ROLES.has(r)) doc.requiredRole = r;
        }
        if (req.body?.priority !== undefined) {
            doc.priority = Math.max(1, Math.min(9999, Math.round(Number(req.body.priority) || 100)));
        }
        if (req.body?.conditions !== undefined) {
            const c = sanitizeConditions(req.body.conditions);
            if (
                c.minAmount !== null &&
                c.minAmount !== undefined &&
                c.maxAmount !== null &&
                c.maxAmount !== undefined &&
                c.minAmount > c.maxAmount
            ) {
                return res.status(400).json({
                    success: false,
                    message: 'minAmount cannot be greater than maxAmount.',
                });
            }
            doc.conditions = c;
        }
        if (req.body?.isActive !== undefined) {
            doc.isActive = Boolean(req.body.isActive);
        }

        await doc.save();
        await recordActivityFromReq(req, {
            action: 'governance.rule.update',
            category: 'security',
            outcome: 'success',
            resourceType: 'autonomy_rule',
            resourceId: ruleId,
            metadata: { isActive: doc.isActive, ruleAction: doc.action, priority: doc.priority },
        });

        res.json({ success: true, data: { rule: doc } });
    } catch (err) {
        next(err);
    }
};

export const deleteAutonomyRule = async (req: Request, res: Response, next: NextFunction) => {
    try {
        if (!isAdminRole(req.user?.role)) {
            return res.status(403).json({
                success: false,
                message: 'Only admins can delete autonomy rules.',
            });
        }
        const organizationId = getOrgId(req);
        const ruleId = String(req.params.ruleId || '');
        const deleted = await AutonomyRule.findOneAndDelete({ ruleId, organizationId }).lean();
        if (!deleted) {
            return res.status(404).json({ success: false, message: 'Autonomy rule not found.' });
        }

        await recordActivityFromReq(req, {
            action: 'governance.rule.delete',
            category: 'security',
            outcome: 'success',
            resourceType: 'autonomy_rule',
            resourceId: ruleId,
            metadata: { name: deleted.name },
        });

        res.json({ success: true, data: { deleted: true, ruleId } });
    } catch (err) {
        next(err);
    }
};

export const simulateGovernanceDecision = async (req: Request, res: Response, next: NextFunction) => {
    try {
        const organizationId = getOrgId(req);
        const agentId = String(req.body?.agentId || 'finance_agent').trim().toLowerCase();
        const toolName = String(req.body?.toolName || '').trim();
        if (!toolName) {
            return res.status(400).json({ success: false, message: 'toolName is required.' });
        }
        const args =
            req.body?.args && typeof req.body.args === 'object' && !Array.isArray(req.body.args)
                ? (req.body.args as Record<string, unknown>)
                : {};
        const builtin = getTool(toolName);
        const riskTier = builtin?.riskTier || (toolName.startsWith('mcp__') ? 'high_risk' : 'low_risk_mutate');
        const source = toolName.startsWith('mcp__') ? 'mcp' : 'builtin';

        const decision = await runBeforeToolHooks({
            organizationId,
            agentId,
            toolName,
            riskTier,
            source,
            args,
            documentClassification: req.body?.documentClassification || null,
            confidence: typeof req.body?.confidence === 'number' ? req.body.confidence : null,
            hasPoMatch: typeof req.body?.hasPoMatch === 'boolean' ? req.body.hasPoMatch : null,
            dryRun: true,
        });

        const effectiveVerdict =
            decision.outcome === 'use_default'
                ? riskTier === 'high_risk'
                    ? 'require_approval'
                    : riskTier === 'low_risk_mutate'
                      ? 'auto_audit'
                      : 'auto_execute'
                : decision.outcome;

        res.json({
            success: true,
            data: {
                toolName,
                defaultRiskTier: riskTier,
                effectiveVerdict,
                decision,
            },
        });
    } catch (err) {
        next(err);
    }
};

export const listGuardrailEvents = async (req: Request, res: Response, next: NextFunction) => {
    try {
        const organizationId = getOrgId(req);
        const limit = Math.max(1, Math.min(100, Number(req.query.limit || 50) || 50));
        const events = await GuardrailEvent.find({ organizationId })
            .sort({ createdAt: -1 })
            .limit(limit)
            .lean();
        res.json({ success: true, data: { events } });
    } catch (err) {
        next(err);
    }
};
