/**
 * Batch 1 E2E verification suite:
 *   - HubSpot CRM REST v3 (test, lookup contact/deal, upsert contact create vs update, create deal, log note)
 *   - Stripe REST v1 (test, lookup customer, list invoices, payment status, draft invoice, send invoice, reversible Undo delete)
 *   - Notion REST v1 (test, search pages, create page) + Notion JSON Basic-Auth OAuth exchange
 *   - Marketing Agent (`marketing_agent`) registry, scoped tools, T3 approval gates (`stripe.send_invoice`, `marketing.send_campaign_email`), and starter triggers
 *
 * Usage: npx tsx src/scripts/testBatch1ConnectorsAndMarketing.ts
 */
import assert from 'assert';
import http from 'http';
import dotenv from 'dotenv';
import mongoose from 'mongoose';

dotenv.config();

import IntegrationConnection from '../models/IntegrationConnection';
import UndoAction from '../models/UndoAction';
import OAuthState from '../models/OAuthState';
import ActivityLog from '../models/ActivityLog';
import { getToolsForAgent, getTool, toolToJsonSchema } from '../agentRuntime/toolRegistry';
import {
    hubspotCreateDeal,
    hubspotLogNote,
    hubspotLookupContact,
    hubspotLookupDeal,
    hubspotTestConnection,
    hubspotUpsertContact,
} from '../services/hubspotService';
import {
    stripeCreateDraftInvoice,
    stripeGetPaymentStatus,
    stripeListInvoices,
    stripeLookupCustomer,
    stripeSendInvoice,
    stripeTestConnection,
} from '../services/stripeService';
import { notionCreatePage, notionSearchPages, notionTestConnection } from '../services/notionService';
import {
    createOAuthAuthorizeUrl,
    handleOAuthCallback,
    listOAuthProviderStatuses,
} from '../services/integrationOAuthService';
import {
    executeUndoAction,
    isReversibleTool,
    recordUndoSnapshot,
} from '../services/undoCompensationService';
import { STARTER_TRIGGER_TEMPLATES } from '../services/agentTriggerService';
import { PLAN_AGENT_IDS } from '../models/AgentStoragePricing';
import { ANALYTICS_AGENT_IDS, agentForDocType } from '../constants/agentCatalog';

async function check(name: string, fn: () => Promise<void>) {
    await fn();
    console.log(`✓ ${name}`);
}

