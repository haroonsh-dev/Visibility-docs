import mongoose, { Document, Schema } from 'mongoose';
import type { AgentToolRiskTier } from './AgentRun';

export type PendingApprovalStatus =
    | 'pending'
    | 'executing'
    | 'approved'
    | 'executed'
    | 'rejected'
    | 'cancelled'
    | 'expired'
    | 'failed';

export interface IPendingApproval extends Document {
    approvalId: string;
    runId: string;
    organizationId: string;
    requestedByUserId: string;
    requestedByRole: string;
    sessionId?: string | null;
    agentId: string;
    toolName: string;
    riskTier: AgentToolRiskTier;
    title: string;
    payloadPreview: Record<string, unknown>;
    rawArgs: Record<string, unknown>;
    requiredPermission?: string | null;
    idempotencyKey?: string | null;
    status: PendingApprovalStatus;
    decisionNotes?: string | null;
    decidedByUserId?: string | null;
    decidedAt?: Date | null;
    executedAt?: Date | null;
    executionResult?: Record<string, unknown> | null;
    executionError?: string | null;
    expiresAt: Date;
    metadata: Record<string, unknown>;
    createdAt: Date;
    updatedAt: Date;
}

const PendingApprovalSchema = new Schema<IPendingApproval>(
    {
        approvalId: { type: String, required: true, unique: true, index: true },
        runId: { type: String, required: true, index: true },
        organizationId: { type: String, required: true, index: true },
        requestedByUserId: { type: String, required: true, index: true },
        requestedByRole: { type: String, required: true },
        sessionId: { type: String, default: null, index: true },
        agentId: { type: String, required: true, index: true },
        toolName: { type: String, required: true, index: true },
        riskTier: {
            type: String,
            enum: ['read', 'low_risk_mutate', 'high_risk'],
            default: 'high_risk',
        },
        title: { type: String, required: true },
        payloadPreview: { type: Schema.Types.Mixed, default: {} },
        rawArgs: { type: Schema.Types.Mixed, default: {} },
        requiredPermission: { type: String, default: null },
        idempotencyKey: { type: String, default: undefined, unique: true, sparse: true },
        status: {
            type: String,
            enum: [
                'pending',
                'executing',
                'approved',
                'executed',
                'rejected',
                'cancelled',
                'expired',
                'failed',
            ],
            default: 'pending',
            index: true,
        },
        decisionNotes: { type: String, default: null },
        decidedByUserId: { type: String, default: null },
        decidedAt: { type: Date, default: null },
        executedAt: { type: Date, default: null },
        executionResult: { type: Schema.Types.Mixed, default: null },
        executionError: { type: String, default: null },
        expiresAt: { type: Date, required: true, index: true },
        metadata: { type: Schema.Types.Mixed, default: {} },
    },
    { timestamps: true }
);

PendingApprovalSchema.index({ organizationId: 1, status: 1, expiresAt: 1 });
PendingApprovalSchema.index({
    organizationId: 1,
    requestedByUserId: 1,
    sessionId: 1,
    agentId: 1,
    status: 1,
});
PendingApprovalSchema.index({ 'metadata.playbookKey': 1, status: 1 });

export default mongoose.model<IPendingApproval>('PendingApproval', PendingApprovalSchema);
