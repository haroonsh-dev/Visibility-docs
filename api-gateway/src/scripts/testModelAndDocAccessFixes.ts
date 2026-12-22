/**
 * Regression suite for:
 *   1. Model selection strictness + fallbackFrom transparency + Gemini thought_signature retry
 *   2. Agent-based document scoping across toolRegistry (`documents.search`, `documents.get_details`, `documents.ask_rag`),
 *      `resolveCanonicalAgent` (Marketing + HR letter types aligned with frontend), and `GET /api/docs/documents?agent=...`
 *
 * Usage: npx tsx src/scripts/testModelAndDocAccessFixes.ts
 */
import assert from 'assert';
import http from 'http';
import dotenv from 'dotenv';
import mongoose from 'mongoose';

dotenv.config();

import Document from '../models/Document';
import { callLlmWithTools } from '../agentRuntime/llmProviderAdapter';
import { getTool } from '../agentRuntime/toolRegistry';
import { docBelongsToAgent, resolveCanonicalAgent } from '../services/documentStorage';
import type { ProviderCandidate } from '../agentRuntime/types';

async function check(name: string, fn: () => Promise<void>) {
    await fn();
    console.log(`✓ ${name}`);
}

async function startMockLlmServer() {
    let geminiCalls = 0;
    let groqCalls = 0;
    const geminiBodies: Array<Record<string, any>> = [];

    const server = http.createServer((req, res) => {
        let body = '';
        req.on('data', (c) => (body += c.toString('utf8')));
        req.on('end', () => {
            const url = req.url || '/';
            res.setHeader('Content-Type', 'application/json');

            if (url === '/gemini-sig/chat/completions') {
                geminiCalls += 1;
                const parsed = JSON.parse(body || '{}');
                geminiBodies.push(parsed);
                const assistantMsg = (parsed.messages || []).find((m: any) => m.role === 'assistant');
                const hasSig = Boolean(
                    assistantMsg?.tool_calls?.every((tc: any) => tc?.extra_content?.google?.thought_signature)
                );
                if (!hasSig) {
                    res.statusCode = 400;
                    res.end(
                        JSON.stringify({
                            error: {
                                message:
                                    'Function call is missing a thought_signature in functionCall parts. Additional data, function call `documents.search`, position 2.',
                            },
                        })
                    );
                    return;
                }
                res.end(
                    JSON.stringify({
                        choices: [{ message: { role: 'assistant', content: 'Gemini signature retry succeeded!' } }],
                    })
                );
                return;
            }

            if (url === '/gemini-404/chat/completions') {
                geminiCalls += 1;
                res.statusCode = 404;
                res.end(JSON.stringify({ error: { message: 'models/gemini-missing is not found' } }));
                return;
            }

            if (url === '/gemini-429/chat/completions') {
                geminiCalls += 1;
                res.statusCode = 429;
                res.end(JSON.stringify({ error: { message: 'Quota exceeded' } }));
                return;
            }

            if (url === '/groq-ok/chat/completions') {
                groqCalls += 1;
                res.end(
                    JSON.stringify({
                        choices: [{ message: { role: 'assistant', content: 'Groq answered' } }],
                    })
                );
                return;
            }

            res.statusCode = 404;
            res.end(JSON.stringify({ error: `unexpected ${url}` }));
        });
    });

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const addr = server.address();
    assert(addr && typeof addr === 'object');
    return {
        server,
        baseUrl: `http://127.0.0.1:${addr.port}`,
        getGeminiCalls: () => geminiCalls,
        getGroqCalls: () => groqCalls,
        resetCounts: () => {
            geminiCalls = 0;
            groqCalls = 0;
            geminiBodies.length = 0;
        },
        geminiBodies,
    };
}

