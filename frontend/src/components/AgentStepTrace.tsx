"use client";

import React, { useState } from "react";
import {
    CheckCircle2,
    ChevronDown,
    ChevronRight,
    Clock,
    ShieldAlert,
    Wrench,
    XCircle,
} from "lucide-react";
import type { AgentStepTraceItem } from "@/lib/agentRuns";
import { cn } from "@/lib/utils";

type Props = {
    steps: AgentStepTraceItem[];
    runId?: string;
    defaultOpen?: boolean;
};

const TIER_STYLES: Record<string, string> = {
    read: "bg-sky-500/10 text-sky-700 dark:text-sky-300",
    low_risk_mutate: "bg-amber-500/10 text-amber-800 dark:text-amber-300",
    high_risk: "bg-red-500/10 text-red-700 dark:text-red-300",
};

const TIER_LABEL: Record<string, string> = {
    read: "T1 Read",
    low_risk_mutate: "T2 Mutate",
    high_risk: "T3 High-Risk",
};

export default function AgentStepTrace({ steps, runId, defaultOpen = false }: Props) {
    const [open, setOpen] = useState(defaultOpen);
    const [expandedIdx, setExpandedIdx] = useState<number | null>(null);

    if (!steps || steps.length === 0) return null;

    return (
        <div className="mt-2 rounded-xl border border-border bg-background/60 overflow-hidden">
            <button
                type="button"
                onClick={() => setOpen((v) => !v)}
                aria-expanded={open}
                className="w-full px-3 py-1.5 flex items-center justify-between gap-2 text-[10px] font-semibold text-foreground-muted hover:text-foreground hover:bg-surface-2/50 transition-colors"
            >
                <span className="inline-flex items-center gap-1.5">
                    <Wrench size={11} />
                    Execution trace · {steps.length} step{steps.length === 1 ? "" : "s"}
                    {runId && (
                        <span className="font-mono text-[9px] opacity-70 hidden sm:inline">
                            {runId.slice(0, 14)}
                        </span>
                    )}
                </span>
                {open ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
            </button>

            {open && (
                <div className="divide-y divide-border border-t border-border">
                    {steps.map((step) => {
                        const isExpanded = expandedIdx === step.stepIndex;
                        const StatusIcon =
                            step.status === "completed"
                                ? CheckCircle2
                                : step.status === "failed"
                                  ? XCircle
                                  : step.status === "awaiting_approval"
                                    ? ShieldAlert
                                    : Clock;
                        const statusColor =
                            step.status === "completed"
                                ? "text-emerald-600 dark:text-emerald-400"
                                : step.status === "failed"
                                  ? "text-red-600 dark:text-red-400"
                                  : step.status === "awaiting_approval"
                                    ? "text-amber-600 dark:text-amber-400"
                                    : "text-foreground-muted";

                        return (
                            <div key={step.stepIndex} className="text-[10px]">
                                <button
                                    type="button"
                                    onClick={() =>
                                        setExpandedIdx(isExpanded ? null : step.stepIndex)
                                    }
                                    className="w-full px-3 py-2 flex items-center justify-between gap-2 text-left hover:bg-surface-2/40 transition-colors"
                                >
                                    <div className="flex items-center gap-2 min-w-0">
                                        <StatusIcon size={12} className={cn("shrink-0", statusColor)} />
                                        <span className="font-mono font-semibold text-foreground truncate">
                                            {step.toolName || step.kind}
                                        </span>
                                        {step.riskTier && (
                                            <span
                                                className={cn(
                                                    "rounded-full px-1.5 py-0.5 text-[9px] font-bold shrink-0",
                                                    TIER_STYLES[step.riskTier] || "bg-surface-2 text-foreground-muted"
                                                )}
                                            >
                                                {TIER_LABEL[step.riskTier] || step.riskTier}
                                            </span>
                                        )}
                                    </div>
                                    <div className="flex items-center gap-2 shrink-0 text-foreground-muted tabular-nums">
                                        {step.durationMs != null && <span>{step.durationMs}ms</span>}
                                        {isExpanded ? <ChevronDown size={11} /> : <ChevronRight size={11} />}
                                    </div>
                                </button>

                                {isExpanded && (
                                    <div className="px-3 pb-2.5 pt-1 space-y-1.5 bg-surface/50">
                                        {step.policyDecision && (
                                            <p className="text-[9px] text-foreground-muted">
                                                Policy: <span className="font-mono font-semibold">{step.policyDecision}</span>
                                                {step.idempotencyKey ? ` · Idem: ${step.idempotencyKey.slice(0, 18)}…` : ""}
                                            </p>
                                        )}
                                        {step.error && (
                                            <p className="rounded-lg bg-red-500/10 border border-red-500/20 px-2 py-1 text-red-700 dark:text-red-300 font-mono break-all">
                                                {step.error}
                                            </p>
                                        )}
                                        {step.input && (
                                            <div>
                                                <p className="text-[9px] font-semibold text-foreground-muted uppercase mb-0.5">
                                                    Input
                                                </p>
                                                <pre className="rounded-lg bg-background border border-border p-2 text-[9px] overflow-x-auto max-h-32">
                                                    {JSON.stringify(step.input, null, 2)}
                                                </pre>
                                            </div>
                                        )}
                                        {step.output && (
                                            <div>
                                                <p className="text-[9px] font-semibold text-foreground-muted uppercase mb-0.5">
                                                    Output
                                                </p>
                                                <pre className="rounded-lg bg-background border border-border p-2 text-[9px] overflow-x-auto max-h-32">
                                                    {JSON.stringify(step.output, null, 2)}
                                                </pre>
                                            </div>
                                        )}
                                    </div>
                                )}
                            </div>
                        );
                    })}
                </div>
            )}
        </div>
    );
}
