import mongoose, { Document, Schema } from 'mongoose';

export type GuardrailHookStage = 'before_tool' | 'after_tool' | 'rule_match' | 'daily_cap';
export type GuardrailSeverity = 'info' | 'warning' | 'critical';
export type GuardrailActionTaken = 'allowed' | 'escalated' | 'blocked' | 'redacted';

export interface IGuardrailEvent extends Document {
    eventId: string;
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
    findings: string[];
    estimatedCostUsd?: number | null;
    createdAt: Date;
    updatedAt: Date;
}

const GuardrailEventSchema = new Schema<IGuardrailEvent>(
    {
        eventId: { type: String, required: true, unique: true, index: true },
        organizationId: { type: String, required: true, index: true },
        runId: { type: String, default: null, index: true },
        agentId: { type: String, default: null },
        toolName: { type: String, default: null },
        hookStage: {
            type: String,
            enum: ['before_tool', 'after_tool', 'rule_match', 'daily_cap'],
            required: true,
        },
        severity: {
            type: String,
            enum: ['info', 'warning', 'critical'],
            default: 'info',
        },
        actionTaken: {
            type: String,
            enum: ['allowed', 'escalated', 'blocked', 'redacted'],
            required: true,
        },
        ruleId: { type: String, default: null },
        ruleName: { type: String, default: null },
        reason: { type: String, required: true },
        findings: { type: [String], default: [] },
        estimatedCostUsd: { type: Number, default: null },
    },
    { timestamps: true }
);

GuardrailEventSchema.index({ organizationId: 1, createdAt: -1 });

export const GuardrailEvent = mongoose.model<IGuardrailEvent>('GuardrailEvent', GuardrailEventSchema);

export interface IAgentGuardrailUsage extends Document {
    organizationId: string;
    /** UTC YYYY-MM-DD key. */
    dayKey: string;
    mutatingActions: number;
    llmCalls: number;
    estimatedCostUsd: number;
    blockedCount: number;
    escalatedCount: number;
    redactedCount: number;
    createdAt: Date;
    updatedAt: Date;
}

const AgentGuardrailUsageSchema = new Schema<IAgentGuardrailUsage>(
    {
        organizationId: { type: String, required: true, index: true },
        dayKey: { type: String, required: true },
        mutatingActions: { type: Number, default: 0 },
        llmCalls: { type: Number, default: 0 },
        estimatedCostUsd: { type: Number, default: 0 },
        blockedCount: { type: Number, default: 0 },
        escalatedCount: { type: Number, default: 0 },
        redactedCount: { type: Number, default: 0 },
    },
    { timestamps: true }
);

AgentGuardrailUsageSchema.index({ organizationId: 1, dayKey: 1 }, { unique: true });

export const AgentGuardrailUsage = mongoose.model<IAgentGuardrailUsage>(
    'AgentGuardrailUsage',
    AgentGuardrailUsageSchema
);
