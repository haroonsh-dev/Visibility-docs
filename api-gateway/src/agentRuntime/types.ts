import type { z } from 'zod';
import type { AIProvider } from '../models/ApiKey';
import type {
    AgentPolicyDecision,
    AgentRunStatus,
    AgentRunStepKind,
    AgentRunStepStatus,
    AgentToolRiskTier,
} from '../models/AgentRun';
import type { AuthUser } from '../services/accessScope';

export type ProviderCandidate = {
    provider: AIProvider;
    apiKey: string;
    model: string;
    baseUrl: string | null;
    label: string;
    scope: 'org' | 'org_legacy_groq' | 'global';
};

export type PublicProviderModelOption = {
    id: string;
    label: string;
    tier?: 'flagship' | 'balanced' | 'fast' | 'budget';
    note?: string;
    source?: 'catalog' | 'saved' | 'live';
};

export type PublicProviderOption = {
    provider: AIProvider;
    model: string;
    label: string;
    scope: 'org' | 'org_legacy_groq' | 'global';
    models: PublicProviderModelOption[];
};

export type LlmToolCall = {
    id: string;
    name: string;
    args: Record<string, unknown>;
    rawArguments: string;
    /** Provider-specific metadata (e.g. Gemini 3 `extra_content.google.thought_signature`). */
    extra_content?: Record<string, unknown>;
};

export type LlmMessage =
    | { role: 'system'; content: string }
    | { role: 'user'; content: string }
    | { role: 'assistant'; content: string; tool_calls?: LlmToolCall[] }
    | { role: 'tool'; tool_call_id: string; name: string; content: string };

export type LlmToolSpec = {
    name: string;
    description: string;
    jsonSchema: Record<string, unknown>;
};

export type LlmFallbackInfo = {
    provider: AIProvider;
    model: string;
    reason: string;
};

export type LlmTurnResult = {
    content: string;
    toolCalls: LlmToolCall[];
    provider: AIProvider;
    model: string;
    fallbackFrom?: LlmFallbackInfo | null;
};

export type CitationItem = {
    documentId: string;
    filename?: string;
    score?: number;
    documentType?: string;
    phase3Agent?: string;
};

export type ToolExecutionContext = {
    user: AuthUser;
    organizationId: string;
    agentId: string;
    runId: string;
    sessionId?: string | null;
    documentIds?: string[];
    shadowMode?: boolean;
    delegationDepth?: number;
    delegationChain?: string[];
};

export type ToolExecutionOutput = {
    summary: string;
    data: Record<string, unknown>;
    citations?: CitationItem[];
};

export type ToolDefinition<TSchema extends z.ZodTypeAny = z.ZodTypeAny> = {
    name: string;
    description: string;
    /** '*' means available to all agents. */
    agentIds: string[];
    riskTier: AgentToolRiskTier;
    /** Optional permission key from PERMISSIONS enforced against real caller. */
    requiredPermission?: string;
    /** Canonical policy tool name in ai-backend registry (optional). */
    policyToolName?: string;
    schema: TSchema;
    /** Optional raw JSON Schema (used by dynamically discovered remote MCP tools). */
    jsonSchema?: Record<string, unknown>;
    /** Origin of this tool definition. */
    source?: 'builtin' | 'mcp';
    /** Metadata when `source === 'mcp'`. */
    mcpMeta?: {
        connectionId: string;
        serverName: string;
        rawName: string;
        policy: 'auto' | 'auto_audit' | 'require_approval' | 'disabled';
    };
    /** Human-readable preview shown in inline chat approval cards & Approval Inbox. */
    preview: (args: z.infer<TSchema>, ctx: ToolExecutionContext) => {
        title: string;
        summary: Record<string, unknown>;
    };
    execute: (args: z.infer<TSchema>, ctx: ToolExecutionContext) => Promise<ToolExecutionOutput>;
};

export type StepTraceItem = {
    stepIndex: number;
    kind: AgentRunStepKind;
    toolName?: string | null;
    riskTier?: AgentToolRiskTier | null;
    policyDecision?: AgentPolicyDecision | null;
    input?: Record<string, unknown> | null;
    output?: Record<string, unknown> | null;
    status: AgentRunStepStatus;
    error?: string | null;
    durationMs?: number | null;
    idempotencyKey?: string | null;
};

export type PendingApprovalSummary = {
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
};

export type AgentRunResult = {
    runId: string;
    status: AgentRunStatus;
    agentId: string;
    reply: string;
    citations: CitationItem[];
    steps: StepTraceItem[];
    pendingApprovals: PendingApprovalSummary[];
    provider: AIProvider | null;
    model: string | null;
    fallbackFrom?: LlmFallbackInfo | null;
};
