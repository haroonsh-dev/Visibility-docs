/**
 * Free & Open-Source Web Search Service for AI Agent Tool Calls.
 *
 * Priority & architecture:
 *   1. SearXNG (AGPL-3.0 self-hosted metasearch engine) — full multi-engine web
 *      search via official JSON API (`?format=json`). Configured either per-org
 *      as a `searxng` IntegrationConnection or globally via `SEARXNG_BASE_URL`.
 *   2. Keyless open public JSON APIs (zero API key, zero CAPTCHA bypass, works
 *      out of the box when SearXNG is not running):
 *        - Wikipedia Action API (`en.wikipedia.org/w/api.php`)
 *        - DuckDuckGo Instant Answer API (`api.duckduckgo.com/?format=json`)
 *        - Hacker News Algolia Search API (`hn.algolia.com/api/v1/search`)
 *        - OpenAlex Works API (`api.openalex.org/works`) for science/research
 *
 * Note: We intentionally do NOT scrape DuckDuckGo HTML/Lite or bypass any
 * anti-bot/CAPTCHA challenges.
 */
import { lookup } from 'dns/promises';
import net from 'net';
import mongoose from 'mongoose';
import IntegrationConnection, { type IIntegrationConnection } from '../models/IntegrationConnection';

export type WebSearchSource = 'auto' | 'searxng' | 'wikipedia' | 'duckduckgo' | 'hackernews' | 'openalex';
export type WebSearchCategory = 'general' | 'news' | 'science' | 'it';

export interface WebSearchResultItem {
    title: string;
    url: string;
    snippet: string;
    source: string;
    publishedDate?: string | null;
}

export interface WebSearchResponse {
    query: string;
    mode: 'searxng' | 'open_fallback' | 'direct';
    searxngConfigured: boolean;
    enginesUsed: string[];
    results: WebSearchResultItem[];
    warnings?: string[];
    note?: string;
    untrusted: true;
}

export interface FetchedWebPage {
    url: string;
    finalUrl: string;
    status: number;
    contentType: string;
    title: string | null;
    text: string;
    truncated: boolean;
    untrusted: true;
}

const USER_AGENT = 'VisibilityDocsAI/1.0 (open-source agent search; +https://github.com/haroonsh-dev/Visibility-docs)';
const SEARCH_TIMEOUT_MS = 8_000;
const FETCH_TIMEOUT_MS = 8_000;
const MAX_HTML_BYTES = 512 * 1024;
const MAX_REDIRECTS = 3;

function cfg(conn: IIntegrationConnection, key: string): string {
    return String(conn.config?.[key] ?? '').trim();
}

function sec(conn: IIntegrationConnection, key: string): string {
    return String(conn.secrets?.[key] ?? '').trim();
}

function normalizeBaseUrl(raw: string): string {
    return raw.trim().replace(/\/+$/, '');
}

function decodeHtmlEntities(input: string): string {
    return input
        .replace(/&amp;/g, '&')
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&quot;/g, '"')
        .replace(/&#39;|&#x27;|&apos;/g, "'")
        .replace(/&nbsp;/g, ' ')
        .replace(/&#(\d+);/g, (_m, code) => {
            const n = Number(code);
            return Number.isFinite(n) && n >= 32 && n <= 0x10ffff ? String.fromCodePoint(n) : ' ';
        })
        .replace(/&#x([0-9a-fA-F]+);/g, (_m, hex) => {
            const n = parseInt(hex, 16);
            return Number.isFinite(n) && n >= 32 && n <= 0x10ffff ? String.fromCodePoint(n) : ' ';
        });
}

