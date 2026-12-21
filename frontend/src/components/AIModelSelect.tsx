"use client";

import React, { useMemo } from "react";
import UnifiedModelCombobox from "@/components/UnifiedModelCombobox";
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

/**
 * Unified searchable model combobox (IDs only) for Admin / Super Admin forms.
 * Replaces the legacy native <select> + separate custom input with UnifiedModelCombobox.
 */
export default function AIModelSelect({
    provider,
    value,
    onChange,
    catalog,
    placeholder,
    className = "w-full",
    allowEmpty = false,
    id,
}: Props) {
    const options = useMemo<AIModelOption[]>(() => {
        const list = catalog?.[provider] ?? AI_MODEL_CATALOG[provider] ?? [];
        return list.map((opt) => ({ id: opt.id, label: opt.id }));
    }, [catalog, provider]);

    if (provider === "custom") {
        return (
            <input
                id={id}
                type="text"
                value={value}
                onChange={(e) => onChange(e.target.value)}
                placeholder={placeholder || "e.g. deepseek-chat"}
                className={className}
            />
        );
    }

    return (
        <UnifiedModelCombobox
            mode="single"
            id={id}
            value={value}
            onChange={onChange}
            options={options}
            placeholder={
                placeholder || (allowEmpty ? "Default model (or type ID…)" : "Select or type model ID…")
            }
            className="w-full"
        />
    );
}
