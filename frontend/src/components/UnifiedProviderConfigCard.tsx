"use client";

import React, { useCallback, useEffect, useState } from "react";
import {
    Activity,
    Brain,
    Check,
    Eye,
    EyeOff,
    Globe,
    Loader2,
    Plus,
    RefreshCw,
    RotateCcw,
    Save,
    Shield,
    Sparkles,
    Star,
    Trash2,
    X,
    Zap,
} from "lucide-react";
import UnifiedModelCombobox from "@/components/UnifiedModelCombobox";
import {
    AI_MODEL_CATALOG,
    DEFAULT_PROVIDER_MODELS,
    type AIModelOption,
    type AIProvider,
} from "@/lib/aiModels";
import { apiRequest } from "@/lib/apiClient";
import { cn } from "@/lib/utils";

export type ProviderKeyRecord = {
    keyId: string;
    provider: AIProvider;
    apiKey: string;
    label: string;
    model?: string | null;
    baseUrl?: string | null;
    isActive: boolean;
    isPrimary?: boolean;
    hasKey: boolean;
    createdAt: string;
};

export type ProviderDefaultsMap = Record<AIProvider, { label: string; model: string; baseUrl?: string }>;

const TAB_ORDER: { id: AIProvider; shortLabel: string; icon: React.ReactNode; keyPlaceholder: string }[] = [
    { id: "anthropic", shortLabel: "Claude", icon: <Shield size={14} />, keyPlaceholder: "sk-ant-..." },
    { id: "gemini", shortLabel: "Gemini", icon: <Sparkles size={14} />, keyPlaceholder: "AIzaSy..." },
    { id: "openai", shortLabel: "OpenAI", icon: <Brain size={14} />, keyPlaceholder: "sk-proj-..." },
    { id: "groq", shortLabel: "Groq", icon: <Zap size={14} />, keyPlaceholder: "gsk_..." },
    { id: "custom", shortLabel: "Custom", icon: <Globe size={14} />, keyPlaceholder: "API key..." },
];

const CUSTOM_PRESETS: { label: string; baseUrl: string; sampleModel: string }[] = [
    { label: "OpenRouter", baseUrl: "https://openrouter.ai/api/v1", sampleModel: "openai/gpt-6.2-sol" },
    { label: "DeepSeek", baseUrl: "https://api.deepseek.com/v1", sampleModel: "deepseek-chat" },
    { label: "Mistral", baseUrl: "https://api.mistral.ai/v1", sampleModel: "mistral-large-latest" },
    { label: "Together", baseUrl: "https://api.together.xyz/v1", sampleModel: "" },
    { label: "Ollama", baseUrl: "http://localhost:11434/v1", sampleModel: "" },
];

type Props = {
    keys: ProviderKeyRecord[];
    defaults: ProviderDefaultsMap | null;
    modelCatalog: Record<AIProvider, AIModelOption[]>;
    onChanged: () => Promise<void>;
    onNotify: (kind: "success" | "error", message: string) => void;
};

