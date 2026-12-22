/**
 * Multi-provider LLM tool-calling adapter.
 *
 * Design rule: NO single hardcoded default provider.
 * Resolves ALL active providers configured in MongoDB (ApiKey + Organization.groqApiKey),
 * honors explicit caller preference when passed, and automatically fails over across
 * remaining configured providers on 429/5xx/network errors.
 */
import axios from 'axios';
import ApiKey, { type AIProvider } from '../models/ApiKey';
import Organization from '../models/Organization';
import logger from '../utils/logger';
import {
    DEFAULT_MODELS_BY_PROVIDER,
    mergeProviderModels,
    supportsSamplingTemperature,
} from '../constants/aiModels';
import type {
    LlmMessage,
    LlmToolCall,
    LlmToolSpec,
    LlmTurnResult,
    ProviderCandidate,
    PublicProviderOption,
} from './types';

const OPENAI_COMPAT_BASE_URLS: Record<Exclude<AIProvider, 'anthropic'>, string> = {
    openai: 'https://api.openai.com/v1',
    gemini: 'https://generativelanguage.googleapis.com/v1beta/openai',
    groq: 'https://api.groq.com/openai/v1',
    custom: '',
};

const LIVE_MODELS_CACHE_TTL_MS = 10 * 60 * 1000;
const liveModelsCache = new Map<string, { ids: string[]; expiresAt: number }>();

function defaultModelFor(provider: AIProvider, configured?: string | null): string {
    const m = String(configured || '').trim();
    return m || DEFAULT_MODELS_BY_PROVIDER[provider] || 'gpt-6.2-sol';
}

function normalizeBaseUrl(raw?: string | null): string {
    return String(raw || '').trim().replace(/\/+$/, '');
}

export function resolveOpenAiCompatBaseUrl(
    provider: Exclude<AIProvider, 'anthropic'>,
    rawBaseUrl?: string | null
): string {
    const cleaned = normalizeBaseUrl(rawBaseUrl);
    if (provider === 'gemini') {
        if (!cleaned) return OPENAI_COMPAT_BASE_URLS.gemini;
        if (/\/openai$/i.test(cleaned)) return cleaned;
        if (/\/v1(beta)?$/i.test(cleaned)) return `${cleaned}/openai`;
        return cleaned;
    }
    return cleaned || OPENAI_COMPAT_BASE_URLS[provider];
}

export function resolveAnthropicBaseUrl(rawBaseUrl?: string | null): string {
    const cleaned = normalizeBaseUrl(rawBaseUrl);
    if (!cleaned) return 'https://api.anthropic.com';
    return cleaned.replace(/\/v1$/i, '');
}

function isThoughtSignatureError(err: any): boolean {
    if (err?.response?.status !== 400) return false;
    const msg = String(
        err?.response?.data?.error?.message ||
            err?.response?.data?.message ||
            err?.message ||
            ''
    ).toLowerCase();
    return msg.includes('thought_signature') || msg.includes('thought signature');
}

function resolveDefaultLlmTimeoutMs(): number {
    const raw = Number(process.env.LLM_REQUEST_TIMEOUT_MS || '');
    if (Number.isFinite(raw) && raw >= 10_000) {
        return Math.min(Math.round(raw), 180_000);
    }
    return 30_000;
}

function isTimeoutError(err: any): boolean {
    const code = String(err?.code || '').toUpperCase();
    const msg = String(err?.message || '').toLowerCase();
    return (
        code === 'ECONNABORTED' ||
        code === 'ETIMEDOUT' ||
        code === 'ERR_CANCELED' ||
        err?.name === 'AbortError' ||
        err?.name === 'TimeoutError' ||
        msg.includes('timeout') ||
        msg.includes('aborted')
    );
}

function isTransientProviderError(err: any): boolean {
    const status = Number(err?.response?.status || 0);
    if (status === 429 || (status >= 500 && status <= 599)) return true;
    const code = String(err?.code || '').toUpperCase();
    if (['ECONNRESET', 'ETIMEDOUT', 'ECONNABORTED', 'ENOTFOUND', 'EAI_AGAIN'].includes(code)) {
        return true;
    }
    return isTimeoutError(err);
}

