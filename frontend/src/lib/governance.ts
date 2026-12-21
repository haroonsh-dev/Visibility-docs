import { apiRequest } from "@/lib/apiClient";

export type PromptInjectionMode = "escalate" | "block" | "monitor";
export type AutonomyRuleAction = "auto_execute" | "auto_audit" | "require_approval" | "block";
export type AutonomyRequiredRole = "any" | "admin" | "superAdmin";

export type GuardrailPolicy = {
    promptInjectionMode: PromptInjectionMode;
    redactOutputs: boolean;
    dailyActionLimit: number;
    dailySpendCapUsd: number;
    monthlyActionCredits: number;
};

export type MonthlyActionCredits = {
    monthKey: string;
    usedCredits: number;
    monthlyLimit: number;
    remainingCredits: number | null;
    estimatedMonthlySpendUsd: number;
    dailyUsed?: number;
    dailyLimit?: number;
};

export type AutonomyRuleConditions = {
    minAmount?: number | null;
    maxAmount?: number | null;
    documentClassification?: string | null;
    requirePoMatch?: boolean;
    minConfidence?: number | null;
    allowedRecipientDomains?: string[];
};

export type AutonomyRule = {
    ruleId: string;
    organizationId: string;
    name: string;
    description: string;
    agentId: string;
    toolPattern: string;
    conditions: AutonomyRuleConditions;
    action: AutonomyRuleAction;
    requiredRole: AutonomyRequiredRole;
    priority: number;
    isActive: boolean;
    hitCount: number;
    lastMatchedAt?: string | null;
    createdAt: string;
};

export type AutonomyRulePreset = {
    id: string;
    name: string;
    description: string;
    agentId: string;
    toolPattern: string;
    conditions: AutonomyRuleConditions;
    action: AutonomyRuleAction;
    requiredRole: AutonomyRequiredRole;
    priority: number;
};

export type GuardrailUsageToday = {
    dayKey: string;
    mutatingActions: number;
    llmCalls: number;
    estimatedCostUsd: number;
    blockedCount: number;
    escalatedCount: number;
    redactedCount: number;
};

export type GuardrailEventItem = {
    eventId: string;
    runId?: string | null;
    agentId?: string | null;
    toolName?: string | null;
    hookStage: "before_tool" | "after_tool" | "rule_match" | "daily_cap";
    severity: "info" | "warning" | "critical";
    actionTaken: "allowed" | "escalated" | "blocked" | "redacted";
    ruleId?: string | null;
    ruleName?: string | null;
    reason: string;
    findings: string[];
    estimatedCostUsd?: number | null;
    createdAt: string;
};

export type GovernanceOverview = {
    policy: GuardrailPolicy;
    rules: AutonomyRule[];
    presets: AutonomyRulePreset[];
    usageToday: GuardrailUsageToday;
    monthlyCredits?: MonthlyActionCredits;
    recentEvents: GuardrailEventItem[];
};

export type SimulationResult = {
    toolName: string;
    defaultRiskTier: string;
    effectiveVerdict: AutonomyRuleAction;
    decision: {
        outcome: "use_default" | AutonomyRuleAction;
        reason: string;
        requiredRole?: AutonomyRequiredRole;
        matchedRule?: { ruleId: string; name: string; action: AutonomyRuleAction; requiredRole: AutonomyRequiredRole } | null;
        injection: { flagged: boolean; riskScore: number; categories: string[]; findings: string[] };
        capExceeded?: boolean;
    };
};

export const GOVERNANCE_AGENTS = [
    { id: "*", label: "All agents" },
    { id: "finance_agent", label: "Finance" },
    { id: "procurement_agent", label: "Procurement" },
    { id: "hr_agent", label: "HR" },
    { id: "legal_agent", label: "Legal" },
    { id: "compliance_agent", label: "Compliance" },
    { id: "marketing_agent", label: "Marketing" },
    { id: "other_agent", label: "General" },
] as const;

export const GOVERNANCE_ACTIONS: Array<{ value: AutonomyRuleAction; label: string }> = [
    { value: "auto_execute", label: "Auto-Execute" },
    { value: "auto_audit", label: "Auto + Audit" },
    { value: "require_approval", label: "Require Approval" },
    { value: "block", label: "Block" },
];

export const GOVERNANCE_ROLES: Array<{ value: AutonomyRequiredRole; label: string }> = [
    { value: "any", label: "Any permitted user" },
    { value: "admin", label: "Admin" },
    { value: "superAdmin", label: "Super Admin (CFO)" },
];

export async function fetchGovernanceOverview(): Promise<GovernanceOverview> {
    const res = await apiRequest("/docs/governance");
    return res?.data;
}

export async function fetchActionCredits(): Promise<MonthlyActionCredits> {
    const res = await apiRequest("/docs/governance/credits");
    return res?.data;
}

export async function saveGuardrailPolicy(payload: GuardrailPolicy): Promise<GuardrailPolicy> {
    const res = await apiRequest("/docs/governance/policy", {
        method: "PATCH",
        body: JSON.stringify(payload),
    });
    return res?.data?.policy;
}

export async function createAutonomyRule(payload: {
    name: string;
    description?: string;
    agentId: string;
    toolPattern: string;
    conditions: AutonomyRuleConditions;
    action: AutonomyRuleAction;
    requiredRole: AutonomyRequiredRole;
    priority: number;
    isActive?: boolean;
}): Promise<AutonomyRule> {
    const res = await apiRequest("/docs/governance/rules", {
        method: "POST",
        body: JSON.stringify(payload),
    });
    return res?.data?.rule;
}

export async function updateAutonomyRule(
    ruleId: string,
    payload: Partial<{
        name: string;
        description: string;
        agentId: string;
        toolPattern: string;
        conditions: AutonomyRuleConditions;
        action: AutonomyRuleAction;
        requiredRole: AutonomyRequiredRole;
        priority: number;
        isActive: boolean;
    }>
): Promise<AutonomyRule> {
    const res = await apiRequest(`/docs/governance/rules/${encodeURIComponent(ruleId)}`, {
        method: "PATCH",
        body: JSON.stringify(payload),
    });
    return res?.data?.rule;
}

export async function deleteAutonomyRule(ruleId: string): Promise<void> {
    await apiRequest(`/docs/governance/rules/${encodeURIComponent(ruleId)}`, {
        method: "DELETE",
    });
}

export async function simulateGovernanceDecision(payload: {
    agentId: string;
    toolName: string;
    args: Record<string, unknown>;
    documentClassification?: string;
    confidence?: number;
    hasPoMatch?: boolean;
}): Promise<SimulationResult> {
    const res = await apiRequest("/docs/governance/simulate", {
        method: "POST",
        body: JSON.stringify(payload),
    });
    return res?.data;
}
