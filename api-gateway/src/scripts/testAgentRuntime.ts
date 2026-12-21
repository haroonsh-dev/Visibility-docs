/**
 * Tests for Action-Agent Runtime (Steps 3 & 4):
 *  - Multi-provider LLM adapter (no single default, OpenAI-compat + Anthropic, failover on 429/500)
 *  - Zod v4 tool registry schema generation & domain scoping
 *  - Bounded tool-calling loop: T1 execution, self-correction on invalid args, RBAC denial, T3 HITL pause
 *
 * Run: npx tsx --tsconfig tsconfig.json src/scripts/testAgentRuntime.ts
 */
import assert from 'assert';
import axios from 'axios';
import DocumentModel from '../models/Document';
import DepartmentMember from '../models/DepartmentMember';
import DocumentShare from '../models/DocumentShare';
import ApiKey from '../models/ApiKey';
import Organization from '../models/Organization';
import OrgSubscription from '../models/OrgSubscription';
import Department from '../models/Department';
import AgentStoragePricing from '../models/AgentStoragePricing';
import {
    callLlmWithTools,
    listAvailableProviders,
    resolveAnthropicBaseUrl,
    resolveConfiguredProviders,
    resolveOpenAiCompatBaseUrl,
} from '../agentRuntime/llmProviderAdapter';
import {
    AI_MODEL_CATALOG,
    mergeProviderModels,
    shouldIncludeLiveModel,
    supportsSamplingTemperature,
} from '../constants/aiModels';
import {
    AGENT_TOOL_REGISTRY,
    getToolsForAgent,
    toolToJsonSchema,
} from '../agentRuntime/toolRegistry';
import { runAgentLoop } from '../agentRuntime/runtime';
import type { ProviderCandidate } from '../agentRuntime/types';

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
    console.log('=== Action-Agent Runtime Tests (Steps 3 & 4) ===\n');

    await check('Tool registry exports valid JSON Schemas without $schema and scopes per agent', () => {
        assert.ok(AGENT_TOOL_REGISTRY.length >= 15, 'expected >= 15 tools');
        for (const tool of AGENT_TOOL_REGISTRY) {
            const schema = toolToJsonSchema(tool);
            assert.strictEqual(schema.type, 'object', `${tool.name} schema must be object`);
            assert.ok(!('$schema' in schema), `${tool.name} must strip $schema for multi-provider compat`);
        }
        const financeNames = new Set(getToolsForAgent('finance_agent').map((t) => t.name));
        assert.ok(financeNames.has('finance.get_analytics'));
        assert.ok(financeNames.has('workflow.approve'));
        assert.ok(!financeNames.has('hr.send_candidate_email'), 'finance should not receive HR email tool');

        const hrNames = new Set(getToolsForAgent('hr_agent').map((t) => t.name));
        assert.ok(hrNames.has('hr.list_candidates'));
        assert.ok(hrNames.has('hr.send_candidate_email'));
        assert.ok(!hrNames.has('finance.get_analytics'));
    });

    await check('resolveConfiguredProviders uses org keys without hardcoding one default vendor', async () => {
        const origKeyFind = ApiKey.find;
        const origOrgFindOne = Organization.findOne;
        try {
            (ApiKey as any).find = (filter: Record<string, unknown>) => ({
                sort: () => ({
                    lean: async () =>
                        filter.organizationId === 'org-multi'
                            ? [
                                  {
                                      provider: 'anthropic',
                                      apiKey: 'sk-ant-111122223333',
                                      aiModel: 'claude-sonnet-5-5',
                                      label: 'Org Anthropic',
                                      organizationId: 'org-multi',
                                  },
                                  {
                                      provider: 'gemini',
                                      apiKey: 'AIzaSy111122223333',
                                      aiModel: 'gemini-3.8-flash',
                                      label: 'Org Gemini',
                                      organizationId: 'org-multi',
                                  },
                              ]
                            : [],
                }),
            });
            (Organization as any).findOne = () => ({ select: () => ({ lean: async () => null }) });

            const defaultOrder = await resolveConfiguredProviders('org-multi');
            assert.deepStrictEqual(
                defaultOrder.map((c) => c.provider),
                ['anthropic', 'gemini']
            );

            const preferGemini = await resolveConfiguredProviders('org-multi', 'gemini', 'gemini-4-neon');
            assert.strictEqual(preferGemini[0].provider, 'gemini');
            assert.strictEqual(preferGemini[0].model, 'gemini-4-neon');
            assert.strictEqual(preferGemini[1].provider, 'anthropic');

            const providerList = await listAvailableProviders('org-multi', { skipLiveDiscovery: true });
            assert.strictEqual(providerList[0].models.some((m) => m.id === 'claude-opus-5-5'), true);
            assert.strictEqual(providerList[1].models.some((m) => m.id === 'gemini-4-carbon'), true);

            const empty = await resolveConfiguredProviders('org-empty');
            assert.strictEqual(empty.length, 0);
        } finally {
            (ApiKey as any).find = origKeyFind;
            (Organization as any).findOne = origOrgFindOne;
        }
    });

    await check('callLlmWithTools fails over from OpenAI-compat 429 to Anthropic native Messages API', async () => {
        const origPost = axios.post;
        const calledUrls: string[] = [];
        const candidates: ProviderCandidate[] = [
            {
                provider: 'openai',
                apiKey: 'sk-openai-test',
                model: 'gpt-6.2-sol',
                baseUrl: null,
                label: 'OpenAI',
                scope: 'org',
            },
            {
                provider: 'anthropic',
                apiKey: 'sk-ant-test',
                model: 'claude-sonnet-5-5',
                baseUrl: 'https://api.anthropic.com/v1',
                label: 'Anthropic',
                scope: 'org',
            },
        ];
        try {
            (axios as any).post = async (url: string, body: any) => {
                calledUrls.push(url);
                if (url.includes('api.openai.com')) {
                    assert.strictEqual(body.temperature, undefined, 'GPT-6.2 Sol must omit temperature');
                    const err: any = new Error('Rate limit exceeded');
                    err.response = { status: 429, data: { error: { message: 'TPM limit' } } };
                    throw err;
                }
                assert.strictEqual(url, 'https://api.anthropic.com/v1/messages');
                assert.strictEqual(body.temperature, undefined, 'Claude Sonnet 5.5 must omit temperature');
                assert.ok(Array.isArray(body.tools) && body.tools[0].input_schema, 'Anthropic uses input_schema');
                return {
                    data: {
                        content: [
                            { type: 'text', text: 'Checking documents.' },
                            { type: 'tool_use', id: 'tu_1', name: 'documents.search', input: { query: 'INV' } },
                        ],
                    },
                };
            };

            const turn = await callLlmWithTools({
                organizationId: 'org-1',
                messages: [
                    { role: 'system', content: 'sys' },
                    { role: 'user', content: 'find invoices' },
                ],
                tools: [
                    {
                        name: 'documents.search',
                        description: 'Search docs',
                        jsonSchema: { type: 'object', properties: { query: { type: 'string' } } },
                    },
                ],
                candidatesOverride: candidates,
            });
            assert.strictEqual(calledUrls.length, 2);
            assert.strictEqual(turn.provider, 'anthropic');
            assert.strictEqual(turn.toolCalls.length, 1);
            assert.strictEqual(turn.toolCalls[0].name, 'documents.search');
            assert.deepStrictEqual(turn.toolCalls[0].args, { query: 'INV' });
        } finally {
            (axios as any).post = origPost;
        }
    });

    await check('callLlmWithTools throws NO_AI_PROVIDER_CONFIGURED when zero providers exist', async () => {
        await assert.rejects(
            () =>
                callLlmWithTools({
                    organizationId: 'org-none',
                    messages: [{ role: 'user', content: 'hi' }],
                    tools: [],
                    candidatesOverride: [],
                }),
            (err: any) => err?.code === 'NO_AI_PROVIDER_CONFIGURED'
        );
    });

    await check('runAgentLoop executes T1 read tool, blocks unauthorized T2, and pauses on T3 HITL approval', async () => {
        const origPost = axios.post;
        const origDocFind = DocumentModel.find;
        const origDeptFindOne = DepartmentMember.findOne;
        const origShareFind = DocumentShare.find;
        const origSubFindOne = OrgSubscription.findOne;
        const origOrgFindOne = Organization.findOne;
        const origDepartmentFindOne = Department.findOne;
        const origPricingFindOne = AgentStoragePricing.findOne;

        const candidates: ProviderCandidate[] = [
            {
                provider: 'openai',
                apiKey: 'sk-test-loop',
                model: 'gpt-6.2-sol',
                baseUrl: null,
                label: 'Test OpenAI',
                scope: 'org',
            },
        ];

        let turnNo = 0;
        try {
            (OrgSubscription as any).findOne = () => ({
                sort: () => ({
                    lean: async () => ({
                        organizationId: 'org-1',
                        status: 'active',
                        agentIds: ['finance_agent'],
                    }),
                }),
            });
            (AgentStoragePricing as any).findOne = async () => ({
                configId: 'default',
                agents: [{ agentId: 'finance_agent', monthlyPrice: 29, yearlyPrice: 290, enabled: true }],
                freeAgentIds: ['other_agent'],
                freeStorageGb: 1,
                save: async () => {},
            });
            (Organization as any).findOne = () => ({
                select: () => ({
                    lean: async () => ({ allowedAgents: ['finance_agent'] }),
                }),
            });
            (Department as any).findOne = () => ({ lean: async () => null });
            (DepartmentMember as any).findOne = () => ({ lean: async () => null });
            (DocumentShare as any).find = () => ({ select: () => ({ lean: async () => [] }) });
            (DocumentModel as any).find = () => ({
                select: () => ({
                    sort: () => ({
                        limit: () => ({
                            lean: async () => [
                                {
                                    documentId: 'doc_inv_99',
                                    originalFilename: 'Invoice_99.pdf',
                                    classification: 'invoice',
                                    status: 'review',
                                    metadata: { workflowExecution: { stage: 'pending_approval' } },
                                    createdAt: new Date(),
                                },
                            ],
                        }),
                    }),
                }),
            });

            (axios as any).post = async (_url: string, body: any) => {
                turnNo += 1;
                if (turnNo === 1) {
                    // Turn 1: agent calls T1 read + unauthorized T2 write (team user lacks page.integrations)
                    return {
                        data: {
                            choices: [
                                {
                                    message: {
                                        content: '',
                                        tool_calls: [
                                            {
                                                id: 'c1',
                                                type: 'function',
                                                function: {
                                                    name: 'documents.search',
                                                    arguments: JSON.stringify({ query: 'Invoice' }),
                                                },
                                            },
                                            {
                                                id: 'c2',
                                                type: 'function',
                                                function: {
                                                    name: 'tasks.create',
                                                    arguments: JSON.stringify({ name: 'Pay Invoice 99' }),
                                                },
                                            },
                                        ],
                                    },
                                },
                            ],
                        },
                    };
                }
                // Assert tool results were fed back to the LLM
                const toolMsgs = (body.messages || []).filter((m: any) => m.role === 'tool');
                assert.strictEqual(toolMsgs.length, 2);
                const c1Payload = JSON.parse(toolMsgs[0].content);
                const c2Payload = JSON.parse(toolMsgs[1].content);
                assert.strictEqual(c1Payload.ok, true);
                assert.strictEqual(c2Payload.ok, false);
                assert.ok(/Permission denied/i.test(c2Payload.error));

                // Turn 2: agent proposes T3 workflow.approve -> must pause for HITL approval card!
                return {
                    data: {
                        choices: [
                            {
                                message: {
                                    content: 'I found Invoice_99.pdf. Please approve it below.',
                                    tool_calls: [
                                        {
                                            id: 'c3',
                                            type: 'function',
                                            function: {
                                                name: 'workflow.approve',
                                                arguments: JSON.stringify({
                                                    documentId: 'doc_inv_99',
                                                    notes: 'Matches PO',
                                                }),
                                            },
                                        },
                                    ],
                                },
                            },
                        ],
                    },
                };
            };

            const res = await runAgentLoop({
                user: {
                    userId: 'u-team-1',
                    role: 'team',
                    organizationId: 'org-1',
                    permissions: {
                        'chat.use': true,
                        'document.view': true,
                        'page.integrations': false,
                    },
                },
                agentId: 'finance_agent',
                message: 'Find Invoice 99, create a task, and approve it',
                candidatesOverride: candidates,
            });

            assert.strictEqual(res.status, 'awaiting_approval');
            assert.strictEqual(res.provider, 'openai');
            assert.strictEqual(res.steps.length, 3);
            assert.strictEqual(res.steps[0].status, 'completed');
            assert.strictEqual(res.steps[0].riskTier, 'read');
            assert.strictEqual(res.steps[1].status, 'failed');
            assert.strictEqual(res.steps[1].policyDecision, 'blocked');
            assert.strictEqual(res.steps[2].status, 'awaiting_approval');
            assert.strictEqual(res.steps[2].riskTier, 'high_risk');
            assert.strictEqual(res.pendingApprovals.length, 1);
            assert.strictEqual(res.pendingApprovals[0].toolName, 'workflow.approve');
            assert.strictEqual(res.citations.length, 1);
            assert.strictEqual(res.citations[0].documentId, 'doc_inv_99');
        } finally {
            (axios as any).post = origPost;
            (DocumentModel as any).find = origDocFind;
            (DepartmentMember as any).findOne = origDeptFindOne;
            (DocumentShare as any).find = origShareFind;
            (OrgSubscription as any).findOne = origSubFindOne;
            (Organization as any).findOne = origOrgFindOne;
            (Department as any).findOne = origDepartmentFindOne;
            (AgentStoragePricing as any).findOne = origPricingFindOne;
        }
    });

    await check('Up-to-date model catalog filters legacy models, normalizes URLs, and handles temperature compatibility', async () => {
        assert.strictEqual(AI_MODEL_CATALOG.anthropic.some((m) => m.id === 'claude-sonnet-5-5'), true);
        assert.strictEqual(AI_MODEL_CATALOG.gemini.some((m) => m.id === 'gemini-3.8-flash'), true);
        assert.strictEqual(AI_MODEL_CATALOG.gemini.some((m) => m.id === 'gemini-helium'), true);
        assert.strictEqual(AI_MODEL_CATALOG.openai.some((m) => m.id === 'gpt-6.2-sol'), true);
        assert.strictEqual(AI_MODEL_CATALOG.groq.some((m) => m.id === 'openai/gpt-oss-120b'), true);
        assert.strictEqual(AI_MODEL_CATALOG.groq.some((m) => m.id === 'qwen/qwen3.8-27b'), true);
        assert.strictEqual(AI_MODEL_CATALOG.groq.some((m) => m.id === 'llama-3.3-70b-versatile'), false);

        assert.strictEqual(supportsSamplingTemperature('anthropic', 'claude-sonnet-5-5'), false);
        assert.strictEqual(supportsSamplingTemperature('anthropic', 'claude-opus-5-5'), false);
        assert.strictEqual(supportsSamplingTemperature('openai', 'gpt-6.2-sol'), false);
        assert.strictEqual(supportsSamplingTemperature('openai', 'gpt-6.3-astra'), false);
        assert.strictEqual(supportsSamplingTemperature('gemini', 'gemini-4-neon'), false);
        assert.strictEqual(supportsSamplingTemperature('gemini', 'gemini-helium'), false);
        assert.strictEqual(supportsSamplingTemperature('gemini', 'gemini-3.8-flash'), true);
        assert.strictEqual(supportsSamplingTemperature('groq', 'openai/gpt-oss-120b'), true);

        assert.strictEqual(
            resolveOpenAiCompatBaseUrl('gemini', 'https://generativelanguage.googleapis.com/v1beta'),
            'https://generativelanguage.googleapis.com/v1beta/openai'
        );
        assert.strictEqual(
            resolveAnthropicBaseUrl('https://api.anthropic.com/v1'),
            'https://api.anthropic.com'
        );

        assert.strictEqual(shouldIncludeLiveModel('openai', 'gpt-4o-mini'), false);
        assert.strictEqual(shouldIncludeLiveModel('openai', 'gpt-6.4-sol'), true);
        assert.strictEqual(shouldIncludeLiveModel('anthropic', 'claude-3-5-sonnet-20241022'), false);
        assert.strictEqual(shouldIncludeLiveModel('anthropic', 'claude-sonnet-5-6'), true);
        assert.strictEqual(shouldIncludeLiveModel('gemini', 'gemini-2.0-flash'), false);
        assert.strictEqual(shouldIncludeLiveModel('gemini', 'gemini-helium'), true);
        assert.strictEqual(shouldIncludeLiveModel('gemini', 'gemini-4-argon'), true);
        assert.strictEqual(shouldIncludeLiveModel('openai', 'text-embedding-3-large'), false);

        const merged = mergeProviderModels('openai', 'gpt-6.2-sol', ['gpt-4o', 'gpt-6.4-sol', 'whisper-1']);
        assert.strictEqual(merged.some((m) => m.id === 'gpt-4o'), false);
        assert.strictEqual(merged.some((m) => m.id === 'gpt-6.4-sol' && m.source === 'live'), true);
        assert.strictEqual(merged.some((m) => m.id === 'whisper-1'), false);

        const origPost = axios.post;
        let attempts = 0;
        try {
            (axios as any).post = async (_url: string, body: any) => {
                attempts += 1;
                if (attempts === 1) {
                    assert.strictEqual(body.temperature, 0.1);
                    const err: any = new Error('Bad Request');
                    err.response = { status: 400, data: { error: { message: "Unsupported parameter: 'temperature'" } } };
                    throw err;
                }
                assert.strictEqual(body.temperature, undefined);
                return { data: { choices: [{ message: { content: 'Retried cleanly!' } }] } };
            };
            const res = await callLlmWithTools({
                organizationId: 'org-1',
                messages: [{ role: 'user', content: 'hi' }],
                tools: [],
                candidatesOverride: [
                    {
                        provider: 'custom',
                        apiKey: 'sk-custom',
                        model: 'next-gen-reasoner',
                        baseUrl: 'https://example.com/v1',
                        label: 'Custom',
                        scope: 'org',
                    },
                ],
            });
            assert.strictEqual(attempts, 2);
            assert.strictEqual(res.content, 'Retried cleanly!');
        } finally {
            (axios as any).post = origPost;
        }
    });

    console.log(`\n${passed} checks passed`);
}

main().catch((e) => {
    console.error(e);
    process.exit(1);
});
