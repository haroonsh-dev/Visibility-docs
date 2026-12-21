import mongoose, { Document, Schema } from 'mongoose';

export type AgentRunTriggerType =
    | 'chat'
    | 'document_event'
    | 'schedule'
    | 'webhook'
    | 'mcp'
    | 'playbook';

export type AgentRunStatus =
    | 'queued'
    | 'running'
    | 'awaiting_approval'
    | 'completed'
    | 'failed'
    | 'cancelled';

export type AgentToolRiskTier = 'read' | 'low_risk_mutate' | 'high_risk';

export type AgentPolicyDecision =
    | 'allow'
    | 'allow_with_audit'
    | 'approval_required'
    | 'blocked';

export type AgentRunStepKind =
    | 'plan'
    | 'tool_call'
    | 'approval_gate'
    | 'resume'
    | 'error';

export type AgentRunStepStatus =
    | 'pending'
    | 'running'
    | 'completed'
    | 'failed'
    | 'skipped'
    | 'awaiting_approval';

export interface IAgentRunStep {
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
    startedAt: Date;
    completedAt?: Date | null;
}

export interface IAgentRun extends Document {
    runId: string;
    organizationId: string;
    userId: string;
    userRole: string;
    sessionId?: string | null;
    agentId: string;
    triggerType: AgentRunTriggerType;
    status: AgentRunStatus;
    goal: string;
    currentStep: number;
    maxSteps: number;
    steps: IAgentRunStep[];
    messages: Array<Record<string, unknown>>;
    pendingApprovalId?: string | null;
    error?: string | null;
    metadata: Record<string, unknown>;
    startedAt: Date;
    completedAt?: Date | null;
    createdAt: Date;
    updatedAt: Date;
}

const AgentRunStepSchema = new Schema<IAgentRunStep>(
    {
        stepIndex: { type: Number, required: true },
        kind: {
            type: String,
            enum: ['plan', 'tool_call', 'approval_gate', 'resume', 'error'],
            required: true,
        },
        toolName: { type: String, default: null },
        riskTier: {
            type: String,
            enum: ['read', 'low_risk_mutate', 'high_risk', null],
            default: null,
        },
        policyDecision: {
            type: String,
            enum: ['allow', 'allow_with_audit', 'approval_required', 'blocked', null],
            default: null,
        },
        input: { type: Schema.Types.Mixed, default: null },
        output: { type: Schema.Types.Mixed, default: null },
        status: {
            type: String,
            enum: ['pending', 'running', 'completed', 'failed', 'skipped', 'awaiting_approval'],
            required: true,
        },
        error: { type: String, default: null },
        durationMs: { type: Number, default: null },
        idempotencyKey: { type: String, default: null },
        startedAt: { type: Date, default: () => new Date() },
        completedAt: { type: Date, default: null },
    },
    { _id: false }
);

const AgentRunSchema = new Schema<IAgentRun>(
    {
        runId: { type: String, required: true, unique: true, index: true },
        organizationId: { type: String, required: true, index: true },
        userId: { type: String, required: true, index: true },
        userRole: { type: String, required: true },
        sessionId: { type: String, default: null, index: true },
        agentId: { type: String, required: true, index: true },
        triggerType: {
            type: String,
            enum: ['chat', 'document_event', 'schedule', 'webhook', 'mcp', 'playbook'],
            default: 'chat',
        },
        status: {
            type: String,
            enum: ['queued', 'running', 'awaiting_approval', 'completed', 'failed', 'cancelled'],
            default: 'queued',
            index: true,
        },
        goal: { type: String, required: true },
        currentStep: { type: Number, default: 0 },
        maxSteps: { type: Number, default: 8 },
        steps: { type: [AgentRunStepSchema], default: [] },
        messages: { type: [Schema.Types.Mixed] as any, default: [] },
        pendingApprovalId: { type: String, default: null, index: true },
        error: { type: String, default: null },
        metadata: { type: Schema.Types.Mixed, default: {} },
        startedAt: { type: Date, default: () => new Date() },
        completedAt: { type: Date, default: null },
    },
    { timestamps: true }
);

AgentRunSchema.index({ organizationId: 1, status: 1, createdAt: -1 });
AgentRunSchema.index({ organizationId: 1, userId: 1, sessionId: 1, status: 1 });

export default mongoose.model<IAgentRun>('AgentRun', AgentRunSchema);
