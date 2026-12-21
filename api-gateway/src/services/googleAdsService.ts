/**
 * Google Ads REST API v26 read-only adapter for Marketing (and Finance spend) analysis.
 * Strictly read-only (Tier-1): NO campaign pause/delete/bid/budget mutations.
 *
 * Auth priority per connection:
 *   1. Valid non-expired `secrets.accessToken` (from 1-click OAuth or manual entry)
 *   2. Automatic refresh using `secrets.refreshToken` + client credentials (connection or env)
 *
 * Security invariants:
 *   - SSRF guard via `isSafeOutboundUrl` (bypassable only with ALLOW_PRIVATE_CONNECTOR_URLS=true for mock tests)
 *   - Tenant-scoped credentials (`refreshToken`, `accessToken`, `customerId`, `loginCustomerId`) never fall back to env
 *   - Strict GAQL allowlist/regex validation (zero free-form string interpolation into GAQL)
 */
import axios from 'axios';
import type { IIntegrationConnection } from '../models/IntegrationConnection';
import { isSafeOutboundUrl } from '../utils/urlSafety';

const TIMEOUT_MS = 20_000;
export const GOOGLE_ADS_API_VERSION = 'v26';
const DEFAULT_BASE_URL = `https://googleads.googleapis.com/${GOOGLE_ADS_API_VERSION}`;
const DEFAULT_TOKEN_URL = 'https://oauth2.googleapis.com/token';

export const ALLOWED_DATE_RANGES = [
    'TODAY',
    'YESTERDAY',
    'LAST_7_DAYS',
    'LAST_14_DAYS',
    'LAST_30_DAYS',
    'THIS_MONTH',
    'LAST_MONTH',
    'ALL_TIME',
] as const;

export type GoogleAdsDateRange = (typeof ALLOWED_DATE_RANGES)[number];

const DATE_RANGE_SET = new Set<string>(ALLOWED_DATE_RANGES);
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/** Short-lived in-memory access token cache keyed by connectionId + refresh token suffix. */
const TOKEN_CACHE = new Map<string, { accessToken: string; expiresAtMs: number }>();

function cfg(conn: IIntegrationConnection, key: string): string {
    return String(conn.config?.[key] ?? '').trim();
}

function sec(conn: IIntegrationConnection, key: string): string {
    return String(conn.secrets?.[key] ?? '').trim();
}

function round2(n: number): number {
    if (!Number.isFinite(n)) return 0;
    return Math.round(n * 100) / 100;
}

function microsToAmount(raw: unknown): number {
    const num = Number(raw ?? 0);
    if (!Number.isFinite(num)) return 0;
    return round2(num / 1_000_000);
}

/** Strips hyphens/spaces from a Google Ads customer ID and enforces digits-only. */
export function normalizeCustomerId(raw: string | undefined | null, label = 'customerId'): string {
    const digits = String(raw ?? '').replace(/[-\s]/g, '').trim();
    if (!digits) return '';
    if (!/^\d{6,12}$/.test(digits)) {
        throw Object.assign(
            new Error(`Invalid Google Ads ${label}: expected 6–12 digits (hyphens allowed).`),
            { statusCode: 400 }
        );
    }
    return digits;
}

function assertSafeUrl(raw: string, label: string): string {
    const clean = raw.replace(/\/+$/, '');
    const allowLocal = process.env.ALLOW_PRIVATE_CONNECTOR_URLS === 'true';
    if (!allowLocal && !isSafeOutboundUrl(clean)) {
        throw Object.assign(new Error(`Unsafe Google Ads ${label} blocked by SSRF policy.`), {
            statusCode: 400,
        });
    }
    return clean;
}

function resolveGoogleAdsBaseUrl(conn: IIntegrationConnection): string {
    const raw = cfg(conn, 'baseUrl') || DEFAULT_BASE_URL;
    return assertSafeUrl(raw, 'baseUrl');
}

function resolveTokenUrl(conn: IIntegrationConnection): string {
    const raw =
        cfg(conn, 'tokenUrl') ||
        String(process.env.GOOGLE_OAUTH_TOKEN_URL || '').trim() ||
        DEFAULT_TOKEN_URL;
    return assertSafeUrl(raw, 'tokenUrl');
}