function stripTags(html: string): string {
    return decodeHtmlEntities(html.replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();
}

function normalizeResultUrl(raw: string): string {
    try {
        const u = new URL(raw);
        u.hash = '';
        return u.toString().replace(/\/+$/, '');
    } catch {
        return raw.trim().toLowerCase();
    }
}

function validateAdminSearxngUrl(raw: string): string {
    const cleaned = normalizeBaseUrl(raw);
    let parsed: URL;
    try {
        parsed = new URL(cleaned);
    } catch {
        throw Object.assign(new Error(`Invalid SearXNG base URL: "${raw}".`), { statusCode: 400 });
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        throw Object.assign(new Error('SearXNG base URL must use http:// or https://.'), { statusCode: 400 });
    }
    const host = parsed.hostname.toLowerCase();
    if (host === '169.254.169.254' || host === 'metadata.google.internal') {
        throw Object.assign(new Error('SearXNG base URL cannot target cloud metadata endpoints.'), { statusCode: 400 });
    }
    return cleaned;
}

export async function resolveSearxngConfig(organizationId?: string): Promise<{
    baseUrl: string;
    apiKey?: string;
    origin: 'integration' | 'env';
} | null> {
    if (organizationId && mongoose.connection.readyState === 1) {
        const conn = await IntegrationConnection.findOne({
            organizationId,
            providerId: 'searxng',
            isActive: true,
        }).sort({ updatedAt: -1 });
        if (conn) {
            const baseUrl = cfg(conn, 'baseUrl');
            if (baseUrl) {
                return {
                    baseUrl: validateAdminSearxngUrl(baseUrl),
                    apiKey: sec(conn, 'apiKey') || undefined,
                    origin: 'integration',
                };
            }
        }
    }
    const envUrl = String(process.env.SEARXNG_BASE_URL || process.env.SEARXNG_URL || '').trim();
    if (envUrl) {
        return {
            baseUrl: validateAdminSearxngUrl(envUrl),
            apiKey: String(process.env.SEARXNG_API_KEY || '').trim() || undefined,
            origin: 'env',
        };
    }
    return null;
}

async function fetchJsonWithTimeout(
    url: string,
    headers: Record<string, string> = {},
    timeoutMs = SEARCH_TIMEOUT_MS
): Promise<{ status: number; data: any }> {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
        const res = await fetch(url, {
            method: 'GET',
            headers: {
                Accept: 'application/json',
                'User-Agent': USER_AGENT,
                ...headers,
            },
            signal: ctrl.signal,
        });
        const text = await res.text();
        let data: any = null;
        try {
            data = text ? JSON.parse(text) : null;
        } catch {
            data = null;
        }
        if (!res.ok) {
            throw Object.assign(
                new Error(`HTTP ${res.status} from ${new URL(url).hostname}`),
                { statusCode: res.status }
            );
        }
        if (res.status === 202 && !text.trim()) {
            return { status: res.status, data: null };
        }
        if (data === null) {
            throw new Error(`Non-JSON response from ${new URL(url).hostname}`);
        }
        return { status: res.status, data };
    } finally {
        clearTimeout(timer);
    }
}

export async function searchSearxng(params: {
    baseUrl: string;
    apiKey?: string;
    query: string;
    category?: WebSearchCategory;
    limit: number;
}): Promise<WebSearchResultItem[]> {
    const base = validateAdminSearxngUrl(params.baseUrl);
    const qs = new URLSearchParams({
        q: params.query,
        format: 'json',
        pageno: '1',
    });
    if (params.category && params.category !== 'general') {
        qs.set('categories', params.category);
    }
    const headers: Record<string, string> = {};
    if (params.apiKey) {
        headers.Authorization = `Bearer ${params.apiKey}`;
    }

    try {
        const { data } = await fetchJsonWithTimeout(`${base}/search?${qs.toString()}`, headers);
        const rows = Array.isArray(data?.results) ? data.results : [];
        return rows
            .slice(0, params.limit)
            .filter((r: any) => r && r.url && r.title)
            .map((r: any) => ({
                title: String(r.title).trim(),
                url: String(r.url).trim(),
                snippet: stripTags(String(r.content || r.snippet || '')).slice(0, 420),
                source: Array.isArray(r.engines) && r.engines.length
                    ? `searxng:${r.engines.join(',')}`
                    : `searxng:${String(r.engine || 'web')}`,
                publishedDate: r.publishedDate ? String(r.publishedDate) : null,
            }));
    } catch (err: any) {
        if (err?.statusCode === 403) {
            throw new Error(
                `SearXNG at ${base} returned 403 Forbidden. Enable "json" under search.formats in infra/searxng/settings.yml and restart SearXNG.`
            );
        }
        throw err;
    }
}

