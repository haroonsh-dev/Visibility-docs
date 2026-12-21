import { apiRequest } from "@/lib/apiClient";

export type AgentTriggerKind = "schedule" | "on_document_processed" | "on_email_attachment_received";
export type InboundEmailProvider = "imap" | "gmail" | "graph";
export type AgentTriggerSchedule = "hourly" | "daily" | "weekly";
export type AgentTriggerStatus = "ok" | "shadow_ok" | "error" | "never";

export type AgentTrigger = {
    triggerId: string;
    organizationId: string;
    name: string;
    description: string;
    agentId: string;
    triggerType: AgentTriggerKind;
    schedule: AgentTriggerSchedule;
    runAtUtc: string;
    dayOfWeek: number;
    documentClassifications: string[];
    emailProvider?: InboundEmailProvider | null;
    emailConnectionId?: string | null;
    emailSubjectFilter?: string | null;
    emailSenderFilter?: string | null;
    goalPrompt: string;
    shadowMode: boolean;
    isActive: boolean;
    nextRunAt: string | null;
    lastRunAt: string | null;
    lastRunId: string | null;
    lastStatus: AgentTriggerStatus;
    lastError: string | null;
    runCount: number;
    createdAt: string;
};

export type AgentTriggerTemplate = {
    id: string;
    name: string;
    description: string;
    agentId: string;
    triggerType: AgentTriggerKind;
    schedule: AgentTriggerSchedule;
    runAtUtc: string;
    dayOfWeek: number;
    documentClassifications: string[];
    emailProvider?: InboundEmailProvider | null;
    emailSubjectFilter?: string | null;
    emailSenderFilter?: string | null;
    goalPrompt: string;
    shadowMode: boolean;
};

export const TRIGGER_AGENT_OPTIONS = [
    { id: "finance_agent", label: "Finance" },
    { id: "procurement_agent", label: "Procurement" },
    { id: "hr_agent", label: "HR" },
    { id: "compliance_agent", label: "Compliance" },
    { id: "legal_agent", label: "Legal" },
    { id: "marketing_agent", label: "Marketing" },
    { id: "other_agent", label: "General" },
] as const;

export const WEEKDAYS = [
    { value: 0, label: "Sun" },
    { value: 1, label: "Mon" },
    { value: 2, label: "Tue" },
    { value: 3, label: "Wed" },
    { value: 4, label: "Thu" },
    { value: 5, label: "Fri" },
    { value: 6, label: "Sat" },
] as const;

export async function listAgentTriggers(): Promise<{
    triggers: AgentTrigger[];
    templates: AgentTriggerTemplate[];
}> {
    const res = await apiRequest("/docs/agent-triggers");
    return {
        triggers: res?.data?.triggers || [],
        templates: res?.data?.templates || [],
    };
}

export async function createAgentTrigger(payload: {
    name: string;
    description?: string;
    agentId: string;
    triggerType: AgentTriggerKind;
    schedule: AgentTriggerSchedule;
    runAtUtc: string;
    dayOfWeek: number;
    documentClassifications: string[];
    emailProvider?: InboundEmailProvider | null;
    emailSubjectFilter?: string | null;
    emailSenderFilter?: string | null;
    goalPrompt: string;
    shadowMode: boolean;
}): Promise<AgentTrigger> {
    const res = await apiRequest("/docs/agent-triggers", {
        method: "POST",
        body: JSON.stringify(payload),
    });
    return res?.data?.trigger;
}

export async function updateAgentTrigger(
    triggerId: string,
    payload: Partial<{
        name: string;
        description: string;
        agentId: string;
        triggerType: AgentTriggerKind;
        schedule: AgentTriggerSchedule;
        runAtUtc: string;
        dayOfWeek: number;
        documentClassifications: string[];
        emailProvider?: InboundEmailProvider | null;
        emailSubjectFilter?: string | null;
        emailSenderFilter?: string | null;
        goalPrompt: string;
        shadowMode: boolean;
        isActive: boolean;
    }>
): Promise<AgentTrigger> {
    const res = await apiRequest(`/docs/agent-triggers/${encodeURIComponent(triggerId)}`, {
        method: "PATCH",
        body: JSON.stringify(payload),
    });
    return res?.data?.trigger;
}

export async function deleteAgentTrigger(triggerId: string): Promise<void> {
    await apiRequest(`/docs/agent-triggers/${encodeURIComponent(triggerId)}`, {
        method: "DELETE",
    });
}

export async function runAgentTriggerNow(
    triggerId: string,
    shadowMode?: boolean
): Promise<{ trigger: AgentTrigger; run: { runId: string; status: string; reply: string } }> {
    const res = await apiRequest(`/docs/agent-triggers/${encodeURIComponent(triggerId)}/run`, {
        method: "POST",
        body: JSON.stringify(shadowMode !== undefined ? { shadowMode } : {}),
    });
    return res?.data;
}