function resolveDeveloperToken(conn: IIntegrationConnection): string {
    const token =
        sec(conn, 'developerToken') || String(process.env.GOOGLE_ADS_DEVELOPER_TOKEN || '').trim();
    if (!token) {
        throw Object.assign(
            new Error(
                'Google Ads Developer Token is required. Enter it in the Google Ads connection settings or set GOOGLE_ADS_DEVELOPER_TOKEN in api-gateway/.env.'
            ),
            { statusCode: 400 }
        );
    }
    return token;
}

function resolveOAuthClientCredentials(conn: IIntegrationConnection): {
    clientId: string;
    clientSecret: string;
} {
    const clientId =
        cfg(conn, 'clientId') ||
        sec(conn, 'clientId') ||
        String(process.env.GOOGLE_ADS_CLIENT_ID || '').trim() ||
        String(process.env.GOOGLE_CLIENT_ID || '').trim();
    const clientSecret =
        sec(conn, 'clientSecret') ||
        String(process.env.GOOGLE_ADS_CLIENT_SECRET || '').trim() ||
        String(process.env.GOOGLE_CLIENT_SECRET || '').trim();
    return { clientId, clientSecret };
}

function isStoredTokenFresh(conn: IIntegrationConnection): boolean {
    const storedToken = sec(conn, 'accessToken');
    if (!storedToken) return false;
    const expiresRaw = cfg(conn, 'oauthExpiresAt');
    if (!expiresRaw) return true; // manual access token without expiry metadata
    const expMs = Date.parse(expiresRaw);
    if (!Number.isFinite(expMs)) return true;
    return expMs - Date.now() > 60_000;
}

/**
 * Resolves a usable OAuth 2.0 Bearer access token for Google Ads.
 * Uses a fresh stored `accessToken` when available; otherwise exchanges `secrets.refreshToken`.
 */
export async function resolveGoogleAdsAccessToken(conn: IIntegrationConnection): Promise<string> {
    const refreshToken = sec(conn, 'refreshToken');

    if (isStoredTokenFresh(conn)) {
        return sec(conn, 'accessToken');
    }

    if (refreshToken) {
        const cacheKey = `${conn.connectionId || 'anon'}:${refreshToken.slice(-8)}`;
        const cached = TOKEN_CACHE.get(cacheKey);
        if (cached && cached.expiresAtMs - Date.now() > 60_000) {
            return cached.accessToken;
        }

        const { clientId, clientSecret } = resolveOAuthClientCredentials(conn);
        if (!clientId || !clientSecret) {
            throw Object.assign(
                new Error(
                    'Google Ads refresh token requires clientId and clientSecret (save them on the connection or set GOOGLE_ADS_CLIENT_ID / GOOGLE_ADS_CLIENT_SECRET in api-gateway/.env).'
                ),
                { statusCode: 400 }
            );
        }

        const tokenUrl = resolveTokenUrl(conn);
        const body = new URLSearchParams({
            grant_type: 'refresh_token',
            client_id: clientId,
            client_secret: clientSecret,
            refresh_token: refreshToken,
        });

        const res = await axios.post(tokenUrl, body.toString(), {
            headers: {
                'Content-Type': 'application/x-www-form-urlencoded',
                Accept: 'application/json',
            },
            timeout: TIMEOUT_MS,
            validateStatus: (s) => s < 500,
        });

        if (res.status >= 200 && res.status < 300 && res.data?.access_token) {
            const accessToken = String(res.data.access_token);
            const expiresInSec = Number(res.data.expires_in || 3600);
            TOKEN_CACHE.set(cacheKey, {
                accessToken,
                expiresAtMs: Date.now() + Math.max(60, expiresInSec) * 1000,
            });
            return accessToken;
        }

        const errCode = String(res.data?.error || `HTTP_${res.status}`);
        const hint =
            errCode === 'invalid_grant'
                ? ' Refresh token may be expired or revoked (Google Cloud OAuth apps in Testing mode expire tokens after 7 days — publish to Production and reconnect).'
                : '';
        throw Object.assign(
            new Error(`Google Ads OAuth token refresh failed (${errCode}).${hint}`),
            { statusCode: 400 }
        );
    }

    const fallbackAccess = sec(conn, 'accessToken');
    if (fallbackAccess) return fallbackAccess;

    throw Object.assign(
        new Error(
            'Google Ads connection requires OAuth authorization (1-click Connect) or a refreshToken / accessToken.'
        ),
        { statusCode: 400 }
    );
}

