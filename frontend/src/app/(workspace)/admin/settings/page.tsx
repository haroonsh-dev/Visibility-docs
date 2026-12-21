"use client";

import React, { useCallback, useEffect, useState } from "react";
import {
    Check, AlertTriangle, RotateCcw, Coins, Copy, Plug, Loader2, Save,
} from "lucide-react";
import { PageHeader } from "@/components/ui";
import UnifiedProviderConfigCard, {
    type ProviderDefaultsMap,
    type ProviderKeyRecord,
} from "@/components/UnifiedProviderConfigCard";
import { AI_MODEL_CATALOG, type AIModelOption, type AIProvider } from "@/lib/aiModels";
import { useTheme } from "@/context/ColorContext";
import { apiRequest } from "@/lib/apiClient";

type Provider = AIProvider;
type ApiKeyRecord = ProviderKeyRecord;
type ProviderDefaults = ProviderDefaultsMap;

type SettingsCache = {
    keys: ApiKeyRecord[];
    defaults: ProviderDefaults | null;
    modelCatalog: Record<Provider, AIModelOption[]>;
    at: number;
};

let settingsCache: SettingsCache | null = null;
const SETTINGS_CACHE_MS = 60_000;

function vendorAliasesToText(aliases?: Record<string, string> | null): string {
    if (!aliases) return "";
    return Object.entries(aliases)
        .map(([k, v]) => `${k}=${v}`)
        .join("\n");
}

function parseVendorAliasesText(text: string): Record<string, string> {
    const out: Record<string, string> = {};
    for (const line of text.split("\n")) {
        const t = line.trim();
        if (!t || t.startsWith("#")) continue;
        const eq = t.indexOf("=");
        if (eq < 1) continue;
        const key = t.slice(0, eq).trim().toLowerCase();
        const val = t.slice(eq + 1).trim();
        if (key && val) out[key] = val;
    }
    return out;
}

function fxRatesToText(rates?: Record<string, number> | null): string {
    if (!rates) return "";
    return Object.entries(rates)
        .map(([k, v]) => `${k}=${v}`)
        .join("\n");
}

function parseFxRatesText(text: string): Record<string, number> {
    const out: Record<string, number> = {};
    for (const line of text.split("\n")) {
        const t = line.trim();
        if (!t || t.startsWith("#")) continue;
        const eq = t.indexOf("=");
        if (eq < 1) continue;
        const key = t.slice(0, eq).trim().toUpperCase().slice(0, 3);
        const val = Number(t.slice(eq + 1).trim());
        if (key && Number.isFinite(val) && val > 0) out[key] = val;
    }
    return out;
}