function parseRetryAfterMs(err: any): number | null {
    const raw = err?.response?.headers?.['retry-after'] ?? err?.response?.headers?.['Retry-After'];
    if (!raw) return null;
    const num = Number(raw);
    if (Number.isFinite(num) && num >= 0) {
        return Math.min(Math.round(num * 1000), 5_000);
    }
    const dateMs = Date.parse(String(raw));
    if (Number.isFinite(dateMs)) {
        return Math.min(Math.max(0, dateMs - Date.now()), 5_000);
    }
    return null;
}

function sleep(ms: number): Promise<void> {
    if (ms <= 0) return Promise.resolve();
    return new Promise((resolve) => setTimeout(resolve, ms));
}

function formatProviderErrorDetail(candidate: ProviderCandidate, err: any, timeoutMs: number, attempts: number): {
    status?: number;
    detail: string;
    reason: string;
} {
    const status = err?.response?.status ? Number(err.response.status) : undefined;
    const rawData = err?.response?.data;
    const firstItem = Array.isArray(rawData) ? rawData[0] : rawData;
    const rawMsg =
        firstItem?.error?.message ||
        firstItem?.message ||
        err?.message ||
        err?.code ||
        'request failed';

    let detail = String(rawMsg);
    if (isTimeoutError(err)) {
        detail = `timed out after ${Math.round(timeoutMs / 1000)}s (${attempts} attempt${attempts === 1 ? '' : 's'}). The upstream model is slow or overloaded — retry, switch to a faster model (e.g. gemini-3.5-flash-lite), or add a backup provider key in Settings → AI Engine Config.`;
    } else if (status === 503) {
        detail = `${detail} (${attempts} attempt${attempts === 1 ? '' : 's'}). The upstream model is temporarily overloaded — retry or add a backup provider key.`;
    } else if (status === 429) {
        detail = `${detail} (${attempts} attempt${attempts === 1 ? '' : 's'}). Rate limit reached — wait a moment or add a backup provider key.`;
    }

    const reason = `${status ? `HTTP ${status}: ` : ''}${detail.slice(0, 240)}`;
    void candidate;
    return { status, detail, reason };
}

const GEMINI_SKIP_THOUGHT_SIGNATURE = {
    google: { thought_signature: 'skip_thought_signature_validator' },
};

function attachGeminiThoughtSignatureFallback(apiMessages: Array<Record<string, unknown>>) {
    return apiMessages.map((m) => {
        if (m.role !== 'assistant' || !Array.isArray(m.tool_calls)) return m;
        return {
            ...m,
            tool_calls: (m.tool_calls as Array<Record<string, unknown>>).map((tc) =>
                tc.extra_content ? tc : { ...tc, extra_content: GEMINI_SKIP_THOUGHT_SIGNATURE }
            ),
        };
    });
}

function isTemperatureRejectedError(err: any): boolean {
    if (err?.response?.status !== 400) return false;
    const msg = String(
        err?.response?.data?.error?.message ||
            err?.response?.data?.message ||
            err?.message ||
            ''
    ).toLowerCase();
    return msg.includes('temperature');
}