async function resolveGoogleAdsContext(conn: IIntegrationConnection): Promise<{
    baseUrl: string;
    headers: Record<string, string>;
    loginCustomerId: string;
    defaultCustomerId: string;
}> {
    const baseUrl = resolveGoogleAdsBaseUrl(conn);
    const developerToken = resolveDeveloperToken(conn);
    const accessToken = await resolveGoogleAdsAccessToken(conn);
    const loginCustomerId = normalizeCustomerId(cfg(conn, 'loginCustomerId'), 'loginCustomerId');
    const defaultCustomerId = normalizeCustomerId(cfg(conn, 'customerId'), 'customerId');

    const headers: Record<string, string> = {
        Authorization: `Bearer ${accessToken}`,
        'developer-token': developerToken,
        'Content-Type': 'application/json',
        Accept: 'application/json',
    };
    if (loginCustomerId) {
        headers['login-customer-id'] = loginCustomerId;
    }

    return { baseUrl, headers, loginCustomerId, defaultCustomerId };
}

function extractGoogleAdsErrorMessage(data: unknown, status: number): string {
    if (data && typeof data === 'object') {
        const obj = data as Record<string, any>;
        const firstDetail = obj?.error?.details?.[0]?.errors?.[0];
        if (firstDetail?.message) {
            return String(firstDetail.message).slice(0, 260);
        }
        if (obj?.error?.message) {
            return String(obj.error.message).slice(0, 260);
        }
    }
    return `Google Ads API request failed (HTTP ${status}).`;
}

function extractStreamResults(data: unknown): Array<Record<string, any>> {
    if (Array.isArray(data)) {
        const out: Array<Record<string, any>> = [];
        for (const chunk of data) {
            if (chunk && typeof chunk === 'object' && Array.isArray((chunk as any).results)) {
                out.push(...((chunk as any).results as Array<Record<string, any>>));
            }
        }
        return out;
    }
    if (data && typeof data === 'object' && Array.isArray((data as any).results)) {
        return (data as any).results as Array<Record<string, any>>;
    }
    return [];
}

export function buildGaqlDateClause(opts?: {
    dateRange?: string;
    startDate?: string;
    endDate?: string;
}): { clause: string; label: string } {
    const start = String(opts?.startDate || '').trim();
    const end = String(opts?.endDate || '').trim();
    if (start || end) {
        if (!ISO_DATE_RE.test(start) || !ISO_DATE_RE.test(end)) {
            throw Object.assign(
                new Error('Custom Google Ads date range requires both startDate and endDate in YYYY-MM-DD format.'),
                { statusCode: 400 }
            );
        }
        if (start > end) {
            throw Object.assign(new Error('Google Ads startDate must be on or before endDate.'), {
                statusCode: 400,
            });
        }
        return {
            clause: `segments.date BETWEEN '${start}' AND '${end}'`,
            label: `${start} to ${end}`,
        };
    }

    const candidate = String(opts?.dateRange || 'LAST_30_DAYS').trim().toUpperCase();
    if (!DATE_RANGE_SET.has(candidate)) {
        throw Object.assign(
            new Error(
                `Unsupported Google Ads dateRange "${candidate}". Use one of: ${ALLOWED_DATE_RANGES.join(', ')}.`
            ),
            { statusCode: 400 }
        );
    }
    if (candidate === 'ALL_TIME') {
        return { clause: '', label: 'ALL_TIME' };
    }
    return { clause: `segments.date DURING ${candidate}`, label: candidate };
}

function whereClause(parts: string[]): string {
    const clean = parts.map((p) => p.trim()).filter(Boolean);
    return clean.length > 0 ? ` WHERE ${clean.join(' AND ')}` : '';
}

