/**
 * Unified 1-click OAuth 2.0 engine for Visibility Docs integrations.
 * Supports Slack, Google (Drive + Gmail + Calendar), Microsoft (OneDrive + SharePoint + Graph Mail),
 * QuickBooks Online, Xero, DocuSign, and PandaDoc.
 *
 * Security invariants:
 * - Single-use CSRF `state` stored in MongoDB (10-min TTL, atomic findOneAndDelete)
 * - PKCE S256 (`code_verifier` + `code_challenge`) on providers that support it
 * - Strict redirect origin allowlist (never blind open redirect or postMessage('*'))
 * - Tokens stored in `IntegrationConnection.secrets` (never exposed unmasked to clients)
 */
import crypto from 'crypto';
import axios from 'axios';
import { v4 as uuidv4 } from 'uuid';
import OAuthState, { type OAuthFamily } from '../models/OAuthState';
import IntegrationConnection from '../models/IntegrationConnection';
import { recordActivity } from './activityLog';

export type OAuthFamilySpec = {
    family: OAuthFamily;
    displayName: string;
    clientIdEnv: string;
    clientSecretEnv: string;
    fallbackClientIdEnv?: string;
    fallbackClientSecretEnv?: string;
    authorizeUrl: string;
    tokenUrl: string;
    scopes: string[];
    scopeSeparator: string;
    usesPkce: boolean;
    usesBasicTokenAuth: boolean;
    extraAuthorizeParams?: Record<string, string>;
    setupPortalUrl: string;
    appUrl: string;
};

export const PROVIDER_TO_OAUTH_FAMILY: Record<string, OAuthFamily> = {
    slack: 'slack',
    google_drive: 'google',
    email_inbox: 'google',
    onedrive: 'microsoft',
    sharepoint: 'microsoft',
    quickbooks: 'quickbooks',
    xero: 'xero',
    docusign: 'docusign',
    pandadoc: 'pandadoc',
    hubspot: 'hubspot',
    google_ads: 'google_ads',
    notion: 'notion',
};

export function getOAuthFamilyForProvider(
    providerId: string,
    requestedFamily?: string | null
): OAuthFamily | null {
    const pid = String(providerId || '').trim().toLowerCase();
    // email_inbox supports both Google (Gmail) and Microsoft (Outlook/Graph)
    if (pid === 'email_inbox' && requestedFamily === 'microsoft') return 'microsoft';
    if (pid === 'email_inbox' && requestedFamily === 'google') return 'google';
    return PROVIDER_TO_OAUTH_FAMILY[pid] || null;
}