export async function fetchLiveModelIdsForKey(params: {
    provider: AIProvider;
    apiKey: string;
    baseUrl?: string | null;
    bypassCache?: boolean;
}): Promise<{ ids: string[]; error?: string; latencyMs: number }> {
    const started = Date.now();
    const apiKey = String(params.apiKey || '').trim();
    if (!apiKey) {
        return { ids: [], error: 'API key is required', latencyMs: 0 };
    }
    if (params.provider === 'custom' && !normalizeBaseUrl(params.baseUrl)) {
        return { ids: [], error: 'Base URL is required for custom provider', latencyMs: 0 };
    }

    const keyFingerprint = `${params.provider}:${apiKey.slice(0, 6)}:${apiKey.slice(-4)}:${normalizeBaseUrl(params.baseUrl)}`;
    if (!params.bypassCache) {
        const cached = liveModelsCache.get(keyFingerprint);
        if (cached && cached.expiresAt > Date.now()) {
            return { ids: cached.ids, latencyMs: Date.now() - started };
        }
    }

    try {
        let ids: string[] = [];
        if (params.provider === 'anthropic') {
            const base = resolveAnthropicBaseUrl(params.baseUrl);
            const res = await axios.get(`${base}/v1/models`, {
                headers: {
                    'x-api-key': apiKey,
                    'anthropic-version': '2023-06-01',
                },
                timeout: 4500,
            });
            const list = Array.isArray(res.data?.data) ? res.data.data : [];
            ids = list.map((item: any) => String(item?.id || '')).filter(Boolean);
        } else if (params.provider === 'gemini') {
            const base =
                normalizeBaseUrl(params.baseUrl).replace(/\/openai$/i, '') ||
                'https://generativelanguage.googleapis.com/v1beta';
            const res = await axios.get(`${base}/models`, {
                params: { key: apiKey, pageSize: 100 },
                timeout: 4500,
            });
            const list = Array.isArray(res.data?.models) ? res.data.models : [];
            ids = list
                .filter((m: any) => {
                    const methods: string[] = Array.isArray(m?.supportedGenerationMethods)
                        ? m.supportedGenerationMethods
                        : [];
                    return methods.length === 0 || methods.includes('generateContent');
                })
                .map((m: any) => String(m?.name || '').replace(/^models\//, ''))
                .filter(Boolean);
        } else {
            const base = resolveOpenAiCompatBaseUrl(params.provider, params.baseUrl);
            const res = await axios.get(`${base}/models`, {
                headers: { Authorization: `Bearer ${apiKey}` },
                timeout: 4500,
            });
            const list = Array.isArray(res.data?.data) ? res.data.data : [];
            ids = list.map((item: any) => String(item?.id || '')).filter(Boolean);
        }
        liveModelsCache.set(keyFingerprint, {
            ids,
            expiresAt: Date.now() + LIVE_MODELS_CACHE_TTL_MS,
        });
        return { ids, latencyMs: Date.now() - started };
    } catch (err: any) {
        const status = err?.response?.status;
        const msg =
            err?.response?.data?.error?.message ||
            err?.response?.data?.message ||
            err?.message ||
            err?.code ||
            'Request failed';
        if (!params.bypassCache) {
            liveModelsCache.set(keyFingerprint, {
                ids: [],
                expiresAt: Date.now() + 60_000,
            });
        }
        return {
            ids: [],
            error: status ? `HTTP ${status}: ${msg}` : String(msg),
            latencyMs: Date.now() - started,
        };
    }
}

async function fetchLiveModelIds(candidate: ProviderCandidate): Promise<string[]> {
    if (candidate.provider === 'custom') return [];
    const { ids } = await fetchLiveModelIdsForKey({
        provider: candidate.provider,
        apiKey: candidate.apiKey,
        baseUrl: candidate.baseUrl,
    });
    return ids;
}

function parseArgsSafe(raw: unknown): { args: Record<string, unknown>; rawArguments: string } {
    if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
        return {
            args: raw as Record<string, unknown>,
            rawArguments: JSON.stringify(raw),
        };
    }
    const str = typeof raw === 'string' ? raw.trim() : '';
    if (!str) return { args: {}, rawArguments: '{}' };
    try {
        const parsed = JSON.parse(str);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
            return { args: parsed as Record<string, unknown>, rawArguments: str };
        }
    } catch {
        /* return empty args so Zod validation surfaces a crisp self-correction error */
    }
    return { args: {}, rawArguments: str };
}

/**
 * Resolves all active configured LLM providers for an organization.
 * No single vendor is hardcoded as the global default — priority is:
 *   1. Caller's explicitly requested provider (if configured)
 *   2. Org-scoped active ApiKey entries (newest updated first)
 *   3. Legacy Organization.groqApiKey (if configured)
 *   4. Global active ApiKey entries
 */
