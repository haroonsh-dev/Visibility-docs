/**
 * Tests for Step 5 — Visibility MCP Client + Tools & Stakes policy engine.
 * Spins up a real in-process Streamable HTTP MCP server on 127.0.0.1 to test
 * discovery, auth header injection, policy merging, and remote tool calls.
 *
 * Run: npx tsx --tsconfig tsconfig.json src/scripts/testMcpClient.ts
 */
import assert from 'assert';
import http from 'http';
import { z } from 'zod';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import {
    buildQualifiedToolName,
    callRemoteMcpTool,
    discoverToolsFromServer,
    encryptMcpCredentials,
    mergeDiscoveredToolsWithPolicies,
    policyToRiskTier,
    sanitizeJsonSchemaForLlm,
    slugifyServerName,
    validateMcpServerUrl,
    validateRequiredSchemaKeys,
} from '../services/mcpClientService';
import { decryptSecretJson, encryptSecretJson, maskSecretValue } from '../utils/secretBox';
import { toolToJsonSchema } from '../agentRuntime/toolRegistry';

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

async function startFixtureMcpServer(expectedToken: string) {
    const server = http.createServer(async (req, res) => {
        if (req.url !== '/mcp') {
            res.writeHead(404).end('not found');
            return;
        }
        const auth = req.headers.authorization || '';
        if (auth !== `Bearer ${expectedToken}`) {
            res.writeHead(401, { 'Content-Type': 'application/json' }).end(
                JSON.stringify({ error: 'unauthorized' })
            );
            return;
        }

        const mcp = new McpServer({ name: 'fixture-erp-mcp', version: '1.2.3' });
        mcp.registerTool(
            'lookup_vendor',
            {
                description: 'Look up a vendor record by name',
                inputSchema: { vendorName: z.string() },
                annotations: { readOnlyHint: true, destructiveHint: false },
            },
            async ({ vendorName }) => ({
                content: [{ type: 'text', text: JSON.stringify({ vendorName, id: 'V-100', active: true }) }],
            })
        );
        mcp.registerTool(
            'create_bill',
            {
                description: 'Create a vendor bill in ERP',
                inputSchema: { vendorId: z.string(), amount: z.number() },
                annotations: { readOnlyHint: false, destructiveHint: true },
            },
            async ({ vendorId, amount }) => {
                if (amount <= 0) {
                    return {
                        isError: true,
                        content: [{ type: 'text', text: 'Amount must be positive' }],
                    };
                }
                return {
                    content: [{ type: 'text', text: JSON.stringify({ billId: 'BILL-42', vendorId, amount }) }],
                };
            }
        );

        const transport = new StreamableHTTPServerTransport({
            sessionIdGenerator: undefined,
            enableJsonResponse: true,
        });
        res.on('close', () => {
            void transport.close();
            void mcp.close();
        });
        await mcp.connect(transport);
        await transport.handleRequest(req, res);
    });

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const addr = server.address() as { port: number };
    return {
        url: `http://127.0.0.1:${addr.port}/mcp`,
        close: () => new Promise<void>((resolve) => server.close(() => resolve())),
    };
}

