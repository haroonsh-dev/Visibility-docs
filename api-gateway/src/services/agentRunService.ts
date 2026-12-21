import { v4 as uuidv4 } from 'uuid';
import mongoose from 'mongoose';
import AgentRun, {
    type AgentPolicyDecision,
    type AgentRunStatus,
    type AgentRunStepKind,
    type AgentRunStepStatus,
    type AgentRunTriggerType,
    type AgentToolRiskTier,
    type IAgentRun,
    type IAgentRunStep,
} from '../models/AgentRun';
import PendingApproval, {
    type IPendingApproval,
    type PendingApprovalStatus,
} from '../models/PendingApproval';

export type CreateAgentRunInput = {
    organizationId: string;
    userId: string;
    userRole: string;
    agentId: string;
    goal: string;
    triggerType?: AgentRunTriggerType;
    sessionId?: string | null;
    maxSteps?: number;
    status?: AgentRunStatus;
    messages?: Array<Record<string, unknown>>;
    metadata?: Record<string, unknown>;
};

export type AppendStepInput = {
    kind: AgentRunStepKind;
    status: AgentRunStepStatus;
    toolName?: string | null;
    riskTier?: AgentToolRiskTier | null;
    policyDecision?: AgentPolicyDecision | null;
    input?: Record<string, unknown> | null;
    output?: Record<string, unknown> | null;
    error?: string | null;
    durationMs?: number | null;
    idempotencyKey?: string | null;
    startedAt?: Date;
    completedAt?: Date | null;
};

export type CreatePendingApprovalInput = {
    runId: string;
    organizationId: string;
    requestedByUserId: string;
    requestedByRole: string;
    sessionId?: string | null;
    agentId: string;
    toolName: string;
    riskTier?: AgentToolRiskTier;
    title: string;
    payloadPreview: Record<string, unknown>;
    rawArgs: Record<string, unknown>;
    requiredPermission?: string | null;
    idempotencyKey?: string | null;
    ttlMs?: number;
    metadata?: Record<string, unknown>;
};

const DEFAULT_APPROVAL_TTL_MS = 15 * 60 * 1000; // 15 minutes

function isDbConnected(): boolean {
    return mongoose.connection.readyState === 1;
}

export async function createAgentRun(input: CreateAgentRunInput): Promise<IAgentRun | null> {
    if (!isDbConnected()) return null;
    const runId = `run_${uuidv4()}`;
    return AgentRun.create({
        runId,
        organizationId: input.organizationId,
        userId: input.userId,
        userRole: input.userRole,
        agentId: input.agentId,
        sessionId: input.sessionId ?? null,
        triggerType: input.triggerType ?? 'chat',
        status: input.status ?? 'running',
        goal: input.goal,
        currentStep: 0,
        maxSteps: input.maxSteps ?? 8,
        steps: [],
        messages: input.messages ?? [],
        metadata: input.metadata ?? {},
        startedAt: new Date(),
    });
}

export async function appendAgentRunStep(
    runId: string,
    step: AppendStepInput
): Promise<IAgentRunStep | null> {
    if (!isDbConnected() || !runId) return null;
    const now = new Date();
    const run = await AgentRun.findOne({ runId });
    if (!run) return null;

    const entry: IAgentRunStep = {
        stepIndex: run.steps.length,
        kind: step.kind,
        toolName: step.toolName ?? null,
        riskTier: step.riskTier ?? null,
        policyDecision: step.policyDecision ?? null,
        input: step.input ?? null,
        output: step.output ?? null,
        status: step.status,
        error: step.error ?? null,
        durationMs: step.durationMs ?? null,
        idempotencyKey: step.idempotencyKey ?? null,
        startedAt: step.startedAt ?? now,
        completedAt: step.completedAt ?? (step.status === 'running' || step.status === 'awaiting_approval' ? null : now),
    };
    run.steps.push(entry);
    run.currentStep = run.steps.length;
    await run.save();
    return entry;
}

export async function updateAgentRunStatus(
    runId: string,
    status: AgentRunStatus,
    extra?: {
        error?: string | null;
        pendingApprovalId?: string | null;
        messages?: Array<Record<string, unknown>>;
        metadata?: Record<string, unknown>;
    }
): Promise<void> {
    if (!isDbConnected() || !runId) return;
    const set: Record<string, unknown> = { status };
    if (status === 'completed' || status === 'failed' || status === 'cancelled') {
        set.completedAt = new Date();
    }
    if (extra && 'error' in extra) set.error = extra.error ?? null;
    if (extra && 'pendingApprovalId' in extra) set.pendingApprovalId = extra.pendingApprovalId ?? null;
    if (extra?.messages) set.messages = extra.messages;
    if (extra?.metadata) set.metadata = extra.metadata;

    await AgentRun.updateOne({ runId }, { $set: set });
}