export function getOAuthFamilySpec(family: OAuthFamily): OAuthFamilySpec {
    const msTenant = String(process.env.MICROSOFT_TENANT_ID || 'common').trim() || 'common';
    const dsAuthBase = (
        process.env.DOCUSIGN_AUTH_BASE_URL || 'https://account-d.docusign.com'
    ).replace(/\/$/, '');

    switch (family) {
        case 'slack':
            return {
                family: 'slack',
                displayName: 'Slack',
                clientIdEnv: 'SLACK_CLIENT_ID',
                clientSecretEnv: 'SLACK_CLIENT_SECRET',
                authorizeUrl: process.env.SLACK_OAUTH_AUTHORIZE_URL || 'https://slack.com/oauth/v2/authorize',
                tokenUrl: process.env.SLACK_OAUTH_TOKEN_URL || 'https://slack.com/api/oauth.v2.access',
                scopes: ['channels:read', 'channels:history', 'groups:read', 'groups:history', 'chat:write', 'files:read', 'files:write'],
                scopeSeparator: ',',
                usesPkce: false,
                usesBasicTokenAuth: false,
                setupPortalUrl: 'https://api.slack.com/apps',
                appUrl: 'https://app.slack.com/client',
            };
        case 'google':
            return {
                family: 'google',
                displayName: 'Google',
                clientIdEnv: 'GOOGLE_CLIENT_ID',
                clientSecretEnv: 'GOOGLE_CLIENT_SECRET',
                authorizeUrl: process.env.GOOGLE_OAUTH_AUTHORIZE_URL || 'https://accounts.google.com/o/oauth2/v2/auth',
                tokenUrl: process.env.GOOGLE_OAUTH_TOKEN_URL || 'https://oauth2.googleapis.com/token',
                scopes: [
                    'openid',
                    'email',
                    'https://www.googleapis.com/auth/drive.readonly',
                    'https://www.googleapis.com/auth/drive.file',
                    'https://www.googleapis.com/auth/gmail.readonly',
                    'https://www.googleapis.com/auth/calendar.events',
                ],
                scopeSeparator: ' ',
                usesPkce: true,
                usesBasicTokenAuth: false,
                extraAuthorizeParams: {
                    access_type: 'offline',
                    prompt: 'consent',
                    include_granted_scopes: 'true',
                },
                setupPortalUrl: 'https://console.cloud.google.com/apis/credentials',
                appUrl: 'https://drive.google.com',
            };
        case 'google_ads':
            return {
                family: 'google_ads',
                displayName: 'Google Ads',
                clientIdEnv: 'GOOGLE_ADS_CLIENT_ID',
                clientSecretEnv: 'GOOGLE_ADS_CLIENT_SECRET',
                fallbackClientIdEnv: 'GOOGLE_CLIENT_ID',
                fallbackClientSecretEnv: 'GOOGLE_CLIENT_SECRET',
                authorizeUrl: process.env.GOOGLE_OAUTH_AUTHORIZE_URL || 'https://accounts.google.com/o/oauth2/v2/auth',
                tokenUrl: process.env.GOOGLE_OAUTH_TOKEN_URL || 'https://oauth2.googleapis.com/token',
                scopes: ['openid', 'email', 'https://www.googleapis.com/auth/adwords'],
                scopeSeparator: ' ',
                usesPkce: true,
                usesBasicTokenAuth: false,
                extraAuthorizeParams: {
                    access_type: 'offline',
                    prompt: 'consent',
                    include_granted_scopes: 'true',
                },
                setupPortalUrl: 'https://ads.google.com/aw/apicenter',
                appUrl: 'https://ads.google.com',
            };
        case 'microsoft':
            return {
                family: 'microsoft',
                displayName: 'Microsoft',
                clientIdEnv: 'MICROSOFT_CLIENT_ID',
                clientSecretEnv: 'MICROSOFT_CLIENT_SECRET',
                authorizeUrl:
                    process.env.MICROSOFT_OAUTH_AUTHORIZE_URL ||
                    `https://login.microsoftonline.com/${encodeURIComponent(msTenant)}/oauth2/v2.0/authorize`,
                tokenUrl:
                    process.env.MICROSOFT_OAUTH_TOKEN_URL ||
                    `https://login.microsoftonline.com/${encodeURIComponent(msTenant)}/oauth2/v2.0/token`,
                scopes: ['offline_access', 'openid', 'email', 'Files.ReadWrite.All', 'Sites.Read.All', 'Mail.Read'],
                scopeSeparator: ' ',
                usesPkce: true,
                usesBasicTokenAuth: false,
                setupPortalUrl: 'https://portal.azure.com/#view/Microsoft_AAD_RegisteredApps/ApplicationsListBlade',
                appUrl: 'https://onedrive.live.com',
            };
        case 'quickbooks':
            return {
                family: 'quickbooks',
                displayName: 'QuickBooks Online',
                clientIdEnv: 'QUICKBOOKS_CLIENT_ID',
                clientSecretEnv: 'QUICKBOOKS_CLIENT_SECRET',
                authorizeUrl: process.env.QUICKBOOKS_OAUTH_AUTHORIZE_URL || 'https://appcenter.intuit.com/connect/oauth2',
                tokenUrl: process.env.QUICKBOOKS_OAUTH_TOKEN_URL || 'https://oauth.platform.intuit.com/oauth2/v1/tokens/bearer',
                scopes: ['com.intuit.quickbooks.accounting'],
                scopeSeparator: ' ',
                usesPkce: false,
                usesBasicTokenAuth: true,
                setupPortalUrl: 'https://developer.intuit.com/app/developer/myapps',
                appUrl: 'https://qbo.intuit.com/app/homepage',
            };
        case 'xero':
            return {
                family: 'xero',
                displayName: 'Xero',
                clientIdEnv: 'XERO_CLIENT_ID',
                clientSecretEnv: 'XERO_CLIENT_SECRET',
                authorizeUrl: process.env.XERO_OAUTH_AUTHORIZE_URL || 'https://login.xero.com/identity/connect/authorize',
                tokenUrl: process.env.XERO_OAUTH_TOKEN_URL || 'https://identity.xero.com/connect/token',
                scopes: ['offline_access', 'accounting.transactions', 'accounting.contacts', 'accounting.settings.read'],
                scopeSeparator: ' ',
                usesPkce: true,
                usesBasicTokenAuth: true,
                setupPortalUrl: 'https://developer.xero.com/app/manage',
                appUrl: 'https://go.xero.com',
            };
        case 'docusign':
            return {
                family: 'docusign',
                displayName: 'DocuSign',
                clientIdEnv: 'DOCUSIGN_INTEGRATION_KEY',
                clientSecretEnv: 'DOCUSIGN_CLIENT_SECRET',
                authorizeUrl: process.env.DOCUSIGN_OAUTH_AUTHORIZE_URL || `${dsAuthBase}/oauth/auth`,
                tokenUrl: process.env.DOCUSIGN_OAUTH_TOKEN_URL || `${dsAuthBase}/oauth/token`,
                scopes: ['signature', 'extended'],
                scopeSeparator: ' ',
                usesPkce: true,
                usesBasicTokenAuth: true,
                setupPortalUrl: 'https://apps-d.docusign.com/admin/apps-and-keys',
                appUrl: 'https://apps-d.docusign.com',
            };
        case 'pandadoc':
            return {
                family: 'pandadoc',
                displayName: 'PandaDoc',
                clientIdEnv: 'PANDADOC_CLIENT_ID',
                clientSecretEnv: 'PANDADOC_CLIENT_SECRET',
                authorizeUrl: process.env.PANDADOC_OAUTH_AUTHORIZE_URL || 'https://app.pandadoc.com/oauth2/authorize',
                tokenUrl: process.env.PANDADOC_OAUTH_TOKEN_URL || 'https://api.pandadoc.com/oauth2/access_token',
                scopes: ['read+write'],
                scopeSeparator: ' ',
                usesPkce: false,
                usesBasicTokenAuth: false,
                setupPortalUrl: 'https://app.pandadoc.com/a/#/settings/integrations/developer',
                appUrl: 'https://app.pandadoc.com',
            };
        case 'hubspot':
            return {
                family: 'hubspot',
                displayName: 'HubSpot',
                clientIdEnv: 'HUBSPOT_CLIENT_ID',
                clientSecretEnv: 'HUBSPOT_CLIENT_SECRET',
                authorizeUrl: process.env.HUBSPOT_OAUTH_AUTHORIZE_URL || 'https://app.hubspot.com/oauth/authorize',
                tokenUrl: process.env.HUBSPOT_OAUTH_TOKEN_URL || 'https://api.hubapi.com/oauth/v1/token',
                scopes: ['crm.objects.contacts.read', 'crm.objects.contacts.write', 'crm.objects.deals.read', 'crm.objects.deals.write'],
                scopeSeparator: ' ',
                usesPkce: false,
                usesBasicTokenAuth: false,
                setupPortalUrl: 'https://app.hubspot.com/developer-projects',
                appUrl: 'https://app.hubspot.com',
            };
        case 'notion':
            return {
                family: 'notion',
                displayName: 'Notion',
                clientIdEnv: 'NOTION_CLIENT_ID',
                clientSecretEnv: 'NOTION_CLIENT_SECRET',
                authorizeUrl: process.env.NOTION_OAUTH_AUTHORIZE_URL || 'https://api.notion.com/v1/oauth/authorize',
                tokenUrl: process.env.NOTION_OAUTH_TOKEN_URL || 'https://api.notion.com/v1/oauth/token',
                scopes: [],
                scopeSeparator: ' ',
                usesPkce: false,
                usesBasicTokenAuth: true,
                extraAuthorizeParams: { owner: 'user' },
                setupPortalUrl: 'https://www.notion.so/profile/integrations',
                appUrl: 'https://www.notion.so',
            };
    }
}

