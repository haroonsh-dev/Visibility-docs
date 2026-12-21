/**
 * Step 8 — AgentTrigger Cron & Event Engine (with Shadow / Dry-Run Mode).
 *
 * Schedules recurring autonomous agent runs (`hourly` / `daily` / `weekly`) and
 * fires event-driven runs when documents finish processing. All executions run
 * under a real active organization User (no hardcoded admin stubs), and new
 * triggers default to `shadowMode: true` so teams can verify accuracy before
 * enabling live mutating actions.
 */
import mongoose from 'mongoose';
import AgentTrigger, {
    type AgentTriggerSchedule,
    type IAgentTrigger,
} from '../models/AgentTrigger';
import User from '../models/User';
import { permissionsToPlain, normalizeTeamPermissions } from '../utils/permissionsUtil';
import type { AuthUser } from './accessScope';
import { runAgentLoop } from '../agentRuntime/runtime';
import logger from '../utils/logger';

export const STARTER_TRIGGER_TEMPLATES = [
    {
        id: 'cert_expiry_daily',
        name: 'Daily Certificate Expiry Watcher',
        description: 'Checks certificates expiring within 30/90 days and drafts chase actions.',
        agentId: 'compliance_agent',
        triggerType: 'schedule' as const,
        schedule: 'daily' as const,
        runAtUtc: '08:00',
        dayOfWeek: 1,
        documentClassifications: [],
        goalPrompt:
            'Audit all certificates expiring in the next 30 and 90 days. Summarize urgent renewals and propose follow-up tasks or vendor notices for owners.',
        shadowMode: true,
    },
    {
        id: 'overdue_ap_weekly',
        name: 'Weekly Overdue AP Chaser',
        description: 'Reviews overdue invoices and proposes payment/discrepancy follow-ups.',
        agentId: 'finance_agent',
        triggerType: 'schedule' as const,
        schedule: 'weekly' as const,
        runAtUtc: '09:00',
        dayOfWeek: 1,
        documentClassifications: [],
        goalPrompt:
            'Fetch Finance analytics and list all overdue or unmatched invoices. Flag high-risk discrepancies and propose follow-up tasks.',
        shadowMode: true,
    },
    {
        id: 'invoice_arrival_erp',
        name: 'On Invoice Processed → ERP Draft Check',
        description: 'Runs automatically whenever a new invoice finishes OCR extraction.',
        agentId: 'finance_agent',
        triggerType: 'on_document_processed' as const,
        schedule: 'daily' as const,
        runAtUtc: '08:00',
        dayOfWeek: 1,
        documentClassifications: ['invoice'],
        goalPrompt:
            'Inspect document {{documentId}} ({{filename}}). Look up the vendor and matching PO in Odoo ERP if configured, check for duplicates/variances, and propose a draft vendor bill.',
        shadowMode: true,
    },
    {
        id: 'compliance_pack_monthly',
        name: 'Weekly Compliance Readiness Summary',
        description: 'Summarizes open audit findings and readiness gaps every Friday.',
        agentId: 'compliance_agent',
        triggerType: 'schedule' as const,
        schedule: 'weekly' as const,
        runAtUtc: '14:00',
        dayOfWeek: 5,
        documentClassifications: [],
        goalPrompt:
            'Run Compliance analytics, summarize critical/high findings and expiring certificates, and recommend prioritized remediation tasks.',
        shadowMode: true,
    },
    {
        id: 'inbound_email_invoice_watcher',
        name: 'Inbound Email Invoice Watcher (IMAP / Gmail / Graph)',
        description: 'Polls a connected mailbox for PDF/DOCX invoice attachments and runs AP review in Shadow Mode.',
        agentId: 'finance_agent',
        triggerType: 'on_email_attachment_received' as const,
        schedule: 'hourly' as const,
        runAtUtc: '08:00',
        dayOfWeek: 1,
        documentClassifications: [],
        emailProvider: 'imap' as const,
        emailSubjectFilter: 'invoice',
        emailSenderFilter: '',
        goalPrompt:
            'Inspect ingested email attachment {{documentId}} ({{filename}}). Look up the vendor and matching PO in the connected ERP, flag duplicates or variances, and propose a draft vendor bill.',
        shadowMode: true,
    },
    {
        id: 'marketing_brief_hubspot_weekly',
        name: 'Weekly Campaign Brief → Notion & HubSpot Check',
        description: 'Reviews recent marketing docs, drafts a weekly summary page in Notion, and checks HubSpot deals.',
        agentId: 'marketing_agent',
        triggerType: 'schedule' as const,
        schedule: 'weekly' as const,
        runAtUtc: '10:00',
        dayOfWeek: 1,
        documentClassifications: [],
        goalPrompt:
            'Search recent campaign briefs and ad reports, review open HubSpot deals, and draft a concise weekly marketing status page in Notion.',
        shadowMode: true,
    },
    {
        id: 'stripe_overdue_invoices_daily',
        name: 'Daily Stripe Unpaid Invoice Check',
        description: 'Lists open/overdue Stripe invoices and flags follow-up actions in HubSpot notes.',
        agentId: 'finance_agent',
        triggerType: 'schedule' as const,
        schedule: 'daily' as const,
        runAtUtc: '09:30',
        dayOfWeek: 1,
        documentClassifications: [],
        goalPrompt:
            'List open Stripe invoices, look up matching HubSpot contacts, and summarize accounts that need payment follow-up.',
        shadowMode: true,
    },
    {
        id: 'google_ads_wasted_spend_weekly',
        name: 'Weekly Google Ads Performance & Wasted-Spend Audit',
        description: 'Analyzes spend, conversions, CPA, ROAS, and zero-conversion search terms across Google Ads (read-only).',
        agentId: 'marketing_agent',
        triggerType: 'schedule' as const,
        schedule: 'weekly' as const,
        runAtUtc: '08:30',
        dayOfWeek: 1,
        documentClassifications: [],
        goalPrompt:
            'List accessible Google Ads accounts, fetch the LAST_7_DAYS account summary, campaign performance, and wasted-spend search terms with 0 conversions. Produce a crisp executive audit with recommended negative keywords and budget shifts.',
        shadowMode: true,
    },
];