function SettingsContent() {
    const { theme } = useTheme();
    const colors = theme.colors;

    const [keys, setKeys] = useState<ApiKeyRecord[]>(() => settingsCache?.keys || []);
    const [defaults, setDefaults] = useState<ProviderDefaults | null>(() => settingsCache?.defaults || null);
    const [modelCatalog, setModelCatalog] = useState<Record<Provider, AIModelOption[]>>(
        () => settingsCache?.modelCatalog || AI_MODEL_CATALOG
    );
    const [loading, setLoading] = useState(() => !settingsCache);
    const [error, setError] = useState<string | null>(null);
    const [saveSuccess, setSaveSuccess] = useState<string | null>(null);

    const [financeBaseCurrency, setFinanceBaseCurrency] = useState("");
    const [financeAliasesText, setFinanceAliasesText] = useState("");
    const [financeClientAliasesText, setFinanceClientAliasesText] = useState("");
    const [financeFxText, setFinanceFxText] = useState("");
    const [financeFyStartMonth, setFinanceFyStartMonth] = useState("");
    const [financeLoading, setFinanceLoading] = useState(true);
    const [financeSaving, setFinanceSaving] = useState(false);
    const [financeSaveSuccess, setFinanceSaveSuccess] = useState<string | null>(null);

    type AgentApiStatus = {
        hasToken: boolean;
        tokenMasked: string | null;
        label: string | null;
        isActive: boolean;
        lastUsedAt: string | null;
        allowedAgents: { id: string; label: string }[];
        askUrlTemplate: string;
        exampleAskUrl: string;
    };
    const [agentApi, setAgentApi] = useState<AgentApiStatus | null>(null);
    const [agentApiFreshToken, setAgentApiFreshToken] = useState<string | null>(null);
    const [agentApiCurl, setAgentApiCurl] = useState<string | null>(null);
    const [agentApiLoading, setAgentApiLoading] = useState(true);
    const [agentApiBusy, setAgentApiBusy] = useState(false);

    const loadKeys = useCallback(async (opts?: { silent?: boolean }) => {
        const useSilent = opts?.silent || Boolean(settingsCache && Date.now() - settingsCache.at < SETTINGS_CACHE_MS);
        if (!useSilent) setLoading(true);
        setError(null);
        try {
            const res = await apiRequest("/docs/settings/api-keys");
            const nextKeys = res?.data?.keys || [];
            const nextDefaults = res?.data?.providerDefaults || null;
            const nextCatalog = (res?.data?.modelCatalog as Record<Provider, AIModelOption[]>) || AI_MODEL_CATALOG;
            setKeys(nextKeys);
            setDefaults(nextDefaults);
            setModelCatalog(nextCatalog);
            settingsCache = { keys: nextKeys, defaults: nextDefaults, modelCatalog: nextCatalog, at: Date.now() };
        } catch (e: any) {
            setError(e.message || "Failed to load API keys");
        } finally {
            setLoading(false);
        }
    }, []);

    useEffect(() => {
        const fresh = settingsCache && Date.now() - settingsCache.at < SETTINGS_CACHE_MS;
        void loadKeys({ silent: Boolean(fresh || settingsCache) });
    }, [loadKeys]);

    type FinanceSettingsShape = {
        baseCurrency?: string;
        vendorAliases?: Record<string, string>;
        clientAliases?: Record<string, string>;
        fxRates?: Record<string, number>;
        fyStartMonth?: number;
    };

    const applyFinanceSettings = (fs?: FinanceSettingsShape) => {
        setFinanceBaseCurrency(fs?.baseCurrency || "");
        setFinanceAliasesText(vendorAliasesToText(fs?.vendorAliases));
        setFinanceClientAliasesText(vendorAliasesToText(fs?.clientAliases));
        setFinanceFxText(fxRatesToText(fs?.fxRates));
        setFinanceFyStartMonth(fs?.fyStartMonth ? String(fs.fyStartMonth) : "");
    };

    const loadFinanceSettings = useCallback(async () => {
        setFinanceLoading(true);
        try {
            const res = await apiRequest("/docs/settings/finance");
            applyFinanceSettings(res?.data?.financeSettings as FinanceSettingsShape | undefined);
        } catch (e: any) {
            setError(e.message || "Failed to load finance settings");
        } finally {
            setFinanceLoading(false);
        }
    }, []);

    useEffect(() => {
        void loadFinanceSettings();
    }, [loadFinanceSettings]);

    const loadAgentApi = useCallback(async () => {
        setAgentApiLoading(true);
        try {
            const res = await apiRequest("/docs/agent-api/token");
            setAgentApi((res?.data as AgentApiStatus) || null);
        } catch {
            setAgentApi(null);
        } finally {
            setAgentApiLoading(false);
        }
    }, []);

    useEffect(() => {
        void loadAgentApi();
    }, [loadAgentApi]);

    const rotateAgentApi = async () => {
        if (
            agentApi?.hasToken &&
            !confirm("Rotate Agent API token? Existing integrations using the old key will stop working.")
        ) {
            return;
        }
        setAgentApiBusy(true);
        setError(null);
        setSaveSuccess(null);
        try {
            const res = await apiRequest("/docs/agent-api/token/rotate", {
                method: "POST",
                body: JSON.stringify({ label: "Agent API" }),
            });
            setAgentApiFreshToken(res?.data?.token || null);
            setAgentApiCurl(res?.data?.curlExample || null);
            setSaveSuccess(res?.message || "Agent API token ready — copy it now");
            await loadAgentApi();
        } catch (e: any) {
            setError(e.message || "Failed to create Agent API token");
        } finally {
            setAgentApiBusy(false);
        }
    };

    const revokeAgentApi = async () => {
        if (!confirm("Revoke Agent API token? External apps will lose access immediately.")) return;
        setAgentApiBusy(true);
        setError(null);
        try {
            await apiRequest("/docs/agent-api/token", { method: "DELETE" });
            setAgentApiFreshToken(null);
            setAgentApiCurl(null);
            setSaveSuccess("Agent API token revoked");
            await loadAgentApi();
        } catch (e: any) {
            setError(e.message || "Failed to revoke token");
        } finally {
            setAgentApiBusy(false);
        }
    };

    const copyText = async (text: string) => {
        try {
            await navigator.clipboard.writeText(text);
            setSaveSuccess("Copied to clipboard");
        } catch {
            setError("Could not copy");
        }
    };

    const saveFinanceSettings = async () => {
        setFinanceSaving(true);
        setFinanceSaveSuccess(null);
        setError(null);
        try {
            const fy = Number(financeFyStartMonth);
            const res = await apiRequest("/docs/settings/finance", {
                method: "PATCH",
                body: JSON.stringify({
                    baseCurrency: financeBaseCurrency.trim() || "",
                    vendorAliases: parseVendorAliasesText(financeAliasesText),
                    clientAliases: parseVendorAliasesText(financeClientAliasesText),
                    fxRates: parseFxRatesText(financeFxText),
                    fyStartMonth: Number.isFinite(fy) && fy >= 1 && fy <= 12 ? fy : null,
                }),
            });
            applyFinanceSettings(res?.data?.financeSettings as FinanceSettingsShape | undefined);
            setFinanceSaveSuccess("Finance analytics settings saved.");
        } catch (e: any) {
            setError(e.message || "Failed to save finance settings");
        } finally {
            setFinanceSaving(false);
        }
    };

    const handleNotify = useCallback((kind: "success" | "error", message: string) => {
        if (kind === "success") {
            setError(null);
            setSaveSuccess(message);
        } else {
            setSaveSuccess(null);
            setError(message);
        }
    }, []);

    if (loading && keys.length === 0 && !defaults) {
        return (
            <div className="p-4 sm:p-6 lg:p-8 max-w-5xl mx-auto space-y-6">
                <PageHeader
                    title="AI Provider Settings"
                    subtitle="Manage API keys for AI providers. Keys are used for document processing, vision models, chat, and search."
                />
                <div className="flex justify-center py-16">
                    <Loader2 className="h-8 w-8 animate-spin" style={{ color: colors.primary }} />
                </div>
            </div>
        );
    }

    return (
        <div className="p-4 sm:p-6 lg:p-8 max-w-5xl mx-auto space-y-6">
            <PageHeader
                title="AI Provider Settings"
                subtitle="Manage API keys for AI providers. Keys are used for document processing, vision models, chat, and search."
            />
            {loading && (
                <div className="flex items-center gap-2 text-sm text-foreground-muted">
                    <Loader2 className="h-4 w-4 animate-spin" style={{ color: colors.primary }} />
                    Refreshing…
                </div>
            )}
            {error && (
                <div className="rounded-xl border border-red-500/30 bg-red-500/10 text-red-300 px-4 py-3 text-sm flex items-center gap-2">
                    <AlertTriangle size={16} />
                    {error}
                </div>
            )}
            {saveSuccess && (
                <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 text-emerald-800 dark:text-emerald-300 px-4 py-3 text-sm flex items-center gap-2">
                    <Check size={16} />
                    {saveSuccess}
                </div>
            )}

            {/* Unified All-in-One Provider & Model Setup (first on page) */}
            <UnifiedProviderConfigCard
                keys={keys}
                defaults={defaults}
                modelCatalog={modelCatalog}
                onChanged={() => loadKeys({ silent: true })}
                onNotify={handleNotify}
            />

            {/* Agent API — external apps */}
            <div className="rounded-2xl border border-border bg-white p-5 space-y-4">
                <div className="flex flex-wrap items-start justify-between gap-3">
                    <div>
                        <div className="flex items-center gap-2">
                            <Plug size={18} className="text-(--vb-blue-dark)" />
                            <h3 className="text-sm font-bold text-foreground">Agent API (for customer apps)</h3>
                        </div>
                        <p className="text-xs text-foreground-muted mt-1 leading-relaxed max-w-2xl">
                            Give partners a token + endpoint so their own application can call your agents
                            (Compliance, HR, Finance, …) without opening Visibility UI.
                        </p>
                    </div>
                    <div className="flex flex-wrap gap-2">
                        <button
                            type="button"
                            onClick={() => void rotateAgentApi()}
                            disabled={agentApiBusy}
                            className="btn-secondary rounded-xl px-3 py-2 text-xs inline-flex items-center gap-1.5 disabled:opacity-50"
                        >
                            {agentApiBusy ? <Loader2 size={12} className="animate-spin" /> : <RotateCcw size={12} />}
                            {agentApi?.hasToken ? "Rotate token" : "Create token"}
                        </button>
                        {agentApi?.hasToken && agentApi.isActive && (
                            <button
                                type="button"
                                onClick={() => void revokeAgentApi()}
                                disabled={agentApiBusy}
                                className="rounded-xl px-3 py-2 text-xs border border-rose-300 text-rose-800 hover:bg-rose-50 disabled:opacity-50"
                            >
                                Revoke
                            </button>
                        )}
                    </div>
                </div>

                {agentApiLoading ? (
                    <p className="text-xs text-foreground-muted inline-flex items-center gap-1.5">
                        <Loader2 size={12} className="animate-spin" /> Loading…
                    </p>
                ) : (
                    <div className="space-y-3">
                        <div className="space-y-1">
                            <p className="text-[11px] text-foreground-muted">Ask URL (all agents on your plan)</p>
                            <div className="flex gap-2 items-start">
                                <code className="flex-1 text-xs font-mono break-all rounded-lg border border-border bg-white px-2.5 py-2">
                                    {agentApi?.askUrlTemplate || "—"}
                                </code>
                                {agentApi?.askUrlTemplate && (
                                    <button
                                        type="button"
                                        className="btn-secondary shrink-0 rounded-lg px-3 py-2 text-xs inline-flex items-center gap-1"
                                        onClick={() => void copyText(agentApi.askUrlTemplate)}
                                    >
                                        <Copy size={12} /> Copy
                                    </button>
                                )}
                            </div>
                        </div>
                        <div className="space-y-1">
                            <p className="text-[11px] text-foreground-muted">API token</p>
                            <div className="flex gap-2 items-start">
                                <textarea
                                    readOnly
                                    rows={2}
                                    value={agentApiFreshToken || agentApi?.tokenMasked || "No token yet — click Create token"}
                                    className="flex-1 text-xs font-mono rounded-lg border border-border bg-white px-2.5 py-2 text-foreground resize-y min-h-11 select-all"
                                    onFocus={(e) => e.currentTarget.select()}
                                />
                                {agentApiFreshToken && (
                                    <button
                                        type="button"
                                        className="btn-secondary shrink-0 rounded-lg px-3 py-2 text-xs inline-flex items-center gap-1"
                                        onClick={() => void copyText(agentApiFreshToken)}
                                    >
                                        <Copy size={12} /> Copy
                                    </button>
                                )}
                            </div>
                            {agentApiFreshToken && (
                                <p className="text-[11px] text-amber-700">
                                    Copy the full token now — it won’t be shown again after you leave this page.
                                </p>
                            )}
                        </div>
                        {agentApi?.allowedAgents && agentApi.allowedAgents.length > 0 && (
                            <p className="text-[11px] text-foreground-muted">
                                Entitled agents:{" "}
                                <strong className="text-foreground">
                                    {agentApi.allowedAgents.map((a) => a.label).join(", ")}
                                </strong>
                            </p>
                        )}
                        {agentApiCurl && (
                            <div className="space-y-1">
                                <p className="text-[11px] text-foreground-muted">Example cURL</p>
                                <pre className="text-[10px] rounded-lg border border-border bg-white px-2.5 py-2 overflow-x-auto text-foreground-muted whitespace-pre-wrap">
                                    {agentApiCurl}
                                </pre>
                                <button
                                    type="button"
                                    className="text-[11px] text-accent hover:underline inline-flex items-center gap-1"
                                    onClick={() => void copyText(agentApiCurl)}
                                >
                                    <Copy size={11} /> Copy cURL
                                </button>
                            </div>
                        )}
                    </div>
                )}
            </div>

            <div className="rounded-xl border border-border bg-surface-2/40 overflow-hidden">
                <div className="px-5 py-4 border-b border-border flex items-center gap-3">
                    <div className="p-2 rounded-lg bg-emerald-500/15 text-emerald-300">
                        <Coins size={18} />
                    </div>
                    <div>
                        <h2 className="text-sm font-semibold text-foreground">Finance analytics</h2>
                        <p className="text-xs text-foreground-muted">
                            Vendor name aliases merge OCR typos in charts; base currency labels KPI totals when set.
                        </p>
                    </div>
                </div>
                <div className="px-5 py-5 space-y-4">
                    {financeLoading ? (
                        <div className="flex items-center gap-2 text-sm text-foreground-muted">
                            <Loader2 size={14} className="animate-spin" />
                            Loading finance settings…
                        </div>
                    ) : (
                        <>
                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                                <div>
                                    <label className="text-[10px] uppercase tracking-wider font-semibold text-foreground-muted block mb-1.5">
                                        Base currency (ISO 4217)
                                    </label>
                                    <input
                                        type="text"
                                        value={financeBaseCurrency}
                                        onChange={(e) => setFinanceBaseCurrency(e.target.value.toUpperCase().slice(0, 3))}
                                        placeholder="PKR"
                                        className="w-full premium-input rounded-xl px-4 py-2.5 text-sm font-mono uppercase"
                                    />
                                </div>
                                <div>
                                    <label className="text-[10px] uppercase tracking-wider font-semibold text-foreground-muted block mb-1.5">
                                        FY start month (1–12; blank = Jan)
                                    </label>
                                    <input
                                        type="number"
                                        min={1}
                                        max={12}
                                        value={financeFyStartMonth}
                                        onChange={(e) => setFinanceFyStartMonth(e.target.value.replace(/[^0-9]/g, "").slice(0, 2))}
                                        placeholder="7 (July for PK FY)"
                                        className="w-full premium-input rounded-xl px-4 py-2.5 text-sm font-mono"
                                    />
                                </div>
                            </div>
                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                                <div>
                                    <label className="text-[10px] uppercase tracking-wider font-semibold text-foreground-muted block mb-1.5">
                                        Vendor aliases (one per line: alias=Canonical)
                                    </label>
                                    <textarea
                                        value={financeAliasesText}
                                        onChange={(e) => setFinanceAliasesText(e.target.value)}
                                        rows={5}
                                        placeholder={"glectronic=Digilog\nm/s digilog pvt ltd=Digilog"}
                                        className="w-full premium-input rounded-xl px-4 py-3 text-sm font-mono"
                                    />
                                </div>
                                <div>
                                    <label className="text-[10px] uppercase tracking-wider font-semibold text-foreground-muted block mb-1.5">
                                        Client aliases (one per line: alias=Canonical)
                                    </label>
                                    <textarea
                                        value={financeClientAliasesText}
                                        onChange={(e) => setFinanceClientAliasesText(e.target.value)}
                                        rows={5}
                                        placeholder={"metro cash n carry=Metro Cash & Carry\nk-mart=K-Mart"}
                                        className="w-full premium-input rounded-xl px-4 py-3 text-sm font-mono"
                                    />
                                </div>
                            </div>
                            <div>
                                <label className="text-[10px] uppercase tracking-wider font-semibold text-foreground-muted block mb-1.5">
                                    FX rates (units of currency per 1 base — one per line: CODE=rate)
                                </label>
                                <textarea
                                    value={financeFxText}
                                    onChange={(e) => setFinanceFxText(e.target.value)}
                                    rows={4}
                                    placeholder={"USD=280\nEUR=305\nGBP=355"}
                                    className="w-full premium-input rounded-xl px-4 py-3 text-sm font-mono"
                                />
                                <p className="text-[10px] text-foreground-muted mt-1">
                                    Example: base=PKR, USD=280 means 1 USD → 280 PKR. Amounts without a rate stay in their original currency.
                                </p>
                            </div>
                            <div className="flex items-center gap-3">
                                <button
                                    type="button"
                                    onClick={() => void saveFinanceSettings()}
                                    disabled={financeSaving}
                                    className="btn-gradient rounded-xl px-5 py-2.5 text-sm font-semibold flex items-center gap-2"
                                >
                                    {financeSaving ? <Loader2 size={14} className="animate-spin" /> : <Save size={14} />}
                                    Save finance settings
                                </button>
                                {financeSaveSuccess && (
                                    <span className="text-xs text-emerald-400 flex items-center gap-1">
                                        <Check size={12} />
                                        {financeSaveSuccess}
                                    </span>
                                )}
                            </div>
                        </>
                    )}
                </div>
            </div>

            {/* Info box */}
            <div className="rounded-xl border border-border bg-surface-2/40 p-5 space-y-2">
                <h3 className="text-sm font-semibold text-foreground">How Multi-Provider Failover Works</h3>
                <ul className="text-xs text-foreground-muted space-y-1 list-disc list-inside">
                    <li>No single provider is hardcoded as default — Action Agents try your selected provider first or your active org keys in update order.</li>
                    <li>If a provider hits a rate limit or error, requests automatically fail over to the next active configured key.</li>
                    <li>Type any custom model ID directly in the Model ID box, or click <strong>Live</strong> to pull models straight from your provider.</li>
                    <li>Keys are stored securely and masked in all browser responses.</li>
                </ul>
            </div>
        </div>
    );
}

export default function SettingsPage() {
    return (
        <SettingsContent />
    );
}