export function getPublicApiBaseUrl(reqOriginFallback?: string): string {
    const raw =
        process.env.API_PUBLIC_URL ||
        process.env.PUBLIC_API_URL ||
        reqOriginFallback ||
        `http://localhost:${process.env.PORT || 5100}`;
    return String(raw).trim().replace(/\/$/, '');
}

export function getAllowedFrontendOrigins(): string[] {
    const raw = [
        process.env.FRONTEND_PUBLIC_URL,
        process.env.CORS_ORIGIN,
        'http://localhost:3124',
        'http://127.0.0.1:3124',
    ];
    const out = new Set<string>();
    for (const entry of raw) {
        if (!entry) continue;
        for (const part of String(entry).split(',')) {
            const clean = part.trim().replace(/\/$/, '');
            if (/^https?:\/\/[^/\s]+$/i.test(clean)) {
                out.add(clean);
            }
        }
    }
    return [...out];
}

export function sanitizeRedirectOrigin(candidate?: string | null): string {
    const allowed = getAllowedFrontendOrigins();
    const fallback = allowed[0] || 'http://localhost:3124';
    if (!candidate) return fallback;
    try {
        const parsed = new URL(candidate);
        const origin = `${parsed.protocol}//${parsed.host}`;
        if (allowed.includes(origin)) return origin;
    } catch {
        // ignore invalid origin
    }
    return fallback;
}

