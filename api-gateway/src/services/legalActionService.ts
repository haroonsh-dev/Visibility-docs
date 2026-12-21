/**
 * Step 9 — Deterministic Legal Playbook Clause Audit & Renewal Reminders.
 */
import { v4 as uuidv4 } from 'uuid';
import Document from '../models/Document';
import AgentTrigger from '../models/AgentTrigger';
import { buildDocumentFilter, type AuthUser } from './accessScope';
import { resolveTaskIntegrationConnection } from './integrationTaskChatService';
import { createTaskForConnection } from './taskProviderAdapter';

type ClauseCheck = {
    clause: string;
    label: string;
    present: boolean;
    recommendation: string;
};

const PLAYBOOK_CLAUSES: Array<{
    clause: string;
    label: string;
    pattern: RegExp;
    recommendation: string;
}> = [
    {
        clause: 'indemnification',
        label: 'Indemnification',
        pattern: /\bindemnif(y|ication|ied)\b/i,
        recommendation: 'Add mutual indemnification with carve-outs for gross negligence and willful misconduct.',
    },
    {
        clause: 'limitation_of_liability',
        label: 'Limitation of Liability',
        pattern: /\blimitation of liability\b|\bliability.{0,40}\b(cap|limited to|exceed)\b/i,
        recommendation: 'Cap aggregate liability at 12 months of fees paid and exclude consequential damages.',
    },
    {
        clause: 'auto_renewal',
        label: 'Renewal / Opt-Out Notice',
        pattern: /\b(auto[- ]?renew|automatically renew|renewal term|non[- ]renewal)\b/i,
        recommendation: 'Specify renewal notice window (30–60 days) and avoid silent perpetual auto-renewals.',
    },
    {
        clause: 'termination_for_convenience',
        label: 'Termination Clause',
        pattern: /\btermination\b|\bterminate this agreement\b/i,
        recommendation: 'Include termination for cause (30-day cure) and termination for convenience rights.',
    },
    {
        clause: 'governing_law',
        label: 'Governing Law & Venue',
        pattern: /\bgoverning law\b|\bjurisdiction\b|\bvenue\b/i,
        recommendation: 'Define governing law, dispute resolution forum, and exclusive venue.',
    },
    {
        clause: 'payment_terms',
        label: 'Payment Terms',
        pattern: /\bpayment terms\b|\bnet\s*\d{1,3}\b|\binvoice\b|\bpayable within\b/i,
        recommendation: 'Specify net payment cycle (e.g., Net 30), currency, and late-fee cap.',
    },
    {
        clause: 'ip_ownership',
        label: 'Intellectual Property Ownership',
        pattern: /\bintellectual property\b|\bwork made for hire\b|\bip rights\b|\bownership of deliverables\b/i,
        recommendation: 'Clarify ownership of background IP vs. deliverables and license scope.',
    },
    {
        clause: 'confidentiality',
        label: 'Confidentiality / NDA',
        pattern: /\bconfidential(ity)?\b|\bnon[- ]disclosure\b/i,
        recommendation: 'Include mutual confidentiality obligations with standard survival period (3–5 years).',
    },
];

const HIGH_RISK_PATTERNS: Array<{ id: string; pattern: RegExp; warning: string }> = [
    {
        id: 'unlimited_liability',
        pattern: /\bunlimited liability\b|\bwithout limit as to liability\b/i,
        warning: 'Contains unlimited liability exposure — escalate to Legal Counsel before signing.',
    },
    {
        id: 'uncapped_indemnity',
        pattern: /\buncapped indemnif/i,
        warning: 'Uncapped indemnity detected — propose standard super-cap fallback clause.',
    },
    {
        id: 'sole_discretion_termination',
        pattern: /\bterminate.{0,30}\bat any time without notice\b/i,
        warning: 'Immediate unilateral termination without notice detected.',
    },
    {
        id: 'evergreen_auto_renew',
        pattern: /\bautomatically renew.{0,60}\b(unless|until)\b/i,
        warning: 'Auto-renewal opt-out obligation detected — create 90/60/30-day renewal alerts.',
    },
];

