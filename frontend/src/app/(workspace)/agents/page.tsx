"use client";

import React, { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { ArrowRight, Search } from "lucide-react";
import { useAgentFleet } from "@/hooks/useAgentFleet";
import { usePlanAgents } from "@/hooks/usePlanAgents";
import {
    AGENT_POWER_ACTIONS,
    AGENT_WORKSPACE_META,
    agentChatPath,
    agentWorkspacePath,
} from "@/lib/agentWorkspace";
import { isAnalyticsAgentId, type AnalyticsAgentId } from "@/lib/documentAgents";
import { cn } from "@/lib/utils";

function FleetHealthRing({ score, accent }: { score: number; accent: string }) {
    const r = 22;
    const c = 2 * Math.PI * r;
    const offset = c - (score / 100) * c;
    return (
        <div className="relative h-12 w-12 shrink-0">
            <svg className="h-12 w-12 -rotate-90" viewBox="0 0 52 52">
                <circle cx="26" cy="26" r={r} fill="none" stroke="var(--border)" strokeWidth="4" />
                <circle
                    cx="26"
                    cy="26"
                    r={r}
                    fill="none"
                    stroke={accent}
                    strokeWidth="4"
                    strokeLinecap="round"
                    strokeDasharray={c}
                    strokeDashoffset={offset}
                />
            </svg>
            <span className="absolute inset-0 flex items-center justify-center text-[10px] font-bold tabular-nums">
                {score}%
            </span>
        </div>
    );
}

export default function AgentsFleetPage() {
    const { agents, loading, error, load } = useAgentFleet();
    const { agentOptions } = usePlanAgents();
    const [query, setQuery] = useState("");

    useEffect(() => {
        void load();
        const id = setInterval(() => void load(), 60_000);
        return () => clearInterval(id);
    }, [load]);

    const allowedAgents = useMemo(
        () => agentOptions.filter((a) => isAnalyticsAgentId(a.value)),
        [agentOptions]
    );

    const fleetMap = useMemo(() => new Map(agents.map((a) => [a.agentId, a])), [agents]);

    const visibleAgents = useMemo(() => {
        const q = query.trim().toLowerCase();
        return allowedAgents
            .map((opt) => opt.value as AnalyticsAgentId)
            .filter((id) => {
                const meta = AGENT_WORKSPACE_META[id];
                if (!meta) return false;
                if (!q) return true;
                return (
                    meta.shortName.toLowerCase().includes(q) ||
                    meta.tagline.toLowerCase().includes(q) ||
                    id.toLowerCase().includes(q)
                );
            });
    }, [allowedAgents, query]);

    return (
        <div className="min-h-full bg-background">
            <div className="max-w-6xl mx-auto px-4 sm:px-6 lg:px-8 py-8 sm:py-10 space-y-8">
                {/* Clean minimal header */}
                <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
                    <div>
                        <h1 className="text-2xl font-semibold tracking-tight text-foreground">
                            AI Workspaces
                        </h1>
                        <p className="text-[13px] text-foreground-muted mt-1">
                            Pick a specialist agent to run actions, inspect documents, or manage automations.
                        </p>
                    </div>
                    <div className="relative w-full sm:w-64">
                        <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-foreground-muted" />
                        <input
                            type="search"
                            value={query}
                            onChange={(e) => setQuery(e.target.value)}
                            placeholder="Filter agents…"
                            className="w-full rounded-xl border border-border bg-surface pl-9 pr-3 py-2 text-[13px] text-foreground placeholder:text-foreground-muted focus:outline-none focus:border-sky-400"
                        />
                    </div>
                </div>

                {error && (
                    <p className="text-xs text-rose-600 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3">
                        {error}
                    </p>
                )}

                {loading && visibleAgents.length === 0 ? (
                    <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-4">
                        {[1, 2, 3, 4, 5, 6].map((i) => (
                            <div key={i} className="h-44 rounded-2xl border border-border bg-surface animate-pulse" />
                        ))}
                    </div>
                ) : visibleAgents.length === 0 ? (
                    <p className="text-sm text-foreground-muted text-center py-16">
                        No workspaces match your filter.
                    </p>
                ) : (
                    <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-4">
                        {visibleAgents.map((agentId) => {
                            const meta = AGENT_WORKSPACE_META[agentId];
                            const Icon = meta.icon;
                            const row = fleetMap.get(agentId);
                            const documentCount = row?.documentCount ?? 0;
                            const readyCount = row?.readyCount ?? 0;
                            const healthScore = row?.healthScore ?? 0;
                            const healthLabel = row?.healthLabel ?? "Empty";
                            const power = AGENT_POWER_ACTIONS[agentId]?.[0];

                            return (
                                <div
                                    key={agentId}
                                    className="group relative rounded-2xl border border-border bg-surface/50 overflow-hidden hover:shadow-xl transition-all duration-300"
                                >
                                    <div
                                        className="absolute inset-0 opacity-0 group-hover:opacity-100 transition-opacity duration-300 pointer-events-none"
                                        style={{
                                            background: `linear-gradient(145deg, ${meta.accentMuted} 0%, transparent 55%)`,
                                        }}
                                    />
                                    <Link href={agentWorkspacePath(agentId)} className="block p-5 relative">
                                        <div className="flex items-start gap-4">
                                            <div
                                                className="h-14 w-14 rounded-2xl flex items-center justify-center shrink-0"
                                                style={{ backgroundColor: meta.accentMuted }}
                                            >
                                                <Icon size={26} style={{ color: meta.accent }} />
                                            </div>
                                            <div className="flex-1 min-w-0">
                                                <h2 className="text-lg font-bold text-foreground">{meta.shortName}</h2>
                                                <p className="text-xs text-foreground-muted line-clamp-2 mt-0.5">
                                                    {meta.tagline}
                                                </p>
                                                <div className="mt-3 flex flex-wrap gap-2 text-[10px] font-semibold">
                                                    <span className="rounded-full bg-background/80 border border-border px-2 py-0.5 tabular-nums">
                                                        {documentCount} docs · {readyCount} ready
                                                    </span>
                                                    <span
                                                        className={cn(
                                                            "rounded-full px-2 py-0.5",
                                                            healthLabel === "Ready"
                                                                ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-400"
                                                                : healthLabel === "Empty"
                                                                  ? "bg-surface-2 text-foreground-muted"
                                                                  : "bg-amber-500/15 text-amber-700 dark:text-amber-400"
                                                        )}
                                                    >
                                                        {healthLabel}
                                                    </span>
                                                </div>
                                            </div>
                                            <FleetHealthRing score={healthScore} accent={meta.accent} />
                                        </div>
                                        <div className="mt-4 pt-4 border-t border-border/60 flex items-center justify-between">
                                            <span className="text-xs font-semibold text-accent">Open workspace</span>
                                            <ArrowRight
                                                size={16}
                                                className="text-foreground-muted group-hover:text-accent transition-colors"
                                            />
                                        </div>
                                    </Link>
                                    {power && (
                                        <div className="relative px-5 pb-4 flex gap-2">
                                            <Link
                                                href={`${agentChatPath(agentId)}&q=${encodeURIComponent(power.prompt)}`}
                                                onClick={(e) => e.stopPropagation()}
                                                className="flex-1 text-center rounded-lg border border-border bg-background/60 py-1.5 text-[10px] font-semibold hover:border-accent/40"
                                            >
                                                {power.label}
                                            </Link>
                                            <Link
                                                href={`${agentWorkspacePath(agentId)}?tab=reports`}
                                                className="rounded-lg border border-border bg-background/60 px-3 py-1.5 text-[10px] font-semibold hover:border-accent/40"
                                            >
                                                Reports
                                            </Link>
                                        </div>
                                    )}
                                </div>
                            );
                        })}
                    </div>
                )}
            </div>
        </div>
    );
}
