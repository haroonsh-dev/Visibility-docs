import { apiRequest } from "@/lib/apiClient";
import { AI_MODEL_CATALOG, type AIModelOption, type AIProvider } from "@/lib/aiModels";

export type AgentToolRiskTier = "read" | "low_risk_mutate" | "high_risk";

export type AgentProviderOption = {
    provider: AIProvider;
    model: string;
    label: string;
    scope: "org" | "org_legacy_groq" | "global";
    models?: AIModelOption[];
};

export type AgentProvidersResponse = {
    providers: AgentProviderOption[];
    modelCatalog: Record<AIProvider, AIModelOption[]>;
};

export type AgentStepTraceItem = {
    stepIndex: number;
    kind: "plan" | "tool_call" | "approval_gate" | "resume" | "error";
    toolName?: string | null;
    riskTier?: AgentToolRiskTier | null;
    policyDecision?: "allow" | "allow_with_audit" | "approval_required" | "blocked" | null;
    input?: Record<string, unknown> | null;
    output?: Record<string, unknown> | null;
    status: "pending" | "running" | "completed" | "failed" | "skipped" | "awaiting_approval";
    error?: string | null;
    durationMs?: number | null;
    idempotencyKey?: string | null;
};

export type PendingApprovalItem = {
    approvalId: string;
    runId: string;
    agentId: string;
    toolName: string;
    riskTier: AgentToolRiskTier;
    title: string;
    payloadPreview: Record<string, unknown>;
    rawArgs: Record<string, unknown>;
    requiredPermission?: string | null;
    status: string;
    expiresAt: string;
    createdAt?: string;
    requestedByUserId?: string;
    requestedByRole?: string;
    decisionNotes?: string | null;
    decidedByUserId?: string | null;
    decidedAt?: string | null;
    executionResult?: Record<string, unknown> | null;
    executionError?: string | null;
};

export type AgentRunItem = {
    runId: string;
    agentId: string;
    triggerType: string;
    status: "queued" | "running" | "awaiting_approval" | "completed" | "failed" | "cancelled";
    goal: string;
    currentStep: number;
    maxSteps: number;
    steps: AgentStepTraceItem[];
    pendingApprovalId?: string | null;
    error?: string | null;
    metadata?: Record<string, unknown>;
    createdAt: string;
    completedAt?: string | null;
};

export async function fetchAgentProvidersWithCatalog(): Promise<AgentProvidersResponse> {
    const res = await apiRequest("/docs/agent-runs/providers");
    const providers = Array.isArray(res?.data?.providers) ? res.data.providers : [];
    const modelCatalog = (res?.data?.modelCatalog as Record<AIProvider, AIModelOption[]>) || AI_MODEL_CATALOG;
    return { providers, modelCatalog };
}

export async function fetchAgentProviders(): Promise<AgentProviderOption[]> {
    const { providers } = await fetchAgentProvidersWithCatalog();
    return providers;
}

export async function fetchPendingApprovalCount(): Promise<number> {
    const res = await apiRequest("/docs/agent-runs/approvals/count");
    return Number(res?.data?.count) || 0;
}

export async function fetchApprovals(
    status: "pending" | "executed" | "rejected" | "all" = "pending",
    agentId?: string
): Promise<PendingApprovalItem[]> {
    const qs = new URLSearchParams({ status });
    if (agentId) qs.set("agentId", agentId);
    const res = await apiRequest(`/docs/agent-runs/approvals?${qs.toString()}`);
    return Array.isArray(res?.data?.approvals) ? res.data.approvals : [];
}

export async function fetchAgentRuns(status?: string, agentId?: string): Promise<AgentRunItem[]> {
    const qs = new URLSearchParams({ limit: "40" });
    if (status && status !== "all") qs.set("status", status);
    if (agentId) qs.set("agentId", agentId);
    const res = await apiRequest(`/docs/agent-runs?${qs.toString()}`);
    return Array.isArray(res?.data?.runs) ? res.data.runs : [];
}

export async function fetchAgentRunById(
    runId: string
): Promise<{ run: AgentRunItem; approvals: PendingApprovalItem[] }> {
    const res = await apiRequest(`/docs/agent-runs/${encodeURIComponent(runId)}`);
    return {
        run: res?.data?.run,
        approvals: Array.isArray(res?.data?.approvals) ? res.data.approvals : [],
    };
}

export type UndoActionItem = {
    undoId: string;
    runId: string;
    agentId: string;
    toolName: string;
    title: string;
    summary: string;
    status: "available" | "undone" | "failed" | "expired";
    executedByUserId: string;
    undoneByUserId?: string | null;
    undoneAt?: string | null;
    undoResult?: string | null;
    undoError?: string | null;
    expiresAt: string;
    createdAt: string;
};

export async function fetchUndoActions(
    status = "all",
    agentId?: string
): Promise<UndoActionItem[]> {
    const qs = new URLSearchParams({ limit: "40", status });
    if (agentId) qs.set("agentId", agentId);
    const res = await apiRequest(`/docs/agent-runs/undo?${qs.toString()}`);
    return Array.isArray(res?.data?.actions) ? res.data.actions : [];
}

export async function triggerUndoAction(
    undoId: string
): Promise<{ undo: UndoActionItem; message: string }> {
    const res = await apiRequest(`/docs/agent-runs/undo/${encodeURIComponent(undoId)}`, {
        method: "POST",
    });
    return res?.data;
}

export async function approvePendingApproval(
    approvalId: string,
    payload: { overrideArgs?: Record<string, unknown>; notes?: string } = {}
): Promise<{
    approval: PendingApprovalItem;
    executionResult: Record<string, unknown>;
    run: {
        runId: string;
        status: string;
        reply: string;
        steps: AgentStepTraceItem[];
        pendingApprovals: PendingApprovalItem[];
    } | null;
}> {
    const res = await apiRequest(
        `/docs/agent-runs/approvals/${encodeURIComponent(approvalId)}/approve`,
        {
            method: "POST",
            body: JSON.stringify(payload),
        }
    );
    return res?.data;
}

export async function rejectPendingApproval(
    approvalId: string,
    notes?: string
): Promise<{ approval: PendingApprovalItem }> {
    const res = await apiRequest(
        `/docs/agent-runs/approvals/${encodeURIComponent(approvalId)}/reject`,
        {
            method: "POST",
            body: JSON.stringify({ notes }),
        }
    );
    return res?.data;
}
