/**
 * Tests for Step 9 — Cross-Agent Delegation + HR Calendar + Legal Playbook & Reminders.
 *
 * Run: npx tsx --tsconfig tsconfig.json src/scripts/testStep9Actions.ts
 */
import 'dotenv/config';
import assert from 'assert';
import http from 'http';
import mongoose from 'mongoose';
import DocumentModel from '../models/Document';
import AgentTrigger from '../models/AgentTrigger';
import AgentRun from '../models/AgentRun';
import PendingApproval from '../models/PendingApproval';
import ApiKey from '../models/ApiKey';
import User from '../models/User';
import IdempotencyLedger from '../models/IdempotencyLedger';
import ActivityLog from '../models/ActivityLog';
import {
    checkCalendarAvailability,
    computeFreeSlots,
    scheduleCalendarInterview,
    type CalendarClientLike,
} from '../services/hrCalendarService';
import {
    createContractRenewalReminders,
    runLegalClauseChecklist,
} from '../services/legalActionService';
import { getTool, getToolsForAgent } from '../agentRuntime/toolRegistry';
import { runAgentLoop } from '../agentRuntime/runtime';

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
    console.log('=== Step 9 Cross-Agent Delegation, HR Calendar & Legal Tests ===\n');

    await check('Tool registry scoping & risk tiers for Step 9 tools', () => {
        const finance = new Set(getToolsForAgent('finance_agent').map((t) => t.name));
        const hr = new Set(getToolsForAgent('hr_agent').map((t) => t.name));
        const legal = new Set(getToolsForAgent('legal_agent').map((t) => t.name));

        assert.ok(finance.has('agent.delegate'));
        assert.ok(!finance.has('hr.schedule_interview'));
        assert.ok(hr.has('hr.check_calendar_availability'));
        assert.ok(hr.has('hr.schedule_interview'));
        assert.ok(hr.has('hr.create_onboarding_checklist'));
        assert.strictEqual(getTool('hr.schedule_interview')?.riskTier, 'high_risk');
        assert.ok(legal.has('legal.export_redline_checklist'));
        assert.ok(legal.has('legal.create_renewal_reminders'));
    });

    await check('HR Google Calendar free/busy merging, slot suggestions & interview invite', async () => {
        const slots = computeFreeSlots({
            timeMin: '2026-12-22T09:00:00.000Z',
            timeMax: '2026-12-22T13:00:00.000Z',
            busy: [
                { start: '2026-12-22T09:00:00.000Z', end: '2026-12-22T10:30:00.000Z' },
                { start: '2026-12-22T10:00:00.000Z', end: '2026-12-22T11:00:00.000Z' }, // overlap
            ],
            slotMinutes: 60,
        });
        assert.strictEqual(slots.length, 2);
        assert.strictEqual(slots[0].start, '2026-12-22T11:00:00.000Z');
        assert.strictEqual(slots[1].start, '2026-12-22T12:00:00.000Z');

        let inserted: Record<string, unknown> | null = null;
        const fakeCal: CalendarClientLike = {
            freebusy: {
                query: async () => ({
                    data: {
                        calendars: {
                            'hm@acme.example': {
                                busy: [{ start: '2026-12-22T09:00:00.000Z', end: '2026-12-22T10:00:00.000Z' }],
                            },
                        },
                    },
                }),
            },
            events: {
                insert: async (params) => {
                    inserted = params.requestBody;
                    return {
                        data: {
                            id: 'evt_42',
                            htmlLink: 'https://calendar.google.com/event?eid=42',
                            hangoutLink: 'https://meet.google.com/abc-defg-hij',
                        },
                    };
                },
            },
        };

        const avail = await checkCalendarAvailability({
            calendar: fakeCal,
            calendarEmails: ['hm@acme.example'],
            timeMin: '2026-12-22T09:00:00.000Z',
            timeMax: '2026-12-22T12:00:00.000Z',
            slotMinutes: 45,
        });
        assert.ok(avail.suggestedSlots.length >= 2);
        assert.strictEqual(avail.suggestedSlots[0].start, '2026-12-22T10:00:00.000Z');

        const evt = await scheduleCalendarInterview({
            calendar: fakeCal,
            calendarId: 'primary',
            title: 'Senior Engineer Interview — Ali',
            startIso: '2026-12-22T10:00:00.000Z',
            endIso: '2026-12-22T10:45:00.000Z',
            attendeeEmails: ['ali@example.com', 'hm@acme.example'],
            addMeetLink: true,
        });
        assert.strictEqual(evt.eventId, 'evt_42');
        assert.strictEqual(evt.meetLink, 'https://meet.google.com/abc-defg-hij');
        assert.ok((inserted as any)?.conferenceData?.createRequest);
    });

    await check('Legal clause audit detects present, missing & high-risk clauses', () => {
        const sample = `
            This Agreement covers Confidentiality and Payment Terms (Net 30).
            The Vendor agrees to unlimited liability and this contract shall automatically renew for 1 year unless terminated.
            Governing Law shall be England & Wales.
        `;
        const audit = runLegalClauseChecklist(sample);
        assert.ok(audit.present.includes('Confidentiality / NDA'));
        assert.ok(audit.present.includes('Payment Terms'));
        assert.ok(audit.present.includes('Governing Law & Venue'));
        assert.ok(audit.missing.some((m) => m.clause === 'limitation_of_liability'));
        assert.ok(audit.missing.some((m) => m.clause === 'ip_ownership'));
        assert.ok(audit.risks.some((r) => r.id === 'unlimited_liability'));
        assert.ok(audit.risks.some((r) => r.id === 'evergreen_auto_renew'));
    });

    await check('Live MongoDB: agent.delegate links child run, blocks cycle/depth, and creates renewal reminders', async () => {
        const uri = process.env.MONGO_URI || process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017/visibility_docs_ai';
        await mongoose.connect(uri);
        const ts = Date.now();
        const orgId = `org_step9_${ts}`;
        const userId = `usr_step9_${ts}`;
        const docId = `doc_step9_${ts}`;
        let turn = 0;

        const llmHttp = http.createServer((req, res) => {
            req.on('data', () => {});
            req.on('end', () => {
                turn += 1;
                res.writeHead(200, { 'Content-Type': 'application/json' });
                if (turn === 1) {
                    res.end(JSON.stringify({ choices: [{ message: { content: '', tool_calls: [{ id: 'd1', type: 'function', function: { name: 'agent.delegate', arguments: JSON.stringify({ targetAgentId: 'legal_agent', goal: 'Audit payment terms and risk flags' }) } }] } }] }));
                } else if (turn === 2) {
                    res.end(JSON.stringify({ choices: [{ message: { content: '', tool_calls: [{ id: 'd2', type: 'function', function: { name: 'legal.export_redline_checklist', arguments: JSON.stringify({ documentId: docId }) } }] } }] }));
                } else if (turn === 3) {
                    res.end(JSON.stringify({ choices: [{ message: { content: 'Legal audit complete: Net 30 confirmed.' } }] }));
                } else {
                    res.end(JSON.stringify({ choices: [{ message: { content: 'Combined Finance + Legal result ready.' } }] }));
                }
            });
        });
        const llmPort = await new Promise<number>((r) =>
            llmHttp.listen(0, '127.0.0.1', () => r((llmHttp.address() as { port: number }).port))
        );

        try {
            await User.create({
                userId,
                username: `step9_${ts}`,
                fullName: 'Step 9 Admin',
                email: `step9_${ts}@example.com`,
                passwordHash: 'placeholder',
                accountType: 'enterprise',
                role: 'superAdmin',
                status: 'active',
                organizationId: orgId,
            });
            await ApiKey.create({
                keyId: `key_step9_${ts}`,
                organizationId: orgId,
                provider: 'custom',
                apiKey: 'mock-key',
                label: 'Step 9 Mock LLM',
                aiModel: 'mock-model',
                baseUrl: `http://127.0.0.1:${llmPort}/v1`,
                isActive: true,
                isPrimary: true,
                createdBy: userId,
            });
            await DocumentModel.create({
                documentId: docId,
                organizationId: orgId,
                uploadedBy: userId,
                originalFilename: 'msa_acme.pdf',
                storedFilename: `msa_acme_${ts}.pdf`,
                mimeType: 'application/pdf',
                sizeBytes: 1024,
                storagePath: '/tmp/nonexistent_step9.pdf',
                classification: 'contract',
                status: 'ready',
                metadata: {
                    rawText: 'Confidentiality. Payment terms: Net 30. Termination requires 30 days notice.',
                },
            });

            const user = { userId, role: 'superAdmin', organizationId: orgId, permissions: {} } as any;
            const parent = await runAgentLoop({
                user,
                agentId: 'finance_agent',
                message: 'Check contract terms with Legal before payment',
            });
            assert.strictEqual(parent.status, 'completed');
            const childRuns = await AgentRun.find({ organizationId: orgId, 'metadata.parentRunId': parent.runId }).lean();
            assert.strictEqual(childRuns.length, 1);
            assert.strictEqual(childRuns[0].agentId, 'legal_agent');
            assert.strictEqual(childRuns[0].metadata?.delegationDepth, 1);

            // Cycle & depth guards on agent.delegate tool directly
            const delegateTool = getTool('agent.delegate')!;
            await assert.rejects(
                () =>
                    delegateTool.execute(
                        { targetAgentId: 'finance_agent', goal: 'Loop back' },
                        {
                            user,
                            organizationId: orgId,
                            agentId: 'legal_agent',
                            runId: 'r_cyc',
                            delegationDepth: 1,
                            delegationChain: ['finance_agent', 'legal_agent'],
                        }
                    ),
                /cycle blocked/i
            );
            await assert.rejects(
                () =>
                    delegateTool.execute(
                        { targetAgentId: 'compliance_agent', goal: 'Too deep' },
                        {
                            user,
                            organizationId: orgId,
                            agentId: 'legal_agent',
                            runId: 'r_dep',
                            delegationDepth: 2,
                            delegationChain: ['finance_agent', 'legal_agent'],
                        }
                    ),
                /depth limit/i
            );

            // Renewal reminders create real AgentTrigger rows (shadowMode: true)
            const futureExpiry = new Date(Date.now() + 120 * 86_400_000).toISOString().slice(0, 10);
            const rem = await createContractRenewalReminders(user, orgId, {
                documentId: docId,
                contractTitle: 'Acme MSA',
                expiryDate: futureExpiry,
                reminderDays: [90, 60, 30],
            });
            assert.strictEqual(rem.createdCount, 3);
            const triggers = await AgentTrigger.find({ organizationId: orgId }).lean();
            assert.strictEqual(triggers.length, 3);
            assert.ok(triggers.every((t) => t.shadowMode === true));
        } finally {
            await AgentTrigger.deleteMany({ organizationId: orgId });
            await AgentRun.deleteMany({ organizationId: orgId });
            await PendingApproval.deleteMany({ organizationId: orgId });
            await IdempotencyLedger.deleteMany({ organizationId: orgId });
            await ActivityLog.deleteMany({ organizationId: orgId });
            await DocumentModel.deleteMany({ organizationId: orgId });
            await ApiKey.deleteMany({ organizationId: orgId });
            await User.deleteMany({ organizationId: orgId });
            await new Promise<void>((r) => llmHttp.close(() => r()));
            await mongoose.disconnect();
        }
    });

    console.log(`\nPassed ${passed} test(s).`);
}

main().catch((err) => {
    console.error(err);
    process.exit(1);
});
