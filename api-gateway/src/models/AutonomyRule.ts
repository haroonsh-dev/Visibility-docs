import mongoose, { Document, Schema } from 'mongoose';

export type AutonomyRuleAction = 'auto_execute' | 'auto_audit' | 'require_approval' | 'block';
export type AutonomyRequiredRole = 'any' | 'admin' | 'superAdmin';

export interface IAutonomyRuleConditions {
    minAmount?: number | null;
    maxAmount?: number | null;
    documentClassification?: string | null;
    requirePoMatch?: boolean;
    minConfidence?: number | null;
    allowedRecipientDomains?: string[];
}

export interface IAutonomyRule extends Document {
    ruleId: string;
    organizationId: string;
    name: string;
    description: string;
    /** '*' applies to all agents, or a specific agentId like 'finance_agent'. */
    agentId: string;
    /** Exact tool name, prefix wildcard (e.g. 'erp.*', 'mcp__*'), or '*'. */
    toolPattern: string;
    conditions: IAutonomyRuleConditions;
    action: AutonomyRuleAction;
    /** Enforced when action is 'require_approval'. */
    requiredRole: AutonomyRequiredRole;
    /** Lower priority evaluates first. */
    priority: number;
    isActive: boolean;
    hitCount: number;
    lastMatchedAt?: Date | null;
    createdBy: string;
    createdAt: Date;
    updatedAt: Date;
}

const AutonomyRuleConditionsSchema = new Schema<IAutonomyRuleConditions>(
    {
        minAmount: { type: Number, default: null },
        maxAmount: { type: Number, default: null },
        documentClassification: { type: String, default: null },
        requirePoMatch: { type: Boolean, default: false },
        minConfidence: { type: Number, min: 0, max: 1, default: null },
        allowedRecipientDomains: { type: [String], default: [] },
    },
    { _id: false }
);

const AutonomyRuleSchema = new Schema<IAutonomyRule>(
    {
        ruleId: { type: String, required: true, unique: true, index: true },
        organizationId: { type: String, required: true, index: true },
        name: { type: String, required: true, trim: true },
        description: { type: String, default: '' },
        agentId: { type: String, required: true, default: '*', trim: true },
        toolPattern: { type: String, required: true, default: '*', trim: true },
        conditions: { type: AutonomyRuleConditionsSchema, default: () => ({}) },
        action: {
            type: String,
            enum: ['auto_execute', 'auto_audit', 'require_approval', 'block'],
            required: true,
            default: 'require_approval',
        },
        requiredRole: {
            type: String,
            enum: ['any', 'admin', 'superAdmin'],
            default: 'admin',
        },
        priority: { type: Number, default: 100 },
        isActive: { type: Boolean, default: true },
        hitCount: { type: Number, default: 0 },
        lastMatchedAt: { type: Date, default: null },
        createdBy: { type: String, required: true },
    },
    { timestamps: true }
);

AutonomyRuleSchema.index({ organizationId: 1, isActive: 1, priority: 1 });

export default mongoose.model<IAutonomyRule>('AutonomyRule', AutonomyRuleSchema);
