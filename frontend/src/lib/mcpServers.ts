import { apiRequest } from "@/lib/apiClient";

export type McpTransportType = "streamable_http" | "sse";
export type McpAuthType = "none" | "bearer" | "headers" | "oauth_bearer";
export type McpToolPolicy = "auto" | "auto_audit" | "require_approval" | "disabled";
export type McpServerStatus = "ok" | "error" | "never";

export type McpDiscoveredTool = {
    rawName: string;
    qualifiedName: string;
    description: string;
    inputSchema: Record<string, unknown>;
    readOnlyHint: boolean;
    destructiveHint: boolean;
    policy: McpToolPolicy;
    allowedAgents: string[];
    requiredPermission?: string | null;
    lastSeenAt: string;
};

export type McpServerConnection = {
    connectionId: string;
    organizationId: string;
    name: string;
    slug: string;
    transport: McpTransportType;
    url: string;
    authType: McpAuthType;
    hasSecret: boolean;
    secretHint: string | null;
    isActive: boolean;
    lastSyncedAt: string | null;
    lastStatus: McpServerStatus;
    lastError: string | null;
    serverInfo: { name?: string; version?: string } | null;
    toolCount: number;
    requireApprovalCount: number;
    disabledToolCount: number;
    discoveredTools: McpDiscoveredTool[];
    createdAt: string;
    updatedAt: string;
};

export const MCP_AGENT_SCOPES = [
    { id: "*", label: "All" },
    { id: "finance_agent", label: "Finance" },
    { id: "hr_agent", label: "HR" },
    { id: "compliance_agent", label: "Compliance" },
    { id: "procurement_agent", label: "Procurement" },
    { id: "legal_agent", label: "Legal" },
    { id: "other_agent", label: "General" },
] as const;

export const MCP_POLICY_OPTIONS: Array<{ value: McpToolPolicy; label: string; hint: string }> = [
    { value: "auto", label: "Auto", hint: "Runs immediately (read-only recommended)" },
    { value: "auto_audit", label: "Auto + Audit", hint: "Runs with idempotency & activity log" },
    { value: "require_approval", label: "Require Approval", hint: "Pauses run for Approval Card / Inbox" },
    { value: "disabled", label: "Disabled", hint: "Hidden from agents and blocked" },
];

export async function listMcpServers(): Promise<McpServerConnection[]> {
    const res = await apiRequest("/docs/integrations/mcp-servers");
    return res?.data?.servers || [];
}

export async function createMcpServer(payload: {
    name: string;
    url: string;
    transport: McpTransportType;
    authType: McpAuthType;
    bearerToken?: string;
    headers?: string;
    syncOnCreate?: boolean;
}): Promise<{ server: McpServerConnection; syncError: string | null }> {
    const res = await apiRequest("/docs/integrations/mcp-servers", {
        method: "POST",
        body: JSON.stringify(payload),
    });
    return {
        server: res?.data?.server,
        syncError: res?.data?.syncError || null,
    };
}

export async function updateMcpServer(
    connectionId: string,
    payload: {
        name?: string;
        url?: string;
        transport?: McpTransportType;
        authType?: McpAuthType;
        bearerToken?: string;
        headers?: string;
        isActive?: boolean;
    }
): Promise<McpServerConnection> {
    const res = await apiRequest(`/docs/integrations/mcp-servers/${encodeURIComponent(connectionId)}`, {
        method: "PATCH",
        body: JSON.stringify(payload),
    });
    return res?.data?.server;
}

export async function deleteMcpServer(connectionId: string): Promise<void> {
    await apiRequest(`/docs/integrations/mcp-servers/${encodeURIComponent(connectionId)}`, {
        method: "DELETE",
    });
}

export async function syncMcpServer(connectionId: string): Promise<McpServerConnection> {
    const res = await apiRequest(`/docs/integrations/mcp-servers/${encodeURIComponent(connectionId)}/sync`, {
        method: "POST",
    });
    return res?.data?.server;
}

export async function testMcpServer(connectionId: string): Promise<{
    ok: boolean;
    toolCount?: number;
    serverInfo?: { name?: string; version?: string } | null;
    latencyMs?: number;
    error?: string;
}> {
    const res = await apiRequest(`/docs/integrations/mcp-servers/${encodeURIComponent(connectionId)}/test`, {
        method: "POST",
    });
    return res?.data || { ok: false, error: "Unexpected response" };
}

export async function updateMcpToolPolicy(
    connectionId: string,
    payload: {
        rawName: string;
        policy?: McpToolPolicy;
        allowedAgents?: string[];
    }
): Promise<McpServerConnection> {
    const res = await apiRequest(`/docs/integrations/mcp-servers/${encodeURIComponent(connectionId)}/tool-policy`, {
        method: "PATCH",
        body: JSON.stringify(payload),
    });
    return res?.data?.server;
}