function requireTargetCustomerId(explicit: string | undefined, defaultCustomerId: string): string {
    const target = normalizeCustomerId(explicit, 'customerId') || defaultCustomerId;
    if (!target) {
        throw Object.assign(
            new Error(
                'No Google Ads customerId specified. Call google_ads.list_accounts first and pass customerId, or save a default Customer ID in the Google Ads connection.'
            ),
            { statusCode: 400 }
        );
    }
    return target;
}

async function runGaqlSearchStream(
    ctx: { baseUrl: string; headers: Record<string, string> },
    customerId: string,
    query: string
): Promise<Array<Record<string, any>>> {
    const res = await axios.post(
        `${ctx.baseUrl}/customers/${encodeURIComponent(customerId)}/googleAds:searchStream`,
        { query },
        {
            headers: ctx.headers,
            timeout: TIMEOUT_MS,
            validateStatus: (s) => s < 500,
        }
    );
    if (res.status < 200 || res.status >= 300) {
        throw Object.assign(
            new Error(extractGoogleAdsErrorMessage(res.data, res.status)),
            { statusCode: res.status === 401 || res.status === 403 ? 403 : 400 }
        );
    }
    return extractStreamResults(res.data);
}

function computeDerivedMetrics(metrics: Record<string, any>) {
    const impressions = Number(metrics.impressions ?? 0);
    const clicks = Number(metrics.clicks ?? 0);
    const spend = microsToAmount(metrics.costMicros ?? metrics.cost_micros ?? 0);
    const conversions = round2(Number(metrics.conversions ?? 0));
    const conversionValue = round2(Number(metrics.conversionsValue ?? metrics.conversions_value ?? 0));
    const rawCtr = metrics.ctr;
    const ctrPct =
        rawCtr !== undefined && rawCtr !== null
            ? round2(Number(rawCtr) * 100)
            : impressions > 0
              ? round2((clicks / impressions) * 100)
              : 0;
    const rawAvgCpc = metrics.averageCpc ?? metrics.average_cpc;
    const avgCpc =
        rawAvgCpc !== undefined && rawAvgCpc !== null
            ? microsToAmount(rawAvgCpc)
            : clicks > 0
              ? round2(spend / clicks)
              : 0;
    const cpa = conversions > 0 ? round2(spend / conversions) : null;
    const roas = spend > 0 ? round2(conversionValue / spend) : null;
    return {
        spend,
        impressions,
        clicks,
        ctrPct,
        avgCpc,
        conversions,
        conversionValue,
        cpa,
        roas,
    };
}

