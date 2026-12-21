"use client";

import React, { useEffect, useMemo, useState } from "react";
import { AI_MODEL_CATALOG, type AIModelOption, type AIProvider } from "@/lib/aiModels";

type Props = {
    provider: AIProvider;
    value: string;
    onChange: (modelId: string) => void;
    catalog?: Partial<Record<AIProvider, AIModelOption[]>>;
    placeholder?: string;
    className?: string;
    allowEmpty?: boolean;
    id?: string;
};

const CUSTOM_VALUE = "__custom__";

/**
 * Up-to-date model picker for Admin / Super Admin forms.
 * Presents curated Claude, Gemini, OpenAI GPT, and Groq models with an option
 * to enter a custom model ID when needed.
 */
export default function AIModelSelect({
    provider,
    value,
    onChange,
    catalog,
    placeholder,
    className = "w-full premium-input rounded-xl px-4 py-2.5 text-sm",
    allowEmpty = false,
    id,
}: Props) {
    const options = useMemo<AIModelOption[]>(() => {
        const list = catalog?.[provider] ?? AI_MODEL_CATALOG[provider] ?? [];
        return list;
    }, [catalog, provider]);

    const isKnown = options.some((o) => o.id === value);
    const [forceCustom, setForceCustom] = useState(false);
    useEffect(() => {
        setForceCustom(false);
    }, [provider]);
    const showCustomInput = provider === "custom" || forceCustom || (value !== "" && !isKnown);

    if (provider === "custom") {
        return (
            <input
                id={id}
                type="text"
                value={value}
                onChange={(e) => onChange(e.target.value)}
                placeholder={placeholder || "e.g., deepseek-chat"}
                className={className}
            />
        );
    }

    return (
        <div className="space-y-1.5">
            <select
                id={id}
                value={showCustomInput ? CUSTOM_VALUE : value}
                onChange={(e) => {
                    const next = e.target.value;
                    if (next === CUSTOM_VALUE) {
                        setForceCustom(true);
                        if (isKnown) onChange("");
                        return;
                    }
                    setForceCustom(false);
                    onChange(next);
                }}
                className={className}
            >
                {allowEmpty && <option value="">Default model</option>}
                {options.map((opt) => (
                    <option key={opt.id} value={opt.id}>
                        {opt.id}
                    </option>
                ))}
                <option value={CUSTOM_VALUE}>Custom model ID…</option>
            </select>

            {showCustomInput && (
                <div className="flex items-center gap-2">
                    <input
                        type="text"
                        value={value}
                        onChange={(e) => onChange(e.target.value)}
                        placeholder={placeholder || "Enter custom model ID"}
                        className={className}
                    />
                    {options.length > 0 && (
                        <button
                            type="button"
                            onClick={() => {
                                setForceCustom(false);
                                onChange(options[0].id);
                            }}
                            className="shrink-0 text-[11px] font-medium text-accent hover:underline px-1.5"
                        >
                            List
                        </button>
                    )}
                </div>
            )}
        </div>
    );
}