export async function resolveConfiguredProviders(
    organizationId: string,
    preferredProvider?: string | null,
    preferredModel?: string | null
): Promise<ProviderCandidate[]> {
    const prefProv = String(preferredProvider || '').trim().toLowerCase() as AIProvider | '';
    const prefMod = String(preferredModel || '').trim();
    const candidates: ProviderCandidate[] = [];
    const seen = new Set<string>();

    const push = (c: ProviderCandidate) => {
        const key = `${c.provider}:${c.apiKey.slice(0, 8)}:${c.apiKey.slice(-4)}:${c.baseUrl || ''}`;
        if (!c.apiKey || seen.has(key)) return;
        if (c.provider === 'custom' && !normalizeBaseUrl(c.baseUrl)) return;
        seen.add(key);
        candidates.push(c);
    };

    if (organizationId) {
        const orgKeys = await ApiKey.find({ isActive: true, organizationId })
            .sort({ isPrimary: -1, updatedAt: -1, createdAt: 1 })
            .lean();
        for (const k of orgKeys) {
            push({
                provider: k.provider,
                apiKey: String(k.apiKey || '').trim(),
                model:
                    prefProv && k.provider === prefProv && prefMod
                        ? prefMod
                        : defaultModelFor(k.provider, k.aiModel),
                baseUrl: k.baseUrl || null,
                label: k.label || k.provider,
                scope: 'org',
            });
        }

        const org = await Organization.findOne({ organizationId }).select('groqApiKey').lean();
        if (org?.groqApiKey) {
            push({
                provider: 'groq',
                apiKey: String(org.groqApiKey).trim(),
                model:
                    prefProv === 'groq' && prefMod
                        ? prefMod
                        : defaultModelFor('groq', null),
                baseUrl: OPENAI_COMPAT_BASE_URLS.groq,
                label: 'Groq (Org setting)',
                scope: 'org_legacy_groq',
            });
        }
    }

    const globalKeys = await ApiKey.find({ isActive: true })
        .sort({ isPrimary: -1, updatedAt: -1, createdAt: 1 })
        .lean();
    for (const k of globalKeys) {
        if (organizationId && k.organizationId === organizationId) continue;
        push({
            provider: k.provider,
            apiKey: String(k.apiKey || '').trim(),
            model:
                prefProv && k.provider === prefProv && prefMod
                    ? prefMod
                    : defaultModelFor(k.provider, k.aiModel),
            baseUrl: k.baseUrl || null,
            label: k.label || k.provider,
            scope: 'global',
        });
    }

    if (prefProv) {
        const preferred = candidates.filter((c) => c.provider === prefProv);
        const others = candidates.filter((c) => c.provider !== prefProv);
        return [...preferred, ...others];
    }

    return candidates;
}

export async function listAvailableProviders(
    organizationId: string,
    opts?: { skipLiveDiscovery?: boolean }
): Promise<PublicProviderOption[]> {
    const candidates = await resolveConfiguredProviders(organizationId);
    const liveLists = opts?.skipLiveDiscovery
        ? candidates.map(() => [] as string[])
        : await Promise.all(candidates.map((c) => fetchLiveModelIds(c)));

    return candidates.map((c, idx) => ({
        provider: c.provider,
        model: c.model,
        label: c.label,
        scope: c.scope,
        models: mergeProviderModels(c.provider, c.model, liveLists[idx] || []),
    }));
}

