/**
 * Google Ads API v26 Read-Only Connector Verification Suite:
 *   - Tool registry invariants (5 tools, ALL riskTier === 'read', zero mutations, valid JSON schema)
 *   - Starter trigger template (`google_ads_wasted_spend_weekly`, shadowMode: true)
 *   - Input sanitization (`normalizeCustomerId`, `buildGaqlDateClause` GAQL injection guards)
 *   - SSRF guard when `ALLOW_PRIVATE_CONNECTOR_URLS` is unset
 *   - OAuth refresh_token exchange + in-memory token caching
 *   - `developer-token` & hyphen-stripped `login-customer-id` headers
 *   - `listAccessibleCustomers`, MCC enrichment, account summary, campaign performance,
 *     wasted spend (search terms + keywords), and daily trend (`cost_micros` conversion, CPA/ROAS math)
 *   - 1-click Google Ads OAuth authorize URL (PKCE + `adwords` scope + fallback env creds) & callback
 *   - `SECRET_FIELD_KEYS` includes `developerToken`
 *
 * Usage: npx tsx src/scripts/testGoogleAdsConnector.ts
 */
import assert from 'assert';
import http from 'http';
import dotenv from 'dotenv';
import mongoose from 'mongoose';

dotenv.config();

import IntegrationConnection from '../models/IntegrationConnection';
import OAuthState from '../models/OAuthState';
import ActivityLog from '../models/ActivityLog';
import { INTEGRATION_PROVIDER_IDS, SECRET_FIELD_KEYS } from '../constants/integrations';
import { getProviderCapabilities } from '../constants/integrationCapabilities';
import {
    AGENT_TOOL_REGISTRY,
    getTool,
    getToolsForAgent,
    toolToJsonSchema,
} from '../agentRuntime/toolRegistry';
import {
    buildGaqlDateClause,
    googleAdsGetAccountSummary,
    googleAdsGetCampaignPerformance,
    googleAdsGetDailyTrend,
    googleAdsGetWastedSpend,
    googleAdsListAccounts,
    googleAdsTestConnection,
    normalizeCustomerId,
} from '../services/googleAdsService';
import {
    createOAuthAuthorizeUrl,
    handleOAuthCallback,
    listOAuthProviderStatuses,
} from '../services/integrationOAuthService';
import { testRemoteProviderConnection } from '../services/integrationProviderTests';
import { STARTER_TRIGGER_TEMPLATES } from '../services/agentTriggerService';
import { extractVisualsFromSteps } from '../services/agentStepVisuals';

async function check(name: string, fn: () => Promise<void>) {
    await fn();
    console.log(`✓ ${name}`);
}