function parseHourMinute(runAtUtc?: string): { hour: number; minute: number } {
    const m = /^(\d{1,2}):(\d{2})$/.exec(String(runAtUtc || '08:00').trim());
    if (!m) return { hour: 8, minute: 0 };
    const hour = Math.max(0, Math.min(23, Number(m[1])));
    const minute = Math.max(0, Math.min(59, Number(m[2])));
    return { hour, minute };
}

export function computeNextTriggerRunAt(
    params: { schedule: AgentTriggerSchedule; runAtUtc?: string; dayOfWeek?: number },
    from = new Date()
): Date {
    const base = new Date(from.getTime());
    if (params.schedule === 'hourly') {
        base.setUTCMinutes(0, 0, 0);
        base.setUTCHours(base.getUTCHours() + 1);
        return base;
    }

    const { hour, minute } = parseHourMinute(params.runAtUtc);
    const next = new Date(
        Date.UTC(base.getUTCFullYear(), base.getUTCMonth(), base.getUTCDate(), hour, minute, 0, 0)
    );

    if (params.schedule === 'daily') {
        if (next.getTime() <= base.getTime()) {
            next.setUTCDate(next.getUTCDate() + 1);
        }
        return next;
    }

    // weekly
    const targetDay =
        typeof params.dayOfWeek === 'number' && params.dayOfWeek >= 0 && params.dayOfWeek <= 6
            ? params.dayOfWeek
            : 1;
    let deltaDays = (targetDay - next.getUTCDay() + 7) % 7;
    if (deltaDays === 0 && next.getTime() <= base.getTime()) {
        deltaDays = 7;
    }
    next.setUTCDate(next.getUTCDate() + deltaDays);
    return next;
}

export function buildTriggerGoal(
    goalPrompt: string,
    eventCtx?: { documentId?: string; filename?: string; classification?: string }
): string {
    if (!eventCtx) return goalPrompt;
    return String(goalPrompt || '')
        .replace(/\{\{\s*documentId\s*\}\}/g, eventCtx.documentId || '')
        .replace(/\{\{\s*filename\s*\}\}/g, eventCtx.filename || '')
        .replace(/\{\{\s*classification\s*\}\}/g, eventCtx.classification || '');
}

function toAuthUser(doc: any): AuthUser {
    const plainPerms = permissionsToPlain(doc.permissions);
    const permissions =
        doc.role === 'team' ? normalizeTeamPermissions(plainPerms) : plainPerms;
    return {
        userId: doc.userId,
        role: doc.role,
        organizationId: doc.organizationId || null,
        permissions,
        primaryDepartmentId: doc.primaryDepartmentId || null,
        orgRoleId: doc.orgRoleId || null,
    } as AuthUser;
}

async function resolveTriggerActor(trigger: Pick<IAgentTrigger, 'organizationId' | 'createdBy'>): Promise<AuthUser> {
    if (trigger.createdBy) {
        const creator = await User.findOne({
            userId: trigger.createdBy,
            organizationId: trigger.organizationId,
            status: 'active',
        }).lean();
        if (creator) return toAuthUser(creator);
    }
    const admin = await User.findOne({
        organizationId: trigger.organizationId,
        status: 'active',
        role: { $in: ['admin', 'superAdmin'] },
    }).lean();
    if (admin) return toAuthUser(admin);
    throw Object.assign(
        new Error('No active user found in organization to execute trigger.'),
        { statusCode: 403 }
    );
}