export async function searxngTestConnection(conn: IIntegrationConnection): Promise<string> {
    const baseUrl = cfg(conn, 'baseUrl');
    if (!baseUrl) {
        throw Object.assign(new Error('SearXNG Base URL is required (e.g. http://localhost:8088).'), {
            statusCode: 400,
        });
    }
    const results = await searchSearxng({
        baseUrl,
        apiKey: sec(conn, 'apiKey') || undefined,
        query: 'visibility',
        limit: 3,
    });
    return `SearXNG JSON API reachable at ${normalizeBaseUrl(baseUrl)} (${results.length} sample result(s)).`;
}

async function searchWikipedia(query: string, limit: number): Promise<WebSearchResultItem[]> {
    const qs = new URLSearchParams({
        action: 'query',
        list: 'search',
        srsearch: query,
        srlimit: String(limit),
        utf8: '1',
        format: 'json',
    });
    const { data } = await fetchJsonWithTimeout(`https://en.wikipedia.org/w/api.php?${qs.toString()}`);
    const hits = Array.isArray(data?.query?.search) ? data.query.search : [];
    return hits.map((h: any) => {
        const title = String(h?.title || '').trim();
        return {
            title,
            url: `https://en.wikipedia.org/wiki/${encodeURIComponent(title.replace(/\s+/g, '_'))}`,
            snippet: stripTags(String(h?.snippet || '')).slice(0, 420),
            source: 'wikipedia',
            publishedDate: h?.timestamp ? String(h.timestamp) : null,
        };
    }).filter((r: WebSearchResultItem) => Boolean(r.title));
}

async function searchDuckDuckGoInstant(query: string, limit: number): Promise<WebSearchResultItem[]> {
    const qs = new URLSearchParams({
        q: query,
        format: 'json',
        no_html: '1',
        skip_disambig: '1',
    });
    const { data } = await fetchJsonWithTimeout(`https://api.duckduckgo.com/?${qs.toString()}`);
    if (!data) return [];
    const out: WebSearchResultItem[] = [];
    if (data?.AbstractText && data?.AbstractURL) {
        out.push({
            title: String(data.Heading || query).trim(),
            url: String(data.AbstractURL).trim(),
            snippet: stripTags(String(data.AbstractText)).slice(0, 420),
            source: `duckduckgo:${String(data.AbstractSource || 'instant').toLowerCase()}`,
            publishedDate: null,
        });
    }
    const topics = Array.isArray(data?.RelatedTopics) ? data.RelatedTopics : [];
    for (const item of topics) {
        if (out.length >= limit) break;
        const subItems = Array.isArray(item?.Topics) ? item.Topics : [item];
        for (const t of subItems) {
            if (out.length >= limit) break;
            if (t?.FirstURL && t?.Text) {
                const text = stripTags(String(t.Text));
                const dash = text.indexOf(' - ');
                out.push({
                    title: dash > 0 && dash < 90 ? text.slice(0, dash).trim() : text.slice(0, 80).trim(),
                    url: String(t.FirstURL).trim(),
                    snippet: text.slice(0, 420),
                    source: 'duckduckgo:instant',
                    publishedDate: null,
                });
            }
        }
    }
    return out.slice(0, limit);
}

