/**
 * Universal integration task playbook — controlled multi-step loop:
 * plan → confirm → act (assign / complete) → re-sync → stop (max steps).
 * Provider writes use ClickUp / Slack adapters; chat stays provider-agnostic.
 */
import mongoose from 'mongoose';
import { PERMISSIONS } from '../types/permissions';
import { hasPermission, type AuthUser } from './accessScope';
import { recordActivity } from './activityLog';
import { checkToolPolicy, isAiServiceEnabled } from './aiServiceClient';
import { policyBlocksSend } from '../utils/policyGate';
import { formatAgentHeading, formatAgentIntro } from './agentResponseFormat';
import {
    appendAgentRunStep,
    cancelPendingApproval,
    claimPendingApproval,
    createAgentRun,
    createPendingApproval,
    finalizePendingApproval,
    findActivePendingPlaybookApproval,
} from './agentRunService';
import { withIdempotency } from './idempotencyService';
import {
    assignTaskForConnection,
    completeTaskForConnection,
    listAssignableMembersForConnection,
    refreshTaskRecordAfterWrite,
    resolveCompleteStatusForConnection,
} from './taskProviderAdapter';
import {
    connectionCreds,
    isOpenIntegrationTask,
    loadIntegrationTaskRows,
    matchTaskMembers,
    resolveTaskIntegrationConnection,
    type IntegrationTaskChatResult,
    type IntegrationTaskRow,
} from './integrationTaskChatService';

const MAX_STEPS = 10;
const PENDING_TTL_MS = 15 * 60 * 1000;

export type PlaybookKind = 'close_open' | 'assign_open' | 'process_open';

type PendingPlaybook = {
    key: string;
    approvalId?: string;
    runId?: string;
    userId: string;
    userRole: string;
    organizationId: string;
    kind: PlaybookKind;
    assigneeId?: number;
    assigneeLabel?: string;
    completeStatus: string;
    tasks: Array<{ taskId: string; documentId: string; name: string }>;
    createdAt: number;
};

// In-memory store is used ONLY when MongoDB is disconnected (unit tests).
// Live traffic persists plans in AgentRun + PendingApproval collections.
const pendingByKey = new Map<string, PendingPlaybook>();

function isDbConnected(): boolean {
    return mongoose.connection.readyState === 1;
}

function prunePending() {
    const now = Date.now();
    for (const [k, v] of pendingByKey) {
        if (now - v.createdAt > PENDING_TTL_MS) pendingByKey.delete(k);
    }
}

function canExecuteTaskPlaybook(user: AuthUser): boolean {
    return hasPermission(user, PERMISSIONS.PAGE_INTEGRATIONS);
}

function playbookKey(user: AuthUser, sessionId?: string, phase3Agent?: string): string {
    const org = String(user.organizationId || 'no-org');
    const uid = String(user.userId || 'anon');
    const sid = String(sessionId || '').trim() || 'no-session';
    const agent = String(phase3Agent || 'any_agent').trim().toLowerCase() || 'any_agent';
    return `${org}:${uid}:${sid}:${agent}`;
}

const AGENT_LABELS: Record<string, string> = {
    hr_agent: 'HR',
    finance_agent: 'Finance',
    compliance_agent: 'Compliance',
    legal_agent: 'Legal',
    procurement_agent: 'Procurement',
    other_agent: 'General',
};

function agentLabel(phase3Agent?: string): string {
    const id = String(phase3Agent || '').toLowerCase();
    return AGENT_LABELS[id] || 'Agent';
}

function playbookHeading(phase3Agent: string | undefined, title: string): string {
    return formatAgentHeading(`${agentLabel(phase3Agent)} · ${title}`, 2);
}

export function __resetPlaybookStoreForTests() {
    pendingByKey.clear();
}

export function detectPlaybookConfirm(question: string): boolean {
    const q = question.toLowerCase().trim();
    if (!q || q.length > 80) return false;
    return /^(yes|y|ok|okay|confirm|proceed|go\s+ahead|do\s+it|run\s+it|continue|approve)([!.]?)$/i.test(
        q
    );
}