export default function UnifiedProviderConfigCard({
    keys,
    defaults,
    modelCatalog,
    onChanged,
    onNotify,
}: Props) {
    const getKeyByProvider = useCallback(
        (provider: AIProvider) => keys.find((k) => k.provider === provider),
        [keys]
    );

    const [activeTab, setActiveTab] = useState<AIProvider>(() => {
        const primary = keys.find((k) => k.hasKey && k.isPrimary)?.provider;
        const firstActive = keys.find((k) => k.hasKey && k.isActive)?.provider;
        return primary || firstActive || "anthropic";
    });
    const [selectedKeyId, setSelectedKeyId] = useState<string | null>(null);
    const [creatingNewCustom, setCreatingNewCustom] = useState(false);

    const [formKey, setFormKey] = useState("");
    const [showKeyInput, setShowKeyInput] = useState(false);
    const [showSavedKey, setShowSavedKey] = useState(false);
    const [formModel, setFormModel] = useState("");
    const [formLabel, setFormLabel] = useState("");
    const [formBaseUrl, setFormBaseUrl] = useState("");
    const [liveModelsByProvider, setLiveModelsByProvider] = useState<Record<string, AIModelOption[]>>({});
    const [saving, setSaving] = useState(false);
    const [refreshing, setRefreshing] = useState(false);
    const [testing, setTesting] = useState(false);
    const [settingPrimaryKeyId, setSettingPrimaryKeyId] = useState<string | null>(null);
    const [testStatus, setTestStatus] = useState<{ ok: boolean; message: string } | null>(null);

    const existing =
        activeTab === "custom" && creatingNewCustom
            ? undefined
            : selectedKeyId
              ? keys.find((k) => k.keyId === selectedKeyId && k.provider === activeTab)
              : getKeyByProvider(activeTab);

    // Hydrate fields when switching tab or selected key (preserve testStatus during same-tab refreshes)
    useEffect(() => {
        const def = defaults?.[activeTab];
        setFormKey("");
        setShowKeyInput(false);
        setShowSavedKey(false);
        setFormModel(existing?.model || def?.model || DEFAULT_PROVIDER_MODELS[activeTab] || "");
        setFormLabel(existing?.label || (creatingNewCustom ? "" : def?.label || activeTab));
        setFormBaseUrl(existing?.baseUrl || (creatingNewCustom ? "" : def?.baseUrl || ""));
    }, [activeTab, selectedKeyId, creatingNewCustom, existing?.keyId, existing?.model, existing?.label, existing?.baseUrl, defaults]);

    const selectTab = (provider: AIProvider, keyId?: string | null) => {
        setActiveTab(provider);
        setSelectedKeyId(keyId ?? null);
        setCreatingNewCustom(false);
        setTestStatus(null);
    };

    const startNewCustom = () => {
        setActiveTab("custom");
        setSelectedKeyId(null);
        setCreatingNewCustom(true);
        setFormKey("");
        setFormModel("");
        setFormLabel("");
        setFormBaseUrl("");
        setTestStatus(null);
    };

    const currentTabMeta = TAB_ORDER.find((t) => t.id === activeTab)!;
    const modelCacheKey = existing?.keyId || activeTab;
    const modelOptions: AIModelOption[] =
        liveModelsByProvider[modelCacheKey] ??
        modelCatalog[activeTab] ??
        AI_MODEL_CATALOG[activeTab] ??
        [];

    const configuredKeys = keys.filter((k) => k.hasKey);
    const primaryKeyId =
        configuredKeys.find((k) => k.isPrimary)?.keyId ||
        configuredKeys.find((k) => k.isActive)?.keyId ||
        null;

    const handleRefreshModels = async () => {
        setRefreshing(true);
        setTestStatus(null);
        try {
            const res = await apiRequest("/docs/settings/api-keys/models", {
                method: "POST",
                body: JSON.stringify({
                    provider: activeTab,
                    keyId: existing?.keyId,
                    apiKey: formKey || undefined,
                    baseUrl: formBaseUrl || undefined,
                    refresh: true,
                }),
            });
            const data = res?.data;
            if (Array.isArray(data?.models)) {
                setLiveModelsByProvider((prev) => ({ ...prev, [modelCacheKey]: data.models }));
            }
            if (data?.usedLive) {
                setTestStatus({ ok: true, message: `${data.liveCount} live models (${data.latencyMs}ms)` });
            } else {
                setTestStatus({ ok: false, message: data?.error || data?.message || "Showing built-in list" });
            }
        } catch (e: any) {
            setTestStatus({ ok: false, message: e?.message || "Failed to refresh models" });
        } finally {
            setRefreshing(false);
        }
    };

    const handleTestKey = async () => {
        setTesting(true);
        setTestStatus(null);
        try {
            const res = await apiRequest("/docs/settings/api-keys/test", {
                method: "POST",
                body: JSON.stringify({
                    provider: activeTab,
                    keyId: existing?.keyId,
                    apiKey: formKey || undefined,
                    baseUrl: formBaseUrl || undefined,
                }),
            });
            const data = res?.data;
            if (Array.isArray(data?.models)) {
                setLiveModelsByProvider((prev) => ({ ...prev, [modelCacheKey]: data.models }));
            }
            setTestStatus({
                ok: Boolean(data?.ok),
                message: String(data?.message || (data?.ok ? "Connected" : "Failed")),
            });
        } catch (e: any) {
            setTestStatus({ ok: false, message: e?.message || "Connection test failed" });
        } finally {
            setTesting(false);
        }
    };

    const handleSave = async (e?: React.FormEvent) => {
        e?.preventDefault();
        if (!formKey.trim() && !existing) {
            onNotify("error", "API key is required");
            return;
        }
        if (activeTab === "custom" && !formBaseUrl.trim()) {
            onNotify("error", "Base URL is required for custom provider");
            return;
        }
        setSaving(true);
        try {
            const payload: Record<string, unknown> = {
                provider: activeTab,
                apiKey: formKey.trim() || existing!.apiKey,
                label: formLabel.trim() || defaults?.[activeTab]?.label || activeTab,
                model: formModel.trim() || defaults?.[activeTab]?.model || DEFAULT_PROVIDER_MODELS[activeTab] || "",
                baseUrl: formBaseUrl.trim() || defaults?.[activeTab]?.baseUrl || "",
            };
            if (existing?.keyId) {
                payload.keyId = existing.keyId;
            } else if (activeTab === "custom" && creatingNewCustom) {
                payload.createNew = true;
            }

            const res = await apiRequest("/docs/settings/api-keys", {
                method: "POST",
                body: JSON.stringify(payload),
            });
            const savedKeyId = res?.data?.key?.keyId as string | undefined;
            if (savedKeyId) setSelectedKeyId(savedKeyId);
            setCreatingNewCustom(false);
            onNotify("success", `${payload.label} saved (${payload.model || "default"})`);
            setFormKey("");
            await onChanged();
        } catch (err: any) {
            onNotify("error", err?.message || "Failed to save API key");
        } finally {
            setSaving(false);
        }
    };

    const handleToggle = async (keyId: string) => {
        try {
            await apiRequest(`/docs/settings/api-keys/${keyId}/toggle`, { method: "PATCH" });
            await onChanged();
        } catch (err: any) {
            onNotify("error", err?.message || "Failed to toggle key");
        }
    };

    const handleDelete = async (keyId: string, label: string) => {
        if (!confirm(`Delete ${label} API key? This cannot be undone.`)) return;
        try {
            await apiRequest(`/docs/settings/api-keys/${keyId}`, { method: "DELETE" });
            if (selectedKeyId === keyId) setSelectedKeyId(null);
            onNotify("success", `${label} API key deleted`);
            await onChanged();
        } catch (err: any) {
            onNotify("error", err?.message || "Failed to delete key");
        }
    };

    const handleSetPrimary = async (k: ProviderKeyRecord) => {
        setSettingPrimaryKeyId(k.keyId);
        try {
            await apiRequest("/docs/settings/api-keys/primary", {
                method: "POST",
                body: JSON.stringify({ provider: k.provider, keyId: k.keyId }),
            });
            onNotify("success", `Primary provider set to ${k.label || k.provider}`);
            await onChanged();
        } catch (err: any) {
            onNotify("error", err?.message || "Failed to set primary provider");
        } finally {
            setSettingPrimaryKeyId(null);
        }
    };

    return (
        // NOTE: Intentionally NO overflow-hidden here so UnifiedModelCombobox dropdown never clips!
        <div className="surface-card border border-border rounded-2xl">
            {/* Row 1: Segmented provider tabs */}
            <div className="px-4 py-3 border-b border-border bg-surface-2/40 rounded-t-2xl flex flex-wrap items-center justify-between gap-3">
                <div className="inline-flex flex-wrap items-center gap-1 rounded-xl border border-border bg-background p-1">
                    {TAB_ORDER.map((tab) => {
                        const savedCount = keys.filter((k) => k.provider === tab.id && k.hasKey).length;
                        const anyActive = keys.some((k) => k.provider === tab.id && k.hasKey && k.isActive);
                        const isActive = activeTab === tab.id;
                        return (
                            <button
                                key={tab.id}
                                type="button"
                                onClick={() => selectTab(tab.id)}
                                className={cn(
                                    "inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition-all",
                                    isActive
                                        ? "bg-surface text-foreground shadow-sm border border-border"
                                        : "text-foreground-muted hover:text-foreground border border-transparent"
                                )}
                            >
                                {tab.icon}
                                <span>{tab.shortLabel}</span>
                                {savedCount > 0 && (
                                    <span
                                        className={cn(
                                            "h-1.5 w-1.5 rounded-full",
                                            anyActive ? "bg-emerald-500" : "bg-amber-500"
                                        )}
                                        title={anyActive ? "Active" : "Disabled"}
                                    />
                                )}
                            </button>
                        );
                    })}
                </div>

                {/* Status & quick actions for selected provider */}
                <div className="flex items-center gap-2">
                    {existing?.hasKey ? (
                        <>
                            <span
                                className={cn(
                                    "inline-flex items-center rounded-full px-2.5 py-0.5 text-[10px] font-semibold border",
                                    existing.isActive
                                        ? "bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border-emerald-500/25"
                                        : "bg-amber-500/10 text-amber-700 dark:text-amber-300 border-amber-500/25"
                                )}
                            >
                                {existing.isActive ? "Active" : "Disabled"}
                            </span>
                            <button
                                type="button"
                                onClick={() => void handleToggle(existing.keyId)}
                                className="p-1.5 rounded-lg border border-border text-foreground-muted hover:text-foreground hover:bg-surface-2 transition-colors"
                                title={existing.isActive ? "Disable provider" : "Enable provider"}
                            >
                                {existing.isActive ? (
                                    <Check size={13} className="text-emerald-600 dark:text-emerald-400" />
                                ) : (
                                    <RotateCcw size={13} />
                                )}
                            </button>
                            <button
                                type="button"
                                onClick={() => void handleDelete(existing.keyId, existing.label)}
                                className="p-1.5 rounded-lg border border-border text-foreground-muted hover:text-red-600 hover:border-red-500/30 hover:bg-red-500/10 transition-colors"
                                title="Delete API key"
                            >
                                <Trash2 size={13} />
                            </button>
                        </>
                    ) : (
                        <span className="inline-flex items-center rounded-full px-2.5 py-0.5 text-[10px] font-medium bg-surface-2 text-foreground-muted border border-border">
                            {creatingNewCustom ? "New custom" : "Not configured"}
                        </span>
                    )}
                </div>
            </div>

            {/* Row 2: Unified single-box form */}
            <form onSubmit={(e) => void handleSave(e)} className="p-5 space-y-4">
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                    {/* API Key */}
                    <div className="space-y-1.5">
                        <div className="flex items-center justify-between gap-2">
                            <label
                                htmlFor="unified-api-key"
                                className="text-[10px] uppercase tracking-wider font-semibold text-foreground-muted"
                            >
                                API Key {existing?.hasKey ? "(leave blank to keep)" : "*"}
                            </label>
                            {existing?.hasKey && !formKey && (
                                <button
                                    type="button"
                                    onClick={() => setShowSavedKey((v) => !v)}
                                    className="text-[10px] font-mono text-foreground-muted hover:text-foreground inline-flex items-center gap-1"
                                >
                                    {showSavedKey ? existing.apiKey : `••••${existing.apiKey.slice(-4)}`}
                                    {showSavedKey ? <EyeOff size={11} /> : <Eye size={11} />}
                                </button>
                            )}
                        </div>
                        <div className="relative">
                            <input
                                id="unified-api-key"
                                type={showKeyInput ? "text" : "password"}
                                value={formKey}
                                onChange={(e) => setFormKey(e.target.value)}
                                placeholder={
                                    existing?.hasKey ? "Enter new key to replace…" : currentTabMeta.keyPlaceholder
                                }
                                autoComplete="off"
                                className="w-full premium-input rounded-xl pl-3.5 pr-10 py-2.5 text-sm font-mono"
                            />
                            <button
                                type="button"
                                onClick={() => setShowKeyInput((v) => !v)}
                                aria-label={showKeyInput ? "Hide key" : "Show key"}
                                className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 rounded-md text-foreground-muted hover:text-foreground"
                            >
                                {showKeyInput ? <EyeOff size={14} /> : <Eye size={14} />}
                            </button>
                        </div>
                    </div>

                    {/* Searchable Model ID Combobox */}
                    <div className="space-y-1.5">
                        <div className="flex items-center justify-between gap-2">
                            <label
                                htmlFor="unified-model-id"
                                className="text-[10px] uppercase tracking-wider font-semibold text-foreground-muted"
                            >
                                Model ID (search or type custom)
                            </label>
                            <div className="flex items-center gap-2">
                                <button
                                    type="button"
                                    onClick={() => void handleRefreshModels()}
                                    disabled={refreshing || (!formKey.trim() && !existing?.hasKey)}
                                    className="inline-flex items-center gap-1 text-[10px] font-medium text-accent hover:underline disabled:opacity-40"
                                    title="Fetch live models from provider"
                                >
                                    <RefreshCw size={10} className={cn(refreshing && "animate-spin")} />
                                    Live
                                </button>
                                <button
                                    type="button"
                                    onClick={() => void handleTestKey()}
                                    disabled={testing || (!formKey.trim() && !existing?.hasKey)}
                                    className="inline-flex items-center gap-1 text-[10px] font-medium text-foreground-muted hover:text-foreground disabled:opacity-40"
                                    title="Test API key connectivity"
                                >
                                    {testing ? <Loader2 size={10} className="animate-spin" /> : <Activity size={10} />}
                                    Test
                                </button>
                            </div>
                        </div>
                        <UnifiedModelCombobox
                            id="unified-model-id"
                            mode="single"
                            value={formModel}
                            onChange={setFormModel}
                            options={modelOptions}
                            placeholder={defaults?.[activeTab]?.model || "model-id"}
                        />
                    </div>
                </div>

                {/* Custom endpoint presets & base URL */}
                {activeTab === "custom" && (
                    <div className="space-y-3 rounded-xl border border-border bg-surface-2/30 p-3.5">
                        <div className="flex flex-wrap items-center gap-1.5">
                            <span className="text-[10px] uppercase tracking-wider font-semibold text-foreground-muted mr-1">
                                Presets:
                            </span>
                            {CUSTOM_PRESETS.map((preset) => (
                                <button
                                    key={preset.label}
                                    type="button"
                                    onClick={() => {
                                        setFormLabel(preset.label);
                                        setFormBaseUrl(preset.baseUrl);
                                        if (preset.sampleModel && !formModel) setFormModel(preset.sampleModel);
                                    }}
                                    className="rounded-full border border-border bg-background px-2.5 py-1 text-[10px] font-medium text-foreground hover:border-accent/50 transition-colors"
                                >
                                    {preset.label}
                                </button>
                            ))}
                        </div>
                        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                            <div>
                                <label
                                    htmlFor="unified-base-url"
                                    className="text-[10px] uppercase tracking-wider font-semibold text-foreground-muted block mb-1"
                                >
                                    Base URL *
                                </label>
                                <input
                                    id="unified-base-url"
                                    type="text"
                                    value={formBaseUrl}
                                    onChange={(e) => setFormBaseUrl(e.target.value)}
                                    placeholder="https://openrouter.ai/api/v1"
                                    className="w-full premium-input rounded-xl px-3.5 py-2 text-sm font-mono"
                                />
                            </div>
                            <div>
                                <label
                                    htmlFor="unified-label"
                                    className="text-[10px] uppercase tracking-wider font-semibold text-foreground-muted block mb-1"
                                >
                                    Label
                                </label>
                                <input
                                    id="unified-label"
                                    type="text"
                                    value={formLabel}
                                    onChange={(e) => setFormLabel(e.target.value)}
                                    placeholder="OpenRouter / DeepSeek / Ollama"
                                    className="w-full premium-input rounded-xl px-3.5 py-2 text-sm"
                                />
                            </div>
                        </div>
                    </div>
                )}

                {/* Action row */}
                <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                    <div className="flex flex-wrap items-center gap-2.5">
                        <button
                            type="submit"
                            disabled={saving || (!formKey.trim() && !existing?.hasKey)}
                            className="btn-gradient rounded-xl px-5 py-2 text-sm font-semibold inline-flex items-center gap-2 disabled:opacity-50"
                        >
                            {saving ? <Loader2 size={14} className="animate-spin" /> : <Save size={14} />}
                            Save {activeTab === "custom" && formLabel.trim() ? formLabel.trim() : currentTabMeta.shortLabel}
                        </button>
                        {testStatus && (
                            <span
                                className={cn(
                                    "inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[11px] font-medium border",
                                    testStatus.ok
                                        ? "bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border-emerald-500/25"
                                        : "bg-red-500/10 text-red-700 dark:text-red-300 border-red-500/25"
                                )}
                            >
                                {testStatus.ok ? <Check size={12} /> : <X size={12} />}
                                {testStatus.message}
                            </span>
                        )}
                    </div>
                    <p className="text-[11px] text-foreground-muted">
                        Multi-provider failover — no single vendor is hardcoded as default.
                    </p>
                </div>
            </form>

            {/* Row 3: Compact Failover Order / Configured Strip */}
            <div className="px-5 py-3 border-t border-border bg-surface-2/30 rounded-b-2xl flex flex-wrap items-center gap-2">
                <span className="text-[10px] uppercase tracking-wider font-semibold text-foreground-muted mr-1">
                    Failover order:
                </span>
                {configuredKeys.length === 0 ? (
                    <span className="text-xs text-foreground-muted">No API keys saved yet.</span>
                ) : (
                    configuredKeys.map((k, idx) => {
                        const isSelected = !creatingNewCustom && existing?.keyId === k.keyId;
                        const isPrimary = primaryKeyId === k.keyId;
                        const chipName = k.provider === "custom" ? k.label || "custom" : k.provider;
                        return (
                            <div
                                key={k.keyId}
                                className={cn(
                                    "inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-mono transition-colors",
                                    isSelected
                                        ? "border-accent/60 bg-accent/10 text-foreground"
                                        : "border-border bg-background text-foreground-muted hover:text-foreground"
                                )}
                            >
                                <span className="text-[9px] font-sans text-foreground-muted">{idx + 1}.</span>
                                <span
                                    className={cn(
                                        "h-1.5 w-1.5 rounded-full shrink-0",
                                        k.isActive ? "bg-emerald-500" : "bg-amber-500"
                                    )}
                                />
                                <button
                                    type="button"
                                    onClick={() => selectTab(k.provider, k.keyId)}
                                    className="inline-flex items-center gap-1"
                                >
                                    <span className="font-semibold">{chipName}</span>
                                    {k.model && <span className="opacity-75">/ {k.model}</span>}
                                </button>
                                {isPrimary ? (
                                    <span
                                        className="ml-1 inline-flex items-center gap-0.5 text-[9px] font-sans font-semibold text-amber-700 dark:text-amber-300"
                                        title="Primary provider"
                                    >
                                        <Star size={9} className="fill-current" />
                                        primary
                                    </span>
                                ) : (
                                    k.isActive && (
                                        <button
                                            type="button"
                                            onClick={() => void handleSetPrimary(k)}
                                            disabled={settingPrimaryKeyId === k.keyId}
                                            className="ml-1 text-[9px] font-sans font-medium text-accent hover:underline"
                                            title="Make this provider #1 in failover order"
                                        >
                                            {settingPrimaryKeyId === k.keyId ? "…" : "set #1"}
                                        </button>
                                    )
                                )}
                            </div>
                        );
                    })
                )}
                <button
                    type="button"
                    onClick={startNewCustom}
                    className="ml-auto inline-flex items-center gap-1 rounded-full border border-dashed border-border px-2.5 py-1 text-[10px] font-medium text-foreground-muted hover:text-foreground hover:border-accent/50 transition-colors"
                >
                    <Plus size={11} />
                    Add custom
                </button>
            </div>
        </div>
    );
}