async function searchHackerNews(query: string, limit: number): Promise<WebSearchResultItem[]> {
    const qs = new URLSearchParams({
        query,
        tags: 'story',
        hitsPerPage: String(limit),
    });
    const { data } = await fetchJsonWithTimeout(`https://hn.algolia.com/api/v1/search?${qs.toString()}`);
    const hits = Array.isArray(data?.hits) ? data.hits : [];
    return hits
        .map((h: any) => {
            const title = String(h?.title || '').trim();
            if (!title) return null;
            const url = h?.url
                ? String(h.url).trim()
                : `https://news.ycombinator.com/item?id=${encodeURIComponent(String(h?.objectID || ''))}`;
            const metaParts: string[] = [];
            if (typeof h?.points === 'number') metaParts.push(`${h.points} points`);
            if (typeof h?.num_comments === 'number') metaParts.push(`${h.num_comments} comments`);
            const snippet = h?.story_text
                ? stripTags(String(h.story_text)).slice(0, 380)
                : metaParts.length
                  ? `Hacker News discussion (${metaParts.join(', ')}).`
                  : 'Hacker News story.';
            return {
                title,
                url,
                snippet,
                source: 'hackernews',
                publishedDate: h?.created_at ? String(h.created_at) : null,
            } satisfies WebSearchResultItem;
        })
        .filter((x: WebSearchResultItem | null): x is WebSearchResultItem => x !== null);
}

function reconstructOpenAlexAbstract(inverted?: Record<string, number[]> | null): string {
    if (!inverted || typeof inverted !== 'object') return '';
    const words: Array<{ pos: number; word: string }> = [];
    for (const [word, positions] of Object.entries(inverted)) {
        if (!Array.isArray(positions)) continue;
        for (const pos of positions) {
            if (typeof pos === 'number' && pos >= 0 && pos < 120) {
                words.push({ pos, word });
            }
        }
    }
    words.sort((a, b) => a.pos - b.pos);
    return words.map((w) => w.word).join(' ').slice(0, 420);
}

async function searchOpenAlex(query: string, limit: number): Promise<WebSearchResultItem[]> {
    const qs = new URLSearchParams({
        search: query,
        'per-page': String(limit),
    });
    const { data } = await fetchJsonWithTimeout(`https://api.openalex.org/works?${qs.toString()}`);
    const works = Array.isArray(data?.results) ? data.results : [];
    return works
        .map((w: any) => {
            const title = String(w?.display_name || w?.title || '').trim();
            if (!title) return null;
            const url =
                w?.doi ||
                w?.primary_location?.landing_page_url ||
                w?.id ||
                '';
            if (!url) return null;
            const abstract = reconstructOpenAlexAbstract(w?.abstract_inverted_index);
            const year = w?.publication_year ? `(${w.publication_year})` : '';
            const cited = typeof w?.cited_by_count === 'number' ? `Cited by ${w.cited_by_count}.` : '';
            return {
                title,
                url: String(url).trim(),
                snippet: (abstract || `Scholarly work ${year} ${cited}`.trim()).slice(0, 420),
                source: 'openalex',
                publishedDate: w?.publication_date ? String(w.publication_date) : null,
            } satisfies WebSearchResultItem;
        })
        .filter((x: WebSearchResultItem | null): x is WebSearchResultItem => x !== null);
}

function dedupeResults(items: WebSearchResultItem[], limit: number): WebSearchResultItem[] {
    const seen = new Set<string>();
    const out: WebSearchResultItem[] = [];
    for (const item of items) {
        const key = normalizeResultUrl(item.url);
        if (!key || seen.has(key)) continue;
        seen.add(key);
        out.push(item);
        if (out.length >= limit) break;
    }
    return out;
}

