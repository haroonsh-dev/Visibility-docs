/**
 * Verification tests for free/open-source web search tools (`web.search` & `web.fetch_page`).
 * Covers:
 *   1. Tool registry exposure across agents + valid Zod v4 JSON schema
 *   2. Mocked SearXNG JSON API (results + 403 JSON-disabled error message)
 *   3. SSRF guards on `assertSafePublicUrl` & `fetchPublicWebPage`
 *   4. Live keyless open-API fallback (`auto`, `wikipedia`, `duckduckgo`, `hackernews`, `openalex`)
 *   5. Live public page text extraction (`web.fetch_page`)
 *
 * Run: cd api-gateway && npx tsx src/scripts/testWebSearchTools.ts
 */
import assert from 'assert';
import http from 'http';
import { getToolsForAgent, toolToJsonSchema } from '../agentRuntime/toolRegistry';
import {
    assertSafePublicUrl,
    executeWebSearch,
    fetchPublicWebPage,
    searchSearxng,
} from '../services/webSearchService';

async function withMockSearxng(
    handler: (req: http.IncomingMessage, res: http.ServerResponse) => void,
    fn: (baseUrl: string) => Promise<void>
) {
    const server = http.createServer(handler);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const addr = server.address();
    if (!addr || typeof addr === 'string') throw new Error('Mock server failed to bind');
    try {
        await fn(`http://127.0.0.1:${addr.port}`);
    } finally {
        await new Promise<void>((resolve) => server.close(() => resolve()));
    }
}

