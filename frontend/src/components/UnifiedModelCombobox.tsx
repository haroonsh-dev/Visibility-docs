"use client";

import React, { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { Check, ChevronDown, Plus, Search, X } from "lucide-react";
import type { AIModelOption, AIProvider } from "@/lib/aiModels";
import { cn } from "@/lib/utils";

export type ComboboxModelItem = {
    value: string;
    modelId: string;
    provider?: AIProvider;
    providerLabel?: string;
    configured?: boolean;
};

type SingleProps = {
    mode: "single";
    value: string;
    onChange: (modelId: string) => void;
    options: AIModelOption[];
    placeholder?: string;
    className?: string;
    id?: string;
    disabled?: boolean;
    placement?: "down" | "up";
};

type AllProps = {
    mode: "all";
    /** Format: "" for auto failover, or `${provider}::${modelId}` */
    value: string;
    onChange: (val: string) => void;
    items: ComboboxModelItem[];
    autoLabel?: string;
    allowAuto?: boolean;
    allowCustom?: boolean;
    showProviderTag?: boolean;
    configuredProviders?: AIProvider[];
    settingsHref?: string;
    placeholder?: string;
    className?: string;
    id?: string;
    disabled?: boolean;
    placement?: "down" | "up";
};

type Props = SingleProps | AllProps;

function SingleModelCombobox(props: SingleProps) {
    const [open, setOpen] = useState(false);
    const [searchText, setSearchText] = useState("");
    const [isSearching, setIsSearching] = useState(false);
    const [highlight, setHighlight] = useState(0);
    const wrapRef = useRef<HTMLDivElement>(null);
    const inputRef = useRef<HTMLInputElement>(null);
    const rowRefs = useRef<(HTMLButtonElement | null)[]>([]);

    useEffect(() => {
        if (!open) return;
        const onDocClick = (e: MouseEvent) => {
            if (!wrapRef.current?.contains(e.target as Node)) {
                setOpen(false);
                setIsSearching(false);
                setSearchText("");
            }
        };
        document.addEventListener("mousedown", onDocClick);
        return () => document.removeEventListener("mousedown", onDocClick);
    }, [open]);

    useEffect(() => {
        if (open && rowRefs.current[highlight]) {
            rowRefs.current[highlight]?.scrollIntoView({ block: "nearest" });
        }
    }, [highlight, open]);

    const placement = props.placement ?? "down";
    const filterText = isSearching ? searchText.trim() : "";
    const qLower = filterText.toLowerCase();

    const filtered = useMemo(
        () => (qLower ? props.options.filter((opt) => opt.id.toLowerCase().includes(qLower)) : props.options),
        [props.options, qLower]
    );
    const exactExists = props.options.some((opt) => opt.id.toLowerCase() === qLower);
    const rows = useMemo(
        () => [
            ...filtered.map((o) => ({ id: o.id, isCustom: false })),
            ...(filterText && !exactExists ? [{ id: filterText, isCustom: true }] : []),
        ],
        [filtered, filterText, exactExists]
    );

    const selectSingle = (modelId: string) => {
        props.onChange(modelId);
        setIsSearching(false);
        setSearchText("");
        setOpen(false);
    };

    const currentIdx = props.options.findIndex((o) => o.id === props.value);
    const listboxId = props.id ? `${props.id}-listbox` : undefined;

    return (
        <div ref={wrapRef} className={cn("relative", props.className)}>
            <div className="relative flex items-center">
                <input
                    ref={inputRef}
                    id={props.id}
                    type="text"
                    role="combobox"
                    aria-expanded={open}
                    aria-controls={listboxId}
                    aria-autocomplete="list"
                    value={isSearching ? searchText : props.value}
                    disabled={props.disabled}
                    onFocus={() => {
                        setOpen(true);
                        // Show full model list immediately on focus instead of pre-filtering to only current value
                        setIsSearching(false);
                        setSearchText("");
                        setHighlight(currentIdx >= 0 ? currentIdx : 0);
                    }}
                    onChange={(e) => {
                        const next = e.target.value;
                        setIsSearching(true);
                        setSearchText(next);
                        props.onChange(next);
                        setOpen(true);
                        setHighlight(0);
                    }}
                    onKeyDown={(e) => {
                        if (!open && (e.key === "ArrowDown" || e.key === "Enter")) {
                            setOpen(true);
                            return;
                        }
                        if (e.key === "Escape") {
                            setOpen(false);
                            setIsSearching(false);
                            setSearchText("");
                            inputRef.current?.blur();
                        } else if (e.key === "ArrowDown") {
                            e.preventDefault();
                            setHighlight((h) => Math.min(rows.length - 1, h + 1));
                        } else if (e.key === "ArrowUp") {
                            e.preventDefault();
                            setHighlight((h) => Math.max(0, h - 1));
                        } else if (e.key === "Enter" && rows.length > 0) {
                            e.preventDefault();
                            const target = rows[Math.min(highlight, rows.length - 1)];
                            if (target) selectSingle(target.id);
                        }
                    }}
                    placeholder={props.value || props.placeholder || "model-id"}
                    autoComplete="off"
                    className="w-full premium-input rounded-xl pl-3.5 pr-16 py-2.5 text-sm font-mono text-foreground placeholder:text-foreground-muted"
                />
                <div className="absolute right-2 flex items-center gap-0.5">
                    {props.value && !props.disabled && (
                        <button
                            type="button"
                            onMouseDown={(e) => e.preventDefault()}
                            onClick={() => {
                                props.onChange("");
                                setIsSearching(true);
                                setSearchText("");
                                inputRef.current?.focus();
                                setOpen(true);
                            }}
                            aria-label="Clear model"
                            className="p-1 rounded-md text-foreground-muted hover:text-foreground hover:bg-surface-2"
                        >
                            <X size={13} />
                        </button>
                    )}
                    <button
                        type="button"
                        disabled={props.disabled}
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() => {
                            if (open) {
                                setOpen(false);
                                setIsSearching(false);
                                setSearchText("");
                            } else {
                                setOpen(true);
                                setIsSearching(false);
                                setSearchText("");
                                setHighlight(currentIdx >= 0 ? currentIdx : 0);
                                inputRef.current?.focus();
                            }
                        }}
                        aria-label="Toggle model list"
                        className="p-1 rounded-md text-foreground-muted hover:text-foreground hover:bg-surface-2"
                    >
                        <ChevronDown size={14} className={cn("transition-transform", open && "rotate-180")} />
                    </button>
                </div>
            </div>

            {open && (
                <div
                    id={listboxId}
                    role="listbox"
                    className={cn(
                        "absolute left-0 right-0 z-50 max-h-60 overflow-y-auto rounded-xl border border-border bg-surface shadow-xl p-1",
                        placement === "up" ? "bottom-full mb-1.5" : "top-full mt-1.5"
                    )}
                >
                    {rows.length === 0 ? (
                        <div className="px-3 py-2.5 text-xs text-foreground-muted">
                            No matching models — keep typing a custom ID
                        </div>
                    ) : (
                        rows.map((row, idx) => {
                            const selected = props.value === row.id;
                            return (
                                <button
                                    key={`${row.isCustom ? "custom" : "opt"}-${row.id}`}
                                    ref={(el) => {
                                        rowRefs.current[idx] = el;
                                    }}
                                    type="button"
                                    role="option"
                                    aria-selected={selected}
                                    onMouseDown={(e) => e.preventDefault()}
                                    onMouseEnter={() => setHighlight(idx)}
                                    onClick={() => selectSingle(row.id)}
                                    className={cn(
                                        "w-full flex items-center justify-between gap-2 rounded-lg px-3 py-2 text-left text-xs font-mono transition-colors",
                                        idx === highlight
                                            ? "bg-surface-2 text-foreground"
                                            : "text-foreground-muted hover:bg-surface-2/60",
                                        selected && "text-foreground font-semibold"
                                    )}
                                >
                                    <span className="truncate flex items-center gap-1.5">
                                        {row.isCustom && <Plus size={12} className="text-accent shrink-0" />}
                                        {row.isCustom ? `Use "${row.id}"` : row.id}
                                    </span>
                                    {selected && <Check size={13} className="text-accent shrink-0" />}
                                </button>
                            );
                        })
                    )}
                </div>
            )}
        </div>
    );
}

