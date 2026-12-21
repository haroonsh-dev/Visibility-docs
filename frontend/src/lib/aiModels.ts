export type AIProvider = "groq" | "openai" | "gemini" | "anthropic" | "custom";

export type AIModelOption = {
    id: string;
    label: string;
    source?: "catalog" | "saved" | "live";
};

/**
 * Up-to-date model catalog mirror (December 2026).
 * Backend `/docs/agent-runs/providers` and `/docs/settings/api-keys` remain authoritative
 * and can append newly released live models discovered from provider APIs.
 */
export const AI_MODEL_CATALOG: Record<AIProvider, AIModelOption[]> = {
    anthropic: [
        { id: "claude-sonnet-5-5", label: "claude-sonnet-5-5" },
        { id: "claude-opus-5-5", label: "claude-opus-5-5" },
        { id: "claude-fable-5-2", label: "claude-fable-5-2" },
        { id: "claude-haiku-5-5", label: "claude-haiku-5-5" },
    ],
    gemini: [
        { id: "gemini-3.8-flash", label: "gemini-3.8-flash" },
        { id: "gemini-helium", label: "gemini-helium" },
        { id: "gemini-4-neon", label: "gemini-4-neon" },
        { id: "gemini-4-carbon", label: "gemini-4-carbon" },
        { id: "gemini-4-hydrogen", label: "gemini-4-hydrogen" },
        { id: "gemini-3.1-pro-preview", label: "gemini-3.1-pro-preview" },
        { id: "gemini-3.1-flash-lite", label: "gemini-3.1-flash-lite" },
    ],
    openai: [
        { id: "gpt-6.2-sol", label: "gpt-6.2-sol" },
        { id: "gpt-6.3-astra", label: "gpt-6.3-astra" },
        { id: "gpt-6.2-astra", label: "gpt-6.2-astra" },
        { id: "gpt-6.1-terra", label: "gpt-6.1-terra" },
        { id: "gpt-6-luna", label: "gpt-6-luna" },
    ],
    groq: [
        { id: "openai/gpt-oss-120b", label: "openai/gpt-oss-120b" },
        { id: "llama-3.3-70b-versatile", label: "llama-3.3-70b-versatile" },
        { id: "openai/gpt-oss-20b", label: "openai/gpt-oss-20b" },
        { id: "llama-3.1-8b-instant", label: "llama-3.1-8b-instant" },
    ],
    custom: [],
};

export const DEFAULT_PROVIDER_MODELS: Record<AIProvider, string> = {
    openai: "gpt-6.2-sol",
    anthropic: "claude-sonnet-5-5",
    gemini: "gemini-3.8-flash",
    groq: "llama-3.3-70b-versatile",
    custom: "",
};

export const PROVIDER_GROUP_LABELS: Record<AIProvider, string> = {
    anthropic: "Claude (Anthropic)",
    gemini: "Gemini (Google)",
    openai: "OpenAI (GPT)",
    groq: "Groq",
    custom: "Custom",
};
