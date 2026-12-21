"use client";

import React, { useEffect, useMemo, useRef } from "react";
import { ArrowUp, Paperclip, Square, Zap } from "lucide-react";
import UnifiedModelCombobox, { type ComboboxModelItem } from "@/components/UnifiedModelCombobox";
import type { AgentProviderOption } from "@/lib/agentRuns";
import {
    AI_MODEL_CATALOG,
    PROVIDER_GROUP_LABELS,
    type AIModelOption,
    type AIProvider,
} from "@/lib/aiModels";
import { cn } from "@/lib/utils";

type Props = {
    idPrefix: string;
    value: string;
    onChange: (val: string) => void;
    onSend: () => void;
    onStop?: () => void;
    onAttachClick: () => void;
    sending?: boolean;
    placeholder: string;
    agentMode: boolean;
    onToggleAgentMode: () => void;
    providers: AgentProviderOption[];
    modelCatalog: Record<AIProvider, AIModelOption[]>;
    selectedProvider: string;
    onSelectedProviderChange: (val: string) => void;
    className?: string;
};

export default function AgentWorkspaceComposer({
    idPrefix,
    value,
    onChange,
    onSend,
    onStop,
    onAttachClick,
    sending = false,
    placeholder,
    agentMode,
    onToggleAgentMode,
    providers,
    modelCatalog,
    selectedProvider,
    onSelectedProviderChange,
    className,
}: Props) {
    const textareaRef = useRef<HTMLTextAreaElement>(null);
    const canSend = Boolean(value.trim()) && !sending;

    useEffect(() => {
        const el = textareaRef.current;
        if (!el) return;
        el.style.height = "auto";
        el.style.height = `${Math.min(el.scrollHeight, 160)}px`;
    }, [value]);

    const comboboxItems = useMemo<ComboboxModelItem[]>(() => {
        const items: ComboboxModelItem[] = [];
        const configuredSet = new Set(providers.map((p) => p.provider));
        const seen = new Set<string>();
        const catalog = modelCatalog || AI_MODEL_CATALOG;

        for (const p of providers) {
            const models =
                p.models && p.models.length > 0
                    ? p.models
                    : catalog[p.provider]?.length
                      ? catalog[p.provider]
                      : [{ id: p.model, label: p.model }];
            for (const mod of models) {
                const val = `${p.provider}::${mod.id}`;
                if (seen.has(val)) continue;
                seen.add(val);
                items.push({
                    value: val,
                    modelId: mod.id,
                    provider: p.provider,
                    providerLabel: PROVIDER_GROUP_LABELS[p.provider] || p.label,
                    configured: true,
                });
            }
        }

        const orderedGroups: AIProvider[] = ["anthropic", "gemini", "openai", "groq"];
        for (const prov of orderedGroups) {
            if (configuredSet.has(prov)) continue;
            for (const mod of catalog[prov] || []) {
                const val = `${prov}::${mod.id}`;
                if (seen.has(val)) continue;
                seen.add(val);
                items.push({
                    value: val,
                    modelId: mod.id,
                    provider: prov,
                    providerLabel: PROVIDER_GROUP_LABELS[prov],
                    configured: false,
                });
            }
        }
        return items;
    }, [providers, modelCatalog]);

    return (
        <div
            className={cn(
                "rounded-2xl border border-border bg-surface shadow-[0_6px_28px_rgba(15,23,42,0.06)] focus-within:border-sky-400 focus-within:shadow-[0_8px_32px_rgba(2,132,199,0.10)] transition-all",
                className
            )}
        >
            <textarea
                ref={textareaRef}
                value={value}
                onChange={(e) => onChange(e.target.value)}
                onKeyDown={(e) => {
                    if (e.key === "Enter" && !e.shiftKey) {
                        e.preventDefault();
                        if (canSend) onSend();
                    }
                }}
                rows={1}
                placeholder={placeholder}
                className="w-full min-h-[48px] max-h-[160px] resize-none border-0 bg-transparent px-4 pt-3.5 pb-1.5 text-[14px] leading-relaxed text-foreground placeholder:text-foreground-muted/80 focus:outline-none"
            />
            <div className="flex flex-wrap items-center justify-between gap-2 px-3 pb-2.5 pt-1">
                <div className="flex items-center gap-1.5 min-w-0">
                    <button
                        type="button"
                        onClick={onAttachClick}
                        className="inline-flex items-center gap-1 rounded-lg border border-border bg-background px-2.5 py-1 text-[11px] font-medium text-foreground-muted hover:text-foreground hover:bg-surface-2 transition-colors"
                    >
                        <Paperclip size={12} />
                        Attach
                    </button>
                    <button
                        type="button"
                        onClick={onToggleAgentMode}
                        aria-pressed={agentMode}
                        title={
                            agentMode
                                ? "Action Mode ON — agent can use connected tools (high-risk actions pause for approval)"
                                : "Read-only Mode — answers & charts without executing external actions"
                        }
                        className={cn(
                            "inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-[11px] font-semibold transition-colors",
                            agentMode
                                ? "border-amber-400/60 bg-amber-50 text-amber-800 dark:bg-amber-500/15 dark:text-amber-300"
                                : "border-border bg-background text-foreground-muted hover:text-foreground hover:bg-surface-2"
                        )}
                    >
                        <Zap size={11} className={agentMode ? "fill-amber-500 text-amber-600" : ""} />
                        {agentMode ? "Action ON" : "Read only"}
                    </button>
                </div>

                <div className="flex items-center gap-2 min-w-0">
                    {agentMode && (
                        <div className="w-[168px] sm:w-[196px] min-w-0">
                            <UnifiedModelCombobox
                                id={`model-${idPrefix}`}
                                mode="all"
                                value={selectedProvider}
                                onChange={onSelectedProviderChange}
                                autoLabel={providers.length > 0 ? `Auto (${providers.length})` : "Auto"}
                                configuredProviders={Array.from(new Set(providers.map((p) => p.provider)))}
                                settingsHref="/admin/settings"
                                placement="up"
                                placeholder="Search model ID…"
                                items={comboboxItems}
                            />
                        </div>
                    )}
                    {sending ? (
                        <button
                            type="button"
                            onClick={onStop}
                            aria-label="Stop"
                            title="Stop"
                            className="h-8 w-8 rounded-full bg-slate-800 text-white hover:bg-slate-900 flex items-center justify-center shrink-0 transition-colors"
                        >
                            <Square size={11} className="fill-current" />
                        </button>
                    ) : (
                        <button
                            type="button"
                            onClick={onSend}
                            disabled={!canSend}
                            aria-label="Send message"
                            className={cn(
                                "h-8 w-8 rounded-full flex items-center justify-center shrink-0 transition-all",
                                canSend
                                    ? "bg-sky-600 text-white hover:bg-sky-700 shadow-sm cursor-pointer"
                                    : "bg-surface-2 text-foreground-muted/50 cursor-not-allowed"
                            )}
                        >
                            <ArrowUp size={15} strokeWidth={2.5} />
                        </button>
                    )}
                </div>
            </div>
        </div>
    );
}