async function callOpenAiCompatible(
    candidate: ProviderCandidate,
    messages: LlmMessage[],
    tools: LlmToolSpec[],
    timeoutMs: number
): Promise<LlmTurnResult> {
    const baseUrl = resolveOpenAiCompatBaseUrl(
        candidate.provider as Exclude<AIProvider, 'anthropic'>,
        candidate.baseUrl
    );
    if (!baseUrl) {
        throw new Error(`Provider "${candidate.provider}" is missing a baseUrl.`);
    }

    const apiMessages = messages.map((m) => {
        if (m.role === 'assistant' && m.tool_calls?.length) {
            return {
                role: 'assistant',
                content: m.content || null,
                tool_calls: m.tool_calls.map((tc) => ({
                    id: tc.id,
                    type: 'function',
                    function: {
                        name: tc.name,
                        arguments: tc.rawArguments || JSON.stringify(tc.args || {}),
                    },
                    ...(candidate.provider === 'gemini' && tc.extra_content
                        ? { extra_content: tc.extra_content }
                        : {}),
                })),
            };
        }
        if (m.role === 'tool') {
            return {
                role: 'tool',
                tool_call_id: m.tool_call_id,
                name: m.name,
                content: m.content,
            };
        }
        return { role: m.role, content: m.content };
    });

    const body: Record<string, unknown> = {
        model: candidate.model,
        messages: apiMessages,
    };
    if (supportsSamplingTemperature(candidate.provider, candidate.model)) {
        body.temperature = 0.1;
    }
    if (tools.length > 0) {
        body.tools = tools.map((t) => ({
            type: 'function',
            function: {
                name: t.name,
                description: t.description,
                parameters: t.jsonSchema,
            },
        }));
        body.tool_choice = 'auto';
    }

    const controller = new AbortController();
    const hardTimer = setTimeout(() => controller.abort(), timeoutMs);
    const requestCfg = {
        headers: {
            Authorization: `Bearer ${candidate.apiKey}`,
            'Content-Type': 'application/json',
        },
        timeout: timeoutMs,
        signal: controller.signal,
    };

    let res;
    try {
        try {
            res = await axios.post(`${baseUrl}/chat/completions`, body, requestCfg);
        } catch (err: any) {
            let currentBody = body;
            let retried = false;
            if (currentBody.temperature !== undefined && isTemperatureRejectedError(err)) {
                currentBody = { ...currentBody };
                delete currentBody.temperature;
                retried = true;
            }
            if (candidate.provider === 'gemini' && isThoughtSignatureError(err)) {
                currentBody = {
                    ...currentBody,
                    messages: attachGeminiThoughtSignatureFallback(
                        currentBody.messages as Array<Record<string, unknown>>
                    ),
                };
                retried = true;
            }
            if (!retried) throw err;
            try {
                res = await axios.post(`${baseUrl}/chat/completions`, currentBody, requestCfg);
            } catch (retryErr: any) {
                if (candidate.provider === 'gemini' && isThoughtSignatureError(retryErr)) {
                    const patchedBody = {
                        ...currentBody,
                        messages: attachGeminiThoughtSignatureFallback(
                            currentBody.messages as Array<Record<string, unknown>>
                        ),
                    };
                    res = await axios.post(`${baseUrl}/chat/completions`, patchedBody, requestCfg);
                } else {
                    throw retryErr;
                }
            }
        }
    } finally {
        clearTimeout(hardTimer);
    }

    const msg = res.data?.choices?.[0]?.message || {};
    const content = typeof msg.content === 'string' ? msg.content.trim() : '';
    const rawCalls = Array.isArray(msg.tool_calls) ? msg.tool_calls : [];
    const toolCalls: LlmToolCall[] = rawCalls.map((tc: any, idx: number) => {
        const parsed = parseArgsSafe(tc?.function?.arguments);
        return {
            id: String(tc?.id || `call_${Date.now()}_${idx}`),
            name: String(tc?.function?.name || ''),
            args: parsed.args,
            rawArguments: parsed.rawArguments,
            ...(tc?.extra_content && typeof tc.extra_content === 'object'
                ? { extra_content: tc.extra_content as Record<string, unknown> }
                : {}),
        };
    });

    return {
        content,
        toolCalls: toolCalls.filter((tc) => tc.name),
        provider: candidate.provider,
        model: candidate.model,
    };
}