async function main() {
    process.env.MCP_ENCRYPTION_KEY = 'test-mcp-encryption-key-unit-suite';
    console.log('=== Step 5 MCP Client & Tools & Stakes Tests ===\n');

    await check('AES-256-GCM secretBox encrypts, decrypts, masks, and detects tampering', () => {
        const blob = encryptSecretJson({ bearerToken: 'tok_super_secret_123456' });
        assert.ok(!blob.includes('tok_super_secret_123456'), 'plaintext must not appear in ciphertext');
        const roundTrip = decryptSecretJson(blob);
        assert.strictEqual(roundTrip.bearerToken, 'tok_super_secret_123456');
        assert.strictEqual(maskSecretValue('tok_super_secret_123456'), 'tok_****3456');
        assert.strictEqual(maskSecretValue('short'), '****');

        const parts = blob.split(':');
        const flipped = `${parts[0]}:${parts[1]}:${parts[2]}:${parts[3].slice(0, -2)}AA`;
        assert.throws(() => decryptSecretJson(flipped), 'tampered ciphertext must fail auth tag check');
    });

    await check('validateMcpServerUrl enforces SSRF & HTTPS guards', () => {
        assert.doesNotThrow(() => validateMcpServerUrl('https://mcp.linear.app/mcp'));
        assert.doesNotThrow(() => validateMcpServerUrl('http://127.0.0.1:8080/mcp'));
        assert.throws(() => validateMcpServerUrl('http://169.254.169.254/latest/meta-data/'));
        assert.throws(() => validateMcpServerUrl('https://metadata.google.internal/mcp'));
        assert.throws(() => validateMcpServerUrl('http://10.0.0.5/mcp'));
        assert.throws(() => validateMcpServerUrl('https://192.168.1.20/mcp'));
        assert.throws(() => validateMcpServerUrl('http://example.com/mcp'));
        assert.throws(() => validateMcpServerUrl('file:///etc/passwd'));
    });

    await check('buildQualifiedToolName and policyToRiskTier normalize safely', () => {
        assert.strictEqual(slugifyServerName('QuickBooks Online!'), 'quickbooks_online');
        const q1 = buildQualifiedToolName('qb', 'invoices.create');
        assert.match(q1, /^[a-zA-Z0-9_-]{1,64}$/);
        const longName = 'a_very_long_remote_tool_name_that_exceeds_sixty_four_characters_easily';
        const qLong = buildQualifiedToolName('enterprise_erp_prod', longName);
        assert.ok(qLong.length <= 64, `qualified name must be <= 64 chars (got ${qLong.length})`);
        assert.match(qLong, /^[a-zA-Z0-9_-]{1,64}$/);

        assert.strictEqual(policyToRiskTier('auto'), 'read');
        assert.strictEqual(policyToRiskTier('auto_audit'), 'low_risk_mutate');
        assert.strictEqual(policyToRiskTier('require_approval'), 'high_risk');
    });

    await check('Real Streamable HTTP MCP discovery, policy merge, and tool execution', async () => {
        const token = 'vd_test_bearer_99887766';
        const fixture = await startFixtureMcpServer(token);
        try {
            const { encryptedSecret, secretHint } = encryptMcpCredentials({
                authType: 'bearer',
                bearerToken: token,
            });
            assert.strictEqual(secretHint, 'vd_t****7766');
            const conn = {
                url: fixture.url,
                transport: 'streamable_http' as const,
                authType: 'bearer' as const,
                encryptedSecret,
                slug: 'erp_fixture',
                name: 'ERP Fixture',
            };

            const discovery = await discoverToolsFromServer(conn, 5000);
            assert.strictEqual(discovery.serverInfo?.name, 'fixture-erp-mcp');
            assert.strictEqual(discovery.tools.length, 2);

            const merged = mergeDiscoveredToolsWithPolicies([], discovery.tools);
            const lookup = merged.find((t) => t.rawName === 'lookup_vendor');
            const create = merged.find((t) => t.rawName === 'create_bill');
            assert.strictEqual(lookup?.policy, 'auto', 'readOnlyHint tool defaults to auto');
            assert.strictEqual(create?.policy, 'require_approval', 'write/destructive tool defaults to require_approval');

            // Re-sync preserves admin edits
            lookup!.policy = 'auto_audit';
            lookup!.allowedAgents = ['finance_agent'];
            const resynced = mergeDiscoveredToolsWithPolicies(merged, discovery.tools);
            assert.strictEqual(resynced.find((t) => t.rawName === 'lookup_vendor')?.policy, 'auto_audit');
            assert.deepStrictEqual(
                resynced.find((t) => t.rawName === 'lookup_vendor')?.allowedAgents,
                ['finance_agent']
            );

            // Missing required key validation
            const schema = sanitizeJsonSchemaForLlm(create!.inputSchema);
            assert.deepStrictEqual(validateRequiredSchemaKeys(schema, { vendorId: 'V-100' }), ['amount']);
            assert.deepStrictEqual(validateRequiredSchemaKeys(schema, { vendorId: 'V-100', amount: 50 }), []);

            // toolToJsonSchema strips $schema and keeps raw MCP schema
            const llmSchema = toolToJsonSchema({
                name: create!.qualifiedName,
                description: create!.description,
                agentIds: ['finance_agent'],
                riskTier: 'high_risk',
                schema: z.record(z.string(), z.unknown()),
                jsonSchema: { $schema: 'http://json-schema.org/draft-07/schema#', ...schema },
                preview: () => ({ title: 't', summary: {} }),
                execute: async () => ({ summary: 'ok', data: {} }),
            });
            assert.ok(!('$schema' in llmSchema));
            assert.ok((llmSchema.properties as Record<string, unknown>)?.vendorId);

            // Call read-only remote tool
            const readRes = await callRemoteMcpTool(conn, 'lookup_vendor', { vendorName: 'Acme Corp' }, 5000);
            assert.ok(readRes.text.includes('V-100'));

            // Call write tool with valid args
            const writeRes = await callRemoteMcpTool(
                conn,
                'create_bill',
                { vendorId: 'V-100', amount: 250 },
                5000
            );
            assert.ok(writeRes.text.includes('BILL-42'));

            // isError: true throws so runtime lets LLM self-correct
            await assert.rejects(
                () => callRemoteMcpTool(conn, 'create_bill', { vendorId: 'V-100', amount: -5 }, 5000),
                /Amount must be positive/
            );

            // Wrong token fails closed with 401
            const badCreds = encryptMcpCredentials({ authType: 'bearer', bearerToken: 'wrong-token' });
            await assert.rejects(() =>
                discoverToolsFromServer({ ...conn, encryptedSecret: badCreds.encryptedSecret }, 5000)
            );
        } finally {
            await fixture.close();
        }
    });

    console.log(`\nPassed ${passed} test(s).`);
}

main().catch((err) => {
    console.error(err);
    process.exit(1);
});