export async function executeWebSearch(params: {
    query: string;
    source?: WebSearchSource;
    category?: WebSearchCategory;
    limit?: number;
    organizationId?: string;
}): Promise<WebSearchResponse> {
    const query = params.query.trim();
    const source: WebSearchSource = params.source || 'auto';
    const category: WebSearchCategory = params.category || 'general';
    const limit = Math.min(Math.max(Math.round(params.limit ?? 5), 1), 10);
    const warnings: string[] = [];

    const searxCfg = await resolveSearxngConfig(params.organizationId).catch((err: any) => {
        warnings.push(err?.message || 'Invalid SearXNG configuration.');
        return null;
    });

    if (source === 'searxng') {
        if (!searxCfg) {
            throw new Error(
                'SearXNG is not configured. Start `docker compose up -d searxng` and set SEARXNG_BASE_URL=http://localhost:8088, or connect SearXNG in Integrations.'
            );
        }
        const results = await searchSearxng({
            baseUrl: searxCfg.baseUrl,
            apiKey: searxCfg.apiKey,
            query,
            category,
            limit,
        });
        return {
            query,
            mode: 'searxng',
            searxngConfigured: true,
            enginesUsed: ['searxng'],
            results: dedupeResults(results, limit),
            untrusted: true,
        };
    }

    if (source === 'wikipedia' || source === 'duckduckgo' || source === 'hackernews' || source === 'openalex') {
        const results =
            source === 'wikipedia'
                ? await searchWikipedia(query, limit)
                : source === 'duckduckgo'
                  ? await searchDuckDuckGoInstant(query, limit)
                  : source === 'hackernews'
                    ? await searchHackerNews(query, limit)
                    : await searchOpenAlex(query, limit);
        return {
            query,
            mode: 'direct',
            searxngConfigured: Boolean(searxCfg),
            enginesUsed: [source],
            results: dedupeResults(results, limit),
            untrusted: true,
        };
    }

    // source === 'auto': try SearXNG first if configured, otherwise query keyless open APIs in parallel.
    if (searxCfg) {
        try {
            const searxResults = await searchSearxng({
                baseUrl: searxCfg.baseUrl,
                apiKey: searxCfg.apiKey,
                query,
                category,
                limit,
            });
            if (searxResults.length > 0) {
                return {
                    query,
                    mode: 'searxng',
                    searxngConfigured: true,
                    enginesUsed: ['searxng'],
                    results: dedupeResults(searxResults, limit),
                    untrusted: true,
                };
            }
            warnings.push('SearXNG returned 0 results; falling back to open public APIs.');
        } catch (err: any) {
            warnings.push(`SearXNG unavailable (${err?.message || 'error'}); falling back to open public APIs.`);
        }
    }

    const perEngine = Math.max(2, Math.ceil(limit / 2));
    const tasks: Array<{ name: string; promise: Promise<WebSearchResultItem[]> }> = [
        { name: 'duckduckgo', promise: searchDuckDuckGoInstant(query, perEngine) },
        { name: 'wikipedia', promise: searchWikipedia(query, perEngine) },
        { name: 'hackernews', promise: searchHackerNews(query, perEngine) },
    ];
    if (category === 'science') {
        tasks.push({ name: 'openalex', promise: searchOpenAlex(query, perEngine) });
    }

    const settled = await Promise.allSettled(tasks.map((t) => t.promise));
    const enginesUsed: string[] = [];
    const buckets: WebSearchResultItem[][] = [];

    settled.forEach((res, idx) => {
        const name = tasks[idx].name;
        if (res.status === 'fulfilled') {
            if (res.value.length > 0) {
                enginesUsed.push(name);
                buckets.push(res.value);
            }
        } else {
            warnings.push(`${name}: ${res.reason?.message || 'request failed'}`);
        }
    });

    // Interleave buckets round-robin so one engine does not crowd out the others.
    const merged: WebSearchResultItem[] = [];
    const maxLen = buckets.reduce((m, b) => Math.max(m, b.length), 0);
    for (let i = 0; i < maxLen; i++) {
        for (const bucket of buckets) {
            if (i < bucket.length) merged.push(bucket[i]);
        }
    }

    return {
        query,
        mode: 'open_fallback',
        searxngConfigured: Boolean(searxCfg),
        enginesUsed,
        results: dedupeResults(merged, limit),
        ...(warnings.length ? { warnings } : {}),
        note: searxCfg
            ? undefined
            : 'Using free keyless open APIs (Wikipedia, DuckDuckGo Instant Answer, Hacker News). For full multi-engine web search (Google/Bing/Brave/News), start SearXNG via `docker compose up -d searxng` and set SEARXNG_BASE_URL=http://localhost:8088 (or connect SearXNG in Integrations).',
        untrusted: true,
    };
}