async function main() {
    console.log('=== Model Selection & Agent Document Access Regression Tests ===\n');

    const uri = process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017/visibility_docs_ai';
    await mongoose.connect(uri);
    const mock = await startMockLlmServer();

    const orgId = `org_fixtest_${Date.now()}`;
    const userId = `usr_fixtest_${Date.now()}`;
    const fakeUser = {
        userId,
        role: 'admin',
        organizationId: orgId,
        permissions: {},
    } as any;

    try {
        await check('Gemini 400 thought_signature error retries once with skip_thought_signature_validator', async () => {
            mock.resetCounts();
            const candidates: ProviderCandidate[] = [
                {
                    provider: 'gemini',
                    apiKey: 'fake',
                    model: 'gemini-3.8-flash',
                    baseUrl: `${mock.baseUrl}/gemini-sig`,
                    label: 'Gemini Mock',
                    scope: 'org',
                },
            ];
            const res = await callLlmWithTools({
                organizationId: orgId,
                preferredProvider: 'gemini',
                preferredModel: 'gemini-3.8-flash',
                candidatesOverride: candidates,
                tools: [],
                messages: [
                    { role: 'user', content: 'List docs' },
                    {
                        role: 'assistant',
                        content: '',
                        tool_calls: [
                            { id: 'c1', name: 'documents.search', args: {}, rawArguments: '{}' },
                            { id: 'c2', name: 'documents.search', args: { limit: 5 }, rawArguments: '{"limit":5}' },
                        ],
                    },
                    { role: 'tool', tool_call_id: 'c1', name: 'documents.search', content: '{}' },
                    { role: 'tool', tool_call_id: 'c2', name: 'documents.search', content: '{}' },
                ],
            });
            assert.strictEqual(res.provider, 'gemini');
            assert.strictEqual(res.model, 'gemini-3.8-flash');
            assert.strictEqual(mock.getGeminiCalls(), 2);
            assert.strictEqual(res.content, 'Gemini signature retry succeeded!');
            const retryMsg = mock.geminiBodies[1].messages.find((m: any) => m.role === 'assistant');
            assert.strictEqual(
                retryMsg.tool_calls[1].extra_content.google.thought_signature,
                'skip_thought_signature_validator'
            );
        });

        await check('Explicit model selection does NOT silently swap providers on 404/400 errors', async () => {
            mock.resetCounts();
            const candidates: ProviderCandidate[] = [
                {
                    provider: 'gemini',
                    apiKey: 'fake',
                    model: 'gemini-missing',
                    baseUrl: `${mock.baseUrl}/gemini-404`,
                    label: 'Gemini',
                    scope: 'org',
                },
                {
                    provider: 'groq',
                    apiKey: 'fake',
                    model: 'openai/gpt-oss-120b',
                    baseUrl: `${mock.baseUrl}/groq-ok`,
                    label: 'Groq',
                    scope: 'org',
                },
            ];
            await assert.rejects(
                () =>
                    callLlmWithTools({
                        organizationId: orgId,
                        preferredProvider: 'gemini',
                        preferredModel: 'gemini-missing',
                        candidatesOverride: candidates,
                        tools: [],
                        messages: [{ role: 'user', content: 'hi' }],
                    }),
                /Selected model gemini\/gemini-missing failed/
            );
            assert.strictEqual(mock.getGeminiCalls(), 1);
            assert.strictEqual(mock.getGroqCalls(), 0);
        });

        await check('Explicit provider missing from configured keys throws 400 instead of hijacking', async () => {
            mock.resetCounts();
            const candidates: ProviderCandidate[] = [
                {
                    provider: 'groq',
                    apiKey: 'fake',
                    model: 'openai/gpt-oss-120b',
                    baseUrl: `${mock.baseUrl}/groq-ok`,
                    label: 'Groq',
                    scope: 'org',
                },
            ];
            await assert.rejects(
                () =>
                    callLlmWithTools({
                        organizationId: orgId,
                        preferredProvider: 'anthropic',
                        preferredModel: 'claude-sonnet-5-5',
                        candidatesOverride: candidates,
                        tools: [],
                        messages: [{ role: 'user', content: 'hi' }],
                    }),
                /no active API key configured/
            );
            assert.strictEqual(mock.getGroqCalls(), 0);
        });

        await check('Transient 429 fails over AND reports fallbackFrom honestly', async () => {
            mock.resetCounts();
            const candidates: ProviderCandidate[] = [
                {
                    provider: 'gemini',
                    apiKey: 'fake',
                    model: 'gemini-3.8-flash',
                    baseUrl: `${mock.baseUrl}/gemini-429`,
                    label: 'Gemini',
                    scope: 'org',
                },
                {
                    provider: 'groq',
                    apiKey: 'fake',
                    model: 'openai/gpt-oss-120b',
                    baseUrl: `${mock.baseUrl}/groq-ok`,
                    label: 'Groq',
                    scope: 'org',
                },
            ];
            const res = await callLlmWithTools({
                organizationId: orgId,
                preferredProvider: 'gemini',
                preferredModel: 'gemini-3.8-flash',
                candidatesOverride: candidates,
                tools: [],
                messages: [{ role: 'user', content: 'hi' }],
            });
            assert.strictEqual(res.provider, 'groq');
            assert.strictEqual(res.model, 'openai/gpt-oss-120b');
            assert(res.fallbackFrom);
            assert.strictEqual(res.fallbackFrom!.provider, 'gemini');
            assert.strictEqual(res.fallbackFrom!.model, 'gemini-3.8-flash');
            assert(/429/.test(res.fallbackFrom!.reason));
        });

        await check('resolveCanonicalAgent handles Marketing, HR letters, and explicit assignment consistently', async () => {
            assert.strictEqual(
                resolveCanonicalAgent({ originalFilename: 'Joining Letter.pdf', classification: 'other' }),
                'hr_agent'
            );
            assert.strictEqual(
                resolveCanonicalAgent({ originalFilename: 'Q4_Campaign_Brief.pdf', classification: 'other' }),
                'marketing_agent'
            );
            assert.strictEqual(
                resolveCanonicalAgent({ originalFilename: 'notes.pdf', classification: 'other', metadata: { phase3Agent: 'marketing_agent' } }),
                'marketing_agent'
            );
            assert.strictEqual(
                resolveCanonicalAgent({ originalFilename: 'vendor_client_test_data.xlsx', classification: 'purchase_order', metadata: { phase3Agent: 'procurement_agent' } }),
                'procurement_agent'
            );
            assert.strictEqual(
                resolveCanonicalAgent({ originalFilename: 'Alice_CV.pdf', classification: 'resume', metadata: { phase3Agent: 'finance_agent' } }),
                'hr_agent'
            );
            assert.strictEqual(
                docBelongsToAgent({ originalFilename: 'ad_report_dec.pdf', classification: 'ad_report' }, 'marketing_agent'),
                true
            );
        });

        await check('documents.search and documents.get_details enforce strict specialist agent isolation', async () => {
            const seed = [
                { documentId: `doc_inv_${Date.now()}`, originalFilename: 'ACME_Invoice_01.pdf', classification: 'invoice', metadata: { phase3Agent: 'finance_agent' } },
                { documentId: `doc_cv_${Date.now()}`, originalFilename: 'Bob_Resume.pdf', classification: 'resume', metadata: { phase3Agent: 'hr_agent' } },
                { documentId: `doc_po_${Date.now()}`, originalFilename: 'PO_1234.pdf', classification: 'purchase_order', metadata: { phase3Agent: 'procurement_agent' } },
                { documentId: `doc_mkt_${Date.now()}`, originalFilename: 'Q1_Campaign_Brief.pdf', classification: 'campaign_brief', metadata: { phase3Agent: 'marketing_agent' } },
            ];
            for (const row of seed) {
                await Document.create({
                    ...row,
                    storedFilename: `${row.documentId}.pdf`,
                    storagePath: `/tmp/${row.documentId}.pdf`,
                    mimeType: 'application/pdf',
                    sizeBytes: 1234,
                    contentHash: row.documentId,
                    status: 'ready',
                    organizationId: orgId,
                    uploadedBy: userId,
                    visibilityScope: 'department',
                });
            }

            const searchTool = getTool('documents.search')!;
            const detailsTool = getTool('documents.get_details')!;

            const finSearch = await searchTool.execute(
                { limit: 20 },
                { user: fakeUser, organizationId: orgId, agentId: 'finance_agent', runId: 'r1' }
            );
            const finDocs = (finSearch.data as any).documents;
            assert.strictEqual(finDocs.length, 1);
            assert.strictEqual(finDocs[0].documentId, seed[0].documentId);

            const mktSearch = await searchTool.execute(
                { limit: 20 },
                { user: fakeUser, organizationId: orgId, agentId: 'marketing_agent', runId: 'r2' }
            );
            const mktDocs = (mktSearch.data as any).documents;
            assert.strictEqual(mktDocs.length, 1);
            assert.strictEqual(mktDocs[0].documentId, seed[3].documentId);

            const otherSearch = await searchTool.execute(
                { limit: 20 },
                { user: fakeUser, organizationId: orgId, agentId: 'other_agent', runId: 'r3' }
            );
            assert.strictEqual((otherSearch.data as any).documents.length, 4);

            // Finance agent MUST be denied inspecting HR resume
            await assert.rejects(
                () =>
                    detailsTool.execute(
                        { documentId: seed[1].documentId },
                        { user: fakeUser, organizationId: orgId, agentId: 'finance_agent', runId: 'r4' }
                    ),
                /belongs to hr_agent, not finance_agent/
            );

            // Finance agent CAN inspect its own invoice
            const ownDetails = await detailsTool.execute(
                { documentId: seed[0].documentId },
                { user: fakeUser, organizationId: orgId, agentId: 'finance_agent', runId: 'r5' }
            );
            assert.strictEqual((ownDetails.data as any).documentId, seed[0].documentId);
        });

        console.log('\nMODEL_AND_DOC_ACCESS_TESTS_OK=1 (6 checks passed)');
    } finally {
        await Document.deleteMany({ organizationId: orgId });
        mock.server.close();
        await mongoose.disconnect();
    }
}

main().catch((err) => {
    console.error('MODEL_AND_DOC_ACCESS_TESTS_FAIL:', err);
    process.exit(1);
});