export async function googleAdsListAccounts(conn: IIntegrationConnection): Promise<{
    apiVersion: string;
    loginCustomerId: string | null;
    defaultCustomerId: string | null;
    accessibleResourceNames: string[];
    accounts: Array<{
        customerId: string;
        resourceName: string;
        descriptiveName?: string;
        currencyCode?: string;
        timeZone?: string;
        isManager?: boolean;
        status?: string;
    }>;
}> {
    const ctx = await resolveGoogleAdsContext(conn);
    const res = await axios.get(`${ctx.baseUrl}/customers:listAccessibleCustomers`, {
        headers: ctx.headers,
        timeout: TIMEOUT_MS,
        validateStatus: (s) => s < 500,
    });
    if (res.status < 200 || res.status >= 300) {
        throw Object.assign(
            new Error(extractGoogleAdsErrorMessage(res.data, res.status)),
            { statusCode: 400 }
        );
    }

    const resourceNames: string[] = Array.isArray(res.data?.resourceNames)
        ? res.data.resourceNames.map((r: unknown) => String(r)).filter(Boolean)
        : [];

    const accountMap = new Map<
        string,
        {
            customerId: string;
            resourceName: string;
            descriptiveName?: string;
            currencyCode?: string;
            timeZone?: string;
            isManager?: boolean;
            status?: string;
        }
    >();

    for (const rn of resourceNames) {
        const id = rn.replace(/^customers\//, '').replace(/[-\s]/g, '');
        if (!id) continue;
        accountMap.set(id, { customerId: id, resourceName: rn });
    }

    // Best-effort MCC hierarchy enrichment when loginCustomerId is configured.
    if (ctx.loginCustomerId) {
        try {
            const rows = await runGaqlSearchStream(
                ctx,
                ctx.loginCustomerId,
                'SELECT customer_client.id, customer_client.descriptive_name, customer_client.currency_code, customer_client.time_zone, customer_client.manager, customer_client.status FROM customer_client WHERE customer_client.level <= 1 LIMIT 50'
            );
            for (const row of rows) {
                const cc = row.customerClient || row.customer_client || {};
                const cid = String(cc.id || '').replace(/[-\s]/g, '');
                if (!cid) continue;
                accountMap.set(cid, {
                    customerId: cid,
                    resourceName: `customers/${cid}`,
                    descriptiveName: cc.descriptiveName || cc.descriptive_name || undefined,
                    currencyCode: cc.currencyCode || cc.currency_code || undefined,
                    timeZone: cc.timeZone || cc.time_zone || undefined,
                    isManager: Boolean(cc.manager),
                    status: cc.status ? String(cc.status) : undefined,
                });
            }
        } catch {
            // Non-fatal: still return direct listAccessibleCustomers results.
        }
    }

    return {
        apiVersion: GOOGLE_ADS_API_VERSION,
        loginCustomerId: ctx.loginCustomerId || null,
        defaultCustomerId: ctx.defaultCustomerId || null,
        accessibleResourceNames: resourceNames,
        accounts: [...accountMap.values()],
    };
}

export async function googleAdsTestConnection(conn: IIntegrationConnection): Promise<string> {
    const res = await googleAdsListAccounts(conn);
    const count = res.accounts.length;
    return `Google Ads ${GOOGLE_ADS_API_VERSION} connected — ${count} accessible account(s). Read-only analysis enabled.`;
}

export async function googleAdsGetAccountSummary(
    conn: IIntegrationConnection,
    opts?: { customerId?: string; dateRange?: string; startDate?: string; endDate?: string }
): Promise<{
    customerId: string;
    accountName: string | null;
    currencyCode: string | null;
    dateRange: string;
    spend: number;
    impressions: number;
    clicks: number;
    ctrPct: number;
    avgCpc: number;
    conversions: number;
    conversionValue: number;
    cpa: number | null;
    roas: number | null;
}> {
    const ctx = await resolveGoogleAdsContext(conn);
    const customerId = requireTargetCustomerId(opts?.customerId, ctx.defaultCustomerId);
    const { clause, label } = buildGaqlDateClause(opts);

    const query =
        'SELECT customer.id, customer.descriptive_name, customer.currency_code, ' +
        'metrics.cost_micros, metrics.impressions, metrics.clicks, metrics.ctr, ' +
        'metrics.average_cpc, metrics.conversions, metrics.conversions_value ' +
        'FROM customer' +
        whereClause([clause]);

    const rows = await runGaqlSearchStream(ctx, customerId, query);
    let accountName: string | null = null;
    let currencyCode: string | null = null;
    let totalCostMicros = 0;
    let totalImpressions = 0;
    let totalClicks = 0;
    let totalConversions = 0;
    let totalConversionValue = 0;

    for (const row of rows) {
        const cust = row.customer || {};
        if (!accountName && (cust.descriptiveName || cust.descriptive_name)) {
            accountName = String(cust.descriptiveName || cust.descriptive_name);
        }
        if (!currencyCode && (cust.currencyCode || cust.currency_code)) {
            currencyCode = String(cust.currencyCode || cust.currency_code);
        }
        const m = row.metrics || {};
        totalCostMicros += Number(m.costMicros ?? m.cost_micros ?? 0);
        totalImpressions += Number(m.impressions ?? 0);
        totalClicks += Number(m.clicks ?? 0);
        totalConversions += Number(m.conversions ?? 0);
        totalConversionValue += Number(m.conversionsValue ?? m.conversions_value ?? 0);
    }

    const derived = computeDerivedMetrics({
        costMicros: totalCostMicros,
        impressions: totalImpressions,
        clicks: totalClicks,
        conversions: totalConversions,
        conversionsValue: totalConversionValue,
    });

    return {
        customerId,
        accountName,
        currencyCode,
        dateRange: label,
        ...derived,
    };
}

export async function googleAdsGetCampaignPerformance(
    conn: IIntegrationConnection,
    opts?: {
        customerId?: string;
        dateRange?: string;
        startDate?: string;
        endDate?: string;
        limit?: number;
        includeRemoved?: boolean;
    }
): Promise<{
    customerId: string;
    dateRange: string;
    campaigns: Array<{
        campaignId: string;
        name: string;
        status: string;
        channelType: string;
        dailyBudget: number | null;
        spend: number;
        impressions: number;
        clicks: number;
        ctrPct: number;
        avgCpc: number;
        conversions: number;
        conversionValue: number;
        cpa: number | null;
        roas: number | null;
    }>;
}> {
    const ctx = await resolveGoogleAdsContext(conn);
    const customerId = requireTargetCustomerId(opts?.customerId, ctx.defaultCustomerId);
    const { clause, label } = buildGaqlDateClause(opts);
    const limit = Math.max(1, Math.min(100, Math.floor(Number(opts?.limit || 25))));
    const statusFilter = opts?.includeRemoved ? '' : "campaign.status != 'REMOVED'";

    const query =
        'SELECT campaign.id, campaign.name, campaign.status, campaign.advertising_channel_type, ' +
        'campaign_budget.amount_micros, ' +
        'metrics.cost_micros, metrics.impressions, metrics.clicks, metrics.ctr, ' +
        'metrics.average_cpc, metrics.conversions, metrics.conversions_value ' +
        'FROM campaign' +
        whereClause([statusFilter, clause]) +
        ` ORDER BY metrics.cost_micros DESC LIMIT ${limit}`;

    const rows = await runGaqlSearchStream(ctx, customerId, query);
    const campaigns = rows.map((row) => {
        const c = row.campaign || {};
        const b = row.campaignBudget || row.campaign_budget || {};
        const m = row.metrics || {};
        const rawBudget = b.amountMicros ?? b.amount_micros;
        return {
            campaignId: String(c.id || ''),
            name: String(c.name || ''),
            status: String(c.status || ''),
            channelType: String(c.advertisingChannelType || c.advertising_channel_type || ''),
            dailyBudget: rawBudget !== undefined && rawBudget !== null ? microsToAmount(rawBudget) : null,
            ...computeDerivedMetrics(m),
        };
    });

    return { customerId, dateRange: label, campaigns };
}

export async function googleAdsGetWastedSpend(
    conn: IIntegrationConnection,
    opts?: {
        customerId?: string;
        dateRange?: string;
        startDate?: string;
        endDate?: string;
        minSpend?: number;
        limit?: number;
    }
): Promise<{
    customerId: string;
    dateRange: string;
    totalWastedSpend: number;
    searchTerms: Array<{
        searchTerm: string;
        campaignName: string;
        adGroupName: string;
        status: string;
        spend: number;
        clicks: number;
        impressions: number;
        ctrPct: number;
        avgCpc: number;
    }>;
    keywords: Array<{
        keywordText: string;
        matchType: string;
        campaignName: string;
        adGroupName: string;
        spend: number;
        clicks: number;
        impressions: number;
        ctrPct: number;
        avgCpc: number;
    }>;
}> {
    const ctx = await resolveGoogleAdsContext(conn);
    const customerId = requireTargetCustomerId(opts?.customerId, ctx.defaultCustomerId);
    const { clause, label } = buildGaqlDateClause(opts);
    const limit = Math.max(1, Math.min(50, Math.floor(Number(opts?.limit || 20))));
    const minSpendNum = Math.max(0, Number(opts?.minSpend ?? 0));
    const minCostMicros = Number.isFinite(minSpendNum) ? Math.round(minSpendNum * 1_000_000) : 0;

    const termQuery =
        'SELECT search_term_view.search_term, search_term_view.status, ' +
        'campaign.name, ad_group.name, ' +
        'metrics.cost_micros, metrics.clicks, metrics.impressions, metrics.ctr, metrics.average_cpc, metrics.conversions ' +
        'FROM search_term_view' +
        whereClause([
            'metrics.conversions = 0',
            `metrics.cost_micros > ${minCostMicros}`,
            clause,
        ]) +
        ` ORDER BY metrics.cost_micros DESC LIMIT ${limit}`;

    const keywordQuery =
        'SELECT ad_group_criterion.keyword.text, ad_group_criterion.keyword.match_type, ' +
        'campaign.name, ad_group.name, ' +
        'metrics.cost_micros, metrics.clicks, metrics.impressions, metrics.ctr, metrics.average_cpc, metrics.conversions ' +
        'FROM keyword_view' +
        whereClause([
            "ad_group_criterion.status != 'REMOVED'",
            'metrics.conversions = 0',
            `metrics.cost_micros > ${minCostMicros}`,
            clause,
        ]) +
        ` ORDER BY metrics.cost_micros DESC LIMIT ${limit}`;

    const termRows = await runGaqlSearchStream(ctx, customerId, termQuery);
    let keywordRows: Array<Record<string, any>> = [];
    try {
        keywordRows = await runGaqlSearchStream(ctx, customerId, keywordQuery);
    } catch {
        // Non-fatal: PMax/Video-only accounts may have empty/unsupported keyword_view rows.
    }

    const searchTerms = termRows.map((row) => {
        const st = row.searchTermView || row.search_term_view || {};
        const d = computeDerivedMetrics(row.metrics || {});
        return {
            searchTerm: String(st.searchTerm || st.search_term || ''),
            campaignName: String(row.campaign?.name || ''),
            adGroupName: String((row.adGroup || row.ad_group)?.name || ''),
            status: String(st.status || ''),
            spend: d.spend,
            clicks: d.clicks,
            impressions: d.impressions,
            ctrPct: d.ctrPct,
            avgCpc: d.avgCpc,
        };
    });

    const keywords = keywordRows.map((row) => {
        const crit = row.adGroupCriterion || row.ad_group_criterion || {};
        const kw = crit.keyword || {};
        const d = computeDerivedMetrics(row.metrics || {});
        return {
            keywordText: String(kw.text || ''),
            matchType: String(kw.matchType || kw.match_type || ''),
            campaignName: String(row.campaign?.name || ''),
            adGroupName: String((row.adGroup || row.ad_group)?.name || ''),
            spend: d.spend,
            clicks: d.clicks,
            impressions: d.impressions,
            ctrPct: d.ctrPct,
            avgCpc: d.avgCpc,
        };
    });

    const totalWastedSpend = round2(searchTerms.reduce((acc, row) => acc + row.spend, 0));

    return { customerId, dateRange: label, totalWastedSpend, searchTerms, keywords };
}

export async function googleAdsGetDailyTrend(
    conn: IIntegrationConnection,
    opts?: { customerId?: string; dateRange?: string; startDate?: string; endDate?: string }
): Promise<{
    customerId: string;
    dateRange: string;
    series: Array<{
        date: string;
        spend: number;
        impressions: number;
        clicks: number;
        ctrPct: number;
        avgCpc: number;
        conversions: number;
        conversionValue: number;
        cpa: number | null;
        roas: number | null;
    }>;
}> {
    const ctx = await resolveGoogleAdsContext(conn);
    const customerId = requireTargetCustomerId(opts?.customerId, ctx.defaultCustomerId);
    const { clause, label } = buildGaqlDateClause(opts);

    const query =
        'SELECT segments.date, metrics.cost_micros, metrics.impressions, metrics.clicks, ' +
        'metrics.ctr, metrics.average_cpc, metrics.conversions, metrics.conversions_value ' +
        'FROM customer' +
        whereClause([clause]) +
        ' ORDER BY segments.date ASC';

    const rows = await runGaqlSearchStream(ctx, customerId, query);
    const series = rows.map((row) => ({
        date: String(row.segments?.date || ''),
        ...computeDerivedMetrics(row.metrics || {}),
    }));

    return { customerId, dateRange: label, series };
}
