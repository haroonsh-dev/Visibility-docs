"use client";

import React, { useEffect, useState } from "react";
import { cn } from "@/lib/utils";

const ACTION_PHRASES = ["Thinking…", "Working…", "Reviewing…", "Finalizing…"] as const;
const READ_PHRASES = ["Thinking…", "Analyzing…", "Composing…"] as const;

type Props = {
    agentMode?: boolean;
    accent?: string;
    compact?: boolean;
    className?: string;
};

/**
 * Calm Claude-style thinking indicator with a breathing 4-point starburst
 * and subtle shimmering status text. Unmounts immediately when the response arrives.
 */
export default function AgentThinkingIndicator({
    agentMode = false,
    accent,
    compact = false,
    className,
}: Props) {
    const phrases = agentMode ? ACTION_PHRASES : READ_PHRASES;
    const [idx, setIdx] = useState(0);

    useEffect(() => {
        const timer = window.setInterval(() => {
            setIdx((prev) => (prev + 1) % phrases.length);
        }, 2400);
        return () => window.clearInterval(timer);
    }, [phrases.length]);

    const label = phrases[idx % phrases.length];
    const iconSize = compact ? 14 : 18;

    return (
        <div
            role="status"
            aria-live="polite"
            aria-label={label}
            className={cn("inline-flex items-center gap-2.5 select-none", compact ? "py-0.5" : "py-1", className)}
        >
            <svg
                width={iconSize}
                height={iconSize}
                viewBox="0 0 24 24"
                fill="none"
                aria-hidden="true"
                className="shrink-0 thinking-starburst motion-reduce:animate-none"
                style={{ color: accent || "var(--vb-blue-dark)" }}
            >
                <path
                    d="M12 2C12.55 7.45 16.55 11.45 22 12C16.55 12.55 12.55 16.55 12 22C11.45 16.55 7.45 12.55 2 12C7.45 11.45 11.45 7.45 12 2Z"
                    fill="currentColor"
                />
            </svg>
            <span
                key={label}
                className={cn(
                    "font-medium tracking-tight thinking-shimmer-text animate-fade-in-status motion-reduce:animate-none motion-reduce:bg-none motion-reduce:text-foreground-muted",
                    compact ? "text-xs" : "text-[13.5px]"
                )}
            >
                {label}
            </span>
        </div>
    );
}
