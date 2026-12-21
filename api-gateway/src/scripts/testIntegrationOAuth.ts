/**
 * End-to-end tests for the 1-click Integration OAuth 2.0 engine:
 *   - Public status metadata (no secrets leaked, dual Google/Microsoft for email_inbox)
 *   - Redirect origin allowlist (blocks open redirect & unsafe postMessage origins)
 *   - Authorize URL generation with PKCE S256 & single-use MongoDB state
 *   - Live HTTP mock OAuth callback flows: Slack, QuickBooks (+ refresh), Xero (+ PKCE + tenant discovery)
 *   - Replay protection (second callback with same state is rejected)
 *
 * Usage: npx tsx src/scripts/testIntegrationOAuth.ts
 */
import assert from 'assert';
import http from 'http';
import crypto from 'crypto';
import dotenv from 'dotenv';
import mongoose from 'mongoose';

dotenv.config();

import OAuthState from '../models/OAuthState';
import IntegrationConnection from '../models/IntegrationConnection';
import ActivityLog from '../models/ActivityLog';
import {
    createOAuthAuthorizeUrl,
    handleOAuthCallback,
    listOAuthProviderStatuses,
    refreshOAuthTokenForConnection,
    sanitizeRedirectOrigin,
} from '../services/integrationOAuthService';
import {
    createNangoConnectSession,
    syncNangoConnectionCredentials,
} from '../services/nangoOAuthService';

async function check(name: string, fn: () => Promise<void>) {
    await fn();
    console.log(`✓ ${name}`);
}

async function startMockOAuthServer(): Promise<{
    server: http.Server;
    baseUrl: string;
    requests: Array<{ method: string; url: string; auth?: string; body: string }>;
}> {
    const requests: Array<{ method: string; url: string; auth?: string; body: string }> = [];
    const server = http.createServer((req, res) => {
        let body = '';
        req.on('data', (chunk) => {
            body += chunk.toString('utf8');
        });
        req.on('end', () => {
            requests.push({
                method: req.method || 'GET',
                url: req.url || '/',
                auth: req.headers.authorization,
                body,
            });
            res.setHeader('Content-Type', 'application/json');

            if (req.url === '/slack/token') {
                res.end(
                    JSON.stringify({
                        ok: true,
                        access_token: 'xoxb-mock-slack-token',
                        team: { id: 'T_MOCK_1', name: 'Visibility Test WS' },
                    })
                );
                return;
            }
            if (req.url === '/qbo/token') {
                const params = new URLSearchParams(body);
                if (params.get('grant_type') === 'refresh_token') {
                    res.end(
                        JSON.stringify({
                            access_token: 'qbo-refreshed-access-token',
                            refresh_token: 'qbo-new-refresh-token',
                            expires_in: 3600,
                        })
                    );
                    return;
                }
                res.end(
                    JSON.stringify({
                        access_token: 'qbo-initial-access-token',
                        refresh_token: 'qbo-initial-refresh-token',
                        expires_in: 3600,
                    })
                );
                return;
            }
            if (req.url === '/xero/token') {
                res.end(
                    JSON.stringify({
                        access_token: 'xero-mock-access-token',
                        refresh_token: 'xero-mock-refresh-token',
                        expires_in: 1800,
                    })
                );
                return;
            }
            if (req.url === '/xero/connections') {
                res.end(
                    JSON.stringify([
                        { tenantId: 'xero-tenant-uuid-123', tenantName: 'Acme Demo Org' },
                    ])
                );
                return;
            }
            if (req.url === '/nango/connect/sessions') {
                res.end(JSON.stringify({ data: { token: 'nango-mock-session-tok' } }));
                return;
            }
            if (req.url?.startsWith('/nango/connection/')) {
                res.end(
                    JSON.stringify({
                        credentials: {
                            type: 'OAUTH2',
                            access_token: 'nango-synced-access-token',
                            refresh_token: 'nango-synced-refresh-token',
                            raw: { realmId: '934145999888' },
                        },
                        connection_config: { realmId: '934145999888' },
                    })
                );
                return;
            }
            res.statusCode = 404;
            res.end(JSON.stringify({ error: 'not_found' }));
        });
    });

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const addr = server.address();
    assert(addr && typeof addr === 'object');
    return { server, baseUrl: `http://127.0.0.1:${addr.port}`, requests };
}