export function buildOAuthCallbackUrl(providerId: string, apiBaseUrl?: string): string {
    const base = getPublicApiBaseUrl(apiBaseUrl);
    return `${base}/api/docs/integrations/oauth/${encodeURIComponent(providerId)}/callback`;
}

export function buildSlackInteractivityUrl(apiBaseUrl?: string): string {
    const base = getPublicApiBaseUrl(apiBaseUrl);
    return `${base}/api/docs/approvals/slack/interactions`;
}

function readOAuthClientCreds(spec: OAuthFamilySpec): {
    clientId: string;
    clientSecret: string;
    missingEnvVars: string[];
} {
    let clientId = String(process.env[spec.clientIdEnv] || '').trim();
    let clientSecret = String(process.env[spec.clientSecretEnv] || '').trim();
    if ((!clientId || !clientSecret) && spec.fallbackClientIdEnv && spec.fallbackClientSecretEnv) {
        const fbId = String(process.env[spec.fallbackClientIdEnv] || '').trim();
        const fbSecret = String(process.env[spec.fallbackClientSecretEnv] || '').trim();
        if (fbId && fbSecret) {
            clientId = clientId || fbId;
            clientSecret = clientSecret || fbSecret;
        }
    }
    const missingEnvVars: string[] = [];
    if (!clientId) missingEnvVars.push(spec.clientIdEnv);
    if (!clientSecret) missingEnvVars.push(spec.clientSecretEnv);
    return { clientId, clientSecret, missingEnvVars };
}

export type PublicOAuthProviderStatus = {
    providerId: string;
    oauthFamily: OAuthFamily;
    displayName: string;
    configured: boolean;
    missingEnvVars: string[];
    callbackUrl: string;
    setupPortalUrl: string;
    appUrl: string;
    supportsDualOAuth?: boolean;
};

export function listOAuthProviderStatuses(apiBaseUrl?: string): {
    apiBaseUrl: string;
    slackInteractivityUrl: string;
    providers: Record<string, PublicOAuthProviderStatus>;
} {
    const base = getPublicApiBaseUrl(apiBaseUrl);
    const providers: Record<string, PublicOAuthProviderStatus> = {};
    for (const [providerId, family] of Object.entries(PROVIDER_TO_OAUTH_FAMILY)) {
        const spec = getOAuthFamilySpec(family);
        const creds = readOAuthClientCreds(spec);
        providers[providerId] = {
            providerId,
            oauthFamily: family,
            displayName: spec.displayName,
            configured: creds.missingEnvVars.length === 0,
            missingEnvVars: creds.missingEnvVars,
            callbackUrl: buildOAuthCallbackUrl(providerId, base),
            setupPortalUrl: spec.setupPortalUrl,
            appUrl: spec.appUrl,
            ...(providerId === 'email_inbox' ? { supportsDualOAuth: true } : {}),
        };
    }
    return {
        apiBaseUrl: base,
        slackInteractivityUrl: buildSlackInteractivityUrl(base),
        providers,
    };
}

function generatePkcePair(): { verifier: string; challenge: string } {
    const verifier = crypto.randomBytes(32).toString('base64url');
    const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');
    return { verifier, challenge };
}