export function runLegalClauseChecklist(rawText: string) {
    const text = String(rawText || '');
    const checks: ClauseCheck[] = PLAYBOOK_CLAUSES.map((def) => ({
        clause: def.clause,
        label: def.label,
        present: def.pattern.test(text),
        recommendation: def.recommendation,
    }));
    const present = checks.filter((c) => c.present);
    const missing = checks.filter((c) => !c.present);
    const risks = HIGH_RISK_PATTERNS.filter((r) => r.pattern.test(text)).map((r) => ({
        id: r.id,
        warning: r.warning,
    }));
    const coveragePct = Math.round((present.length / checks.length) * 100);
    return {
        coveragePct,
        presentCount: present.length,
        totalClauses: checks.length,
        present: present.map((c) => c.label),
        missing: missing.map((c) => ({
            clause: c.clause,
            label: c.label,
            recommendation: c.recommendation,
        })),
        risks,
    };
}

export async function createContractRenewalReminders(
    user: AuthUser,
    organizationId: string,
    params: {
        documentId: string;
        contractTitle: string;
        expiryDate: string;
        reminderDays?: number[];
    }
) {
    const expiry = new Date(params.expiryDate);
    if (Number.isNaN(expiry.getTime())) {
        throw Object.assign(new Error('Invalid expiryDate (expected ISO date like YYYY-MM-DD).'), {
            statusCode: 400,
        });
    }
    const filter = await buildDocumentFilter(user, { documentId: params.documentId });
    const doc = await Document.findOne(filter);
    if (!doc) {
        throw Object.assign(new Error(`Document "${params.documentId}" not found or access denied.`), {
            statusCode: 404,
        });
    }

    const daysList = (params.reminderDays?.length ? params.reminderDays : [90, 60, 30])
        .map((d) => Math.max(1, Math.min(365, Math.round(Number(d)))))
        .filter((d, idx, arr) => arr.indexOf(d) === idx)
        .sort((a, b) => b - a);

    const now = Date.now();
    const createdReminders: Array<{
        daysBefore: number;
        remindAt: string;
        triggerId: string;
        taskId: string | null;
    }> = [];

    let taskConn = null;
    try {
        taskConn = await resolveTaskIntegrationConnection(user);
    } catch {
        taskConn = null;
    }

    for (const daysBefore of daysList) {
        const remindAt = new Date(expiry.getTime() - daysBefore * 86_400_000);
        if (remindAt.getTime() <= now) continue;

        const triggerId = `trg_ren_${uuidv4().replace(/-/g, '').slice(0, 12)}`;
        await AgentTrigger.create({
            triggerId,
            organizationId,
            name: `Renewal Alert (${daysBefore}d): ${params.contractTitle}`.slice(0, 120),
            description: `Contract ${doc.originalFilename} expires ${expiry.toISOString().slice(0, 10)}.`,
            agentId: 'legal_agent',
            triggerType: 'schedule',
            schedule: 'daily',
            runAtUtc: '09:00',
            dayOfWeek: 1,
            goalPrompt: `Review contract ${doc.documentId} (${doc.originalFilename}) expiring on ${expiry.toISOString().slice(0, 10)} (${daysBefore} days remaining) and recommend renew/renegotiate/opt-out actions.`,
            shadowMode: true,
            isActive: true,
            nextRunAt: remindAt,
            lastStatus: 'never',
            createdBy: user.userId,
        });

        let taskId: string | null = null;
        if (taskConn) {
            try {
                const { created } = await createTaskForConnection(taskConn, {
                    name: `[${daysBefore}d Renewal] ${params.contractTitle}`,
                    description: `Contract ${doc.originalFilename} (${doc.documentId}) expires ${expiry.toISOString().slice(0, 10)}. Reminder date: ${remindAt.toISOString().slice(0, 10)}.`,
                });
                taskId = String(created.id || created.ts || '') || null;
            } catch {
                taskId = null;
            }
        }

        createdReminders.push({
            daysBefore,
            remindAt: remindAt.toISOString(),
            triggerId,
            taskId,
        });
    }

    doc.metadata = {
        ...(doc.metadata || {}),
        renewalReminders: {
            expiryDate: expiry.toISOString().slice(0, 10),
            reminders: createdReminders,
            updatedAt: new Date().toISOString(),
            updatedBy: user.userId,
        },
    };
    doc.markModified('metadata');
    await doc.save();

    return {
        documentId: doc.documentId,
        contractTitle: params.contractTitle,
        expiryDate: expiry.toISOString().slice(0, 10),
        createdCount: createdReminders.length,
        reminders: createdReminders,
    };
}
