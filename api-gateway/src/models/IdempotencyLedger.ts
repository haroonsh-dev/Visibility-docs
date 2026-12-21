import mongoose, { Document, Schema } from 'mongoose';

export type IdempotencyStatus = 'in_progress' | 'completed' | 'failed';

export interface IIdempotencyLedger extends Document {
    key: string;
    organizationId: string;
    runId?: string | null;
    toolName: string;
    status: IdempotencyStatus;
    response?: Record<string, unknown> | null;
    error?: string | null;
    expiresAt: Date;
    createdAt: Date;
    updatedAt: Date;
}

const IdempotencyLedgerSchema = new Schema<IIdempotencyLedger>(
    {
        key: { type: String, required: true, unique: true, index: true },
        organizationId: { type: String, required: true, index: true },
        runId: { type: String, default: null, index: true },
        toolName: { type: String, required: true },
        status: {
            type: String,
            enum: ['in_progress', 'completed', 'failed'],
            required: true,
            default: 'in_progress',
            index: true,
        },
        response: { type: Schema.Types.Mixed, default: null },
        error: { type: String, default: null },
        expiresAt: {
            type: Date,
            required: true,
            default: () => new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
        },
    },
    { timestamps: true }
);

// Automatic cleanup of expired idempotency records.
IdempotencyLedgerSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });
IdempotencyLedgerSchema.index({ organizationId: 1, toolName: 1, status: 1 });

export default mongoose.model<IIdempotencyLedger>('IdempotencyLedger', IdempotencyLedgerSchema);