export async function createPendingApproval(
    input: CreatePendingApprovalInput
): Promise<IPendingApproval | null> {
    if (!isDbConnected()) return null;
    const approvalId = `apr_${uuidv4()}`;
    const expiresAt = new Date(Date.now() + (input.ttlMs ?? DEFAULT_APPROVAL_TTL_MS));

    const approval = await PendingApproval.create({
        approvalId,
        runId: input.runId,
        organizationId: input.organizationId,
        requestedByUserId: input.requestedByUserId,
        requestedByRole: input.requestedByRole,
        sessionId: input.sessionId ?? null,
        agentId: input.agentId,
        toolName: input.toolName,
        riskTier: input.riskTier ?? 'high_risk',
        title: input.title,
        payloadPreview: input.payloadPreview,
        rawArgs: input.rawArgs,
        requiredPermission: input.requiredPermission ?? null,
        idempotencyKey: input.idempotencyKey ?? null,
        status: 'pending',
        expiresAt,
        metadata: input.metadata ?? {},
    });

    await AgentRun.updateOne(
        { runId: input.runId },
        {
            $set: {
                status: 'awaiting_approval',
                pendingApprovalId: approvalId,
            },
        }
    );

    return approval;
}

/**
 * Atomically transitions a pending, unexpired approval to `executing` so
 * concurrent confirmations (e.g. double-clicks or duplicate "yes" messages)
 * cannot run the side effect twice.
 */
export async function claimPendingApproval(params: {
    approvalId: string;
    organizationId: string;
    decidedByUserId: string;
    notes?: string | null;
}): Promise<IPendingApproval | null> {
    if (!isDbConnected()) return null;
    const now = new Date();
    const claimed = await PendingApproval.findOneAndUpdate(
        {
            approvalId: params.approvalId,
            organizationId: params.organizationId,
            status: 'pending',
            expiresAt: { $gt: now },
        },
        {
            $set: {
                status: 'executing',
                decidedByUserId: params.decidedByUserId,
                decidedAt: now,
                decisionNotes: params.notes ?? null,
            },
        },
        { new: true }
    );

    if (claimed) {
        await AgentRun.updateOne(
            { runId: claimed.runId },
            { $set: { status: 'running' } }
        );
    }

    return claimed;
}

export async function finalizePendingApproval(params: {
    approvalId: string;
    runId: string;
    status: Extract<PendingApprovalStatus, 'executed' | 'failed'>;
    executionResult?: Record<string, unknown> | null;
    executionError?: string | null;
}): Promise<void> {
    if (!isDbConnected()) return;
    const now = new Date();
    await PendingApproval.updateOne(
        { approvalId: params.approvalId },
        {
            $set: {
                status: params.status,
                executedAt: now,
                executionResult: params.executionResult ?? null,
                executionError: params.executionError ?? null,
            },
        }
    );
    await AgentRun.updateOne(
        { runId: params.runId },
        {
            $set: {
                status: params.status === 'executed' ? 'completed' : 'failed',
                completedAt: now,
                pendingApprovalId: null,
                error: params.executionError ?? null,
            },
        }
    );
}

export async function cancelPendingApproval(params: {
    approvalId: string;
    organizationId: string;
    decidedByUserId: string;
    status?: 'cancelled' | 'rejected';
    notes?: string | null;
}): Promise<IPendingApproval | null> {
    if (!isDbConnected()) return null;
    const now = new Date();
    const targetStatus = params.status ?? 'cancelled';
    const doc = await PendingApproval.findOneAndUpdate(
        {
            approvalId: params.approvalId,
            organizationId: params.organizationId,
            status: 'pending',
        },
        {
            $set: {
                status: targetStatus,
                decidedByUserId: params.decidedByUserId,
                decidedAt: now,
                decisionNotes: params.notes ?? null,
            },
        },
        { new: true }
    );
    if (doc) {
        await AgentRun.updateOne(
            { runId: doc.runId },
            {
                $set: {
                    status: 'cancelled',
                    completedAt: now,
                    pendingApprovalId: null,
                    error: params.notes ?? `Approval ${targetStatus}`,
                },
            }
        );
    }
    return doc;
}

export async function findActivePendingPlaybookApproval(params: {
    playbookKey: string;
    organizationId: string;
}): Promise<IPendingApproval | null> {
    if (!isDbConnected()) return null;
    const now = new Date();
    // Mark any expired playbook approvals lazily so inbox stays clean.
    await PendingApproval.updateMany(
        {
            'metadata.playbookKey': params.playbookKey,
            organizationId: params.organizationId,
            status: 'pending',
            expiresAt: { $lte: now },
        },
        { $set: { status: 'expired' } }
    );
    return PendingApproval.findOne({
        'metadata.playbookKey': params.playbookKey,
        organizationId: params.organizationId,
        status: 'pending',
        expiresAt: { $gt: now },
    })
        .sort({ createdAt: -1 })
        .exec();
}
