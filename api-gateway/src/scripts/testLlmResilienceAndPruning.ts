/**
 * Deterministic verification for LLM timeout/retry resilience & active-provider tool pruning.
 * Run: cd api-gateway && npx tsx src/scripts/testLlmResilienceAndPruning.ts
 */
import assert from 'assert';
import http from 'http';
import { callLlmWithTools } from '../agentRuntime/llmProviderAdapter';
import {
    filterToolsByActiveProviders,
    getToolsForAgent,
    toolToLlmSpec,
} from '../agentRuntime/toolRegistry';
import type { ProviderCandidate } from '../agentRuntime/types';

async function withMockLlm(
    handler: (req: http.IncomingMessage, res: http.ServerResponse, count: number) => void,
    fn: (baseUrl: string, getCount: () => number) => Promise<void>
) {
    let count = 0;
    const server = http.createServer((req, res) => {
        count++;
        handler(req, res, count);
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const addr = server.address();
    if (!addr || typeof addr === 'string') throw new Error('Mock LLM failed to bind');
    try {
        await fn(`http://127.0.0.1:${addr.port}`, () => count);
    } finally {
        await new Promise<void>((resolve) => server.close(() => resolve()));
    }
}

async function main() {
    let passed = 0;

    // 1. Transient 503 on attempt 1 -> succeeds on attempt 2
    await withMockLlm(
        (_req, res, count) => {
            if (count === 1) {
                res.writeHead(503, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ error: { message: 'Model overloaded' } }));
                return;
            }
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(
                JSON.stringify({
                    choices: [{ message: { role: 'assistant', content: 'Recovered OK' } }],
                })
            );
        },
        async (baseUrl, getCount) => {
            const candidate: ProviderCandidate = {
                provider: 'custom',
                apiKey: 'mock-key',
                model: 'mock-fast',
                baseUrl,
                label: 'Mock',
                scope: 'org',
            };
            const turn = await callLlmWithTools({
                organizationId: 'org_test',
                messages: [{ role: 'user', content: 'hi' }],
                tools: [],
                candidatesOverride: [candidate],
                retryBaseDelayMs: 5,
            });
            assert.strictEqual(turn.content, 'Recovered OK');
            assert.strictEqual(getCount(), 2);
        }
    );
    console.log('PASS 1: transient 503 retried and recovered on attempt 2');
    passed++;

    // 2. Timeout caps at 2 attempts (1 retry) and produces actionable message
    await withMockLlm(
        (_req, res) => {
            setTimeout(() => {
                if (!res.writableEnded) {
                    res.writeHead(200, { 'Content-Type': 'application/json' });
                    res.end(JSON.stringify({ choices: [{ message: { content: 'too late' } }] }));
                }
            }, 600);
        },
        async (baseUrl, getCount) => {
            const candidate: ProviderCandidate = {
                provider: 'gemini',
                apiKey: 'mock-key',
                model: 'gemini-3.8-flash',
                baseUrl,
                label: 'Gemini',
                scope: 'org',
            };
            let msg = '';
            try {
                await callLlmWithTools({
                    organizationId: 'org_test',
                    messages: [{ role: 'user', content: 'hi' }],
                    tools: [],
                    candidatesOverride: [candidate],
                    timeoutMs: 120,
                    maxRetries: 2,
                    retryBaseDelayMs: 5,
                });
            } catch (e: any) {
                msg = e?.message || '';
            }
            assert.strictEqual(getCount(), 2, `Expected timeout retry cap of 2 attempts, got ${getCount()}`);
            assert(/timed out/i.test(msg), `Expected readable timeout message, got: ${msg}`);
            assert(/2 attempts/i.test(msg), `Expected attempt count in message, got: ${msg}`);
            assert(/backup provider key/i.test(msg), `Expected guidance in message, got: ${msg}`);
        }
    );
    console.log('PASS 2: timeout caps at 2 attempts with actionable error message');
    passed++;

    // 3. Deterministic 400 on explicit selection does NOT retry or hijack
    await withMockLlm(
        (_req, res) => {
            res.writeHead(400, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ error: { message: 'Model not found' } }));
        },
        async (baseUrl, getCount) => {
            const cand1: ProviderCandidate = {
                provider: 'gemini',
                apiKey: 'mock-key',
                model: 'bad-model',
                baseUrl,
                label: 'Gemini',
                scope: 'org',
            };
            const cand2: ProviderCandidate = {
                provider: 'openai',
                apiKey: 'mock-key-2',
                model: 'gpt-x',
                baseUrl,
                label: 'OpenAI',
                scope: 'org',
            };
            let threw = false;
            try {
                await callLlmWithTools({
                    organizationId: 'org_test',
                    messages: [{ role: 'user', content: 'hi' }],
                    tools: [],
                    preferredProvider: 'gemini',
                    candidatesOverride: [cand1, cand2],
                    retryBaseDelayMs: 5,
                });
            } catch (e: any) {
                threw = true;
                assert.strictEqual(e?.code, 'SELECTED_MODEL_FAILED');
            }
            assert(threw, 'Expected explicit 400 error to throw');
            assert.strictEqual(getCount(), 1, `Expected 1 attempt on non-transient 400, got ${getCount()}`);
        }
    );
    console.log('PASS 3: explicit 400 does not retry or hijack another provider');
    passed++;

    // 4. Tool pruning cuts disconnected SaaS tool bloat dramatically
    const allFinance = getToolsForAgent('finance_agent');
    const allChars = JSON.stringify(allFinance.map(toolToLlmSpec)).length;
    const emptyRes = filterToolsByActiveProviders(allFinance, new Set());
    const prunedChars = JSON.stringify(emptyRes.active.map(toolToLlmSpec)).length;
    const activeNames = new Set(emptyRes.active.map((t) => t.name));
    assert(emptyRes.prunedCount >= 20, `Expected >=20 pruned tools, got ${emptyRes.prunedCount}`);
    assert(prunedChars < allChars * 0.45, `Expected >55% payload drop (${allChars} -> ${prunedChars})`);
    for (const core of ['documents.search', 'finance.get_analytics', 'web.search', 'web.fetch_page', 'agent.delegate']) {
        assert(activeNames.has(core), `Core tool missing after pruning: ${core}`);
    }
    for (const disconnected of ['crm.lookup_contact', 'stripe.list_invoices', 'erp.lookup_vendor', 'google_ads.get_account_summary', 'notion.search_pages', 'integrations.send']) {
        assert(!activeNames.has(disconnected), `Disconnected tool should be pruned: ${disconnected}`);
    }

    const withStripeOdoo = filterToolsByActiveProviders(allFinance, new Set(['stripe', 'odoo']));
    const unlocked = new Set(withStripeOdoo.active.map((t) => t.name));
    assert(unlocked.has('stripe.list_invoices'));
    assert(unlocked.has('erp.lookup_vendor'));
    assert(unlocked.has('integrations.send'));
    assert(!unlocked.has('crm.lookup_contact'));
    console.log(
        `PASS 4: tool pruning shrunk finance_agent from ${allFinance.length} tools (${allChars} chars) -> ${emptyRes.active.length} tools (${prunedChars} chars)`
    );
    passed++;

    console.log(`\nLLM_RESILIENCE_TESTS_OK=1 (${passed}/4 passed)`);
}

main().catch((err) => {
    console.error('LLM_RESILIENCE_TESTS_FAILED:', err);
    process.exit(1);
});
