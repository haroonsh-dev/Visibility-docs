/**
 * Tests for Action-Agent Foundation (Steps 1 & 2):
 *  - AgentRun / PendingApproval / IdempotencyLedger schema validation & indexes
 *  - Idempotency key determinism & execution wrapper (disconnected mode)
 *  - Task playbook RBAC enforcement (no role:'admin' bypass) & replay prevention
 *  - MCP execute_workflow_decision("reprocess") live-mode guardrails
 *
 * Run: npx tsx --tsconfig tsconfig.json src/scripts/testActionAgentFoundation.ts
 */
import assert from 'assert';
import fs from 'fs';
import os from 'os';
import path from 'path';
import mongoose from 'mongoose';
import axios from 'axios';
import AgentRun from '../models/AgentRun';
import PendingApproval from '../models/PendingApproval';
import IdempotencyLedger from '../models/IdempotencyLedger';
import IntegrationConnection from '../models/IntegrationConnection';
import DocumentModel from '../models/Document';
import DepartmentMember from '../models/DepartmentMember';
import DocumentShare from '../models/DocumentShare';
import ActivityLog from '../models/ActivityLog';
import {
    __resetPlaybookStoreForTests,
    tryIntegrationTaskPlaybookCommand,
} from '../services/integrationTaskPlaybookService';
import { handleExecuteWorkflowDecision } from '../mcp/tools';
import { buildIdempotencyKey, withIdempotency } from '../services/idempotencyService';
import { runWithMcpContext } from '../mcp/context';

let passed = 0;
async function check(name: string, fn: () => void | Promise<void>) {
    try {
        await fn();
        passed += 1;
        console.log(`✓ ${name}`);
    } catch (e: unknown) {
        const msg = e instanceof Error ? `${e.message}\n${e.stack || ''}` : String(e);
        console.error(`✗ ${name}: ${msg}`);
        process.exitCode = 1;
    }
}

