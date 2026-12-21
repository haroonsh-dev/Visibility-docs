/**
 * Step 7 — Interactive Two-Way Slack Block Kit & Signed Email Approvals.
 *
 * Sends actionable approval cards to Slack & Email when a Tier-3 tool pauses
 * an AgentRun, and resolves REAL active org users (no hardcoded admin stubs)
 * when Slack/Email callbacks resume the run.
 */
import axios from 'axios';
import User from '../models/User';
import IntegrationConnection from '../models/IntegrationConnection';
import type { IPendingApproval } from '../models/PendingApproval';
import { permissionsToPlain, normalizeTeamPermissions } from '../utils/permissionsUtil';
import type { AuthUser } from './accessScope';
import { getOrgWorkflowSettings } from './orgWorkflowSettingsService';
import { isEmailConfigured, sendHtmlEmail } from './emailService';
import { signApprovalActionToken } from './approvalTokenService';
import logger from '../utils/logger';

const SECRET_KEY_PATTERN = /(token|secret|password|apikey|api_key|authorization|bearer|credential)/i;

function escapeHtml(text: string): string {
    return String(text || '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

export function redactSensitiveFields(obj: unknown, depth = 0): unknown {
    if (depth > 4) return '[depth limit]';
    if (Array.isArray(obj)) return obj.slice(0, 20).map((x) => redactSensitiveFields(x, depth + 1));
    if (obj && typeof obj === 'object') {
        const out: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
            out[k] = SECRET_KEY_PATTERN.test(k) ? '[REDACTED]' : redactSensitiveFields(v, depth + 1);
        }
        return out;
    }
    return obj;
}

function getFrontendBaseUrl(): string {
    const raw =
        process.env.FRONTEND_PUBLIC_URL ||
        (process.env.FRONTEND_URL || '').split(',')[0] ||
        'http://localhost:3124';
    return String(raw).trim().replace(/\/+$/, '');
}

function toAuthUser(doc: any): AuthUser {
    const plainPerms = permissionsToPlain(doc.permissions);
    const permissions =
        doc.role === 'team' ? normalizeTeamPermissions(plainPerms) : plainPerms;
    return {
        userId: doc.userId,
        username: doc.username,
        email: doc.email,
        role: doc.role,
        organizationId: doc.organizationId || null,
        permissions,
        primaryDepartmentId: doc.primaryDepartmentId || null,
        orgRoleId: doc.orgRoleId || null,
    } as AuthUser;
}

export function buildSlackApprovalBlocks(
    approval: Pick<
        IPendingApproval,
        'approvalId' | 'organizationId' | 'agentId' | 'toolName' | 'title' | 'payloadPreview' | 'expiresAt'
    >,
    frontendBaseUrl = getFrontendBaseUrl()
) {
    const previewJson = JSON.stringify(redactSensitiveFields(approval.payloadPreview || {}), null, 2);
    const truncated =
        previewJson.length > 1800 ? `${previewJson.slice(0, 1800)}\n... [truncated]` : previewJson;
    const actionValue = JSON.stringify({
        approvalId: approval.approvalId,
        organizationId: approval.organizationId,
    });
    const expiresLabel =
        approval.expiresAt instanceof Date
            ? approval.expiresAt.toISOString()
            : String(approval.expiresAt || '');

    return {
        text: `Approval required: ${approval.title} (${approval.toolName})`,
        blocks: [
            {
                type: 'header',
                text: {
                    type: 'plain_text',
                    text: `⏳ Approval Required: ${approval.title}`.slice(0, 150),
                    emoji: true,
                },
            },
            {
                type: 'section',
                fields: [
                    { type: 'mrkdwn', text: `*Agent:*\n\`${approval.agentId}\`` },
                    { type: 'mrkdwn', text: `*Tool:*\n\`${approval.toolName}\`` },
                    { type: 'mrkdwn', text: `*Approval ID:*\n\`${approval.approvalId}\`` },
                    { type: 'mrkdwn', text: `*Expires:*\n${expiresLabel}` },
                ],
            },
            {
                type: 'section',
                text: {
                    type: 'mrkdwn',
                    text: `*Payload Preview:*\n\`\`\`${truncated}\`\`\``,
                },
            },
            {
                type: 'actions',
                block_id: `vd_approval_${approval.approvalId}`,
                elements: [
                    {
                        type: 'button',
                        action_id: 'approval_approve',
                        style: 'primary',
                        text: { type: 'plain_text', text: 'Approve & Execute', emoji: true },
                        value: actionValue,
                    },
                    {
                        type: 'button',
                        action_id: 'approval_reject',
                        style: 'danger',
                        text: { type: 'plain_text', text: 'Reject', emoji: true },
                        value: actionValue,
                    },
                    {
                        type: 'button',
                        action_id: 'approval_open_inbox',
                        text: { type: 'plain_text', text: 'Review in Inbox', emoji: true },
                        url: `${frontendBaseUrl}/approvals`,
                    },
                ],
            },
        ],
    };
}

export function buildApprovalEmailHtml(params: {
    approval: Pick<
        IPendingApproval,
        'approvalId' | 'agentId' | 'toolName' | 'title' | 'payloadPreview' | 'expiresAt'
    >;
    approveUrl: string;
    rejectUrl: string;
    inboxUrl: string;
}): string {
    const { approval, approveUrl, rejectUrl, inboxUrl } = params;
    const previewJson = JSON.stringify(redactSensitiveFields(approval.payloadPreview || {}), null, 2);
    const truncated = previewJson.length > 2000 ? `${previewJson.slice(0, 2000)}\n... [truncated]` : previewJson;
    const expiresLabel =
        approval.expiresAt instanceof Date
            ? approval.expiresAt.toUTCString()
            : String(approval.expiresAt || '');

    return `
<div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; max-width: 620px; margin: 0 auto; padding: 20px; border: 1px solid #e2e8f0; border-radius: 12px; color: #0f172a;">
  <div style="background: #0f172a; padding: 16px 20px; border-radius: 8px; margin-bottom: 18px;">
    <p style="margin: 0; font-size: 11px; letter-spacing: 0.08em; text-transform: uppercase; color: #94a3b8;">Visibility Docs AI · High-Risk Action Gate</p>
    <h2 style="margin: 4px 0 0; font-size: 18px; color: #ffffff;">${escapeHtml(approval.title)}</h2>
  </div>
  <p style="font-size: 14px; color: #334155; margin: 0 0 14px;">
    Agent <strong>${escapeHtml(approval.agentId)}</strong> paused before running <code>${escapeHtml(approval.toolName)}</code>. Review the payload below and confirm your decision.
  </p>
  <pre style="background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 8px; padding: 12px; font-size: 12px; overflow-x: auto; color: #1e293b;">${escapeHtml(truncated)}</pre>
  <p style="font-size: 12px; color: #64748b; margin: 10px 0 18px;">
    Approval ID: <code>${escapeHtml(approval.approvalId)}</code> · Expires: ${escapeHtml(expiresLabel)}
  </p>
  <div style="margin: 20px 0;">
    <a href="${escapeHtml(approveUrl)}" style="display: inline-block; background: #047857; color: #ffffff; text-decoration: none; font-weight: 600; font-size: 13px; padding: 10px 18px; border-radius: 8px; margin-right: 10px;">Approve &amp; Execute</a>
    <a href="${escapeHtml(rejectUrl)}" style="display: inline-block; background: #b91c1c; color: #ffffff; text-decoration: none; font-weight: 600; font-size: 13px; padding: 10px 18px; border-radius: 8px; margin-right: 10px;">Reject</a>
    <a href="${escapeHtml(inboxUrl)}" style="display: inline-block; border: 1px solid #cbd5e1; color: #0f172a; text-decoration: none; font-weight: 600; font-size: 13px; padding: 9px 16px; border-radius: 8px;">Open Inbox</a>
  </div>
  <p style="font-size: 11px; color: #94a3b8; border-top: 1px solid #e2e8f0; padding-top: 12px; margin: 16px 0 0;">
    For security, clicking Approve or Reject opens a signed confirmation screen before executing the action (email link scanners cannot trigger execution).
  </p>
</div>`;
}

export async function dispatchApprovalRequestNotifications(
    approval: IPendingApproval
): Promise<{ slackSent: boolean; emailSent: boolean }> {
    const out = { slackSent: false, emailSent: false };
    try {
        const settings = await getOrgWorkflowSettings(approval.organizationId);
        const frontendBase = getFrontendBaseUrl();

        if (settings.slackWebhookUrl) {
            try {
                const payload = buildSlackApprovalBlocks(approval, frontendBase);
                await axios.post(settings.slackWebhookUrl, payload, { timeout: 10_000 });
                out.slackSent = true;
            } catch (err: any) {
                logger.warn(`[InteractiveApproval] Slack dispatch failed for ${approval.approvalId}: ${err?.message || err}`);
            }
        }

        if (settings.alertEmail && isEmailConfigured()) {
            try {
                const ttlSeconds = Math.max(
                    300,
                    Math.floor((new Date(approval.expiresAt).getTime() - Date.now()) / 1000)
                );
                const approveToken = signApprovalActionToken({
                    approvalId: approval.approvalId,
                    organizationId: approval.organizationId,
                    action: 'approve',
                    ttlSeconds,
                });
                const rejectToken = signApprovalActionToken({
                    approvalId: approval.approvalId,
                    organizationId: approval.organizationId,
                    action: 'reject',
                    ttlSeconds,
                });
                const approveUrl = `${frontendBase}/approvals/respond?token=${encodeURIComponent(approveToken)}`;
                const rejectUrl = `${frontendBase}/approvals/respond?token=${encodeURIComponent(rejectToken)}`;
                const inboxUrl = `${frontendBase}/approvals`;

                await sendHtmlEmail({
                    to: settings.alertEmail,
                    subject: `[Approval Required] ${approval.title}`,
                    html: buildApprovalEmailHtml({ approval, approveUrl, rejectUrl, inboxUrl }),
                });
                out.emailSent = true;
            } catch (err: any) {
                logger.warn(`[InteractiveApproval] Email dispatch failed for ${approval.approvalId}: ${err?.message || err}`);
            }
        }
    } catch (err: any) {
        logger.warn(`[InteractiveApproval] Dispatch error for ${approval.approvalId}: ${err?.message || err}`);
    }
    return out;
}

/**
 * Resolves a real active org User for an authenticated HMAC-signed email link.
 * Prefers the user matching `org.workflowSettings.alertEmail`, else an active
 * admin/superAdmin in that organization. Never invents a fake admin stub.
 */
export async function resolveEmailApproverUser(organizationId: string): Promise<AuthUser | null> {
    const settings = await getOrgWorkflowSettings(organizationId);
    if (settings.alertEmail) {
        const byEmail = await User.findOne({
            organizationId,
            status: 'active',
            email: new RegExp(`^${settings.alertEmail.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i'),
        }).lean();
        if (byEmail) return toAuthUser(byEmail);
    }
    const orgAdmin = await User.findOne({
        organizationId,
        status: 'active',
        role: { $in: ['admin', 'superAdmin'] },
    }).lean();
    return orgAdmin ? toAuthUser(orgAdmin) : null;
}

/**
 * Resolves a real active org User from a verified Slack interactivity payload.
 * Uses the org's Slack bot token to fetch the clicking Slack user's email when available.
 */
export async function resolveSlackApproverUser(params: {
    organizationId: string;
    slackUserId?: string;
    slackUserEmail?: string;
}): Promise<AuthUser | null> {
    let email = String(params.slackUserEmail || '').trim();
    if (!email && params.slackUserId) {
        const slackConn = await IntegrationConnection.findOne({
            organizationId: params.organizationId,
            providerId: 'slack',
            isActive: true,
        })
            .sort({ updatedAt: -1 })
            .lean();
        const botToken = String(slackConn?.secrets?.botToken || '').trim();
        if (botToken) {
            try {
                const res = await axios.get('https://slack.com/api/users.info', {
                    params: { user: params.slackUserId },
                    headers: { Authorization: `Bearer ${botToken}` },
                    timeout: 8000,
                });
                email = String(res.data?.user?.profile?.email || '').trim();
            } catch {
                /* fall through to null */
            }
        }
    }
    if (!email) return null;
    const escaped = email.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const userDoc = await User.findOne({
        organizationId: params.organizationId,
        status: 'active',
        email: new RegExp(`^${escaped}$`, 'i'),
    }).lean();
    return userDoc ? toAuthUser(userDoc) : null;
}

export async function getSlackSigningSecretsForOrg(organizationId?: string): Promise<string[]> {
    const secrets: string[] = [];
    const envSecret = String(process.env.SLACK_SIGNING_SECRET || '').trim();
    if (envSecret) secrets.push(envSecret);

    const filter: Record<string, unknown> = { providerId: 'slack', isActive: true };
    if (organizationId) filter.organizationId = organizationId;
    const conns = await IntegrationConnection.find(filter).select('secrets').lean();
    for (const c of conns) {
        const s = String(c?.secrets?.signingSecret || '').trim();
        if (s && !secrets.includes(s)) secrets.push(s);
    }
    return secrets;
}
