import mongoose, { Document, Schema } from 'mongoose';

export type UndoActionStatus = 'available' | 'undone' | 'failed' | 'expired';

export interface IUndoAction extends Document {
    undoId: string;
    organizationId: string;
    runId: string;
    agentId: string;
    toolName: string;
    title: string;
    summary: string;
    status: UndoActionStatus;
    /** Target metadata needed to execute the compensating action (IDs, file paths, trigger IDs, etc.). */
    compensationPayload: Record<string, unknown>;
    executedByUserId: string;
    undoneByUserId?: string | null;
    undoneAt?: Date | null;
    undoResult?: string | null;
    undoError?: string | null;
    expiresAt: Date;
    createdAt: Date;
    updatedAt: Date;
}

const UndoActionSchema = new Schema<IUndoAction>(
    {
        undoId: { type: String, required: true, unique: true, index: true },
        organizationId: { type: String, required: true, index: true },
        runId: { type: String, required: true, index: true },
        agentId: { type: String, required: true },
        toolName: { type: String, required: true },
        title: { type: String, required: true },
        summary: { type: String, default: '' },
        status: {
            type: String,
            enum: ['available', 'undone', 'failed', 'expired'],
            default: 'available',
            index: true,
        },
        compensationPayload: { type: Schema.Types.Mixed, default: {} },
        executedByUserId: { type: String, required: true },
        undoneByUserId: { type: String, default: null },
        undoneAt: { type: Date, default: null },
        undoResult: { type: String, default: null },
        undoError: { type: String, default: null },
        expiresAt: { type: Date, required: true, index: true },
    },
    { timestamps: true }
);

UndoActionSchema.index({ organizationId: 1, status: 1, createdAt: -1 });

export default mongoose.model<IUndoAction>('UndoAction', UndoActionSchema);
