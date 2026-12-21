"use client";

import React, { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowRight, ArrowUp, Search } from "lucide-react";
import { useAgentFleet } from "@/hooks/useAgentFleet";
import { useAgentIntegrations } from "@/hooks/useAgentIntegrations";
import { usePlanAgents } from "@/hooks/usePlanAgents";
import { AGENT_WORKSPACE_META, agentWorkspacePath } from "@/lib/agentWorkspace";
import { buildAgentToolSlots } from "@/lib/agentWorkspaceTools";
import { fetchApprovals, type PendingApprovalItem } from "@/lib/agentRuns";
import { isAnalyticsAgentId, type AnalyticsAgentId } from "@/lib/documentAgents";

export default function AgentsFleetPage() {
    const router = useRouter();
    const { agents, loading, error, load } = useAgentFleet();
    const { allConnections } = useAgentIntegrations(null, true);
    const { agentOptions } = usePlanAgents();
    const [query, setQuery] = useState("");
    const [quickAgent, setQuickAgent] = useState<string>("marketing_agent");
    const [quickTask, setQuickTask] = useState("");
    const [pendingApprovals, setPendingApprovals] = useState<PendingApprovalItem[]>([]);

    useEffect(() => {
        void load();
        void fetchApprovals("pending")
            .then(setPendingApprovals)
            .catch(() => setPendingApprovals([]));
    }, [load]);

    const allowedAgents = useMemo(
        () => agentOptions.filter((a) => isAnalyticsAgentId(a.value)),
        [agentOptions]
    );

    const selectedQuickAgent = allowedAgents.some((a) => a.value === quickAgent)
        ? quickAgent
        : allowedAgents[0]?.value || "";

    const fleetMap = useMemo(() => new Map(agents.map((a) => [a.agentId, a])), [agents]);

    const pendingByAgent = useMemo(() => {
        const map = new Map<string, number>();
        for (const apr of pendingApprovals) {
            map.set(apr.agentId, (map.get(apr.agentId) || 0) + 1);
        }
        return map;
    }, [pendingApprovals]);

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

    const handleQuickLaunch = (e: React.FormEvent) => {
        e.preventDefault();
        const trimmed = quickTask.trim();
        if (!trimmed || !selectedQuickAgent) return;
        router.push(`${agentWorkspacePath(selectedQuickAgent)}?tab=agent&q=${encodeURIComponent(trimmed)}`);
    };

    return (
        <div className="min-h-full bg-background">
            <div className="max-w-5xl mx-auto px-4 sm:px-6 lg:px-8 py-8 sm:py-10 space-y-8">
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

                {/* Quick-launch task bar */}
                {allowedAgents.length > 0 && (
                    <form
                        onSubmit={handleQuickLaunch}
                        className="rounded-2xl border border-border bg-surface shadow-[0_4px_20px_rgba(15,23,42,0.04)] p-2 flex flex-col sm:flex-row items-stretch sm:items-center gap-2"
                    >
                        <select
                            aria-label="Target agent"
                            value={selectedQuickAgent}
                            onChange={(e) => setQuickAgent(e.target.value)}
                            className="rounded-xl border border-border bg-background px-3 py-2 text-[13px] font-medium text-foreground focus:outline-none focus:border-sky-400 sm:w-40 shrink-0"
                        >
                            {allowedAgents.map((opt) => {
                                const m = AGENT_WORKSPACE_META[opt.value as AnalyticsAgentId];
                                return (
                                    <option key={opt.value} value={opt.value}>
                                        {m?.shortName || opt.label}
                                    </option>
                                );
                            })}
                        </select>
                        <input
                            type="text"
                            value={quickTask}
                            onChange={(e) => setQuickTask(e.target.value)}
                            placeholder="Start a task with any agent… (e.g. Review open HubSpot deals)"
                            className="flex-1 min-w-0 bg-transparent px-3 py-2 text-[13.5px] text-foreground placeholder:text-foreground-muted focus:outline-none"
                        />
                        <button
                            type="submit"
                            disabled={!quickTask.trim()}
                            className="inline-flex items-center justify-center gap-1.5 rounded-xl bg-sky-600 px-4 py-2 text-[12.5px] font-semibold text-white hover:bg-sky-700 disabled:opacity-40 disabled:cursor-not-allowed transition-colors shrink-0"
                        >
                            Run <ArrowUp size={13} strokeWidth={2.5} />
                        </button>
                    </form>
                )}

                {error && (
                    <p className="text-xs text-rose-600 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3">
                        {error}
                    </p>
                )}

                {loading && visibleAgents.length === 0 ? (
                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
                        {[1, 2, 3, 4, 5, 6].map((i) => (
                            <div key={i} className="h-44 rounded-2xl border border-border bg-surface animate-pulse" />
                        ))}
                    </div>
                ) : visibleAgents.length === 0 ? (
                    <p className="text-sm text-foreground-muted text-center py-16">
                        No workspaces match your filter.
                    </p>
                ) : (
                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
                        {visibleAgents.map((agentId) => {
                            const meta = AGENT_WORKSPACE_META[agentId];
                            const Icon = meta.icon;
                            const stats = fleetMap.get(agentId);
                            const docCount = stats?.documentCount ?? 0;
                            const { slots, connectedCount } = buildAgentToolSlots(agentId, allConnections);
                            const pending = pendingByAgent.get(agentId) || 0;
                            const topTools = slots.slice(0, 3);

                            return (
                                <Link
                                    key={agentId}
                                    href={agentWorkspacePath(agentId)}
                                    className="group flex flex-col justify-between rounded-2xl border border-border bg-surface p-5 hover:border-sky-300 hover:shadow-[0_6px_24px_rgba(15,23,42,0.06)] transition-all"
                                >
                                    <div className="space-y-3">
                                        <div className="flex items-start justify-between gap-3">
                                            <div
                                                className="h-10 w-10 rounded-xl flex items-center justify-center shrink-0"
                                                style={{ backgroundColor: meta.accentMuted, color: meta.accent }}
                                            >
                                                <Icon size={19} />
                                            </div>
                                            {pending > 0 && (
                                                <span className="rounded-full bg-amber-100 text-amber-800 px-2 py-0.5 text-[10.5px] font-semibold tabular-nums">
                                                    {pending} approval{pending === 1 ? "" : "s"}
                                                </span>
                                            )}
                                        </div>

                                        <div>
                                            <h2 className="text-[15px] font-semibold text-foreground group-hover:text-sky-700 transition-colors">
                                                {meta.shortName}
                                            </h2>
                                            <p className="text-[12.5px] text-foreground-muted mt-0.5 line-clamp-2 leading-relaxed">
                                                {meta.tagline}
                                            </p>
                                        </div>

                                        {/* Real tool pills */}
                                        <div className="flex flex-wrap gap-1.5 pt-0.5">
                                            {topTools.map((t) => (
                                                <span
                                                    key={t.providerId}
                                                    className="inline-flex items-center gap-1.5 rounded-md border border-border bg-background px-2 py-0.5 text-[10.5px] font-medium text-foreground-muted"
                                                >
                                                    {t.connected && (
                                                        <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
                                                    )}
                                                    {t.shortName}
                                                </span>
                                            ))}
                                        </div>
                                    </div>

                                    {/* Real non-zero status footer */}
                                    <div className="mt-5 pt-3.5 border-t border-border/70 flex items-center justify-between gap-2 text-[11.5px]">
                                        <div className="flex items-center gap-2 text-foreground-muted tabular-nums min-w-0 truncate">
                                            {docCount > 0 && (
                                                <span>
                                                    {docCount} {docCount === 1 ? "doc" : "docs"}
                                                </span>
                                            )}
                                            {docCount > 0 && connectedCount > 0 && <span>·</span>}
                                            {connectedCount > 0 && (
                                                <span className="text-emerald-700 font-medium">
                                                    {connectedCount} live
                                                </span>
                                            )}
                                            {docCount === 0 && connectedCount === 0 && (
                                                <span>Ready to connect</span>
                                            )}
                                        </div>
                                        <span className="inline-flex items-center gap-1 font-semibold text-foreground group-hover:text-sky-600 shrink-0">
                                            Open
                                            <ArrowRight size={13} className="transition-transform group-hover:translate-x-0.5" />
                                        </span>
                                    </div>
                                </Link>
                            );
                        })}
                    </div>
                )}
            </div>
        </div>
    );
}