async function startMockVendorServer() {
    let stripeDeletedInvoiceId: string | null = null;
    const seenAuthHeaders: Record<string, string> = {};
    const seenBodies: Record<string, string> = {};

    const server = http.createServer((req, res) => {
        let body = '';
        req.on('data', (c) => (body += c.toString('utf8')));
        req.on('end', () => {
            const url = req.url || '/';
            if (req.headers.authorization) seenAuthHeaders[url] = req.headers.authorization;
            seenBodies[url] = body;
            res.setHeader('Content-Type', 'application/json');

            // === HUBSPOT MOCK ===
            if (url.startsWith('/crm/v3/objects/contacts?limit=1')) {
                res.end(JSON.stringify({ results: [] }));
                return;
            }
            if (url === '/crm/v3/objects/contacts/search') {
                const parsed = JSON.parse(body || '{}');
                if (String(parsed.query || '').includes('existing@')) {
                    res.end(
                        JSON.stringify({
                            results: [
                                {
                                    id: 'hs_c_101',
                                    properties: {
                                        email: 'existing@acme.test',
                                        firstname: 'Ada',
                                        lastname: 'Lovelace',
                                        company: 'Acme',
                                        lifecyclestage: 'lead',
                                    },
                                },
                            ],
                        })
                    );
                    return;
                }
                res.end(JSON.stringify({ results: [] }));
                return;
            }
            if (url === '/crm/v3/objects/contacts/hs_c_101' && req.method === 'PATCH') {
                res.end(JSON.stringify({ id: 'hs_c_101' }));
                return;
            }
            if (url === '/crm/v3/objects/contacts' && req.method === 'POST') {
                res.end(JSON.stringify({ id: 'hs_c_new_202' }));
                return;
            }
            if (url === '/crm/v3/objects/deals/search') {
                res.end(
                    JSON.stringify({
                        results: [
                            {
                                id: 'hs_d_1',
                                properties: {
                                    dealname: 'Q4 Annual Renewal',
                                    amount: '12000',
                                    dealstage: 'qualifiedtobuy',
                                    pipeline: 'default',
                                    closedate: '2026-12-31',
                                },
                            },
                        ],
                    })
                );
                return;
            }
            if (url === '/crm/v3/objects/deals' && req.method === 'POST') {
                res.end(JSON.stringify({ id: 'hs_d_new_99' }));
                return;
            }
            if (url === '/crm/v3/objects/notes' && req.method === 'POST') {
                res.end(JSON.stringify({ id: 'hs_note_7' }));
                return;
            }

            // === STRIPE MOCK ===
            if (url.startsWith('/v1/customers')) {
                res.end(
                    JSON.stringify({
                        data: [
                            { id: 'cus_mock_1', email: 'billing@acme.test', name: 'Acme Corp', currency: 'usd' },
                        ],
                    })
                );
                return;
            }
            if (url.startsWith('/v1/invoices/in_draft_1') && req.method === 'DELETE') {
                stripeDeletedInvoiceId = 'in_draft_1';
                res.end(JSON.stringify({ id: 'in_draft_1', deleted: true }));
                return;
            }
            if (url === '/v1/invoices/in_draft_1/send' && req.method === 'POST') {
                res.end(
                    JSON.stringify({
                        id: 'in_draft_1',
                        status: 'open',
                        hosted_invoice_url: 'https://invoice.stripe.com/i/mock',
                    })
                );
                return;
            }
            if (url === '/v1/invoices/in_draft_1' && req.method === 'GET') {
                res.end(
                    JSON.stringify({
                        id: 'in_draft_1',
                        number: 'INV-ST-001',
                        status: 'draft',
                        paid: false,
                        amount_due: 50000,
                        amount_paid: 0,
                        currency: 'usd',
                    })
                );
                return;
            }
            if (url.startsWith('/v1/invoices') && req.method === 'GET') {
                res.end(
                    JSON.stringify({
                        data: [
                            {
                                id: 'in_draft_1',
                                number: 'INV-ST-001',
                                status: 'draft',
                                customer: 'cus_mock_1',
                                amount_due: 50000,
                                amount_paid: 0,
                                currency: 'usd',
                                hosted_invoice_url: '',
                            },
                        ],
                    })
                );
                return;
            }
            if (url === '/v1/invoices' && req.method === 'POST') {
                res.end(JSON.stringify({ id: 'in_draft_1', status: 'draft' }));
                return;
            }
            if (url === '/v1/invoiceitems' && req.method === 'POST') {
                res.end(JSON.stringify({ id: 'ii_mock_1' }));
                return;
            }

            // === NOTION MOCK ===
            if (url === '/v1/search' && req.method === 'POST') {
                res.end(
                    JSON.stringify({
                        results: [
                            {
                                id: 'page_123',
                                object: 'page',
                                url: 'https://www.notion.so/page_123',
                                properties: {
                                    title: {
                                        type: 'title',
                                        title: [{ plain_text: 'Q4 Launch Brief' }],
                                    },
                                },
                            },
                        ],
                    })
                );
                return;
            }
            if (url === '/v1/pages' && req.method === 'POST') {
                res.end(JSON.stringify({ id: 'page_new_456', url: 'https://www.notion.so/page_new_456' }));
                return;
            }
            if (url === '/notion/oauth/token' && req.method === 'POST') {
                res.end(
                    JSON.stringify({
                        access_token: 'ntn_oauth_mock_tok',
                        workspace_name: 'Mock Notion WS',
                    })
                );
                return;
            }

            res.statusCode = 404;
            res.end(JSON.stringify({ error: `unexpected ${req.method} ${url}` }));
        });
    });

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const addr = server.address();
    assert(addr && typeof addr === 'object');
    return {
        server,
        baseUrl: `http://127.0.0.1:${addr.port}`,
        getDeletedInvoiceId: () => stripeDeletedInvoiceId,
        seenAuthHeaders,
        seenBodies,
    };
}