function isPrivateOrReservedIp(ip: string): boolean {
    const normalized = ip.toLowerCase();
    // Handle IPv4-mapped IPv6 addresses like ::ffff:127.0.0.1
    if (normalized.startsWith('::ffff:')) {
        const v4 = normalized.slice(7);
        if (net.isIPv4(v4)) return isPrivateOrReservedIp(v4);
    }

    const version = net.isIP(normalized);
    if (version === 4) {
        const parts = normalized.split('.').map(Number);
        if (parts.length !== 4 || parts.some((p) => Number.isNaN(p))) return true;
        const [a, b] = parts;
        if (a === 0 || a === 10 || a === 127) return true;
        if (a === 169 && b === 254) return true; // link-local & cloud metadata
        if (a === 172 && b >= 16 && b <= 31) return true;
        if (a === 192 && b === 168) return true;
        if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT
        if (a >= 224) return true; // multicast / reserved
        return false;
    }

    if (version === 6) {
        if (normalized === '::' || normalized === '::1') return true;
        if (normalized.startsWith('fc') || normalized.startsWith('fd')) return true; // unique local
        if (normalized.startsWith('fe8') || normalized.startsWith('fe9') || normalized.startsWith('fea') || normalized.startsWith('feb')) {
            return true; // link-local fe80::/10
        }
        if (normalized.startsWith('ff')) return true; // multicast
        return false;
    }

    return true;
}

export async function assertSafePublicUrl(rawUrl: string): Promise<URL> {
    let parsed: URL;
    try {
        parsed = new URL(rawUrl.trim());
    } catch {
        throw new Error(`Invalid URL: "${rawUrl}".`);
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        throw new Error(`Blocked URL scheme "${parsed.protocol}". Only http:// and https:// are allowed.`);
    }
    if (parsed.username || parsed.password) {
        throw new Error('URLs with embedded credentials are not allowed.');
    }

    const host = parsed.hostname.toLowerCase();
    if (
        !host ||
        host === 'localhost' ||
        host.endsWith('.localhost') ||
        host.endsWith('.local') ||
        host.endsWith('.internal') ||
        host === 'metadata.google.internal'
    ) {
        throw new Error(`Blocked private or local hostname "${host}".`);
    }

    if (net.isIP(host)) {
        if (isPrivateOrReservedIp(host)) {
            throw new Error(`Blocked private or reserved IP address "${host}".`);
        }
        return parsed;
    }

    const records = await lookup(host, { all: true });
    if (!records.length) {
        throw new Error(`Could not resolve hostname "${host}".`);
    }
    for (const rec of records) {
        if (isPrivateOrReservedIp(rec.address)) {
            throw new Error(`Blocked hostname "${host}" resolving to private/reserved IP "${rec.address}".`);
        }
    }
    return parsed;
}

function extractReadableText(html: string): { title: string | null; text: string } {
    const titleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
    const title = titleMatch ? stripTags(titleMatch[1]).slice(0, 200) || null : null;
    const cleaned = html
        .replace(/<!--[\s\S]*?-->/g, ' ')
        .replace(/<(script|style|noscript|svg|iframe|canvas|head|nav|footer|aside)[^>]*>[\s\S]*?<\/\1>/gi, ' ')
        .replace(/<(br|p|div|li|h[1-6]|tr|section|article|blockquote)[^>]*>/gi, '\n')
        .replace(/<[^>]+>/g, ' ');
    const text = decodeHtmlEntities(cleaned)
        .replace(/[ \t\r]+/g, ' ')
        .replace(/\n[ \t]+/g, '\n')
        .replace(/\n{3,}/g, '\n\n')
        .trim();
    return { title, text };
}