export function detectPlaybookCancel(question: string): boolean {
    const q = question.toLowerCase().trim();
    if (!q || q.length > 80) return false;
    return /^(no|n|cancel|stop|abort|never\s*mind|dont|don't)([!.]?)$/i.test(q);
}

export function detectPlaybookAsk(question: string): boolean {
    const q = question.toLowerCase().trim();
    if (!q) return false;
    if (/\b(run|start|execute)\s+(the\s+)?(task\s+)?playbook\b/.test(q)) return true;
    if (/\bprocess\s+(all\s+)?(open\s+)?tasks?\b/.test(q)) return true;
    if (/\b(close|complete|finish)\s+(all\s+)?(open\s+|overdue\s+)?tasks?\b/.test(q)) return true;
    if (/\b(until\s+(done|complete|finished)|loop\s+(on\s+)?tasks?)\b/.test(q)) return true;
    if (/\bassign\s+all\s+(open\s+)?tasks?\s+to\b/.test(q)) return true;
    if (/\b(work\s+through|clear)\s+(open\s+|overdue\s+)?tasks?\b/.test(q)) return true;
    return false;
}

export function parsePlaybookKind(question: string): PlaybookKind {
    const q = question.toLowerCase();
    if (/\bassign\s+all\b/.test(q) && !/\b(close|complete|finish|process)\b/.test(q)) {
        return 'assign_open';
    }
    if (/\b(close|complete|finish)\b/.test(q) && !/\bassign\b/.test(q)) {
        return 'close_open';
    }
    return 'process_open';
}

export function parsePlaybookAssigneeNeedle(question: string): string | null {
    const patterns = [
        /\bassign(?:ed)?\s+(?:all\s+)?(?:open\s+)?tasks?\s+to\s+([A-Za-z][A-Za-z.'-\s]{1,40})(?:\s+then|\s+and|\s*[.?!]|$)/i,
        /\bto\s+([A-Za-z][A-Za-z.'-\s]{1,40})\s+(?:then\s+)?(?:close|complete|finish|until)/i,
        /\bfor\s+([A-Za-z][A-Za-z.'-\s]{1,40})(?:\s+then|\s+and|\s*[.?!]|$)/i,
    ];
    for (const re of patterns) {
        const m = question.match(re);
        const raw = m?.[1]?.trim();
        if (
            raw &&
            raw.length >= 2 &&
            !/^(all|open|tasks?|me|them|everyone|someone)$/i.test(raw)
        ) {
            return raw.replace(/\b(then|and|close|complete|finish).*$/i, '').trim();
        }
    }
    return null;
}

function kindLabel(kind: PlaybookKind): string {
    if (kind === 'close_open') return 'Mark open tasks complete';
    if (kind === 'assign_open') return 'Assign open tasks';
    return 'Process open tasks (assign if needed → complete)';
}

function filterPlaybookTasks(rows: IntegrationTaskRow[], kind: PlaybookKind): IntegrationTaskRow[] {
    const open = rows.filter(isOpenIntegrationTask);
    if (kind === 'assign_open') {
        return open.filter((r) => !r.assignees || /^unassigned$/i.test(r.assignees));
    }
    return open;
}

async function executePlaybook(
    pending: PendingPlaybook,
    actor: AuthUser,
    phase3Agent?: string
): Promise<IntegrationTaskChatResult> {
    // Enforce real caller identity — never escalate to a hardcoded admin role.
    const callerOrgId = String(actor.organizationId || '');
    if (actor.userId !== pending.userId || (callerOrgId && callerOrgId !== pending.organizationId)) {
        return {
            handled: true,
            answer: 'Only the user who created this playbook plan can confirm and run it.',
        };
    }

    if (!canExecuteTaskPlaybook(actor)) {
        if (pending.approvalId && pending.runId) {
            await finalizePendingApproval({
                approvalId: pending.approvalId,
                runId: pending.runId,
                status: 'failed',
                executionError: 'Caller lacks page.integrations permission',
            });
        }
        pendingByKey.delete(pending.key);
        return {
            handled: true,
            answer: 'You do not have permission to execute bulk integration task actions (requires `page.integrations`).',
        };
    }

    // Enforce policy gate when live DB + AI backend policy service are enabled.
    if (isDbConnected() && isAiServiceEnabled()) {
        const policy = await checkToolPolicy(
            'integrations.send',
            pending.organizationId,
            ['tool.integrations.send'],
            actor.userId
        );
        if (!policy) {
            if (pending.approvalId && pending.runId) {
                await finalizePendingApproval({
                    approvalId: pending.approvalId,
                    runId: pending.runId,
                    status: 'failed',
                    executionError: 'Tool policy service unavailable',
                });
            }
            return {
                handled: true,
                answer: 'Tool policy service is unavailable — bulk integration task changes are blocked until the AI backend is reachable.',
            };
        }
        if (policyBlocksSend(policy.decision)) {
            if (pending.approvalId && pending.runId) {
                await finalizePendingApproval({
                    approvalId: pending.approvalId,
                    runId: pending.runId,
                    status: 'failed',
                    executionError: policy.reason || `Blocked by policy (${policy.decision})`,
                });
            }
            return {
                handled: true,
                answer: policy.reason || 'Bulk integration task action was blocked by policy.',
            };
        }
    }

    const conn = await resolveTaskIntegrationConnection(actor);
    if (!conn) {
        if (pending.approvalId && pending.runId) {
            await finalizePendingApproval({
                approvalId: pending.approvalId,
                runId: pending.runId,
                status: 'failed',
                executionError: 'Task integration no longer available',
            });
        }
        pendingByKey.delete(pending.key);
        return {
            handled: true,
            answer:
                'Task integration is no longer available. Reconnect under Admin → Integrations.',
        };
    }
    const { apiToken } = connectionCreds(conn);
    if (!apiToken) {
        if (pending.approvalId && pending.runId) {
            await finalizePendingApproval({
                approvalId: pending.approvalId,
                runId: pending.runId,
                status: 'failed',
                executionError: 'Integration credentials are missing',
            });
        }
        pendingByKey.delete(pending.key);
        return { handled: true, answer: 'Integration credentials are missing.' };
    }

    const completeStatus =
        pending.completeStatus || (await resolveCompleteStatusForConnection(conn));

    const steps: string[] = [];
    let ok = 0;
    let fail = 0;
    const citations: NonNullable<IntegrationTaskChatResult['citations']> = [];
    const batch = pending.tasks.slice(0, MAX_STEPS);

    for (let i = 0; i < batch.length; i++) {
        const t = batch[i];
        const stepNo = i + 1;
        const stepStart = new Date();
        try {
            const { replayed, key: idempotencyKey } = await withIdempotency(
                {
                    organizationId: pending.organizationId,
                    runId: pending.runId ?? null,
                    toolName: 'integration_task.playbook_step',
                    targetKey: `${pending.kind}:${t.taskId}:${pending.assigneeId ?? 'keep'}:${completeStatus}`,
                },
                async () => {
                    if (
                        (pending.kind === 'assign_open' || pending.kind === 'process_open') &&
                        pending.assigneeId
                    ) {
                        await assignTaskForConnection(conn, t.taskId, {
                            add: [pending.assigneeId],
                            taskName: t.name,
                        });
                    }
                    if (pending.kind === 'close_open' || pending.kind === 'process_open') {
                        await completeTaskForConnection(conn, t.taskId, {
                            taskName: t.name,
                            status: completeStatus,
                        });
                    }
                    await refreshTaskRecordAfterWrite(conn, t.taskId);
                    return { taskId: t.taskId, kind: pending.kind, status: 'ok' };
                }
            );
            ok += 1;
            const action =
                pending.kind === 'assign_open'
                    ? `assigned to ${pending.assigneeLabel || 'member'}`
                    : pending.kind === 'close_open'
                      ? `marked **${completeStatus}**`
                      : `processed${pending.assigneeLabel ? ` (→ ${pending.assigneeLabel})` : ''} + **${completeStatus}**`;
            steps.push(`${stepNo}. ✅ **${t.name}** — ${action}${replayed ? ' (replayed safely)' : ''}`);
            if (pending.runId) {
                await appendAgentRunStep(pending.runId, {
                    kind: 'tool_call',
                    status: 'completed',
                    toolName: 'integration_task.playbook_step',
                    riskTier: 'high_risk',
                    policyDecision: 'allow_with_audit',
                    input: { taskId: t.taskId, taskName: t.name, kind: pending.kind },
                    output: { action, replayed },
                    idempotencyKey,
                    startedAt: stepStart,
                    durationMs: Date.now() - stepStart.getTime(),
                });
            }
            citations.push({
                documentId: t.documentId,
                filename: `${t.name}.json`,
                documentType: 'integration_record',
                phase3Agent,
            });
        } catch (e: unknown) {
            fail += 1;
            const msg = e instanceof Error ? e.message : 'failed';
            steps.push(`${stepNo}. ❌ **${t.name}** — ${msg}`);
            if (pending.runId) {
                await appendAgentRunStep(pending.runId, {
                    kind: 'tool_call',
                    status: 'failed',
                    toolName: 'integration_task.playbook_step',
                    riskTier: 'high_risk',
                    policyDecision: 'allow_with_audit',
                    input: { taskId: t.taskId, taskName: t.name, kind: pending.kind },
                    error: msg,
                    startedAt: stepStart,
                    durationMs: Date.now() - stepStart.getTime(),
                });
            }
        }
    }

    pendingByKey.delete(pending.key);

    if (pending.approvalId && pending.runId) {
        await finalizePendingApproval({
            approvalId: pending.approvalId,
            runId: pending.runId,
            status: fail > 0 && ok === 0 ? 'failed' : 'executed',
            executionResult: { ok, fail, total: batch.length, steps },
            executionError: fail > 0 && ok === 0 ? `${fail} of ${batch.length} steps failed` : null,
        });
    }

    if (isDbConnected()) {
        await recordActivity({
            actorUserId: actor.userId,
            actorRole: actor.role,
            organizationId: pending.organizationId,
            action: 'playbook.execute',
            category: 'chat',
            outcome: fail > 0 && ok === 0 ? 'failure' : 'success',
            resourceType: 'agent_run',
            resourceId: pending.runId || pending.key,
            metadata: {
                kind: pending.kind,
                agentId: phase3Agent || 'any_agent',
                ok,
                fail,
                approvalId: pending.approvalId || null,
            },
        });
    }

    const remaining = pending.tasks.length - batch.length;
    return {
        handled: true,
        answer: [
            playbookHeading(phase3Agent, 'Playbook finished'),
            '',
            formatAgentIntro([
                `${agentLabel(phase3Agent)} ran **${kindLabel(pending.kind)}** in a controlled loop (max ${MAX_STEPS} steps).`,
                `**${ok}** succeeded · **${fail}** failed${
                    remaining > 0
                        ? ` · **${remaining}** left (run the playbook again to continue)`
                        : ''
                }.`,
            ]),
            '',
            '**Steps:**',
            ...steps,
            '',
            '_Synced records refreshed after each write. Ask “show synced tasks” to verify._',
        ].join('\n'),
        citations,
    };
}

function hydratePendingFromDoc(doc: {
    approvalId: string;
    runId: string;
    requestedByUserId: string;
    requestedByRole: string;
    organizationId: string;
    rawArgs: Record<string, unknown>;
    metadata?: Record<string, unknown>;
    createdAt?: Date;
}): PendingPlaybook {
    const args = doc.rawArgs || {};
    return {
        key: String(doc.metadata?.playbookKey || ''),
        approvalId: doc.approvalId,
        runId: doc.runId,
        userId: doc.requestedByUserId,
        userRole: doc.requestedByRole,
        organizationId: doc.organizationId,
        kind: (args.kind as PlaybookKind) || 'process_open',
        assigneeId: typeof args.assigneeId === 'number' ? args.assigneeId : undefined,
        assigneeLabel: typeof args.assigneeLabel === 'string' ? args.assigneeLabel : undefined,
        completeStatus: String(args.completeStatus || ''),
        tasks: Array.isArray(args.tasks)
            ? (args.tasks as Array<{ taskId: string; documentId: string; name: string }>)
            : [],
        createdAt: doc.createdAt ? new Date(doc.createdAt).getTime() : Date.now(),
    };
}

export async function tryIntegrationTaskPlaybookCommand(params: {
    user: AuthUser;
    question: string;
    phase3Agent?: string;
    sessionId?: string;
}): Promise<IntegrationTaskChatResult> {
    prunePending();
    const key = playbookKey(params.user, params.sessionId, params.phase3Agent);
    const orgId = String(params.user.organizationId || 'no-org');

    const dbActiveApproval = isDbConnected()
        ? await findActivePendingPlaybookApproval({ playbookKey: key, organizationId: orgId })
        : null;
    const pending: PendingPlaybook | undefined = dbActiveApproval
        ? hydratePendingFromDoc(dbActiveApproval)
        : !isDbConnected()
          ? pendingByKey.get(key)
          : undefined;

    if (pending) {
        if (detectPlaybookCancel(params.question)) {
            if (params.user.userId !== pending.userId) {
                return {
                    handled: true,
                    answer: 'Only the user who created this playbook plan can cancel it.',
                };
            }
            pendingByKey.delete(key);
            if (pending.approvalId) {
                await cancelPendingApproval({
                    approvalId: pending.approvalId,
                    organizationId: pending.organizationId,
                    decidedByUserId: params.user.userId,
                    status: 'cancelled',
                    notes: 'Cancelled via chat',
                });
            }
            if (isDbConnected()) {
                await recordActivity({
                    actorUserId: params.user.userId,
                    actorRole: params.user.role,
                    organizationId: pending.organizationId,
                    action: 'playbook.cancel',
                    category: 'chat',
                    outcome: 'success',
                    resourceType: 'agent_run',
                    resourceId: pending.runId || key,
                    metadata: { approvalId: pending.approvalId || null },
                });
            }
            return {
                handled: true,
                answer: [
                    playbookHeading(params.phase3Agent, 'Playbook cancelled'),
                    '',
                    'No changes were made. Say `process open tasks until done` anytime to plan again.',
                ].join('\n'),
            };
        }
        if (detectPlaybookConfirm(params.question)) {
            // Authorize identity and RBAC BEFORE atomically claiming the approval
            // so unauthorized callers can never lock or consume another user's plan.
            const callerOrgId = String(params.user.organizationId || '');
            if (
                params.user.userId !== pending.userId ||
                (callerOrgId && callerOrgId !== pending.organizationId)
            ) {
                return {
                    handled: true,
                    answer: 'Only the user who created this playbook plan can confirm and run it.',
                };
            }
            if (!canExecuteTaskPlaybook(params.user)) {
                return {
                    handled: true,
                    answer: 'You do not have permission to execute bulk integration task actions (requires `page.integrations`).',
                };
            }
            if (pending.approvalId && isDbConnected()) {
                const claimed = await claimPendingApproval({
                    approvalId: pending.approvalId,
                    organizationId: pending.organizationId,
                    decidedByUserId: params.user.userId,
                    notes: 'Confirmed via chat',
                });
                if (!claimed) {
                    return {
                        handled: true,
                        answer: 'This playbook plan was already executed, cancelled, or expired.',
                    };
                }
                return executePlaybook(hydratePendingFromDoc(claimed), params.user, params.phase3Agent);
            }
            // Disconnected unit-test fallback: delete before executing to prevent replay.
            pendingByKey.delete(key);
            return executePlaybook(pending, params.user, params.phase3Agent);
        }
        if (!detectPlaybookAsk(params.question)) {
            return { handled: false };
        }
    } else if (detectPlaybookConfirm(params.question) || detectPlaybookCancel(params.question)) {
        return { handled: false };
    }

    if (!detectPlaybookAsk(params.question)) {
        return { handled: false };
    }

    if (!canExecuteTaskPlaybook(params.user)) {
        return {
            handled: true,
            answer: [
                playbookHeading(params.phase3Agent, 'Task playbook'),
                '',
                'You do not have permission to run bulk integration task playbooks (requires `page.integrations`).',
            ].join('\n'),
        };
    }

    const kind = parsePlaybookKind(params.question);
    const assigneeNeedle = parsePlaybookAssigneeNeedle(params.question);

    const conn = await resolveTaskIntegrationConnection(params.user);
    if (!conn) {
        return {
            handled: true,
            answer: [
                playbookHeading(params.phase3Agent, 'Task playbook'),
                '',
                'No active task integration. Admin → Integrations → connect a provider, then try again.',
            ].join('\n'),
        };
    }
    const { apiToken, listId } = connectionCreds(conn);
    if (!apiToken) {
        return {
            handled: true,
            answer: 'Integration credentials are missing. Edit the connection under Admin → Integrations.',
        };
    }

    let assigneeId: number | undefined;
    let assigneeLabel: string | undefined;
    if (kind === 'assign_open' || (kind === 'process_open' && assigneeNeedle)) {
        if (!assigneeNeedle) {
            return {
                handled: true,
                answer: [
                    playbookHeading(params.phase3Agent, 'Task playbook'),
                    '',
                    'Who should receive the open tasks?',
                    'Example: `assign all open tasks to Ahmed` or `process open tasks to Sara until done`',
                ].join('\n'),
            };
        }
        const members = await listAssignableMembersForConnection(conn);
        const matched = matchTaskMembers(members, assigneeNeedle);
        if (!matched.length) {
            const sample = members
                .slice(0, 12)
                .map((m) => m.label)
                .join(', ');
            return {
                handled: true,
                answer: [
                    `Could not find member **${assigneeNeedle}**.`,
                    sample ? `Try: ${sample}` : 'Ask “show assignable members”.',
                ].join('\n'),
            };
        }
        if (matched.length > 1) {
            return {
                handled: true,
                answer: [
                    `Multiple people match **${assigneeNeedle}**:`,
                    ...matched.slice(0, 8).map((m) => `- ${m.label}`),
                ].join('\n'),
            };
        }
        assigneeId = matched[0].id;
        assigneeLabel = matched[0].label;
    }

    const rows = await loadIntegrationTaskRows(params.user, { limit: 80 });
    const targets = filterPlaybookTasks(rows, kind).slice(0, MAX_STEPS);
    if (!targets.length) {
        return {
            handled: true,
            answer: [
                playbookHeading(params.phase3Agent, 'Task playbook'),
                '',
                formatAgentIntro([
                    kind === 'assign_open'
                        ? 'No **unassigned open** tasks to process.'
                        : 'No **open** synced tasks to process — nothing left in the loop.',
                    'Ask “show synced tasks” to review the board.',
                ]),
            ].join('\n'),
        };
    }

    const completeStatus = await resolveCompleteStatusForConnection(conn);

    const planTasks = targets.map((t) => ({
        taskId: t.taskId,
        documentId: t.documentId,
        name: t.name,
    }));

    const checklist = targets
        .map((t, i) => {
            const status = t.status === '—' ? 'unknown' : t.status;
            const who = t.assignees && t.assignees !== 'Unassigned' ? ` · ${t.assignees}` : '';
            return `${i + 1}. **${t.name}** · ${status}${who}`;
        })
        .join('\n');

    const actionHint =
        kind === 'assign_open'
            ? `Assign each to **${assigneeLabel}**`
            : kind === 'close_open'
              ? `Mark each **${completeStatus}**`
              : `Assign${assigneeLabel ? ` to **${assigneeLabel}**` : ' (keep current assignees)'} then mark **${completeStatus}**`;

    const effectiveOrgId = String(params.user.organizationId || conn.organizationId);
    const effectiveAgentId = String(params.phase3Agent || 'other_agent');
    let approvalId: string | undefined;
    let runId: string | undefined;

    if (isDbConnected()) {
        // Supersede any older pending playbook for the exact same session/agent key.
        if (dbActiveApproval) {
            await cancelPendingApproval({
                approvalId: dbActiveApproval.approvalId,
                organizationId: effectiveOrgId,
                decidedByUserId: params.user.userId,
                status: 'cancelled',
                notes: 'Superseded by a newer playbook plan',
            });
        }
        const run = await createAgentRun({
            organizationId: effectiveOrgId,
            userId: params.user.userId,
            userRole: params.user.role,
            sessionId: params.sessionId ?? null,
            agentId: effectiveAgentId,
            triggerType: 'playbook',
            goal: params.question,
            maxSteps: MAX_STEPS,
            status: 'awaiting_approval',
            metadata: { playbookKey: key, kind, providerId: conn.providerId },
        });
        runId = run?.runId;
        if (run) {
            await appendAgentRunStep(run.runId, {
                kind: 'approval_gate',
                status: 'awaiting_approval',
                toolName: 'integration_task.playbook',
                riskTier: 'high_risk',
                policyDecision: 'approval_required',
                input: { kind, assigneeLabel: assigneeLabel || null, taskCount: planTasks.length },
            });
            const approval = await createPendingApproval({
                runId: run.runId,
                organizationId: effectiveOrgId,
                requestedByUserId: params.user.userId,
                requestedByRole: params.user.role,
                sessionId: params.sessionId ?? null,
                agentId: effectiveAgentId,
                toolName: 'integration_task.playbook',
                riskTier: 'high_risk',
                title: `${agentLabel(params.phase3Agent)}: ${kindLabel(kind)} (${planTasks.length} tasks)`,
                payloadPreview: {
                    kind,
                    providerId: conn.providerId,
                    assigneeLabel: assigneeLabel || null,
                    completeStatus,
                    tasks: planTasks.map((t) => t.name),
                },
                rawArgs: {
                    kind,
                    assigneeId: assigneeId ?? null,
                    assigneeLabel: assigneeLabel ?? null,
                    completeStatus,
                    tasks: planTasks,
                },
                requiredPermission: PERMISSIONS.PAGE_INTEGRATIONS,
                ttlMs: PENDING_TTL_MS,
                metadata: { playbookKey: key },
            });
            approvalId = approval?.approvalId;
        }
        await recordActivity({
            actorUserId: params.user.userId,
            actorRole: params.user.role,
            organizationId: effectiveOrgId,
            action: 'playbook.plan',
            category: 'chat',
            outcome: 'success',
            resourceType: 'agent_run',
            resourceId: runId || key,
            metadata: {
                kind,
                agentId: effectiveAgentId,
                taskCount: planTasks.length,
                approvalId: approvalId || null,
            },
        });
    } else {
        const plan: PendingPlaybook = {
            key,
            userId: params.user.userId,
            userRole: params.user.role,
            organizationId: effectiveOrgId,
            kind,
            assigneeId,
            assigneeLabel,
            completeStatus,
            tasks: planTasks,
            createdAt: Date.now(),
        };
        pendingByKey.set(key, plan);
    }

    return {
        handled: true,
        answer: [
            playbookHeading(params.phase3Agent, 'Playbook plan — confirm to run'),
            '',
            formatAgentIntro([
                `**${kindLabel(kind)}** · ${targets.length} step(s) (cap ${MAX_STEPS}).`,
                actionHint,
                `${agentLabel(params.phase3Agent)} will write to your connected integration, then re-sync Visibility.`,
            ]),
            '',
            '**Checklist:**',
            checklist,
            '',
            approvalId
                ? `Reply **yes** to run the loop, or **cancel** to abort. _(Approval ID: \`${approvalId}\`)_`
                : 'Reply **yes** to run the loop, or **cancel** to abort.',
        ].join('\n'),
        citations: targets.map((t) => ({
            documentId: t.documentId,
            filename: `${t.name}.json`,
            documentType: 'integration_record',
            phase3Agent: params.phase3Agent,
        })),
    };
}
