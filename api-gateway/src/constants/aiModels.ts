import type { AIProvider } from '../models/ApiKey';

export type AIModelOption = {
    id: string;
    label: string;
    tier?: 'flagship' | 'balanced' | 'fast' | 'budget';
    note?: string;
    source?: 'catalog' | 'saved' | 'live';
};

/**
 * Curated up-to-date chat & agentic tool-calling models (December 2026).
 * Keep legacy/retired families (gpt-4o, gpt-3.5, claude-3-*, gemini-1.5/2.0) out of this list.
 */
export const AI_MODEL_CATALOG: Record<AIProvider, AIModelOption[]> = {
    anthropic: [
        { id: 'claude-sonnet-5-5', label: 'claude-sonnet-5-5' },
        { id: 'claude-opus-5-5', label: 'claude-opus-5-5' },
        { id: 'claude-fable-5-2', label: 'claude-fable-5-2' },
        { id: 'claude-haiku-5-5', label: 'claude-haiku-5-5' },
    ],
    gemini: [
        { id: 'gemini-3.8-flash', label: 'gemini-3.8-flash' },
        { id: 'gemini-helium', label: 'gemini-helium' },
        { id: 'gemini-4-neon', label: 'gemini-4-neon' },
        { id: 'gemini-4-carbon', label: 'gemini-4-carbon' },
        { id: 'gemini-4-hydrogen', label: 'gemini-4-hydrogen' },
        { id: 'gemini-3.1-pro-preview', label: 'gemini-3.1-pro-preview' },
        { id: 'gemini-3.1-flash-lite', label: 'gemini-3.1-flash-lite' },
    ],
    openai: [
        { id: 'gpt-6.2-sol', label: 'gpt-6.2-sol' },
        { id: 'gpt-6.3-astra', label: 'gpt-6.3-astra' },
        { id: 'gpt-6.2-astra', label: 'gpt-6.2-astra' },
        { id: 'gpt-6.1-terra', label: 'gpt-6.1-terra' },
        { id: 'gpt-6-luna', label: 'gpt-6-luna' },
    ],
    groq: [
        { id: 'openai/gpt-oss-120b', label: 'openai/gpt-oss-120b' },
        { id: 'llama-3.3-70b-versatile', label: 'llama-3.3-70b-versatile' },
        { id: 'openai/gpt-oss-20b', label: 'openai/gpt-oss-20b' },
        { id: 'llama-3.1-8b-instant', label: 'llama-3.1-8b-instant' },
    ],
    custom: [],
};

export const DEFAULT_MODELS_BY_PROVIDER: Record<AIProvider, string> = {
    openai: 'gpt-6.2-sol',
    anthropic: 'claude-sonnet-5-5',
    gemini: 'gemini-3.8-flash',
    groq: 'llama-3.3-70b-versatile',
    custom: '',
};

export const PROVIDER_DISPLAY_LABELS: Record<AIProvider, string> = {
    anthropic: 'Claude (Anthropic)',
    gemini: 'Gemini (Google)',
    openai: 'OpenAI (GPT)',
    groq: 'Groq',
    custom: 'Custom OpenAI-Compatible',
};

/**
 * Returns false for modern model families that reject or ignore sampling `temperature`.
 * - Anthropic Claude 4.6+ / 5.x / Fable reject `temperature` with HTTP 400.
 * - OpenAI GPT-6+ reject `temperature` when reasoning effort is active (default).
 * - Gemini 4+ ignore custom `temperature` values.
 */
export function supportsSamplingTemperature(provider: AIProvider, model: string): boolean {
    const id = String(model || '').trim().toLowerCase();
    if (!id) return true;
    if (provider === 'anthropic') {
        return !/^claude-(sonnet|opus|haiku)-([5-9]|4-[6-9])|^claude-fable/i.test(id);
    }
    if (provider === 'openai') {
        return !/^gpt-[6-9]|^o[1-9]/i.test(id);
    }
    if (provider === 'gemini') {
        return !/^gemini-([4-9]|helium)/i.test(id);
    }
    return true;
}

const EXCLUDED_LIVE_MODEL_PATTERN =
    /(embed|tts|whisper|transcribe|image|dall-e|moderation|realtime|live|audio|guard|babbage|davinci|instruct|sora|veo|imagen|aqa|robotics|computer-use-preview|search-preview|code-|vision-preview|001$|002$)/i;

const LEGACY_FAMILY_PATTERNS: Partial<Record<AIProvider, RegExp>> = {
    openai: /^(gpt-3\.5|gpt-4([^0-9]|$|-o|o|turbo)|chatgpt-4o|o1-preview|o1-mini)/i,
    anthropic: /^claude-(1|2|3|instant)/i,
    gemini: /^gemini-(1\.|2\.|pro$|pro-vision)/i,
};

/**
 * Filters raw `/models` responses to keep only modern chat/reasoning models.
 */
export function shouldIncludeLiveModel(provider: AIProvider, rawId: string): boolean {
    const id = String(rawId || '').replace(/^models\//, '').trim();
    if (!id || id.length > 80) return false;
    if (EXCLUDED_LIVE_MODEL_PATTERN.test(id)) return false;

    const legacy = LEGACY_FAMILY_PATTERNS[provider];
    if (legacy && legacy.test(id)) return false;

    if (provider === 'openai') return /^(gpt-[5-9]|o[3-9])/i.test(id);
    if (provider === 'anthropic') return /^claude-(sonnet|opus|haiku|fable)-/i.test(id);
    if (provider === 'gemini') return /^gemini-([3-9]|helium|flash|pro)/i.test(id);
    if (provider === 'groq') return !/(safeguard|playai|orpheus|compound-beta)/i.test(id);
    return true;
}

/**
 * Builds the deduplicated selectable model list for a configured provider:
 *   1. Curated up-to-date catalog models (in priority order)
 *   2. Any additional live models discovered from the provider's `/models` endpoint
 *   3. The key's saved model (if non-empty and not already listed, clearly marked saved)
 */
export function mergeProviderModels(
    provider: AIProvider,
    savedModel?: string | null,
    liveIds: string[] = []
): AIModelOption[] {
    const seen = new Set<string>();
    const out: AIModelOption[] = [];

    const push = (opt: AIModelOption) => {
        const cleanId = String(opt.id || '').replace(/^models\//, '').trim();
        if (!cleanId || seen.has(cleanId)) return;
        seen.add(cleanId);
        out.push({ ...opt, id: cleanId });
    };

    for (const item of AI_MODEL_CATALOG[provider] || []) {
        push({ ...item, source: 'catalog' });
    }

    for (const rawId of liveIds) {
        const cleanId = String(rawId || '').replace(/^models\//, '').trim();
        if (!shouldIncludeLiveModel(provider, cleanId)) continue;
        push({
            id: cleanId,
            label: cleanId,
            source: 'live',
        });
    }

    const saved = String(savedModel || '').trim();
    if (saved && !seen.has(saved)) {
        out.unshift({
            id: saved,
            label: saved,
            source: 'saved',
        });
    }

    return out;
}