async function startMockGoogleAdsServer() {
    let tokenCalls = 0;
    const seenHeaders: Array<{ url: string; auth?: string; devToken?: string; loginCustomerId?: string }> = [];
    const seenQueries: Array<{ url: string; query: string }> = [];

    const server = http.createServer((req, res) => {
        let body = '';
        req.on('data', (c) => (body += c.toString('utf8')));
        req.on('end', () => {
            const url = req.url || '/';
            res.setHeader('Content-Type', 'application/json');

            // === OAuth Token Endpoint ===
            if (url === '/oauth2/token' && req.method === 'POST') {
                const params = new URLSearchParams(body);
                if (params.get('grant_type') === 'refresh_token') {
                    tokenCalls += 1;
                    assert.strictEqual(params.get('client_id'), 'ads_client_id');
                    assert.strictEqual(params.get('client_secret'), 'ads_client_secret');
                    assert.strictEqual(params.get('refresh_token'), '1//mock_refresh_tok');
                    res.end(
                        JSON.stringify({
                            access_token: 'ya29.mock_refreshed_token',
                            expires_in: 3600,
                            token_type: 'Bearer',
                        })
                    );
                    return;
                }
                if (params.get('grant_type') === 'authorization_code') {
                    res.end(
                        JSON.stringify({
                            access_token: 'ya29.mock_oauth_cb_token',
                            refresh_token: '1//mock_oauth_cb_refresh',
                            expires_in: 3600,
                            token_type: 'Bearer',
                        })
                    );
                    return;
                }
            }

            if (url === '/oauth2/userinfo' && req.method === 'GET') {
                res.end(JSON.stringify({ email: 'ads-analyst@acme.test' }));
                return;
            }

            // Record Google Ads API headers
            seenHeaders.push({
                url,
                auth: req.headers.authorization,
                devToken: String(req.headers['developer-token'] || ''),
                loginCustomerId: String(req.headers['login-customer-id'] || ''),
            });

            // === listAccessibleCustomers ===
            if (url === '/v26/customers:listAccessibleCustomers' && req.method === 'GET') {
                res.end(
                    JSON.stringify({
                        resourceNames: ['customers/4259962186', 'customers/1234567890'],
                    })
                );
                return;
            }

            // === searchStream ===
            if (url.endsWith('/googleAds:searchStream') && req.method === 'POST') {
                const parsed = JSON.parse(body || '{}');
                const query = String(parsed.query || '');
                seenQueries.push({ url, query });

                if (query.includes('FROM customer_client')) {
                    res.end(
                        JSON.stringify([
                            {
                                results: [
                                    {
                                        customerClient: {
                                            id: '4259962186',
                                            descriptiveName: 'Visibility MCC',
                                            currencyCode: 'USD',
                                            timeZone: 'America/New_York',
                                            manager: true,
                                            status: 'ENABLED',
                                        },
                                    },
                                    {
                                        customerClient: {
                                            id: '1234567890',
                                            descriptiveName: 'Acme Search Ads',
                                            currencyCode: 'USD',
                                            timeZone: 'America/New_York',
                                            manager: false,
                                            status: 'ENABLED',
                                        },
                                    },
                                ],
                            },
                        ])
                    );
                    return;
                }

                if (query.includes('segments.date,') && query.includes('FROM customer')) {
                    res.end(
                        JSON.stringify([
                            {
                                results: [
                                    {
                                        segments: { date: '2026-12-01' },
                                        metrics: {
                                            costMicros: '25000000',
                                            impressions: '1000',
                                            clicks: '50',
                                            conversions: 2,
                                            conversionsValue: 200,
                                        },
                                    },
                                    {
                                        segments: { date: '2026-12-02' },
                                        metrics: {
                                            costMicros: '15000000',
                                            impressions: '800',
                                            clicks: '30',
                                            conversions: 0,
                                            conversionsValue: 0,
                                        },
                                    },
                                ],
                            },
                        ])
                    );
                    return;
                }

                if (query.includes('FROM customer')) {
                    res.end(
                        JSON.stringify([
                            {
                                results: [
                                    {
                                        customer: {
                                            id: '1234567890',
                                            descriptiveName: 'Acme Search Ads',
                                            currencyCode: 'USD',
                                        },
                                        metrics: {
                                            costMicros: '120000000',
                                            impressions: '4000',
                                            clicks: '200',
                                            conversions: 8,
                                            conversionsValue: 480,
                                        },
                                    },
                                ],
                            },
                        ])
                    );
                    return;
                }

                if (query.includes('FROM campaign')) {
                    res.end(
                        JSON.stringify([
                            {
                                results: [
                                    {
                                        campaign: {
                                            id: '991',
                                            name: 'Brand Search',
                                            status: 'ENABLED',
                                            advertisingChannelType: 'SEARCH',
                                        },
                                        campaignBudget: { amountMicros: '50000000' },
                                        metrics: {
                                            costMicros: '80000000',
                                            impressions: '2000',
                                            clicks: '160',
                                            conversions: 8,
                                            conversionsValue: 480,
                                        },
                                    },
                                    {
                                        campaign: {
                                            id: '992',
                                            name: 'Generic Prospecting',
                                            status: 'ENABLED',
                                            advertisingChannelType: 'SEARCH',
                                        },
                                        campaignBudget: { amountMicros: '25000000' },
                                        metrics: {
                                            costMicros: '40000000',
                                            impressions: '2000',
                                            clicks: '40',
                                            conversions: 0,
                                            conversionsValue: 0,
                                        },
                                    },
                                ],
                            },
                        ])
                    );
                    return;
                }

                if (query.includes('FROM search_term_view')) {
                    res.end(
                        JSON.stringify([
                            {
                                results: [
                                    {
                                        searchTermView: {
                                            searchTerm: 'free invoice template pdf',
                                            status: 'NONE',
                                        },
                                        campaign: { name: 'Generic Prospecting' },
                                        adGroup: { name: 'AP Automation' },
                                        metrics: {
                                            costMicros: '27500000',
                                            clicks: '22',
                                            impressions: '400',
                                            conversions: 0,
                                        },
                                    },
                                ],
                            },
                        ])
                    );
                    return;
                }

                if (query.includes('FROM keyword_view')) {
                    res.end(
                        JSON.stringify([
                            {
                                results: [
                                    {
                                        adGroupCriterion: {
                                            keyword: { text: 'free ocr tool', matchType: 'BROAD' },
                                        },
                                        campaign: { name: 'Generic Prospecting' },
                                        adGroup: { name: 'AP Automation' },
                                        metrics: {
                                            costMicros: '19000000',
                                            clicks: '15',
                                            impressions: '300',
                                            conversions: 0,
                                        },
                                    },
                                ],
                            },
                        ])
                    );
                    return;
                }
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
        getTokenCalls: () => tokenCalls,
        seenHeaders,
        seenQueries,
    };
}

async function main() {
    console.log('=== Google Ads API v26 Read-Only Connector Tests ===\n');

    const envBackup = { ...process.env };
    const uri = process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017/visibility_docs_ai';
    await mongoose.connect(uri);

    const orgId = `org_gads_${Date.now()}`;
    const userId = `usr_gads_${Date.now()}`;
    const mock = await startMockGoogleAdsServer();

    try {
        await check('Registry, capabilities, secrets, and trigger invariants are strictly read-only', async () => {
            assert((INTEGRATION_PROVIDER_IDS as readonly string[]).includes('google_ads'));
            assert(SECRET_FIELD_KEYS.has('developerToken'));
            assert.strictEqual(getProviderCapabilities('google_ads').remoteTest, true);
            assert.strictEqual(getProviderCapabilities('google_ads').erpWriteBack, false);

            const gadsTools = AGENT_TOOL_REGISTRY.filter((t) => t.name.startsWith('google_ads.'));
            assert.strictEqual(gadsTools.length, 5);
            for (const tool of gadsTools) {
                assert.strictEqual(tool.riskTier, 'read', `${tool.name} must be Tier-1 read-only`);
                const schema = toolToJsonSchema(tool);
                assert.strictEqual('$schema' in schema, false);
            }

            const mktNames = getToolsForAgent('marketing_agent').map((t) => t.name);
            for (const name of [
                'google_ads.list_accounts',
                'google_ads.get_account_summary',
                'google_ads.get_campaign_performance',
                'google_ads.get_wasted_spend',
                'google_ads.get_daily_trend',
            ]) {
                assert(mktNames.includes(name), `marketing_agent missing ${name}`);
                assert(getTool(name));
            }

            const finNames = getToolsForAgent('finance_agent').map((t) => t.name);
            assert(finNames.includes('google_ads.get_account_summary'));
            assert(finNames.includes('google_ads.get_campaign_performance'));
            assert(finNames.includes('google_ads.get_daily_trend'));
            assert(!finNames.includes('google_ads.get_wasted_spend'));

            const tpl = STARTER_TRIGGER_TEMPLATES.find((t) => t.id === 'google_ads_wasted_spend_weekly');
            assert(tpl);
            assert.strictEqual(tpl!.agentId, 'marketing_agent');
            assert.strictEqual(tpl!.shadowMode, true);
        });

        await check('Customer ID & GAQL date sanitizers block injection payloads', async () => {
            assert.strictEqual(normalizeCustomerId('425-996-2186'), '4259962186');
            assert.strictEqual(normalizeCustomerId('123 456 7890'), '1234567890');
            assert.strictEqual(normalizeCustomerId(''), '');
            assert.throws(() => normalizeCustomerId('123 OR 1=1'), /Invalid Google Ads/);

            assert.strictEqual(buildGaqlDateClause({ dateRange: 'LAST_7_DAYS' }).clause, 'segments.date DURING LAST_7_DAYS');
            assert.strictEqual(buildGaqlDateClause({ dateRange: 'ALL_TIME' }).clause, '');
            assert.strictEqual(
                buildGaqlDateClause({ startDate: '2026-12-01', endDate: '2026-12-15' }).clause,
                "segments.date BETWEEN '2026-12-01' AND '2026-12-15'"
            );
            assert.throws(() => buildGaqlDateClause({ dateRange: "LAST_7_DAYS' OR '1'='1" }), /Unsupported/);
            assert.throws(() => buildGaqlDateClause({ startDate: '2026-12-20', endDate: '2026-12-01' }), /on or before/);
        });

        await check('SSRF policy blocks private/metadata Google Ads baseUrl by default', async () => {
            delete process.env.ALLOW_PRIVATE_CONNECTOR_URLS;
            const badConn = {
                connectionId: 'conn_gads_ssrf',
                organizationId: orgId,
                providerId: 'google_ads',
                config: { baseUrl: 'http://169.254.169.254/latest/meta-data' },
                secrets: { developerToken: 'dev_tok', accessToken: 'tok' },
            } as any;
            await assert.rejects(() => googleAdsListAccounts(badConn), /SSRF/);
        });

        await check('Adapter exchanges refresh_token once, sends MCC header, and parses all 5 read endpoints', async () => {
            process.env.ALLOW_PRIVATE_CONNECTOR_URLS = 'true';
            const conn = {
                connectionId: 'conn_gads_mock',
                organizationId: orgId,
                providerId: 'google_ads',
                config: {
                    baseUrl: `${mock.baseUrl}/v26`,
                    tokenUrl: `${mock.baseUrl}/oauth2/token`,
                    loginCustomerId: '425-996-2186',
                    customerId: '123-456-7890',
                    clientId: 'ads_client_id',
                },
                secrets: {
                    developerToken: 'dev_tok_test',
                    clientSecret: 'ads_client_secret',
                    refreshToken: '1//mock_refresh_tok',
                },
            } as any;

            const testMsg = await testRemoteProviderConnection(conn);
            assert(/Google Ads v26 connected/i.test(testMsg));

            const accounts = await googleAdsListAccounts(conn);
            assert.strictEqual(accounts.loginCustomerId, '4259962186');
            assert.strictEqual(accounts.accounts.length, 2);
            assert.strictEqual(
                accounts.accounts.find((a) => a.customerId === '1234567890')?.descriptiveName,
                'Acme Search Ads'
            );

            const summary = await googleAdsGetAccountSummary(conn, { dateRange: 'LAST_30_DAYS' });
            assert.strictEqual(summary.spend, 120);
            assert.strictEqual(summary.ctrPct, 5);
            assert.strictEqual(summary.avgCpc, 0.6);
            assert.strictEqual(summary.cpa, 15);
            assert.strictEqual(summary.roas, 4);

            const campaigns = await googleAdsGetCampaignPerformance(conn, { dateRange: 'LAST_30_DAYS' });
            assert.strictEqual(campaigns.campaigns.length, 2);
            assert.strictEqual(campaigns.campaigns[0].dailyBudget, 50);
            assert.strictEqual(campaigns.campaigns[0].roas, 6);
            assert.strictEqual(campaigns.campaigns[1].cpa, null);

            const wasted = await googleAdsGetWastedSpend(conn, { dateRange: 'LAST_30_DAYS', minSpend: 5 });
            assert.strictEqual(wasted.totalWastedSpend, 27.5);
            assert.strictEqual(wasted.searchTerms[0].searchTerm, 'free invoice template pdf');
            assert.strictEqual(wasted.keywords[0].keywordText, 'free ocr tool');

            const trend = await googleAdsGetDailyTrend(conn, {
                startDate: '2026-12-01',
                endDate: '2026-12-02',
            });
            assert.strictEqual(trend.series.length, 2);
            assert.strictEqual(trend.series[0].spend, 25);
            assert.strictEqual(trend.series[0].roas, 8);
            assert.strictEqual(trend.series[1].cpa, null);

            // In-memory cache should reuse refreshed access token across all calls
            assert.strictEqual(mock.getTokenCalls(), 1);
            assert(mock.seenHeaders.every((h) => h.devToken === 'dev_tok_test'));
            assert(mock.seenHeaders.every((h) => h.loginCustomerId === '4259962186'));
            assert(mock.seenHeaders.every((h) => h.auth === 'Bearer ya29.mock_refreshed_token'));
            assert(mock.seenQueries.some((q) => q.query.includes('metrics.cost_micros > 5000000')));
        });

        await check('1-click Google Ads OAuth uses PKCE, adwords scope, and env fallback cleanly', async () => {
            delete process.env.GOOGLE_ADS_CLIENT_ID;
            delete process.env.GOOGLE_ADS_CLIENT_SECRET;
            process.env.GOOGLE_CLIENT_ID = 'shared_google_id';
            process.env.GOOGLE_CLIENT_SECRET = 'shared_google_secret';
            process.env.GOOGLE_OAUTH_AUTHORIZE_URL = `${mock.baseUrl}/oauth2/authorize`;
            process.env.GOOGLE_OAUTH_TOKEN_URL = `${mock.baseUrl}/oauth2/token`;
            process.env.GOOGLE_USERINFO_URL = `${mock.baseUrl}/oauth2/userinfo`;

            const statuses = listOAuthProviderStatuses('http://localhost:5100');
            assert(statuses.providers.google_ads);
            assert.strictEqual(statuses.providers.google_ads.oauthFamily, 'google_ads');
            assert.strictEqual(statuses.providers.google_ads.configured, true);

            const start = await createOAuthAuthorizeUrl({
                providerId: 'google_ads',
                organizationId: orgId,
                userId,
                redirectOrigin: 'http://localhost:3124',
                apiBaseUrl: 'http://localhost:5100',
            });
            const authUrl = new URL(start.authorizeUrl);
            assert.strictEqual(authUrl.searchParams.get('code_challenge_method'), 'S256');
            assert(authUrl.searchParams.get('scope')?.includes('https://www.googleapis.com/auth/adwords'));
            assert.strictEqual(authUrl.searchParams.get('access_type'), 'offline');

            const cb = await handleOAuthCallback({
                providerId: 'google_ads',
                code: 'mock_code_gads',
                state: start.state,
                query: { code: 'mock_code_gads', state: start.state },
                apiBaseUrl: 'http://localhost:5100',
            });
            assert.strictEqual(cb.ok, true);
            const saved = await IntegrationConnection.findOne({ connectionId: cb.connectionId }).lean();
            assert(saved);
            assert.strictEqual(saved!.config?.accountEmail, 'ads-analyst@acme.test');
            assert.strictEqual(saved!.secrets?.refreshToken, '1//mock_oauth_cb_refresh');
        });

        await check('extractVisualsFromSteps builds ordered Google Ads charts & tables with currency', async () => {
            const visuals = extractVisualsFromSteps('marketing_agent', [
                {
                    stepIndex: 0,
                    kind: 'tool_call',
                    toolName: 'google_ads.get_account_summary',
                    status: 'completed',
                    output: { data: { customerId: '1234567890', currencyCode: 'USD', spend: 120 } },
                },
                {
                    stepIndex: 1,
                    kind: 'tool_call',
                    toolName: 'google_ads.get_wasted_spend',
                    status: 'completed',
                    output: {
                        data: {
                            customerId: '1234567890',
                            dateRange: 'LAST_30_DAYS',
                            totalWastedSpend: 27.5,
                            searchTerms: [
                                { searchTerm: 'free invoice template', campaignName: 'Generic', spend: 27.5, clicks: 22, avgCpc: 1.25 },
                            ],
                        },
                    },
                },
                {
                    stepIndex: 2,
                    kind: 'tool_call',
                    toolName: 'google_ads.get_campaign_performance',
                    status: 'completed',
                    output: {
                        data: {
                            customerId: '1234567890',
                            dateRange: 'LAST_30_DAYS',
                            campaigns: [
                                { name: 'Brand Search', status: 'ENABLED', spend: 80, conversionValue: 480, clicks: 160, ctrPct: 8, conversions: 8, cpa: 10, roas: 6 },
                            ],
                        },
                    },
                },
                {
                    stepIndex: 3,
                    kind: 'tool_call',
                    toolName: 'google_ads.get_daily_trend',
                    status: 'completed',
                    output: {
                        data: {
                            customerId: '1234567890',
                            dateRange: 'LAST_7_DAYS',
                            series: [
                                { date: '2026-12-01', spend: 25, conversionValue: 200, clicks: 50, conversions: 2 },
                                { date: '2026-12-02', spend: 15, conversionValue: 0, clicks: 30, conversions: 0 },
                            ],
                        },
                    },
                },
            ] as any);

            assert.strictEqual(visuals.length, 6);
            assert.deepStrictEqual(
                visuals.map((v) => v.kind),
                ['area', 'line', 'bar', 'table', 'bar', 'table']
            );
            assert.strictEqual(visuals[0].currency, 'USD');
            assert.strictEqual(visuals[2].currency, 'USD');
            assert.strictEqual(visuals[4].currency, 'USD');
            assert(visuals[3].data[0].roas === '6.00x');
            assert(visuals[5].data[0].spend === 'USD 27.50');
        });

        console.log('\nGOOGLE_ADS_TESTS_OK=1 (6 checks passed)');
    } finally {
        process.env = envBackup;
        await Promise.all([
            IntegrationConnection.deleteMany({ organizationId: orgId }),
            OAuthState.deleteMany({ organizationId: orgId }),
            ActivityLog.deleteMany({ organizationId: orgId }),
        ]);
        mock.server.close();
        await mongoose.disconnect();
    }
}

main().catch((err) => {
    console.error('GOOGLE_ADS_TESTS_FAIL:', err);
    process.exit(1);
});
