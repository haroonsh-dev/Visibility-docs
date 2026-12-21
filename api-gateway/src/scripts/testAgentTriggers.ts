/**
 * Tests for Step 8 — AgentTrigger Cron & Event Engine + Shadow / Dry-Run Mode.
 *
 * Run: npx tsx --tsconfig tsconfig.json src/scripts/testAgentTriggers.ts
 */
import 'dotenv/config';
import assert from 'assert';
import http from 'http';
import mongoose from 'mongoose';
import AgentTrigger from '../models/AgentTrigger';
import AgentRun from '../models/AgentRun';
import PendingApproval from '../models/PendingApproval';
import ApiKey from '../models/ApiKey';
import User from '../models/User';
import IdempotencyLedger from '../models/IdempotencyLedger';
import ActivityLog from '../models/ActivityLog';
import {
    buildTriggerGoal,
    computeNextTriggerRunAt,
    dispatchDocumentProcessedTriggers,
    runDueAgentTriggers,
} from '../services/agentTriggerService';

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
    console.log('=== Step 8 AgentTrigger & Shadow Mode Tests ===\n');

    await check('computeNextTriggerRunAt handles hourly, daily, and weekly UTC schedules', () => {
        const base = new Date('2026-12-21T07:30:00.000Z'); // Monday
        const hourly = computeNextTriggerRunAt({ schedule: 'hourly' }, base);
        assert.strictEqual(hourly.toISOString(), '2026-12-21T08:00:00.000Z');

        const dailyLater = computeNextTriggerRunAt({ schedule: 'daily', runAtUtc: '09:15' }, base);
        assert.strictEqual(dailyLater.toISOString(), '2026-12-21T09:15:00.000Z');

        const dailyNextDay = computeNextTriggerRunAt({ schedule: 'daily', runAtUtc: '06:00' }, base);
        assert.strictEqual(dailyNextDay.toISOString(), '2026-12-22T06:00:00.000Z');

        const weeklyWed = computeNextTriggerRunAt({ schedule: 'weekly', runAtUtc: '08:00', dayOfWeek: 3 }, base);
        assert.strictEqual(weeklyWed.toISOString(), '2026-12-23T08:00:00.000Z');

        const weeklyNextMon = computeNextTriggerRunAt({ schedule: 'weekly', runAtUtc: '06:00', dayOfWeek: 1 }, base);
        assert.strictEqual(weeklyNextMon.toISOString(), '2026-12-28T06:00:00.000Z');
    });

    await check('buildTriggerGoal interpolates document event placeholders safely', () => {
        const msg = buildTriggerGoal('Inspect {{documentId}} ({{filename}}, type={{classification}})', {
            documentId: 'doc_42',
            filename: 'inv_42.pdf',
            classification: 'invoice',
        });
        assert.strictEqual(msg, 'Inspect doc_42 (inv_42.pdf, type=invoice)');
    });

    await check('Live MongoDB: scheduled shadow trigger skips T3 writes & doc event filters classification', async () => {
        const uri = process.env.MONGO_URI || process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017/visibility_docs_ai';
        await mongoose.connect(uri);

        const ts = Date.now();
        const orgId = `org_step8_${ts}`;
        const userId = `usr_step8_${ts}`;
        let llmCalls = 0;

        const llmHttp = http.createServer((req, res) => {
            req.on('data', () => {});
            req.on('end', () => {
                llmCalls += 1;
                res.writeHead(200, { 'Content-Type': 'application/json' });
                if (llmCalls === 1) {
                    // Try calling a Tier-3 write tool while in Shadow Mode
                    res.end(
                        JSON.stringify({
                            choices: [
                                {
                                    message: {
                                        content: '',
                                        tool_calls: [
                                            {
                                                id: 'sh1',
                                                type: 'function',
                                                function: {
                                                    name: 'erp.post_vendor_bill',
                                                    arguments: JSON.stringify({ billId: 999 }),
                                                },
                                            },
                                        ],
                                    },
                                },
                            ],
                        })
                    );
                } else {
                    res.end(
                        JSON.stringify({
                            choices: [{ message: { content: 'Shadow recommendation logged: would post bill #999.' } }],
                        })
                    );
                }
            });
        });
        const llmPort = await new Promise<number>((r) =>
            llmHttp.listen(0, '127.0.0.1', () => r((llmHttp.address() as { port: number }).port))
        );

        try {
            await User.create({
                userId,
                username: `step8_${ts}`,
                fullName: 'Step 8 Admin',
                email: `step8_${ts}@example.com`,
                passwordHash: 'placeholder',
                accountType: 'enterprise',
                role: 'superAdmin',
                status: 'active',
                organizationId: orgId,
            });
            await ApiKey.create({
                keyId: `key_step8_${ts}`,
                organizationId: orgId,
                provider: 'custom',
                apiKey: 'mock-key',
                label: 'Step 8 Mock LLM',
                aiModel: 'mock-model',
                baseUrl: `http://127.0.0.1:${llmPort}/v1`,
                isActive: true,
                isPrimary: true,
                createdBy: userId,
            });

            // 1) Due scheduled trigger in shadowMode=true
            const schedId = `trg_sched_${ts}`;
            await AgentTrigger.create({
                triggerId: schedId,
                organizationId: orgId,
                name: 'Overdue AP Shadow',
                agentId: 'finance_agent',
                triggerType: 'schedule',
                schedule: 'daily',
                runAtUtc: '08:00',
                goalPrompt: 'Review AP and post bill 999',
                shadowMode: true,
                isActive: true,
                nextRunAt: new Date(Date.now() - 60_000),
                createdBy: userId,
            });

            const stats = await runDueAgentTriggers(new Date());
            assert.ok(stats.claimed >= 1);

            const afterSched = await AgentTrigger.findOne({ triggerId: schedId }).lean();
            assert.strictEqual(afterSched?.lastStatus, 'shadow_ok');
            assert.strictEqual(afterSched?.runCount, 1);
            assert.ok(afterSched?.nextRunAt && new Date(afterSched.nextRunAt).getTime() > Date.now());

            // Must NOT have created any PendingApproval in Shadow Mode
            const approvals = await PendingApproval.countDocuments({ organizationId: orgId });
            assert.strictEqual(approvals, 0, 'Shadow mode must never create PendingApproval');
            const runDoc = await AgentRun.findOne({ runId: afterSched?.lastRunId }).lean();
            assert.strictEqual(runDoc?.metadata?.shadowMode, true);
            assert.ok(runDoc?.steps?.some((s) => s.toolName === 'erp.post_vendor_bill' && s.status === 'skipped'));

            // 2) Document processed trigger filters classification
            const docTrigId = `trg_doc_${ts}`;
            await AgentTrigger.create({
                triggerId: docTrigId,
                organizationId: orgId,
                name: 'On Invoice Only',
                agentId: 'finance_agent',
                triggerType: 'on_document_processed',
                documentClassifications: ['invoice'],
                goalPrompt: 'Check {{documentId}} {{filename}}',
                shadowMode: true,
                isActive: true,
                createdBy: userId,
            });

            const ignored = await dispatchDocumentProcessedTriggers(
                { documentId: 'doc_cv', originalFilename: 'alice.pdf', classification: 'resume' },
                orgId
            );
            assert.strictEqual(ignored, 0, 'resume must not fire invoice trigger');

            const fired = await dispatchDocumentProcessedTriggers(
                { documentId: 'doc_inv', originalFilename: 'inv.pdf', classification: 'invoice' },
                orgId
            );
            assert.strictEqual(fired, 1, 'invoice must fire invoice trigger');
        } finally {
            await AgentTrigger.deleteMany({ organizationId: orgId });
            await AgentRun.deleteMany({ organizationId: orgId });
            await PendingApproval.deleteMany({ organizationId: orgId });
            await IdempotencyLedger.deleteMany({ organizationId: orgId });
            await ActivityLog.deleteMany({ organizationId: orgId });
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