async function main() {
    console.log('=== Batch 1 Tests: HubSpot, Stripe, Notion & Marketing Agent ===\n');

    const prevAllowPrivate = process.env.ALLOW_PRIVATE_CONNECTOR_URLS;
    process.env.ALLOW_PRIVATE_CONNECTOR_URLS = 'true';

    const orgId = `org_batch1_${Date.now()}`;
    const userId = `usr_batch1_${Date.now()}`;
    const uri = process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017/visibility_docs_ai';
    await mongoose.connect(uri);

    const mock = await startMockVendorServer();
    const envBackup = { ...process.env };

    try {
        await check('Marketing Agent registered in catalogs, pricing, tool registry, and T3 gates', async () => {
            assert((ANALYTICS_AGENT_IDS as readonly string[]).includes('marketing_agent'));
            assert((PLAN_AGENT_IDS as readonly string[]).includes('marketing_agent'));
            assert.strictEqual(agentForDocType('campaign_brief'), 'marketing_agent');
            assert.strictEqual(agentForDocType('brand_guideline'), 'marketing_agent');

            const mktTools = getToolsForAgent('marketing_agent').map((t) => t.name);
            assert(mktTools.includes('crm.lookup_contact'));
            assert(mktTools.includes('crm.upsert_contact'));
            assert(mktTools.includes('crm.create_deal'));
            assert(mktTools.includes('crm.log_note'));
            assert(mktTools.includes('notion.search_pages'));
            assert(mktTools.includes('notion.create_page'));
            assert(mktTools.includes('marketing.send_campaign_email'));

            assert.strictEqual(getTool('marketing.send_campaign_email')?.riskTier, 'high_risk');
            assert.strictEqual(getTool('stripe.send_invoice')?.riskTier, 'high_risk');
            assert.strictEqual(isReversibleTool('stripe.create_draft_invoice'), true);

            // Ensure all newly added tools emit valid JSON Schema without $schema
            for (const name of [
                'crm.lookup_contact',
                'crm.upsert_contact',
                'crm.create_deal',
                'crm.log_note',
                'stripe.lookup_customer',
                'stripe.create_draft_invoice',
                'stripe.send_invoice',
                'notion.search_pages',
                'notion.create_page',
                'marketing.send_campaign_email',
            ]) {
                const tool = getTool(name);
                assert(tool, `Missing tool ${name}`);
                const schema = toolToJsonSchema(tool);
                assert.strictEqual('$schema' in schema, false);
            }

            assert(STARTER_TRIGGER_TEMPLATES.some((t) => t.agentId === 'marketing_agent'));
            assert(STARTER_TRIGGER_TEMPLATES.some((t) => t.id === 'stripe_overdue_invoices_daily'));
        });

        await check('HubSpot CRM adapter supports test, lookup, upsert, deal creation, and notes', async () => {
            const conn = {
                connectionId: 'conn_hs_mock',
                organizationId: orgId,
                providerId: 'hubspot',
                config: { baseUrl: mock.baseUrl },
                secrets: { accessToken: 'pat-mock-hs' },
            } as any;

            const testMsg = await hubspotTestConnection(conn);
            assert(/HubSpot CRM connected/i.test(testMsg));

            const found = await hubspotLookupContact(conn, 'existing@acme.test');
            assert.strictEqual(found.length, 1);
            assert.strictEqual(found[0].id, 'hs_c_101');

            const updated = await hubspotUpsertContact(conn, { email: 'existing@acme.test', company: 'Acme v2' });
            assert.strictEqual(updated.created, false);
            assert.strictEqual(updated.id, 'hs_c_101');

            const created = await hubspotUpsertContact(conn, { email: 'lead@new.test', firstName: 'Grace' });
            assert.strictEqual(created.created, true);
            assert.strictEqual(created.id, 'hs_c_new_202');

            const deals = await hubspotLookupDeal(conn, 'Renewal');
            assert.strictEqual(deals[0].amount, 12000);

            const deal = await hubspotCreateDeal(conn, { dealName: 'New Enterprise Deal', amount: 5000 });
            assert.strictEqual(deal.id, 'hs_d_new_99');

            const note = await hubspotLogNote(conn, { body: 'Signed MSA uploaded.', contactId: 'hs_c_101', dealId: 'hs_d_1' });
            assert.strictEqual(note.noteId, 'hs_note_7');
        });

        await check('Stripe Finance adapter supports draft invoices, send, and live MongoDB Tier-2 Undo delete', async () => {
            const conn = await IntegrationConnection.create({
                connectionId: `conn_stripe_${Date.now()}`,
                organizationId: orgId,
                providerId: 'stripe',
                label: 'Stripe Sandbox',
                config: { baseUrl: mock.baseUrl, defaultCurrency: 'usd' },
                secrets: { secretKey: 'sk_test_mock_key' },
                ingestApiKey: `vdint_st_${Date.now()}`,
                isActive: true,
                createdBy: userId,
            });

            const testMsg = await stripeTestConnection(conn);
            assert(/Stripe connected/i.test(testMsg));

            const customers = await stripeLookupCustomer(conn, 'billing@acme.test');
            assert.strictEqual(customers[0].id, 'cus_mock_1');

            const invoices = await stripeListInvoices(conn, { status: 'draft' });
            assert.strictEqual(invoices[0].amountDue, 500);

            const status = await stripeGetPaymentStatus(conn, 'in_draft_1');
            assert.strictEqual(status.paid, false);

            const draft = await stripeCreateDraftInvoice(conn, {
                customerId: 'cus_mock_1',
                description: 'Advisory Retainer',
                amountCents: 50000,
            });
            assert.strictEqual(draft.invoiceId, 'in_draft_1');
            assert(mock.seenBodies['/v1/invoices'].includes('auto_advance=false'));

            const sent = await stripeSendInvoice(conn, draft.invoiceId);
            assert.strictEqual(sent.status, 'open');

            const undo = await recordUndoSnapshot({
                organizationId: orgId,
                runId: 'run_st_1',
                agentId: 'finance_agent',
                toolName: 'stripe.create_draft_invoice',
                executedByUserId: userId,
                args: { customerId: 'cus_mock_1' },
                outputData: { invoiceId: 'in_draft_1', connectionId: conn.connectionId },
                outputSummary: 'Created draft Stripe invoice in_draft_1',
            });
            assert(undo);
            const undone = await executeUndoAction({
                user: { userId, role: 'admin', organizationId: orgId, permissions: [] } as any,
                undoId: undo!.undoId,
            });
            assert.strictEqual(undone.undo.status, 'undone');
            assert.strictEqual(mock.getDeletedInvoiceId(), 'in_draft_1');
        });

        await check('Notion adapter + JSON Basic-Auth OAuth exchange work end-to-end', async () => {
            const conn = {
                connectionId: 'conn_notion_mock',
                organizationId: orgId,
                providerId: 'notion',
                config: { baseUrl: mock.baseUrl, defaultPageId: 'page_123' },
                secrets: { accessToken: 'ntn_mock_secret' },
            } as any;

            const testMsg = await notionTestConnection(conn);
            assert(/Notion connected/i.test(testMsg));

            const pages = await notionSearchPages(conn, 'Launch');
            assert.strictEqual(pages[0].title, 'Q4 Launch Brief');

            const created = await notionCreatePage(conn, {
                title: 'Spring Campaign Brief',
                content: 'Paragraph 1\n\nParagraph 2',
            });
            assert.strictEqual(created.pageId, 'page_new_456');

            // Verify Notion & HubSpot appear in OAuth status metadata
            const status = listOAuthProviderStatuses('http://localhost:5100');
            assert(status.providers.hubspot);
            assert(status.providers.notion);

            process.env.NOTION_CLIENT_ID = 'notion_id';
            process.env.NOTION_CLIENT_SECRET = 'notion_sec';
            process.env.NOTION_OAUTH_AUTHORIZE_URL = `${mock.baseUrl}/notion/oauth/authorize`;
            process.env.NOTION_OAUTH_TOKEN_URL = `${mock.baseUrl}/notion/oauth/token`;

            const start = await createOAuthAuthorizeUrl({
                providerId: 'notion',
                organizationId: orgId,
                userId,
                redirectOrigin: 'http://localhost:3124',
                apiBaseUrl: 'http://localhost:5100',
            });
            assert.strictEqual(new URL(start.authorizeUrl).searchParams.get('scope'), null);
            const cb = await handleOAuthCallback({
                providerId: 'notion',
                code: 'notion_code_1',
                state: start.state,
                query: { code: 'notion_code_1', state: start.state },
                apiBaseUrl: 'http://localhost:5100',
            });
            assert.strictEqual(cb.ok, true);
            assert(mock.seenAuthHeaders['/notion/oauth/token']?.startsWith('Basic '));
            const parsedTokenBody = JSON.parse(mock.seenBodies['/notion/oauth/token'] || '{}');
            assert.strictEqual(parsedTokenBody.grant_type, 'authorization_code');
        });

        console.log('\nBATCH1_TESTS_OK=1 (4 checks passed)');
    } finally {
        process.env = envBackup;
        if (prevAllowPrivate === undefined) delete process.env.ALLOW_PRIVATE_CONNECTOR_URLS;
        else process.env.ALLOW_PRIVATE_CONNECTOR_URLS = prevAllowPrivate;
        await Promise.all([
            IntegrationConnection.deleteMany({ organizationId: orgId }),
            UndoAction.deleteMany({ organizationId: orgId }),
            OAuthState.deleteMany({ organizationId: orgId }),
            ActivityLog.deleteMany({ organizationId: orgId }),
        ]);
        mock.server.close();
        await mongoose.disconnect();
    }
}

main().catch((err) => {
    console.error('BATCH1_TESTS_FAIL:', err);
    process.exit(1);
});