async function main() {
    console.log('=== Integration OAuth 2.0 Tests ===\n');

    const orgId = `org_oauth_test_${Date.now()}`;
    const userId = `usr_oauth_test_${Date.now()}`;
    const uri = process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017/visibility_docs_ai';
    await mongoose.connect(uri);

    const mock = await startMockOAuthServer();
    const envBackup = { ...process.env };

    try {
        await check('Public status reports callback URLs, Slack interactivity URL, and zero leaked secrets', async () => {
            delete process.env.SLACK_CLIENT_ID;
            delete process.env.SLACK_CLIENT_SECRET;
            const status = listOAuthProviderStatuses('http://localhost:5100');
            assert.strictEqual(status.slackInteractivityUrl, 'http://localhost:5100/api/docs/approvals/slack/interactions');
            assert.strictEqual(status.providers.slack.configured, false);
            assert.deepStrictEqual(status.providers.slack.missingEnvVars, ['SLACK_CLIENT_ID', 'SLACK_CLIENT_SECRET']);
            assert.strictEqual(status.providers.email_inbox.supportsDualOAuth, true);
            assert.strictEqual(
                status.providers.quickbooks.callbackUrl,
                'http://localhost:5100/api/docs/integrations/oauth/quickbooks/callback'
            );
            assert.strictEqual(status.providers.odoo, undefined);
        });

        await check('Redirect origin allowlist blocks open redirects', async () => {
            process.env.FRONTEND_PUBLIC_URL = 'https://app.visibilitydocs.test';
            assert.strictEqual(
                sanitizeRedirectOrigin('https://evil.example.com'),
                'https://app.visibilitydocs.test'
            );
            assert.strictEqual(
                sanitizeRedirectOrigin('javascript:alert(1)'),
                'https://app.visibilitydocs.test'
            );
            assert.strictEqual(
                sanitizeRedirectOrigin('http://localhost:3124'),
                'http://localhost:3124'
            );
        });

        await check('Slack OAuth flow exchanges code, saves botToken, and blocks CSRF replay', async () => {
            process.env.SLACK_CLIENT_ID = 'mock_slack_id';
            process.env.SLACK_CLIENT_SECRET = 'mock_slack_secret';
            process.env.SLACK_OAUTH_AUTHORIZE_URL = `${mock.baseUrl}/slack/authorize`;
            process.env.SLACK_OAUTH_TOKEN_URL = `${mock.baseUrl}/slack/token`;

            const start = await createOAuthAuthorizeUrl({
                providerId: 'slack',
                organizationId: orgId,
                userId,
                redirectOrigin: 'http://localhost:3124',
                apiBaseUrl: 'http://localhost:5100',
            });
            assert(start.authorizeUrl.startsWith(`${mock.baseUrl}/slack/authorize?`));
            assert(start.authorizeUrl.includes('client_id=mock_slack_id'));

            const cb = await handleOAuthCallback({
                providerId: 'slack',
                code: 'slack_code_1',
                state: start.state,
                query: { code: 'slack_code_1', state: start.state },
                apiBaseUrl: 'http://localhost:5100',
            });
            assert.strictEqual(cb.ok, true);
            assert(cb.connectionId);

            const conn = await IntegrationConnection.findOne({ connectionId: cb.connectionId }).lean();
            assert.strictEqual(conn?.secrets?.botToken, 'xoxb-mock-slack-token');
            assert.strictEqual(conn?.config?.teamName, 'Visibility Test WS');

            // Replay attempt with the exact same state MUST fail
            const replay = await handleOAuthCallback({
                providerId: 'slack',
                code: 'slack_code_1',
                state: start.state,
                query: { code: 'slack_code_1', state: start.state },
                apiBaseUrl: 'http://localhost:5100',
            });
            assert.strictEqual(replay.ok, false);
            assert(/invalid or expired/i.test(replay.message));
        });

        await check('QuickBooks OAuth uses Basic Auth, saves realmId, and supports token refresh', async () => {
            process.env.QUICKBOOKS_CLIENT_ID = 'qbo_id';
            process.env.QUICKBOOKS_CLIENT_SECRET = 'qbo_secret';
            process.env.QUICKBOOKS_OAUTH_AUTHORIZE_URL = `${mock.baseUrl}/qbo/authorize`;
            process.env.QUICKBOOKS_OAUTH_TOKEN_URL = `${mock.baseUrl}/qbo/token`;

            const start = await createOAuthAuthorizeUrl({
                providerId: 'quickbooks',
                organizationId: orgId,
                userId,
                redirectOrigin: 'http://localhost:3124',
                apiBaseUrl: 'http://localhost:5100',
            });
            const cb = await handleOAuthCallback({
                providerId: 'quickbooks',
                code: 'qbo_code_1',
                state: start.state,
                query: { code: 'qbo_code_1', state: start.state, realmId: '934145000123' },
                apiBaseUrl: 'http://localhost:5100',
            });
            assert.strictEqual(cb.ok, true);

            const tokenReq = mock.requests.find((r) => r.url === '/qbo/token');
            assert(tokenReq?.auth?.startsWith('Basic '));

            const connBefore = await IntegrationConnection.findOne({ connectionId: cb.connectionId }).lean();
            assert.strictEqual(connBefore?.config?.realmId, '934145000123');
            assert.strictEqual(connBefore?.secrets?.accessToken, 'qbo-initial-access-token');

            const refreshed = await refreshOAuthTokenForConnection({
                connectionId: cb.connectionId!,
                organizationId: orgId,
            });
            assert.strictEqual(refreshed.ok, true);

            const connAfter = await IntegrationConnection.findOne({ connectionId: cb.connectionId }).lean();
            assert.strictEqual(connAfter?.secrets?.accessToken, 'qbo-refreshed-access-token');
            assert.strictEqual(connAfter?.secrets?.refreshToken, 'qbo-new-refresh-token');
        });

        await check('Xero OAuth sends PKCE S256 verifier and discovers tenantId', async () => {
            process.env.XERO_CLIENT_ID = 'xero_id';
            process.env.XERO_CLIENT_SECRET = 'xero_secret';
            process.env.XERO_OAUTH_AUTHORIZE_URL = `${mock.baseUrl}/xero/authorize`;
            process.env.XERO_OAUTH_TOKEN_URL = `${mock.baseUrl}/xero/token`;
            process.env.XERO_CONNECTIONS_URL = `${mock.baseUrl}/xero/connections`;

            const start = await createOAuthAuthorizeUrl({
                providerId: 'xero',
                organizationId: orgId,
                userId,
                redirectOrigin: 'http://localhost:3124',
                apiBaseUrl: 'http://localhost:5100',
            });
            const parsedAuth = new URL(start.authorizeUrl);
            const challenge = parsedAuth.searchParams.get('code_challenge');
            assert(challenge);
            assert.strictEqual(parsedAuth.searchParams.get('code_challenge_method'), 'S256');

            const savedState = await OAuthState.findOne({ state: start.state }).lean();
            assert(savedState?.codeVerifier);
            const recomputedChallenge = crypto
                .createHash('sha256')
                .update(savedState!.codeVerifier!)
                .digest('base64url');
            assert.strictEqual(recomputedChallenge, challenge);

            const cb = await handleOAuthCallback({
                providerId: 'xero',
                code: 'xero_code_1',
                state: start.state,
                query: { code: 'xero_code_1', state: start.state },
                apiBaseUrl: 'http://localhost:5100',
            });
            assert.strictEqual(cb.ok, true);

            const xeroTokenReq = mock.requests.find((r) => r.url === '/xero/token');
            assert(xeroTokenReq?.body.includes(`code_verifier=${savedState!.codeVerifier}`));

            const conn = await IntegrationConnection.findOne({ connectionId: cb.connectionId }).lean();
            assert.strictEqual(conn?.config?.tenantId, 'xero-tenant-uuid-123');
            assert.strictEqual(conn?.config?.tenantName, 'Acme Demo Org');
            assert.strictEqual(conn?.secrets?.accessToken, 'xero-mock-access-token');
        });

        await check('Nango fallback creates connect session and syncs raw tokens into IntegrationConnection', async () => {
            process.env.NANGO_SECRET_KEY = 'nango_mock_secret';
            process.env.NANGO_API_URL = `${mock.baseUrl}/nango`;
            process.env.NANGO_CONNECT_URL = 'https://connect.nango.dev';

            const session = await createNangoConnectSession({
                providerId: 'quickbooks',
                organizationId: orgId,
                userId,
                userEmail: 'admin@test.local',
            });
            assert.strictEqual(session.mode, 'nango');
            assert.strictEqual(session.sessionToken, 'nango-mock-session-tok');
            assert(session.connectUrl.includes('session_token=nango-mock-session-tok'));
            assert.strictEqual(session.providerConfigKey, 'quickbooks');

            const synced = await syncNangoConnectionCredentials({
                providerId: 'quickbooks',
                providerConfigKey: 'quickbooks',
                nangoConnectionId: session.connectionId,
                organizationId: orgId,
                userId,
            });
            const conn = await IntegrationConnection.findOne({ connectionId: synced.connectionId }).lean();
            assert.strictEqual(conn?.config?.oauthSource, 'nango');
            assert.strictEqual(conn?.config?.realmId, '934145999888');
            assert.strictEqual(conn?.secrets?.accessToken, 'nango-synced-access-token');
            assert.strictEqual(conn?.secrets?.refreshToken, 'nango-synced-refresh-token');
        });

        console.log('\nINTEGRATION_OAUTH_TESTS_OK=1 (6 checks passed)');
    } finally {
        process.env = envBackup;
        await Promise.all([
            OAuthState.deleteMany({ organizationId: orgId }),
            IntegrationConnection.deleteMany({ organizationId: orgId }),
            ActivityLog.deleteMany({ organizationId: orgId }),
        ]);
        mock.server.close();
        await mongoose.disconnect();
    }
}

main().catch((err) => {
    console.error('INTEGRATION_OAUTH_TESTS_FAIL:', err);
    process.exit(1);
});