export async function executeAgentTrigger(
    trigger: IAgentTrigger,
    opts?: {
        actorOverride?: AuthUser;
        shadowModeOverride?: boolean;
        eventCtx?: { documentId?: string; filename?: string; classification?: string };
    }
) {
    const shadowMode =
        opts?.shadowModeOverride !== undefined ? opts.shadowModeOverride : trigger.shadowMode !== false;
    const message = buildTriggerGoal(trigger.goalPrompt, opts?.eventCtx);
    const documentIds = opts?.eventCtx?.documentId ? [opts.eventCtx.documentId] : undefined;

    try {
        const actor = opts?.actorOverride || (await resolveTriggerActor(trigger));
        const result = await runAgentLoop({
            user: actor,
            agentId: trigger.agentId,
            message,
            documentIds,
            triggerType:
                trigger.triggerType === 'on_document_processed' ||
                trigger.triggerType === 'on_email_attachment_received'
                    ? 'document_event'
                    : 'schedule',
            shadowMode,
        });
        await AgentTrigger.updateOne(
            { triggerId: trigger.triggerId },
            {
                $set: {
                    lastRunAt: new Date(),
                    lastRunId: result.runId,
                    lastStatus: shadowMode ? 'shadow_ok' : 'ok',
                    lastError: null,
                },
                $inc: { runCount: 1 },
            }
        );
        return result;
    } catch (err: any) {
        const msg = String(err?.message || err || 'Trigger run failed').slice(0, 500);
        await AgentTrigger.updateOne(
            { triggerId: trigger.triggerId },
            {
                $set: {
                    lastRunAt: new Date(),
                    lastStatus: 'error',
                    lastError: msg,
                },
                $inc: { runCount: 1 },
            }
        );
        throw err;
    }
}

export async function runDueAgentTriggers(now = new Date()): Promise<{ claimed: number; succeeded: number; failed: number }> {
    const stats = { claimed: 0, succeeded: 0, failed: 0 };
    if (mongoose.connection.readyState !== 1) return stats;

    for (let i = 0; i < 20; i++) {
        // Atomically claim one due trigger and advance nextRunAt so concurrent instances never double-fire
        const candidate = await AgentTrigger.findOne({
            isActive: true,
            triggerType: 'schedule',
            nextRunAt: { $lte: now },
        })
            .sort({ nextRunAt: 1 })
            .lean();
        if (!candidate) break;

        const nextRunAt = computeNextTriggerRunAt(
            {
                schedule: candidate.schedule,
                runAtUtc: candidate.runAtUtc,
                dayOfWeek: candidate.dayOfWeek,
            },
            now
        );
        const claimed = await AgentTrigger.findOneAndUpdate(
            {
                triggerId: candidate.triggerId,
                isActive: true,
                nextRunAt: candidate.nextRunAt,
            },
            { $set: { nextRunAt } },
            { returnDocument: 'after' }
        );
        if (!claimed) continue;

        stats.claimed += 1;
        try {
            await executeAgentTrigger(claimed);
            stats.succeeded += 1;
        } catch (err: any) {
            stats.failed += 1;
            logger.warn(`[agentTriggers] Scheduled trigger ${claimed.triggerId} failed: ${err?.message || err}`);
        }
    }
    return stats;
}

export async function dispatchDocumentProcessedTriggers(
    doc: { documentId: string; originalFilename?: string; classification?: string | null },
    organizationId: string
): Promise<number> {
    if (!organizationId || mongoose.connection.readyState !== 1) return 0;
    const triggers = await AgentTrigger.find({
        organizationId,
        isActive: true,
        triggerType: 'on_document_processed',
    });
    const cls = String(doc.classification || '').trim().toLowerCase();
    let fired = 0;
    for (const trig of triggers) {
        const filters = (trig.documentClassifications || [])
            .map((c) => String(c || '').trim().toLowerCase())
            .filter(Boolean);
        if (filters.length > 0 && (!cls || !filters.includes(cls))) continue;
        fired += 1;
        try {
            await executeAgentTrigger(trig, {
                eventCtx: {
                    documentId: doc.documentId,
                    filename: doc.originalFilename || doc.documentId,
                    classification: cls || undefined,
                },
            });
        } catch (err: any) {
            logger.warn(`[agentTriggers] Doc event trigger ${trig.triggerId} failed: ${err?.message || err}`);
        }
    }
    return fired;
}