export async function createOAuthAuthorizeUrl(params: {
    providerId: string;
    organizationId: string;
    userId: string;
    oauthFamily?: string | null;
    connectionId?: string | null;
    label?: string | null;
    redirectOrigin?: string | null;
    apiBaseUrl?: string;
}): Promise<{
    authorizeUrl: string;
    callbackUrl: string;
    oauthFamily: OAuthFamily;
    providerId: string;
    state: string;
}> {
    const family = getOAuthFamilyForProvider(params.providerId, params.oauthFamily);
    if (!family) {
        throw Object.assign(
            new Error(`Provider "${params.providerId}" does not support 1-click OAuth.`),
            { statusCode: 400, code: 'OAUTH_NOT_SUPPORTED' }
        );
    }

    const spec = getOAuthFamilySpec(family);
    const { clientId, missingEnvVars } = readOAuthClientCreds(spec);
    if (missingEnvVars.length > 0 || !clientId) {
        throw Object.assign(
            new Error(
                `${spec.displayName} 1-click OAuth is not configured on this server. Set ${missingEnvVars.join(', ')} in api-gateway/.env or use manual credentials.`
            ),
            { statusCode: 400, code: 'OAUTH_NOT_CONFIGURED', missingEnvVars }
        );
    }

    const state = crypto.randomBytes(24).toString('base64url');
    const pkce = spec.usesPkce ? generatePkcePair() : null;
    const redirectOrigin = sanitizeRedirectOrigin(params.redirectOrigin);
    const callbackUrl = buildOAuthCallbackUrl(params.providerId, params.apiBaseUrl);

    await OAuthState.create({
        state,
        organizationId: params.organizationId,
        userId: params.userId,
        providerId: params.providerId,
        oauthFamily: family,
        connectionId: params.connectionId || null,
        label: params.label ? String(params.label).trim().slice(0, 80) : null,
        codeVerifier: pkce?.verifier || null,
        redirectOrigin,
    });

    const url = new URL(spec.authorizeUrl);
    url.searchParams.set('response_type', 'code');
    url.searchParams.set('client_id', clientId);
    url.searchParams.set('redirect_uri', callbackUrl);
    if (spec.scopes.length > 0) {
        url.searchParams.set('scope', spec.scopes.join(spec.scopeSeparator));
    }
    url.searchParams.set('state', state);
    if (pkce) {
        url.searchParams.set('code_challenge', pkce.challenge);
        url.searchParams.set('code_challenge_method', 'S256');
    }
    if (spec.extraAuthorizeParams) {
        for (const [k, v] of Object.entries(spec.extraAuthorizeParams)) {
            url.searchParams.set(k, v);
        }
    }

    return {
        authorizeUrl: url.toString(),
        callbackUrl,
        oauthFamily: family,
        providerId: params.providerId,
        state,
    };
}

function generateIngestKey(): string {
    return `vdint_${crypto.randomBytes(24).toString('hex')}`;
}

async function exchangeAuthorizationCode(params: {
    spec: OAuthFamilySpec;
    code: string;
    redirectUri: string;
    codeVerifier?: string | null;
}): Promise<Record<string, unknown>> {
    const { clientId, clientSecret, missingEnvVars } = readOAuthClientCreds(params.spec);
    if (missingEnvVars.length > 0) {
        throw new Error(`Missing server OAuth env vars: ${missingEnvVars.join(', ')}`);
    }

    const body = new URLSearchParams();
    body.set('grant_type', 'authorization_code');
    body.set('code', params.code);
    body.set('redirect_uri', params.redirectUri);
    if (params.codeVerifier) {
        body.set('code_verifier', params.codeVerifier);
    }

    const headers: Record<string, string> = {
        Accept: 'application/json',
    };

    if (params.spec.usesBasicTokenAuth) {
        const basic = Buffer.from(`${clientId}:${clientSecret}`).toString('base64');
        headers.Authorization = `Basic ${basic}`;
    }

    let requestBody: string;
    if (params.spec.family === 'notion') {
        headers['Content-Type'] = 'application/json';
        requestBody = JSON.stringify({
            grant_type: 'authorization_code',
            code: params.code,
            redirect_uri: params.redirectUri,
        });
    } else {
        headers['Content-Type'] = 'application/x-www-form-urlencoded';
        if (!params.spec.usesBasicTokenAuth) {
            body.set('client_id', clientId);
            body.set('client_secret', clientSecret);
        }
        requestBody = body.toString();
    }

    const res = await axios.post(params.spec.tokenUrl, requestBody, {
        headers,
        timeout: 20_000,
    });
    const data = (res.data || {}) as Record<string, unknown>;
    if (params.spec.family === 'slack' && data.ok === false) {
        throw new Error(`Slack OAuth error: ${String(data.error || 'token_exchange_failed')}`);
    }
    if (!data.access_token) {
        throw new Error(`OAuth token response from ${params.spec.displayName} did not include access_token.`);
    }
    return data;
}