function AllModelCombobox(props: AllProps) {
    const [open, setOpen] = useState(false);
    const [query, setQuery] = useState("");
    const [highlight, setHighlight] = useState(0);
    const [customTargetProvider, setCustomTargetProvider] = useState<AIProvider | null>(null);
    const wrapRef = useRef<HTMLDivElement>(null);
    const inputRef = useRef<HTMLInputElement>(null);
    const rowRefs = useRef<(HTMLButtonElement | null)[]>([]);

    const configuredProviders = useMemo(
        () => props.configuredProviders || [],
        [props.configuredProviders]
    );
    const activeCustomProvider =
        customTargetProvider && configuredProviders.includes(customTargetProvider)
            ? customTargetProvider
            : configuredProviders[0] || null;

    useEffect(() => {
        if (!open) return;
        const onDocClick = (e: MouseEvent) => {
            if (!wrapRef.current?.contains(e.target as Node)) {
                setOpen(false);
                setQuery("");
            }
        };
        document.addEventListener("mousedown", onDocClick);
        return () => document.removeEventListener("mousedown", onDocClick);
    }, [open]);

    useEffect(() => {
        if (open && rowRefs.current[highlight]) {
            rowRefs.current[highlight]?.scrollIntoView({ block: "nearest" });
        }
    }, [highlight, open]);

    const placement = props.placement ?? "down";
    const trimmed = query.trim();
    const qLower = trimmed.toLowerCase();

    const filteredItems = useMemo(() => {
        if (!qLower) return props.items;
        return props.items.filter(
            (item) =>
                item.modelId.toLowerCase().includes(qLower) ||
                (item.providerLabel || "").toLowerCase().includes(qLower) ||
                (item.provider || "").toLowerCase().includes(qLower)
        );
    }, [props.items, qLower]);

    const allowAuto = props.allowAuto ?? true;
    const allowCustom = props.allowCustom ?? true;
    const showProviderTag = props.showProviderTag ?? true;
    const showSearch = allowCustom || props.items.length > 4;

    // Never hijack an exact model ID belonging to an unconfigured provider (e.g. don't send gemini-helium to groq!)
    const exactKnownMatch = props.items.some((item) => item.modelId.toLowerCase() === qLower);
    const canAddCustom = Boolean(allowCustom && trimmed && !exactKnownMatch && activeCustomProvider);

    const displayLabel = useMemo(() => {
        if (props.value) {
            const [, mod] = props.value.split("::");
            return mod || props.value;
        }
        if (allowAuto) return props.autoLabel || "Auto";
        return props.items[0]?.modelId || props.placeholder || "No model";
    }, [props.value, props.autoLabel, props.items, props.placeholder, allowAuto]);

    const selectableRows = useMemo(() => {
        const list: {
            key: string;
            value: string;
            label: string;
            isAuto?: boolean;
            isCustom?: boolean;
            item?: ComboboxModelItem;
        }[] = [];
        if (allowAuto && (!qLower || (props.autoLabel || "auto").toLowerCase().includes(qLower))) {
            list.push({ key: "__auto__", value: "", label: props.autoLabel || "Auto", isAuto: true });
        }
        for (const item of filteredItems) {
            if (item.configured) {
                list.push({ key: item.value, value: item.value, label: item.modelId, item });
            }
        }
        if (canAddCustom && activeCustomProvider) {
            list.push({
                key: `__custom__${activeCustomProvider}__${trimmed}`,
                value: `${activeCustomProvider}::${trimmed}`,
                label: trimmed,
                isCustom: true,
            });
        }
        return list;
    }, [filteredItems, qLower, props.autoLabel, allowAuto, canAddCustom, activeCustomProvider, trimmed]);

    const missingItems = useMemo(() => filteredItems.filter((i) => !i.configured), [filteredItems]);

    const pickValue = (val: string) => {
        props.onChange(val);
        setOpen(false);
        setQuery("");
    };

    return (
        <div ref={wrapRef} className={cn("relative min-w-0", props.className)}>
            <button
                id={props.id}
                type="button"
                aria-expanded={open}
                disabled={props.disabled}
                onClick={() => {
                    setOpen((v) => !v);
                    setHighlight(0);
                    requestAnimationFrame(() => inputRef.current?.focus());
                }}
                className="w-full flex items-center justify-between gap-1.5 rounded-lg border border-border bg-background px-2 py-1 text-[10px] font-mono text-foreground hover:border-accent/50 focus:outline-none focus:ring-1 focus:ring-accent min-w-0"
            >
                <span className="truncate">{displayLabel}</span>
                <ChevronDown size={11} className={cn("shrink-0 text-foreground-muted transition-transform", open && "rotate-180")} />
            </button>

            {open && (
                <div
                    role="listbox"
                    className={cn(
                        "absolute left-0 z-50 w-64 max-w-[calc(100vw-2rem)] rounded-xl border border-border bg-surface shadow-2xl overflow-hidden",
                        placement === "up" ? "bottom-full mb-1.5" : "top-full mt-1.5"
                    )}
                >
                    {showSearch && (
                        <div className="flex items-center gap-1.5 px-2.5 py-2 border-b border-border bg-surface-2/40">
                            <Search size={12} className="text-foreground-muted shrink-0" />
                            <input
                                ref={inputRef}
                                type="text"
                                value={query}
                                onChange={(e) => {
                                    setQuery(e.target.value);
                                    setHighlight(0);
                                }}
                                onKeyDown={(e) => {
                                    if (e.key === "Escape") {
                                        setOpen(false);
                                        setQuery("");
                                    } else if (e.key === "ArrowDown") {
                                        e.preventDefault();
                                        setHighlight((h) => Math.min(selectableRows.length - 1, h + 1));
                                    } else if (e.key === "ArrowUp") {
                                        e.preventDefault();
                                        setHighlight((h) => Math.max(0, h - 1));
                                    } else if (e.key === "Enter" && selectableRows.length > 0) {
                                        e.preventDefault();
                                        const row = selectableRows[Math.min(highlight, selectableRows.length - 1)];
                                        if (row) pickValue(row.value);
                                    }
                                }}
                                placeholder={props.placeholder || "Search model ID…"}
                                className="w-full bg-transparent text-[11px] font-mono text-foreground placeholder:text-foreground-muted focus:outline-none"
                            />
                            {query && (
                                <button
                                    type="button"
                                    onClick={() => setQuery("")}
                                    className="text-foreground-muted hover:text-foreground"
                                    aria-label="Clear search"
                                >
                                    <X size={11} />
                                </button>
                            )}
                        </div>
                    )}

                    {canAddCustom && configuredProviders.length > 1 && (
                        <div className="px-2.5 py-1.5 border-b border-border/60 bg-surface-2/20 flex items-center gap-1 flex-wrap">
                            <span className="text-[9px] text-foreground-muted mr-0.5">Custom via:</span>
                            {configuredProviders.map((prov) => (
                                <button
                                    key={prov}
                                    type="button"
                                    onClick={() => setCustomTargetProvider(prov)}
                                    className={cn(
                                        "rounded-full px-1.5 py-0.5 text-[9px] font-mono border",
                                        activeCustomProvider === prov
                                            ? "border-accent/50 bg-accent/15 text-foreground"
                                            : "border-border text-foreground-muted hover:text-foreground"
                                    )}
                                >
                                    {prov}
                                </button>
                            ))}
                        </div>
                    )}

                    <div className="max-h-60 overflow-y-auto p-1 space-y-0.5">
                        {selectableRows.map((row, idx) => {
                            const selected = props.value
                                ? props.value === row.value
                                : !allowAuto && idx === 0 && !row.isAuto;
                            return (
                                <button
                                    key={row.key}
                                    ref={(el) => {
                                        rowRefs.current[idx] = el;
                                    }}
                                    type="button"
                                    role="option"
                                    aria-selected={selected}
                                    title={row.item?.providerLabel || row.item?.provider}
                                    onMouseEnter={() => setHighlight(idx)}
                                    onClick={() => pickValue(row.value)}
                                    className={cn(
                                        "w-full flex items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-[11px] font-mono transition-colors",
                                        idx === highlight
                                            ? "bg-surface-2 text-foreground"
                                            : "text-foreground-muted hover:bg-surface-2/60",
                                        selected && "text-foreground font-semibold"
                                    )}
                                >
                                    <span className="flex items-center gap-1.5 min-w-0">
                                        {row.isCustom ? (
                                            <Plus size={11} className="text-accent shrink-0" />
                                        ) : row.isAuto ? (
                                            <span className="h-1.5 w-1.5 rounded-full bg-accent shrink-0" />
                                        ) : (
                                            <span className="h-1.5 w-1.5 rounded-full bg-emerald-500 shrink-0" />
                                        )}
                                        <span className="truncate">
                                            {row.isCustom ? `${activeCustomProvider} / ${row.label}` : row.label}
                                        </span>
                                    </span>
                                    {showProviderTag && row.item?.provider && !row.isAuto && !row.isCustom && (
                                        <span className="text-[9px] text-foreground-muted shrink-0">
                                            {row.item.provider}
                                        </span>
                                    )}
                                    {selected && <Check size={12} className="text-accent shrink-0" />}
                                </button>
                            );
                        })}

                        {selectableRows.length === 0 && missingItems.length === 0 && (
                            <div className="px-2.5 py-2 text-[10px] text-foreground-muted">
                                No matching models
                            </div>
                        )}

                        {missingItems.length > 0 && (
                            <div className="pt-1 mt-1 border-t border-border/60">
                                <div className="flex items-center justify-between px-2.5 py-1">
                                    <span className="text-[9px] uppercase tracking-wider font-semibold text-foreground-muted">
                                        No API key
                                    </span>
                                    {props.settingsHref && (
                                        <Link
                                            href={props.settingsHref}
                                            onClick={() => setOpen(false)}
                                            className="text-[9px] font-medium text-accent hover:underline"
                                        >
                                            Add key
                                        </Link>
                                    )}
                                </div>
                                {missingItems.map((item) => (
                                    <div
                                        key={`missing-${item.value}`}
                                        className="flex items-center justify-between gap-2 px-2.5 py-1 text-[10px] font-mono text-foreground-muted/55 cursor-not-allowed"
                                    >
                                        <span className="truncate">{item.modelId}</span>
                                        <span className="text-[9px] shrink-0">{item.provider}</span>
                                    </div>
                                ))}
                            </div>
                        )}
                    </div>
                </div>
            )}
        </div>
    );
}

/**
 * Single-line searchable model combobox (IDs only).
 */
export default function UnifiedModelCombobox(props: Props) {
    if (props.mode === "single") {
        return <SingleModelCombobox {...props} />;
    }
    return <AllModelCombobox {...props} />;
}
