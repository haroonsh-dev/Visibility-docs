import mongoose, { Document, Schema } from 'mongoose';

export type AgentTriggerKind = 'schedule' | 'on_document_processed' | 'on_email_attachment_received';
export type AgentTriggerSchedule = 'hourly' | 'daily' | 'weekly';
export type AgentTriggerStatus = 'ok' | 'shadow_ok' | 'error' | 'never';
export type InboundEmailProvider = 'imap' | 'gmail' | 'graph';

export interface IAgentTrigger extends Document {
    triggerId: string;
    organizationId: string;
    name: string;
    description: string;
    agentId: string;
    triggerType: AgentTriggerKind;
    schedule: AgentTriggerSchedule;
    /** UTC time in HH:MM (used for daily & weekly schedules). */
    runAtUtc: string;
    /** 0 (Sun) – 6 (Sat), used for weekly schedules. */
    dayOfWeek: number;
    /** Empty array matches all classifications (used for on_document_processed). */
    documentClassifications: string[];
    /** Inbound email watcher config (used for on_email_attachment_received). */
    emailProvider?: InboundEmailProvider | null;
    emailConnectionId?: string | null;
    emailSubjectFilter?: string | null;
    emailSenderFilter?: string | null;
    seenMessageIds?: string[];
    goalPrompt: string;
    /** When true, T1 reads execute while T2/T3 writes are simulated and logged (no side effects). */
    shadowMode: boolean;
    isActive: boolean;
    nextRunAt?: Date | null;
    lastRunAt?: Date | null;
    lastRunId?: string | null;
    lastStatus: AgentTriggerStatus;
    lastError?: string | null;
    runCount: number;
    createdBy: string;
    createdAt: Date;
    updatedAt: Date;
}

const AgentTriggerSchema = new Schema<IAgentTrigger>(
    {
        triggerId: { type: String, required: true, unique: true, index: true },
        organizationId: { type: String, required: true, index: true },
        name: { type: String, required: true, trim: true },
        description: { type: String, default: '' },
        agentId: { type: String, required: true, default: 'finance_agent' },
        triggerType: {
            type: String,
            enum: ['schedule', 'on_document_processed', 'on_email_attachment_received'],
            default: 'schedule',
        },
        schedule: {
            type: String,
            enum: ['hourly', 'daily', 'weekly'],
            default: 'daily',
        },
        runAtUtc: { type: String, default: '08:00' },
        dayOfWeek: { type: Number, min: 0, max: 6, default: 1 },
        documentClassifications: { type: [String], default: [] },
        emailProvider: {
            type: String,
            enum: ['imap', 'gmail', 'graph', null],
            default: null,
        },
        emailConnectionId: { type: String, default: null },
        emailSubjectFilter: { type: String, default: null },
        emailSenderFilter: { type: String, default: null },
        seenMessageIds: { type: [String], default: [] },
        goalPrompt: { type: String, required: true },
        shadowMode: { type: Boolean, default: true },
        isActive: { type: Boolean, default: true },
        nextRunAt: { type: Date, default: null, index: true },
        lastRunAt: { type: Date, default: null },
        lastRunId: { type: String, default: null },
        lastStatus: {
            type: String,
            enum: ['ok', 'shadow_ok', 'error', 'never'],
            default: 'never',
        },
        lastError: { type: String, default: null },
        runCount: { type: Number, default: 0 },
        createdBy: { type: String, required: true },
    },
    { timestamps: true }
);

AgentTriggerSchema.index({ isActive: 1, triggerType: 1, nextRunAt: 1 });
AgentTriggerSchema.index({ organizationId: 1, isActive: 1, triggerType: 1 });

export default mongoose.model<IAgentTrigger>('AgentTrigger', AgentTriggerSchema);