async function enrichProviderMetadata(params: {
    family: OAuthFamily;
    accessToken: string;
    tokenData: Record<string, unknown>;
    query: Record<string, string | undefined>;
}): Promise<{ config: Record<string, string>; labelSuffix: string }> {
    const config: Record<string, string> = {
        oauthFamily: params.family,
        oauthConnectedAt: new Date().toISOString(),
    };
    let labelSuffix = '';

    try {
        if (params.family === 'slack') {
            const team = (params.tokenData.team as Record<string, unknown> | undefined) || {};
            if (team.id) config.teamId = String(team.id);
            if (team.name) {
                config.teamName = String(team.name);
                labelSuffix = String(team.name);
            }
        } else if (params.family === 'quickbooks') {
            if (params.query.realmId) {
                config.realmId = String(params.query.realmId);
                labelSuffix = `Realm ${params.query.realmId}`;
            }
            config.environment = process.env.QUICKBOOKS_ENVIRONMENT === 'production' ? 'production' : 'sandbox';
        } else if (params.family === 'xero') {
            const connsUrl = process.env.XERO_CONNECTIONS_URL || 'https://api.xero.com/connections';
            const res = await axios.get(connsUrl, {
                headers: { Authorization: `Bearer ${params.accessToken}`, Accept: 'application/json' },
                timeout: 10_000,
            });
            const list = Array.isArray(res.data) ? res.data : [];
            const first = list[0] as Record<string, unknown> | undefined;
            if (first?.tenantId) config.tenantId = String(first.tenantId);
            if (first?.tenantName) {
                config.tenantName = String(first.tenantName);
                labelSuffix = String(first.tenantName);
            }
        } else if (params.family === 'docusign') {
            const dsAuthBase = (process.env.DOCUSIGN_AUTH_BASE_URL || 'https://account-d.docusign.com').replace(/\/$/, '');
            const userinfoUrl = process.env.DOCUSIGN_USERINFO_URL || `${dsAuthBase}/oauth/userinfo`;
            const res = await axios.get(userinfoUrl, {
                headers: { Authorization: `Bearer ${params.accessToken}`, Accept: 'application/json' },
                timeout: 10_000,
            });
            const data = (res.data || {}) as Record<string, unknown>;
            const accounts = Array.isArray(data.accounts) ? data.accounts : [];
            const primary =
                (accounts.find((a: Record<string, unknown>) => a.is_default) as Record<string, unknown> | undefined) ||
                (accounts[0] as Record<string, unknown> | undefined);
            if (primary?.account_id) config.accountId = String(primary.account_id);
            if (primary?.base_uri) config.baseUrl = `${String(primary.base_uri).replace(/\/$/, '')}/restapi`;
            if (primary?.account_name) labelSuffix = String(primary.account_name);
            else if (data.email) labelSuffix = String(data.email);
        } else if (params.family === 'google' || params.family === 'google_ads') {
            const userinfoUrl = process.env.GOOGLE_USERINFO_URL || 'https://www.googleapis.com/oauth2/v3/userinfo';
            const res = await axios.get(userinfoUrl, {
                headers: { Authorization: `Bearer ${params.accessToken}` },
                timeout: 10_000,
            });
            const email = String((res.data as Record<string, unknown>)?.email || '');
            if (email) {
                config.accountEmail = email;
                labelSuffix = email;
            }
        } else if (params.family === 'microsoft') {
            const meUrl = process.env.MICROSOFT_USERINFO_URL || 'https://graph.microsoft.com/v1.0/me';
            const res = await axios.get(meUrl, {
                headers: { Authorization: `Bearer ${params.accessToken}` },
                timeout: 10_000,
            });
            const me = (res.data || {}) as Record<string, unknown>;
            const email = String(me.mail || me.userPrincipalName || '');
            if (email) {
                config.accountEmail = email;
                labelSuffix = email;
            }
        }
    } catch {
        // Non-fatal metadata enrichment: keep obtained OAuth tokens even if userinfo call fails.
    }

    return { config, labelSuffix };
}