async function callAnthropic(
    candidate: ProviderCandidate,
    messages: LlmMessage[],
    tools: LlmToolSpec[],
    timeoutMs: number
): Promise<LlmTurnResult> {
    const baseUrl = resolveAnthropicBaseUrl(candidate.baseUrl);
    const systemParts: string[] = [];
    const apiMessages: Array<{ role: 'user' | 'assistant'; content: unknown }> = [];

    for (const m of messages) {
        if (m.role === 'system') {
            systemParts.push(m.content);
            continue;
        }
        if (m.role === 'assistant') {
            const blocks: Array<Record<string, unknown>> = [];
            if (m.content) blocks.push({ type: 'text', text: m.content });
            for (const tc of m.tool_calls || []) {
                blocks.push({
                    type: 'tool_use',
                    id: tc.id,
                    name: tc.name,
                    input: tc.args || {},
                });
            }
            apiMessages.push({
                role: 'assistant',
                content: blocks.length ? blocks : [{ type: 'text', text: '' }],
            });
            continue;
        }
        if (m.role === 'tool') {
            const block = {
                type: 'tool_result',
                tool_use_id: m.tool_call_id,
                content: m.content,
            };
            const prev = apiMessages[apiMessages.length - 1];
            if (prev && prev.role === 'user' && Array.isArray(prev.content)) {
                (prev.content as Array<Record<string, unknown>>).push(block);
            } else {
                apiMessages.push({ role: 'user', content: [block] });
            }
            continue;
        }
        apiMessages.push({ role: 'user', content: [{ type: 'text', text: m.content }] });
    }

    const body: Record<string, unknown> = {
        model: candidate.model,
        max_tokens: 2048,
        messages: apiMessages,
    };
    if (supportsSamplingTemperature(candidate.provider, candidate.model)) {
        body.temperature = 0.1;
    }
    if (systemParts.length) body.system = systemParts.join('\n\n');
    if (tools.length > 0) {
        body.tools = tools.map((t) => ({
            name: t.name,
            description: t.description,
            input_schema: t.jsonSchema,
        }));
    }

    const controller = new AbortController();
    const hardTimer = setTimeout(() => controller.abort(), timeoutMs);
    const requestCfg = {
        headers: {
            'x-api-key': candidate.apiKey,
            'anthropic-version': '2023-06-01',
            'Content-Type': 'application/json',
        },
        timeout: timeoutMs,
        signal: controller.signal,
    };

    let res;
    try {
        try {
            res = await axios.post(`${baseUrl}/v1/messages`, body, requestCfg);
        } catch (err: any) {
            if (body.temperature !== undefined && isTemperatureRejectedError(err)) {
                const retryBody = { ...body };
                delete retryBody.temperature;
                res = await axios.post(`${baseUrl}/v1/messages`, retryBody, requestCfg);
            } else {
                throw err;
            }
        }
    } finally {
        clearTimeout(hardTimer);
    }

    const blocks = Array.isArray(res.data?.content) ? res.data.content : [];
    const textParts: string[] = [];
    const toolCalls: LlmToolCall[] = [];
    for (const b of blocks) {
        if (b?.type === 'text' && typeof b.text === 'string') {
            textParts.push(b.text);
        } else if (b?.type === 'tool_use' && b?.name) {
            const parsed = parseArgsSafe(b.input);
            toolCalls.push({
                id: String(b.id || `toolu_${Date.now()}_${toolCalls.length}`),
                name: String(b.name),
                args: parsed.args,
                rawArguments: parsed.rawArguments,
            });
        }
    }

    return {
        content: textParts.join('\n').trim(),
        toolCalls,
        provider: candidate.provider,
        model: candidate.model,
    };
}

/**
 * Calls the configured LLM providers in order with automatic failover.
 * Accepts an optional `candidatesOverride` for unit testing.
 */