function looksLikeBotChallenge(html: string, status: number): boolean {
    if (status === 403 || status === 429 || status === 503) {
        if (/captcha|cf-challenge|challenge-platform|anomaly\.js|verify you are human|just a moment/i.test(html)) {
            return true;
        }
    }
    return /anomaly-modal|select all squares containing|please complete the following challenge/i.test(html);
}

export async function fetchPublicWebPage(
    rawUrl: string,
    opts?: { maxChars?: number }
): Promise<FetchedWebPage> {
    const maxChars = Math.min(Math.max(Math.round(opts?.maxChars ?? 4500), 500), 8000);
    let current = await assertSafePublicUrl(rawUrl);

    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), FETCH_TIMEOUT_MS);
        let res: Response;
        try {
            res = await fetch(current.toString(), {
                method: 'GET',
                redirect: 'manual',
                headers: {
                    Accept: 'text/html, text/plain, application/json;q=0.9, */*;q=0.1',
                    'User-Agent': USER_AGENT,
                },
                signal: ctrl.signal,
            });
        } finally {
            clearTimeout(timer);
        }

        if (res.status >= 300 && res.status < 400) {
            const loc = res.headers.get('location');
            if (!loc) throw new Error(`Redirect (${res.status}) missing Location header.`);
            if (hop === MAX_REDIRECTS) throw new Error(`Too many redirects (>${MAX_REDIRECTS}).`);
            current = await assertSafePublicUrl(new URL(loc, current).toString());
            continue;
        }

        const contentType = (res.headers.get('content-type') || '').toLowerCase();
        const reader = res.body?.getReader();
        const chunks: Uint8Array[] = [];
        let total = 0;
        if (reader) {
            while (total < MAX_HTML_BYTES) {
                const { done, value } = await reader.read();
                if (done) break;
                if (value) {
                    const remaining = MAX_HTML_BYTES - total;
                    chunks.push(value.byteLength > remaining ? value.subarray(0, remaining) : value);
                    total += Math.min(value.byteLength, remaining);
                }
            }
            reader.cancel().catch(() => undefined);
        }
        const rawBody = new TextDecoder('utf-8', { fatal: false }).decode(Buffer.concat(chunks));

        if (looksLikeBotChallenge(rawBody, res.status)) {
            throw new Error(
                `Target site "${current.hostname}" presented an anti-bot or CAPTCHA challenge (HTTP ${res.status}). Skipping automatically — never bypass challenges.`
            );
        }
        if (!res.ok) {
            throw new Error(`HTTP ${res.status} fetching "${current.toString()}".`);
        }
        if (
            contentType &&
            !/text\/html|text\/plain|application\/json|application\/xml|text\/xml|application\/xhtml/.test(contentType)
        ) {
            throw new Error(`Unsupported content type "${contentType}". Only HTML, text, JSON, and XML pages can be read.`);
        }

        let title: string | null = null;
        let fullText = rawBody;
        if (contentType.includes('html')) {
            const extracted = extractReadableText(rawBody);
            title = extracted.title;
            fullText = extracted.text;
        } else {
            fullText = rawBody.trim();
        }
        const truncated = fullText.length > maxChars;
        return {
            url: rawUrl,
            finalUrl: current.toString(),
            status: res.status,
            contentType: contentType.split(';')[0] || 'unknown',
            title,
            text: truncated ? `${fullText.slice(0, maxChars)}\n[Truncated ${fullText.length - maxChars} chars]` : fullText,
            truncated,
            untrusted: true,
        };
    }

    throw new Error('Failed to fetch URL.');
}
