import mongoose, { Document, Schema } from 'mongoose';

export type PromptInjectionMode = 'escalate' | 'block' | 'monitor';

export interface IAgentGuardrailPolicy extends Document {
    organizationId: string;
    promptInjectionMode: PromptInjectionMode;
    redactOutputs: boolean;
    /** Max mutating tool executions (T2/T3) per UTC day. 0 = unlimited. */
    dailyActionLimit: number;
    /** Max estimated LLM spend per UTC day in USD. 0 = unlimited. */
    dailySpendCapUsd: number;
    /** Max mutating agent action credits (T2/T3) per UTC month. 0 = unlimited. */
    monthlyActionCredits: number;
    updatedBy?: string | null;
    createdAt: Date;
    updatedAt: Date;
}

const AgentGuardrailPolicySchema = new Schema<IAgentGuardrailPolicy>(
    {
        organizationId: { type: String, required: true, unique: true, index: true },
        promptInjectionMode: {
            type: String,
            enum: ['escalate', 'block', 'monitor'],
            default: 'escalate',
        },
        redactOutputs: { type: Boolean, default: true },
        dailyActionLimit: { type: Number, min: 0, max: 100000, default: 100 },
        dailySpendCapUsd: { type: Number, min: 0, max: 100000, default: 25 },
        monthlyActionCredits: { type: Number, min: 0, max: 1000000, default: 0 },
        updatedBy: { type: String, default: null },
    },
    { timestamps: true }
);

export default mongoose.model<IAgentGuardrailPolicy>('AgentGuardrailPolicy', AgentGuardrailPolicySchema);