export async function callLlmWithTools(params: {
    organizationId: string;
    messages: LlmMessage[];
    tools: LlmToolSpec[];
    preferredProvider?: string | null;
    preferredModel?: string | null;
    timeoutMs?: number;
    maxRetries?: number;
    retryBaseDelayMs?: number;
    candidatesOverride?: ProviderCandidate[];
}): Promise<LlmTurnResult> {
    const candidates =
        params.candidatesOverride ??
        (await resolveConfiguredProviders(
            params.organizationId,
            params.preferredProvider,
            params.preferredModel
        ));

    if (!candidates.length) {
        throw Object.assign(
            new Error(
                'No active AI provider API key is configured. Add an OpenAI, Anthropic, Gemini, Groq, or custom OpenAI-compatible key in Admin → AI Engine Config.'
            ),
            { statusCode: 400, code: 'NO_AI_PROVIDER_CONFIGURED' }
        );
    }

    const prefProv = String(params.preferredProvider || '').trim().toLowerCase() as AIProvider | '';
    const prefMod = String(params.preferredModel || '').trim();
    const explicitSelection = Boolean(prefProv);

    if (explicitSelection && !candidates.some((c) => c.provider === prefProv)) {
        throw Object.assign(
            new Error(
                `Selected AI provider "${prefProv}" has no active API key configured. Add a ${prefProv} key in Settings → AI Engine Config or switch to Auto.`
            ),
            { statusCode: 400, code: 'PREFERRED_PROVIDER_NOT_CONFIGURED' }
        );
    }

    const timeoutMs = params.timeoutMs ?? resolveDefaultLlmTimeoutMs();
    const maxTransientRetries = params.maxRetries ?? 2;
    const baseDelayMs = params.retryBaseDelayMs ?? 800;
    const maxCandidateElapsedMs = Math.max(timeoutMs * 1.85, 55_000);
    const errors: string[] = [];
    let firstFailure: { provider: AIProvider; model: string; reason: string } | null = null;

    for (const candidate of candidates) {
        const candidateStarted = Date.now();
        let lastErr: any = null;
        let attempts = 0;
        const maxAttemptsForCandidate = 1 + maxTransientRetries;

        while (attempts < maxAttemptsForCandidate) {
            attempts++;
            try {
                const turn =
                    candidate.provider === 'anthropic'
                        ? await callAnthropic(candidate, params.messages, params.tools, timeoutMs)
                        : await callOpenAiCompatible(candidate, params.messages, params.tools, timeoutMs);
                if (firstFailure) {
                    return { ...turn, fallbackFrom: firstFailure };
                }
                return turn;
            } catch (err: any) {
                lastErr = err;
                const transient = isTransientProviderError(err);
                const timedOut = isTimeoutError(err);
                // If an explicit model fails non-transiently (400/401/403/404), do not retry or hijack.
                if (!transient) break;
                const elapsedMs = Date.now() - candidateStarted;
                // Cap retries after a full timeout to 1 retry (2 attempts total) and honor wall-clock budget.
                const effectiveMaxAttempts = timedOut ? Math.min(maxAttemptsForCandidate, 2) : maxAttemptsForCandidate;
                if (attempts >= effectiveMaxAttempts || elapsedMs >= maxCandidateElapsedMs) break;

                const retryAfter = parseRetryAfterMs(err);
                const backoff = Math.round(baseDelayMs * Math.pow(2, attempts - 1) + Math.random() * Math.max(1, baseDelayMs * 0.35));
                const waitMs = retryAfter ?? Math.min(backoff, 5_000);
                logger.warn(
                    `[agentRuntime] Transient error on ${candidate.provider}/${candidate.model} (attempt ${attempts}/${effectiveMaxAttempts}); retrying in ${waitMs}ms`
                );
                await sleep(waitMs);
            }
        }

        const err = lastErr;
        const { status, detail, reason } = formatProviderErrorDetail(candidate, err, timeoutMs, attempts);
        errors.push(`${candidate.provider}/${candidate.model}${status ? ` (${status})` : ''}: ${detail}`);
        logger.warn(
            `[agentRuntime] Provider ${candidate.provider}/${candidate.model} failed after ${attempts} attempt(s) (${status || 'err'}): ${detail}`
        );
        if (!firstFailure) {
            firstFailure = {
                provider: candidate.provider,
                model: prefProv && candidate.provider === prefProv && prefMod ? prefMod : candidate.model,
                reason,
            };
        }

        // Never silently hijack an explicit user model selection on config/model/4xx errors.
        if (explicitSelection && candidate.provider === prefProv && !isTransientProviderError(err)) {
            throw Object.assign(
                new Error(`Selected model ${candidate.provider}/${candidate.model} failed: ${reason}`),
                { statusCode: status && status >= 400 && status < 500 ? status : 400, code: 'SELECTED_MODEL_FAILED' }
            );
        }
    }

    throw Object.assign(
        new Error(`All configured AI providers failed: ${errors.join(' | ')}`),
        { statusCode: 502, code: 'ALL_AI_PROVIDERS_FAILED' }
    );
}
