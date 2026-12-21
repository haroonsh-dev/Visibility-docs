import { Request, Response, NextFunction } from 'express';
import PendingApproval from '../models/PendingApproval';
import {
    approveAndResumeRun,
    rejectApprovalAndUpdateRun,
} from '../agentRuntime/runtime';
import {
    verifyApprovalActionToken,
    verifySlackSignature,
} from '../services/approvalTokenService';
import {
    getSlackSigningSecretsForOrg,
    redactSensitiveFields,
    resolveEmailApproverUser,
    resolveSlackApproverUser,
} from '../services/interactiveApprovalService';

function formatActorLabel(approver: { userId: string; username?: string; email?: string }): string {
    return String(approver.username || approver.email || approver.userId);
}

function getRawBody(req: Request): string | undefined {
    const maybe = (req as Request & { rawBody?: string }).rawBody;
    return typeof maybe === 'string' ? maybe : undefined;
}

function parseSlackPayload(req: Request): any {
    const raw = req.body?.payload;
    if (typeof raw === 'string') return JSON.parse(raw);
    if (raw && typeof raw === 'object') return raw;
    if (req.body?.type === 'block_actions') return req.body;
    return null;
}

export const handleSlackApprovalCallback = async (req: Request, res: Response) => {
    try {
        let payload: any;
        try {
            payload = parseSlackPayload(req);
        } catch {
            return res.status(400).json({ ok: false, error: 'Invalid Slack payload JSON.' });
        }

        const action = Array.isArray(payload?.actions) ? payload.actions[0] : null;
        if (!action || (action.action_id !== 'approval_approve' && action.action_id !== 'approval_reject')) {
            return res.status(200).json({ ok: true });
        }

        let meta: { approvalId?: string; organizationId?: string } = {};
        try {
            meta = JSON.parse(String(action.value || '{}'));
        } catch {
            return res.status(400).json({ ok: false, error: 'Invalid button value.' });
        }
        const approvalId = String(meta.approvalId || '').trim();
        const organizationId = String(meta.organizationId || '').trim();
        if (!approvalId || !organizationId) {
            return res.status(400).json({ ok: false, error: 'Missing approvalId or organizationId.' });
        }

        // Verify Slack HMAC-SHA256 signature (fail closed!)
        const secrets = await getSlackSigningSecretsForOrg(organizationId);
        const timestamp = req.header('x-slack-request-timestamp');
        const signature = req.header('x-slack-signature');
        const rawBody = getRawBody(req);
        const valid = secrets.some((signingSecret) =>
            verifySlackSignature({ signingSecret, timestamp, rawBody, signature })
        );
        if (!valid) {
            return res.status(401).json({ ok: false, error: 'Invalid or missing Slack signature.' });
        }

        // Resolve a REAL active Visibility Docs user matching this Slack actor
        const approver = await resolveSlackApproverUser({
            organizationId,
            slackUserId: payload?.user?.id,
            slackUserEmail: payload?.user?.email,
        });
        if (!approver) {
            return res.status(200).json({
                response_type: 'ephemeral',
                replace_original: false,
                text: 'Could not map your Slack account to an active Visibility Docs user in this organization. Please sign in and approve in the Approvals inbox.',
            });
        }

        const actorLabel = formatActorLabel(approver);
        if (action.action_id === 'approval_reject') {
            const rejected = await rejectApprovalAndUpdateRun({
                user: approver,
                approvalId,
                notes: `Rejected via Slack by ${actorLabel}`,
            });
            return res.status(200).json({
                replace_original: true,
                text: `Rejected by ${actorLabel}`,
                blocks: [
                    {
                        type: 'section',
                        text: {
                            type: 'mrkdwn',
                            text: `❌ *Rejected* — ${rejected.title}\nAction \`${rejected.toolName}\` was rejected via Slack by *${actorLabel}*.`,
                        },
                    },
                ],
            });
        }

        const result = await approveAndResumeRun({
            user: approver,
            approvalId,
            notes: `Approved via Slack by ${actorLabel}`,
        });
        return res.status(200).json({
            replace_original: true,
            text: `Approved & executed by ${actorLabel}`,
            blocks: [
                {
                    type: 'section',
                    text: {
                        type: 'mrkdwn',
                        text: `✅ *Approved & Executed* — ${result.approval.title}\nTool \`${result.approval.toolName}\` ran successfully (approved via Slack by *${actorLabel}*).`,
                    },
                },
            ],
        });
    } catch (err: any) {
        const msg = err?.message || 'Approval callback failed.';
        return res.status(err?.statusCode || 500).json({
            replace_original: false,
            response_type: 'ephemeral',
            text: `⚠️ Action failed: ${msg}`,
        });
    }
};

export const previewEmailApproval = async (req: Request, res: Response, next: NextFunction) => {
    try {
        const token = String(req.query.token || '').trim();
        const claims = verifyApprovalActionToken(token);
        const approval = await PendingApproval.findOne({
            approvalId: claims.approvalId,
            organizationId: claims.organizationId,
        }).lean();
        if (!approval) {
            return res.status(404).json({ success: false, message: 'Approval request not found.' });
        }

        const expired =
            approval.status === 'expired' ||
            (approval.status === 'pending' && new Date(approval.expiresAt).getTime() <= Date.now());
        res.json({
            success: true,
            data: {
                action: claims.action,
                approval: {
                    approvalId: approval.approvalId,
                    runId: approval.runId,
                    agentId: approval.agentId,
                    toolName: approval.toolName,
                    riskTier: approval.riskTier,
                    title: approval.title,
                    payloadPreview: redactSensitiveFields(approval.payloadPreview || {}),
                    status: expired ? 'expired' : approval.status,
                    expiresAt: approval.expiresAt,
                    decisionNotes: approval.decisionNotes || null,
                    decidedAt: approval.decidedAt || null,
                },
            },
        });
    } catch (err: any) {
        if (err?.statusCode) {
            return res.status(err.statusCode).json({ success: false, message: err.message });
        }
        next(err);
    }
};

export const respondEmailApproval = async (req: Request, res: Response, next: NextFunction) => {
    try {
        const token = String(req.body?.token || '').trim();
        const notes = req.body?.notes ? String(req.body.notes).trim().slice(0, 500) : null;
        const claims = verifyApprovalActionToken(token);

        const approver = await resolveEmailApproverUser(claims.organizationId);
        if (!approver) {
            return res.status(403).json({
                success: false,
                message: 'No active admin approver user found for this organization. Please sign in to the Approvals inbox.',
            });
        }

        const actorLabel = formatActorLabel(approver);
        if (claims.action === 'reject') {
            const approval = await rejectApprovalAndUpdateRun({
                user: approver,
                approvalId: claims.approvalId,
                notes: notes || `Rejected via signed email link (${actorLabel})`,
            });
            return res.json({ success: true, data: { action: 'reject', approval } });
        }

        const result = await approveAndResumeRun({
            user: approver,
            approvalId: claims.approvalId,
            notes: notes || `Approved via signed email link (${actorLabel})`,
        });
        return res.json({
            success: true,
            data: {
                action: 'approve',
                approval: result.approval,
                executionSummary: result.executionResult?.summary || null,
                runStatus: result.run?.status || null,
            },
        });
    } catch (err: any) {
        if (err?.statusCode) {
            return res.status(err.statusCode).json({
                success: false,
                code: err.code,
                message: err.message,
            });
        }
        next(err);
    }
};