export async function handleOAuthCallback(params: {
    providerId: string;
    code?: string;
    state?: string;
    error?: string;
    errorDescription?: string;
    query: Record<string, string | undefined>;
    apiBaseUrl?: string;
}): Promise<{
    ok: boolean;
    providerId: string;
    connectionId?: string;
    redirectOrigin: string;
    message: string;
}> {
    if (!params.state) {
        return {
            ok: false,
            providerId: params.providerId,
            redirectOrigin: sanitizeRedirectOrigin(null),
            message: 'Missing OAuth state parameter.',
        };
    }

    // Single-use atomic claim prevents CSRF & replay attacks.
    const savedState = await OAuthState.findOneAndDelete({ state: params.state }).lean();
    if (!savedState) {
        return {
            ok: false,
            providerId: params.providerId,
            redirectOrigin: sanitizeRedirectOrigin(null),
            message: 'Invalid or expired OAuth state. Please click Connect again.',
        };
    }

    const redirectOrigin = sanitizeRedirectOrigin(savedState.redirectOrigin);
    if (savedState.providerId !== params.providerId) {
        return {
            ok: false,
            providerId: params.providerId,
            redirectOrigin,
            message: 'OAuth provider mismatch.',
        };
    }

    if (params.error) {
        return {
            ok: false,
            providerId: params.providerId,
            redirectOrigin,
            message: params.errorDescription || params.error || 'Authorization was cancelled.',
        };
    }

    if (!params.code) {
        return {
            ok: false,
            providerId: params.providerId,
            redirectOrigin,
            message: 'Authorization code was missing from callback.',
        };
    }

    const spec = getOAuthFamilySpec(savedState.oauthFamily);
    const redirectUri = buildOAuthCallbackUrl(params.providerId, params.apiBaseUrl);

    try {
        const tokenData = await exchangeAuthorizationCode({
            spec,
            code: params.code,
            redirectUri,
            codeVerifier: savedState.codeVerifier,
        });

        const accessToken = String(tokenData.access_token);
        const refreshToken = tokenData.refresh_token ? String(tokenData.refresh_token) : '';
        const expiresInSec = Number(tokenData.expires_in || 0);
        const expiresAt = expiresInSec > 0 ? new Date(Date.now() + expiresInSec * 1000).toISOString() : '';

        const meta = await enrichProviderMetadata({
            family: savedState.oauthFamily,
            accessToken,
            tokenData,
            query: params.query,
        });

        const secretUpdates: Record<string, string> =
            savedState.oauthFamily === 'slack'
                ? { botToken: accessToken }
                : {
                      accessToken,
                      ...(refreshToken ? { refreshToken } : {}),
                  };

        const configUpdates: Record<string, string | number | boolean | null> = {
            ...meta.config,
            ...(expiresAt ? { oauthExpiresAt: expiresAt } : {}),
        };

        let existing = savedState.connectionId
            ? await IntegrationConnection.findOne({
                  connectionId: savedState.connectionId,
                  organizationId: savedState.organizationId,
              })
            : await IntegrationConnection.findOne({
                  organizationId: savedState.organizationId,
                  providerId: params.providerId,
                  isActive: true,
              }).sort({ updatedAt: -1 });

        const displayLabel =
            savedState.label ||
            (meta.labelSuffix ? `${spec.displayName} (${meta.labelSuffix})` : spec.displayName);

        if (existing) {
            existing.config = { ...(existing.config || {}), ...configUpdates };
            existing.secrets = { ...(existing.secrets || {}), ...secretUpdates };
            existing.isActive = true;
            existing.lastStatus = 'connected';
            existing.lastSyncSummary = `Connected via 1-click ${spec.displayName} OAuth.`;
            existing.markModified('config');
            existing.markModified('secrets');
            await existing.save();
        } else {
            existing = await IntegrationConnection.create({
                connectionId: `conn_${uuidv4()}`,
                organizationId: savedState.organizationId,
                providerId: params.providerId,
                label: displayLabel,
                config: configUpdates,
                secrets: secretUpdates,
                ingestApiKey: generateIngestKey(),
                isActive: true,
                direction: 'both',
                lastStatus: 'connected',
                lastSyncSummary: `Connected via 1-click ${spec.displayName} OAuth.`,
                createdBy: savedState.userId,
            });
        }

        await recordActivity({
            actorUserId: savedState.userId,
            actorRole: 'admin',
            organizationId: savedState.organizationId,
            action: 'integration.oauth_connected',
            category: 'admin',
            outcome: 'success',
            resourceType: 'integration_connection',
            resourceId: existing.connectionId,
            metadata: {
                providerId: params.providerId,
                oauthFamily: savedState.oauthFamily,
            },
        }).catch(() => {});

        return {
            ok: true,
            providerId: params.providerId,
            connectionId: existing.connectionId,
            redirectOrigin,
            message: `Connected ${existing.label} via OAuth.`,
        };
    } catch (err: unknown) {
        const ax = err as { response?: { data?: unknown }; message?: string };
        const msg =
            (ax.response?.data && typeof ax.response.data === 'object'
                ? JSON.stringify(ax.response.data).slice(0, 220)
                : '') ||
            ax.message ||
            'OAuth token exchange failed.';
        return {
            ok: false,
            providerId: params.providerId,
            redirectOrigin,
            message: msg,
        };
    }
}