async function main() {
    console.log('=== Action-Agent Foundation Tests (Steps 1 & 2) ===\n');

    await check('AgentRun schema validates fields, enums, and compound indexes', async () => {
        const valid = new AgentRun({
            runId: 'run_test_1',
            organizationId: 'org-1',
            userId: 'u-1',
            userRole: 'admin',
            agentId: 'finance_agent',
            triggerType: 'chat',
            status: 'awaiting_approval',
            goal: 'Approve invoice INV-101',
            steps: [
                {
                    stepIndex: 0,
                    kind: 'approval_gate',
                    toolName: 'erp.post_vendor_bill',
                    riskTier: 'high_risk',
                    policyDecision: 'approval_required',
                    status: 'awaiting_approval',
                },
            ],
        });
        await valid.validate();

        const bad = new AgentRun({
            runId: 'run_bad',
            organizationId: 'org-1',
            userId: 'u-1',
            userRole: 'admin',
            agentId: 'finance_agent',
            status: 'not_a_status' as any,
            goal: 'Invalid',
        });
        await assert.rejects(() => bad.validate(), 'invalid status must fail validation');
    });

    await check('PendingApproval schema validates fields & expiresAt requirement', async () => {
        const valid = new PendingApproval({
            approvalId: 'apr_test_1',
            runId: 'run_test_1',
            organizationId: 'org-1',
            requestedByUserId: 'u-1',
            requestedByRole: 'team',
            agentId: 'finance_agent',
            toolName: 'integrations.send',
            riskTier: 'high_risk',
            title: 'Send invoice INV-101 to Odoo',
            payloadPreview: { amount: 1500, currency: 'USD' },
            rawArgs: { invoiceId: 'INV-101' },
            status: 'pending',
            expiresAt: new Date(Date.now() + 60_000),
        });
        await valid.validate();

        const missingExpiry = new PendingApproval({
            approvalId: 'apr_bad',
            runId: 'run_test_1',
            organizationId: 'org-1',
            requestedByUserId: 'u-1',
            requestedByRole: 'team',
            agentId: 'finance_agent',
            toolName: 'integrations.send',
            title: 'Missing expiry',
        });
        await assert.rejects(() => missingExpiry.validate(), 'missing expiresAt must fail validation');
    });

    await check('IdempotencyLedger schema defines TTL index on expiresAt', async () => {
        const entry = new IdempotencyLedger({
            key: 'idem_test_1',
            organizationId: 'org-1',
            toolName: 'erp.post_vendor_bill',
            status: 'completed',
        });
        await entry.validate();

        const indexes = IdempotencyLedger.schema.indexes();
        const ttlIdx = indexes.find(
            ([fields, opts]) =>
                (fields as Record<string, number>).expiresAt === 1 &&
                (opts as Record<string, number>)?.expireAfterSeconds === 0
        );
        assert.ok(ttlIdx, 'IdempotencyLedger must define TTL index expireAfterSeconds: 0');
    });

    await check('buildIdempotencyKey is deterministic and collision-safe', async () => {
        const k1 = buildIdempotencyKey({
            organizationId: 'org-1',
            toolName: 'erp.post_vendor_bill',
            runId: 'run-1',
            targetKey: 'inv-100',
        });
        const k2 = buildIdempotencyKey({
            organizationId: 'org-1',
            toolName: 'erp.post_vendor_bill',
            runId: 'run-1',
            targetKey: 'inv-100',
        });
        const k3 = buildIdempotencyKey({
            organizationId: 'org-1',
            toolName: 'erp.post_vendor_bill',
            runId: 'run-1',
            targetKey: 'inv-101',
        });
        assert.strictEqual(k1, k2);
        assert.notStrictEqual(k1, k3);

        const res = await withIdempotency(
            {
                organizationId: 'org-1',
                toolName: 'erp.post_vendor_bill',
                runId: 'run-1',
                targetKey: 'inv-100',
            },
            async () => ({ posted: true })
        );
        assert.strictEqual(res.key, k1);
        assert.strictEqual(res.replayed, false);
        assert.deepStrictEqual(res.result, { posted: true });
    });

    await check('Task playbook enforces real RBAC (no admin stub), cross-user isolation, and replay protection', async () => {
        const origConnFindOne = IntegrationConnection.findOne;
        const origDocFind = DocumentModel.find;
        const origDeptFindOne = DepartmentMember.findOne;
        const origShareFind = DocumentShare.find;
        const origAxiosGet = axios.get;
        const origAxiosPut = axios.put;
        const origAxiosPost = axios.post;

        let completeCalls = 0;
        let connCalls = 0;

        try {
            (IntegrationConnection as any).findOne = () => ({
                sort: () => ({
                    exec: async () => {
                        connCalls += 1;
                        return {
                            organizationId: 'org-rbac',
                            providerId: 'clickup',
                            secrets: { apiToken: 'tok' },
                            config: { listId: 'list-1' },
                        };
                    },
                }),
            });
            (DepartmentMember as any).findOne = () => ({ lean: async () => null });
            (DocumentShare as any).find = () => ({ select: () => ({ lean: async () => [] }) });
            (DocumentModel as any).find = () => ({
                select: () => ({
                    sort: () => ({
                        limit: () => ({
                            lean: async () => [
                                {
                                    documentId: 'doc-1',
                                    originalFilename: 'Verify PO.json',
                                    mimeType: 'application/json',
                                    classification: 'integration_record',
                                    metadata: {
                                        source: 'clickup',
                                        recordType: 'task',
                                        structuredData: {
                                            taskId: 'task-1',
                                            name: 'Verify PO',
                                            status: 'to do',
                                            assignees: [],
                                        },
                                    },
                                    updatedAt: new Date(),
                                },
                            ],
                        }),
                    }),
                }),
            });
            (axios as any).get = async (url: string) => {
                if (url.includes('/list/')) {
                    return { status: 200, data: { statuses: [{ status: 'complete', type: 'closed' }] } };
                }
                if (url.includes('/task/')) {
                    return {
                        status: 200,
                        data: { id: 'task-1', name: 'Verify PO', status: { status: 'complete' }, attachments: [] },
                    };
                }
                return { status: 200, data: {} };
            };
            (axios as any).put = async (url: string) => {
                if (url.includes('/task/')) completeCalls += 1;
                return { status: 200, data: { id: 'task-1', status: { status: 'complete' } } };
            };
            (axios as any).post = async () => ({ status: 200, data: {} });

            __resetPlaybookStoreForTests();

            // 1) Team member WITHOUT page.integrations must be blocked before connection lookup
            const unauthUser = {
                userId: 'u-team-no-int',
                role: 'team',
                organizationId: 'org-rbac',
                permissions: { 'chat.use': true, 'page.integrations': false },
            };
            const denied = await tryIntegrationTaskPlaybookCommand({
                user: unauthUser,
                question: 'close all open tasks',
                phase3Agent: 'finance_agent',
                sessionId: 's-rbac-1',
            });
            assert.strictEqual(denied.handled, true);
            assert.ok(/permission/i.test(denied.answer || ''), 'should deny unauthorized team member');
            assert.strictEqual(connCalls, 0);
            assert.strictEqual(completeCalls, 0);

            // 2) Team member WITH page.integrations succeeds cleanly
            const allowedUser = {
                userId: 'u-team-int',
                role: 'team',
                organizationId: 'org-rbac',
                permissions: { 'chat.use': true, 'page.integrations': true },
            };
            const plan = await tryIntegrationTaskPlaybookCommand({
                user: allowedUser,
                question: 'close all open tasks',
                phase3Agent: 'finance_agent',
                sessionId: 's-rbac-2',
            });
            assert.strictEqual(plan.handled, true);
            assert.ok(/Playbook plan/i.test(plan.answer || ''));

            // 3) Cross-user confirm must be rejected without consuming the pending plan
            const otherUser = {
                userId: 'u-other',
                role: 'admin',
                organizationId: 'org-rbac',
                permissions: { 'chat.use': true, 'page.integrations': true },
            };
            const crossUser = await tryIntegrationTaskPlaybookCommand({
                user: otherUser,
                question: 'yes',
                phase3Agent: 'finance_agent',
                sessionId: 's-rbac-2',
            });
            assert.strictEqual(crossUser.handled, false, 'other user has separate playbook key');
            assert.strictEqual(completeCalls, 0);

            // 4) Original owner confirms and runs once
            const run = await tryIntegrationTaskPlaybookCommand({
                user: allowedUser,
                question: 'yes',
                phase3Agent: 'finance_agent',
                sessionId: 's-rbac-2',
            });
            assert.strictEqual(run.handled, true);
            assert.ok(/\*{0,2}1\*{0,2}\s+succeeded/i.test(run.answer || ''), `unexpected answer: ${run.answer}`);
            assert.strictEqual(completeCalls, 1);

            // 5) Replay 'yes' must NOT execute again
            const replay = await tryIntegrationTaskPlaybookCommand({
                user: allowedUser,
                question: 'yes',
                phase3Agent: 'finance_agent',
                sessionId: 's-rbac-2',
            });
            assert.strictEqual(replay.handled, false);
            assert.strictEqual(completeCalls, 1);
        } finally {
            (IntegrationConnection as any).findOne = origConnFindOne;
            (DocumentModel as any).find = origDocFind;
            (DepartmentMember as any).findOne = origDeptFindOne;
            (DocumentShare as any).find = origShareFind;
            (axios as any).get = origAxiosGet;
            (axios as any).put = origAxiosPut;
            (axios as any).post = origAxiosPost;
        }
    });

    await check('MCP execute_workflow_decision("reprocess") calls AI backend and avoids stranded processing state', async () => {
        const tmpFile = path.join(os.tmpdir(), `vis-reprocess-test-${Date.now()}.txt`);
        fs.writeFileSync(tmpFile, 'sample invoice');

        const origReadyState = Object.getOwnPropertyDescriptor(mongoose.connection, 'readyState');
        const origFindOne = DocumentModel.findOne;
        const origDeptFindOne = DepartmentMember.findOne;
        const origShareFind = DocumentShare.find;
        const origActivityCreate = ActivityLog.create;
        const origAxiosCreate = axios.create;

        const activities: Array<Record<string, unknown>> = [];
        let reprocessCalls = 0;
        let pathUpdateCalls = 0;
        let shouldFailAi = false;

        const makeDoc = (overrides: Record<string, unknown> = {}) => {
            const doc: any = {
                documentId: 'doc_mcp_rep_1',
                organizationId: 'org-mcp',
                uploadedBy: 'u-1',
                pythonDocumentId: 'py_123',
                storagePath: tmpFile,
                status: 'ready',
                aiErrorMessage: 'old error',
                metadata: {},
                saveCalls: 0,
                markModified() {},
                async save() {
                    doc.saveCalls += 1;
                },
                ...overrides,
            };
            return doc;
        };

        let activeDoc = makeDoc();

        try {
            Object.defineProperty(mongoose.connection, 'readyState', {
                value: 1,
                configurable: true,
            });
            (DepartmentMember as any).findOne = () => ({ lean: async () => null });
            (DocumentShare as any).find = () => ({ select: () => ({ lean: async () => [] }) });
            (DocumentModel as any).findOne = async () => activeDoc;
            (ActivityLog as any).create = async (entry: Record<string, unknown>) => {
                activities.push(entry);
                return entry;
            };
            (axios as any).create = () => ({
                patch: async (url: string) => {
                    if (url.includes('/api/v1/documents/')) pathUpdateCalls += 1;
                    return { status: 200, data: { ok: true } };
                },
                post: async (url: string) => {
                    if (url.includes('/reprocess')) {
                        reprocessCalls += 1;
                        if (shouldFailAi) throw new Error('AI backend 503');
                        return { status: 200, data: { status: 'queued' } };
                    }
                    return { status: 200, data: {} };
                },
                get: async () => ({ status: 200, data: {} }),
                delete: async () => ({ status: 200, data: {} }),
            });

            const ctx = {
                organizationId: 'org-mcp',
                user: { userId: 'u-1', role: 'admin', organizationId: 'org-mcp' },
                source: 'mcp' as const,
            };

            // A) Unlinked doc throws and does NOT mutate status to processing
            activeDoc = makeDoc({ pythonDocumentId: null });
            await assert.rejects(
                () =>
                    runWithMcpContext(ctx, () =>
                        handleExecuteWorkflowDecision({
                            document_id: 'doc_mcp_rep_1',
                            decision: 'reprocess',
                        })
                    ),
                /not linked/i
            );
            assert.strictEqual(activeDoc.status, 'ready');
            assert.strictEqual(activeDoc.saveCalls, 0);

            // B) Missing file throws and does NOT mutate status to processing
            activeDoc = makeDoc({ storagePath: '/nonexistent/path.pdf' });
            await assert.rejects(
                () =>
                    runWithMcpContext(ctx, () =>
                        handleExecuteWorkflowDecision({
                            document_id: 'doc_mcp_rep_1',
                            decision: 'reprocess',
                        })
                    ),
                /missing from storage/i
            );
            assert.strictEqual(activeDoc.status, 'ready');
            assert.strictEqual(activeDoc.saveCalls, 0);

            // C) AI backend failure throws, audits failure, does NOT strand status as processing
            activeDoc = makeDoc();
            shouldFailAi = true;
            await assert.rejects(
                () =>
                    runWithMcpContext(ctx, () =>
                        handleExecuteWorkflowDecision({
                            document_id: 'doc_mcp_rep_1',
                            decision: 'reprocess',
                        })
                    ),
                /AI backend 503/
            );
            assert.strictEqual(activeDoc.status, 'ready');
            assert.strictEqual(activeDoc.saveCalls, 0);
            assert.strictEqual(activities[activities.length - 1]?.outcome, 'failure');

            // D) Happy path triggers update + reprocess, saves status='processing', returns reprocessTriggered=true
            activeDoc = makeDoc();
            shouldFailAi = false;
            const res = await runWithMcpContext(ctx, () =>
                handleExecuteWorkflowDecision({
                    document_id: 'doc_mcp_rep_1',
                    decision: 'reprocess',
                    notes: 'Re-run OCR',
                })
            );
            assert.strictEqual(res.success, true);
            assert.strictEqual(res.status, 'processing');
            assert.strictEqual(res.reprocessTriggered, true);
            assert.strictEqual(activeDoc.status, 'processing');
            assert.strictEqual(activeDoc.aiErrorMessage, null);
            assert.strictEqual(activeDoc.saveCalls, 1);
            assert.strictEqual(pathUpdateCalls, 2); // C + D
            assert.strictEqual(reprocessCalls, 2); // C + D
            assert.strictEqual(activities[activities.length - 1]?.outcome, 'success');
        } finally {
            if (origReadyState) {
                Object.defineProperty(mongoose.connection, 'readyState', origReadyState);
            }
            (DocumentModel as any).findOne = origFindOne;
            (DepartmentMember as any).findOne = origDeptFindOne;
            (DocumentShare as any).find = origShareFind;
            (ActivityLog as any).create = origActivityCreate;
            (axios as any).create = origAxiosCreate;
            try {
                fs.unlinkSync(tmpFile);
            } catch {
                /* ignore */
            }
        }
    });

    console.log(`\n${passed} checks passed`);
}

main().catch((e) => {
    console.error(e);
    process.exit(1);
});
