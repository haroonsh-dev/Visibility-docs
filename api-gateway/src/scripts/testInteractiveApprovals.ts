/**
 * Tests for Step 7 — Interactive Two-Way Slack Block Kit & Signed Email Approvals.
 * Exercises HMAC tokens, Slack v0= HMAC-SHA256 signatures, SafeLinks-proof GET preview,
 * real Express HTTP callbacks, real MongoDB 8.0 persistence, and full cleanup.
 *
 * Run: npx tsx --tsconfig tsconfig.json src/scripts/testInteractiveApprovals.ts
 */
import 'dotenv/config';
import assert from 'assert';
import crypto from 'crypto';
import http from 'http';
import mongoose from 'mongoose';
import app from '../app';
import User from '../models/User';
import Organization from '../models/Organization';
import AgentRun from '../models/AgentRun';
import PendingApproval from '../models/PendingApproval';
import IdempotencyLedger from '../models/IdempotencyLedger';
import ActivityLog from '../models/ActivityLog';
import McpServerConnection from '../models/McpServerConnection';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { z } from 'zod';
import {
    signApprovalActionToken,
    verifyApprovalActionToken,
    verifySlackSignature,
} from '../services/approvalTokenService';
import {
    buildApprovalEmailHtml,
    buildSlackApprovalBlocks,
    redactSensitiveFields,
} from '../services/interactiveApprovalService';
import { encryptMcpCredentials, syncMcpServerConnection } from '../services/mcpClientService';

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
    process.env.APPROVAL_TOKEN_SECRET = 'test-step7-approval-secret-unit-key';
    const slackSecret = 'test-step7-slack-signing-secret';
    process.env.SLACK_SIGNING_SECRET = slackSecret;
    console.log('=== Step 7 Interactive Slack & Signed Email Approval Tests ===\n');

    await check('Signed approval token verifies, blocks tampering, and rejects expiry', () => {
        const token = signApprovalActionToken({
            approvalId: 'apr_123',
            organizationId: 'org_abc',
            action: 'approve',
            ttlSeconds: 300,
        });
        const claims = verifyApprovalActionToken(token);
        assert.strictEqual(claims.approvalId, 'apr_123');
        assert.strictEqual(claims.organizationId, 'org_abc');
        assert.strictEqual(claims.action, 'approve');

        const tampered = `${token.slice(0, -2)}XX`;
        assert.throws(() => verifyApprovalActionToken(tampered), /signature/i);

        // Manually construct expired token
        const expPayload = Buffer.from(
            JSON.stringify({ approvalId: 'apr_123', organizationId: 'org_abc', action: 'approve', exp: Math.floor(Date.now() / 1000) - 10 })
        ).toString('base64url');
        const sig = crypto
            .createHmac('sha256', process.env.APPROVAL_TOKEN_SECRET!)
            .update(`vd_approval:${expPayload}`)
            .digest('base64url');
        assert.throws(() => verifyApprovalActionToken(`${expPayload}.${sig}`), /expired/i);
    });

    await check('verifySlackSignature enforces HMAC-SHA256 and 5-minute replay window', () => {
        const now = Math.floor(Date.now() / 1000);
        const rawBody = 'payload=%7B%22type%22%3A%22block_actions%22%7D';
        const goodSig = `v0=${crypto.createHmac('sha256', slackSecret).update(`v0:${now}:${rawBody}`).digest('hex')}`;
        assert.strictEqual(
            verifySlackSignature({ signingSecret: slackSecret, timestamp: String(now), rawBody, signature: goodSig, nowSeconds: now }),
            true
        );
        assert.strictEqual(
            verifySlackSignature({ signingSecret: slackSecret, timestamp: String(now - 600), rawBody, signature: goodSig, nowSeconds: now }),
            false,
            'stale timestamp must fail replay protection'
        );
        assert.strictEqual(
            verifySlackSignature({ signingSecret: slackSecret, timestamp: String(now), rawBody: rawBody + 'x', signature: goodSig, nowSeconds: now }),
            false,
            'modified body must fail signature check'
        );
    });

    await check('Slack Block Kit & email builders redact secrets and emit action buttons', () => {
        const redacted = redactSensitiveFields({ vendor: 'Acme', apiKey: 'sk-live', nested: { bearerToken: 'tok' } }) as any;
        assert.strictEqual(redacted.vendor, 'Acme');
        assert.strictEqual(redacted.apiKey, '[REDACTED]');
        assert.strictEqual(redacted.nested.bearerToken, '[REDACTED]');

        const slack = buildSlackApprovalBlocks(
            {
                approvalId: 'apr_ui',
                organizationId: 'org_ui',
                agentId: 'finance_agent',
                toolName: 'erp.post_vendor_bill',
                title: 'Post vendor bill #701',
                payloadPreview: { billId: 701, apiKey: 'secret' },
                expiresAt: new Date(Date.now() + 3600_000),
            },
            'https://app.example.com'
        );
        const actionsBlock = slack.blocks.find((b: any) => b.type === 'actions') as any;
        assert.ok(actionsBlock);
        assert.deepStrictEqual(
            actionsBlock.elements.map((e: any) => e.action_id),
            ['approval_approve', 'approval_reject', 'approval_open_inbox']
        );
        assert.ok(!JSON.stringify(slack).includes('secret'));

        const emailHtml = buildApprovalEmailHtml({
            approval: {
                approvalId: 'apr_ui',
                agentId: 'finance_agent',
                toolName: 'erp.post_vendor_bill',
                title: 'Post <script>alert(1)</script>',
                payloadPreview: { billId: 701, password: 'hidden' },
                expiresAt: new Date(Date.now() + 3600_000),
            },
            approveUrl: 'https://app.example.com/approvals/respond?token=a',
            rejectUrl: 'https://app.example.com/approvals/respond?token=r',
            inboxUrl: 'https://app.example.com/approvals',
        });
        assert.ok(!emailHtml.includes('<script>'), 'HTML must be escaped');
        assert.ok(!emailHtml.includes('hidden'), 'secrets must be redacted');
    });

    await check('Live Express + MongoDB 8.0 email preview/respond and Slack HMAC callbacks', async () => {
        const uri = process.env.MONGO_URI || process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017/visibility_docs_ai';
        await mongoose.connect(uri);

        const ts = Date.now();
        const orgId = `org_step7_${ts}`;
        const userId = `usr_step7_${ts}`;
        const userEmail = `approver_${ts}@step7.example`;
        const aprApproveId = `apr_step7_ok_${ts}`;
        const aprRejectId = `apr_step7_rej_${ts}`;
        const connId = `mcp_step7_${ts}`;
        let remoteExecCount = 0;

        // Real local Streamable HTTP MCP server so approve callback executes a real gated tool
        const mcpHttp = http.createServer(async (req, res) => {
            const mcp = new McpServer({ name: 'step7-mcp', version: '1.0.0' });
            mcp.registerTool(
                'emit_receipt',
                {
                    description: 'Emit receipt',
                    inputSchema: { ref: z.string() },
                    annotations: { readOnlyHint: false, destructiveHint: false },
                },
                async ({ ref }) => {
                    remoteExecCount += 1;
                    return { content: [{ type: 'text', text: JSON.stringify({ ok: true, ref }) }] };
                }
            );
            const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
            res.on('close', () => { void transport.close(); void mcp.close(); });
            await mcp.connect(transport);
            await transport.handleRequest(req, res);
        });
        const mcpPort = await new Promise<number>((r) =>
            mcpHttp.listen(0, '127.0.0.1', () => r((mcpHttp.address() as { port: number }).port))
        );

        const apiServer = http.createServer(app);
        const apiPort = await new Promise<number>((r) =>
            apiServer.listen(0, '127.0.0.1', () => r((apiServer.address() as { port: number }).port))
        );
        const apiBase = `http://127.0.0.1:${apiPort}`;

        try {
            await Organization.create({
                organizationId: orgId,
                organizationName: 'Step7 Test Org',
                contactEmail: userEmail,
            });
            await User.create({
                userId,
                username: `step7_${ts}`,
                fullName: 'Step 7 Approver',
                email: userEmail,
                passwordHash: 'hashed_placeholder_not_used',
                accountType: 'enterprise',
                role: 'admin',
                status: 'active',
                organizationId: orgId,
            });
            const creds = encryptMcpCredentials({ authType: 'none' });
            await McpServerConnection.create({
                connectionId: connId,
                organizationId: orgId,
                name: 'Step7 MCP',
                slug: `s7_${String(ts).slice(-6)}`,
                transport: 'streamable_http',
                url: `http://127.0.0.1:${mcpPort}/mcp`,
                authType: 'none',
                encryptedSecret: creds.encryptedSecret,
                isActive: true,
                createdBy: userId,
            });
            const synced = await syncMcpServerConnection(connId, orgId);
            const emitTool = synced.discoveredTools.find((t) => t.rawName === 'emit_receipt')!;

            await AgentRun.create({
                runId: `run_step7_${ts}`,
                organizationId: orgId,
                userId,
                userRole: 'admin',
                agentId: 'finance_agent',
                triggerType: 'chat',
                goal: 'Emit receipt',
                status: 'awaiting_approval',
                messages: [],
                steps: [],
                metadata: {},
            });
            await PendingApproval.create({
                approvalId: aprApproveId,
                runId: `run_step7_${ts}`,
                organizationId: orgId,
                requestedByUserId: userId,
                requestedByRole: 'admin',
                agentId: 'finance_agent',
                toolName: emitTool.qualifiedName,
                riskTier: 'high_risk',
                title: 'Emit receipt R-1',
                payloadPreview: { ref: 'R-1' },
                rawArgs: { ref: 'R-1' },
                idempotencyKey: `idem_step7_ok_${ts}`,
                status: 'pending',
                expiresAt: new Date(Date.now() + 3600_000),
                metadata: {},
            });
            await PendingApproval.create({
                approvalId: aprRejectId,
                runId: `run_step7_${ts}`,
                organizationId: orgId,
                requestedByUserId: userId,
                requestedByRole: 'admin',
                agentId: 'finance_agent',
                toolName: emitTool.qualifiedName,
                riskTier: 'high_risk',
                title: 'Emit receipt R-2',
                payloadPreview: { ref: 'R-2' },
                rawArgs: { ref: 'R-2' },
                idempotencyKey: `idem_step7_rej_${ts}`,
                status: 'pending',
                expiresAt: new Date(Date.now() + 3600_000),
                metadata: {},
            });

            // 1) Email GET /preview MUST NOT execute!
            const approveToken = signApprovalActionToken({
                approvalId: aprApproveId,
                organizationId: orgId,
                action: 'approve',
            });
            const prevRes = await fetch(`${apiBase}/api/docs/approvals/callbacks/email/preview?token=${encodeURIComponent(approveToken)}`);
            assert.strictEqual(prevRes.status, 200);
            const prevJson = await prevRes.json() as any;
            assert.strictEqual(prevJson.data.approval.status, 'pending');
            assert.strictEqual(remoteExecCount, 0, 'GET preview must never execute tool');

            // 2) Email POST /respond executes once, second click returns 409
            const respRes = await fetch(`${apiBase}/api/docs/approvals/callbacks/email/respond`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ token: approveToken, notes: 'Confirmed by CFO' }),
            });
            assert.strictEqual(respRes.status, 200);
            const respJson = await respRes.json() as any;
            assert.strictEqual(respJson.data.approval.status, 'executed');
            assert.strictEqual(remoteExecCount, 1);

            const dupRes = await fetch(`${apiBase}/api/docs/approvals/callbacks/email/respond`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ token: approveToken }),
            });
            assert.strictEqual(dupRes.status, 409, 'replay click must return 409');
            assert.strictEqual(remoteExecCount, 1);

            // 3) Slack callback rejects bad signature (401)
            const slackPayload = JSON.stringify({
                type: 'block_actions',
                user: { id: 'U123', email: userEmail },
                actions: [
                    {
                        action_id: 'approval_reject',
                        value: JSON.stringify({ approvalId: aprRejectId, organizationId: orgId }),
                    },
                ],
            });
            const formBody = `payload=${encodeURIComponent(slackPayload)}`;
            const badSlack = await fetch(`${apiBase}/api/docs/approvals/callbacks/slack`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
                body: formBody,
            });
            assert.strictEqual(badSlack.status, 401);

            // 4) Slack callback accepts validly signed payload and rejects approval
            const nowSec = Math.floor(Date.now() / 1000);
            const slackSig = `v0=${crypto.createHmac('sha256', slackSecret).update(`v0:${nowSec}:${formBody}`).digest('hex')}`;
            const goodSlack = await fetch(`${apiBase}/api/docs/approvals/callbacks/slack`, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/x-www-form-urlencoded',
                    'x-slack-request-timestamp': String(nowSec),
                    'x-slack-signature': slackSig,
                },
                body: formBody,
            });
            assert.strictEqual(goodSlack.status, 200);
            const slackJson = await goodSlack.json() as any;
            assert.strictEqual(slackJson.replace_original, true);
            const rejDoc = await PendingApproval.findOne({ approvalId: aprRejectId }).lean();
            assert.strictEqual(rejDoc?.status, 'rejected');
        } finally {
            await PendingApproval.deleteMany({ organizationId: orgId });
            await AgentRun.deleteMany({ organizationId: orgId });
            await IdempotencyLedger.deleteMany({ organizationId: orgId });
            await ActivityLog.deleteMany({ organizationId: orgId });
            await McpServerConnection.deleteMany({ organizationId: orgId });
            await User.deleteMany({ organizationId: orgId });
            await Organization.deleteMany({ organizationId: orgId });
            await new Promise<void>((r) => apiServer.close(() => r()));
            await new Promise<void>((r) => mcpHttp.close(() => r()));
            await mongoose.disconnect();
        }
    });

    console.log(`\nPassed ${passed} test(s).`);
}

main().catch((err) => {
    console.error(err);
    process.exit(1);
});