async function main() {
    let passed = 0;

    // 1. Registry exposure + JSON schema
    for (const agentId of ['finance_agent', 'marketing_agent', 'hr_agent', 'other_agent']) {
        const tools = getToolsForAgent(agentId);
        const searchTool = tools.find((t) => t.name === 'web.search');
        const fetchTool = tools.find((t) => t.name === 'web.fetch_page');
        assert(searchTool, `web.search missing for ${agentId}`);
        assert(fetchTool, `web.fetch_page missing for ${agentId}`);
        assert.strictEqual(searchTool!.riskTier, 'read');
        assert.strictEqual(fetchTool!.riskTier, 'read');
        const sSchema = toolToJsonSchema(searchTool!);
        const fSchema = toolToJsonSchema(fetchTool!);
        assert.strictEqual((sSchema as any).type, 'object');
        assert.strictEqual((fSchema as any).type, 'object');
        assert(!('$schema' in sSchema), '$schema should be stripped');
    }
    console.log('PASS 1: tool registry exposes web.search & web.fetch_page for all agents');
    passed++;

    // 2. Mock SearXNG JSON API happy path + env auto-routing
    await withMockSearxng(
        (req, res) => {
            const url = new URL(req.url || '/', 'http://127.0.0.1');
            assert.strictEqual(url.pathname, '/search');
            assert.strictEqual(url.searchParams.get('format'), 'json');
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(
                JSON.stringify({
                    results: [
                        {
                            title: 'SearXNG Docs',
                            url: 'https://docs.searxng.org/',
                            content: '<b>Free</b> internet metasearch engine.',
                            engines: ['duckduckgo', 'brave'],
                            publishedDate: '2026-01-01',
                        },
                    ],
                })
            );
        },
        async (baseUrl) => {
            const rows = await searchSearxng({ baseUrl, query: 'searxng', limit: 5 });
            assert.strictEqual(rows.length, 1);
            assert.strictEqual(rows[0].title, 'SearXNG Docs');
            assert.strictEqual(rows[0].snippet, 'Free internet metasearch engine.');
            assert.strictEqual(rows[0].source, 'searxng:duckduckgo,brave');

            const prevEnv = process.env.SEARXNG_BASE_URL;
            process.env.SEARXNG_BASE_URL = baseUrl;
            try {
                const auto = await executeWebSearch({ query: 'searxng', source: 'auto', limit: 5 });
                assert.strictEqual(auto.mode, 'searxng');
                assert.strictEqual(auto.searxngConfigured, true);
                assert.strictEqual(auto.results.length, 1);
                assert.strictEqual(auto.untrusted, true);
            } finally {
                if (prevEnv === undefined) delete process.env.SEARXNG_BASE_URL;
                else process.env.SEARXNG_BASE_URL = prevEnv;
            }
        }
    );
    console.log('PASS 2: SearXNG JSON API + auto-routing works');
    passed++;

    // 3. Mock SearXNG 403 error message
    await withMockSearxng(
        (_req, res) => {
            res.writeHead(403, { 'Content-Type': 'text/plain' });
            res.end('Forbidden');
        },
        async (baseUrl) => {
            let caught = '';
            try {
                await searchSearxng({ baseUrl, query: 'test', limit: 3 });
            } catch (e: any) {
                caught = e?.message || '';
            }
            assert(/403 Forbidden.*settings\.yml/i.test(caught), `Expected actionable 403 hint, got: ${caught}`);
        }
    );
    console.log('PASS 3: SearXNG 403 returns actionable JSON-enablement hint');
    passed++;

    // 4. SSRF blocking checks
    const blockedUrls = [
        'http://127.0.0.1:5100/health',
        'http://localhost:8080/admin',
        'http://169.254.169.254/latest/meta-data/',
        'http://192.168.1.1/',
        'http://10.0.0.1/',
        'http://[::1]:8000/',
        'http://[::ffff:127.0.0.1]/',
        'file:///etc/passwd',
        'http://user:pass@example.com/',
    ];
    for (const u of blockedUrls) {
        let threw = false;
        try {
            await assertSafePublicUrl(u);
        } catch {
            threw = true;
        }
        assert(threw, `SSRF guard should have blocked: ${u}`);
    }
    console.log(`PASS 4: SSRF guard blocked all ${blockedUrls.length} unsafe URLs`);
    passed++;

    // 5. Live keyless open-API fallback (auto)
    const prevEnv = process.env.SEARXNG_BASE_URL;
    delete process.env.SEARXNG_BASE_URL;
    try {
        const auto = await executeWebSearch({ query: 'SearXNG', source: 'auto', limit: 5 });
        assert.strictEqual(auto.mode, 'open_fallback');
        assert.strictEqual(auto.searxngConfigured, false);
        assert.strictEqual(auto.untrusted, true);
        assert(auto.results.length >= 2, `Expected >=2 live fallback results, got ${auto.results.length}`);
        assert(auto.enginesUsed.length >= 1, 'Expected at least 1 engineUsed');
        console.log(
            `PASS 5: live auto fallback returned ${auto.results.length} result(s) via [${auto.enginesUsed.join(', ')}]`
        );
        passed++;

        // 6. Live explicit OpenAlex science search
        const sci = await executeWebSearch({ query: 'information retrieval', source: 'openalex', limit: 2 });
        assert.strictEqual(sci.mode, 'direct');
        assert(sci.results.length >= 1, 'Expected >=1 OpenAlex result');
        console.log(`PASS 6: live OpenAlex returned ${sci.results.length} scholarly result(s)`);
        passed++;
    } finally {
        if (prevEnv !== undefined) process.env.SEARXNG_BASE_URL = prevEnv;
    }

    // 7. Live public page extraction
    const page = await fetchPublicWebPage('https://en.wikipedia.org/wiki/SearXNG', { maxChars: 1200 });
    assert.strictEqual(page.status, 200);
    assert.strictEqual(page.untrusted, true);
    assert(/SearXNG/i.test(page.title || '') || /SearXNG/i.test(page.text));
    assert(page.text.length > 200, `Expected readable text, got ${page.text.length} chars`);
    console.log(`PASS 7: live web.fetch_page read "${page.title}" (${page.text.length} chars, truncated=${page.truncated})`);
    passed++;

    console.log(`\nWEB_SEARCH_TESTS_OK=1 (${passed}/7 passed)`);
}

main().catch((err) => {
    console.error('WEB_SEARCH_TESTS_FAILED:', err);
    process.exit(1);
});