export async function refreshOAuthTokenForConnection(params: {
    connectionId: string;
    organizationId: string;
}): Promise<{ ok: boolean; expiresAt: string | null; message: string }> {
    const conn = await IntegrationConnection.findOne({
        connectionId: params.connectionId,
        organizationId: params.organizationId,
    });
    if (!conn) {
        throw Object.assign(new Error('Integration connection not found.'), { statusCode: 404 });
    }
    const family = getOAuthFamilyForProvider(
        conn.providerId,
        typeof conn.config?.oauthFamily === 'string' ? conn.config.oauthFamily : null
    );
    if (!family || family === 'slack') {
        throw Object.assign(new Error('Token refresh is not applicable for this connection.'), { statusCode: 400 });
    }
    const refreshToken = String(conn.secrets?.refreshToken || '').trim();
    if (!refreshToken) {
        throw Object.assign(new Error('No refresh token stored. Reconnect via OAuth to obtain one.'), {
            statusCode: 400,
        });
    }

    const spec = getOAuthFamilySpec(family);
    const { clientId, clientSecret, missingEnvVars } = readOAuthClientCreds(spec);
    if (missingEnvVars.length > 0) {
        throw Object.assign(
            new Error(`Cannot refresh token: missing server env vars (${missingEnvVars.join(', ')}).`),
            { statusCode: 400 }
        );
    }

    const body = new URLSearchParams();
    body.set('grant_type', 'refresh_token');
    body.set('refresh_token', refreshToken);

    const headers: Record<string, string> = {
        'Content-Type': 'application/x-www-form-urlencoded',
        Accept: 'application/json',
    };
    if (spec.usesBasicTokenAuth) {
        headers.Authorization = `Basic ${Buffer.from(`${clientId}:${clientSecret}`).toString('base64')}`;
    } else {
        body.set('client_id', clientId);
        body.set('client_secret', clientSecret);
    }

    const res = await axios.post(spec.tokenUrl, body.toString(), { headers, timeout: 20_000 });
    const data = (res.data || {}) as Record<string, unknown>;
    if (!data.access_token) {
        throw new Error(`${spec.displayName} token refresh did not return access_token.`);
    }

    const expiresInSec = Number(data.expires_in || 0);
    const expiresAt = expiresInSec > 0 ? new Date(Date.now() + expiresInSec * 1000).toISOString() : null;

    conn.secrets = {
        ...(conn.secrets || {}),
        accessToken: String(data.access_token),
        ...(data.refresh_token ? { refreshToken: String(data.refresh_token) } : {}),
    };
    conn.config = {
        ...(conn.config || {}),
        oauthRefreshedAt: new Date().toISOString(),
        ...(expiresAt ? { oauthExpiresAt: expiresAt } : {}),
    };
    conn.markModified('secrets');
    conn.markModified('config');
    await conn.save();

    return {
        ok: true,
        expiresAt,
        message: `Refreshed ${spec.displayName} OAuth access token.`,
    };
}
