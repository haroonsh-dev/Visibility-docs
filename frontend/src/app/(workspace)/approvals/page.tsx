"use client";

import React, { useCallback, useEffect, useState } from "react";
import {
    Activity,
    CheckCircle2,
    Loader2,
    RefreshCw,
    RotateCcw,
    ShieldCheck,
    XCircle,
} from "lucide-react";
import AgentApprovalCard from "@/components/AgentApprovalCard";
import AgentStepTrace from "@/components/AgentStepTrace";
import {
    fetchAgentRuns,
    fetchApprovals,
    fetchUndoActions,
    triggerUndoAction,
    type AgentRunItem,
    type PendingApprovalItem,
    type UndoActionItem,
} from "@/lib/agentRuns";
import { cn } from "@/lib/utils";

type TabId = "pending" | "executed" | "rejected" | "runs" | "undo";

const TABS: Array<{ id: TabId; label: string; icon: React.ElementType }> = [
    { id: "pending", label: "Pending", icon: ShieldCheck },
    { id: "executed", label: "Executed", icon: CheckCircle2 },
    { id: "rejected", label: "Rejected / Expired", icon: XCircle },
    { id: "runs", label: "Agent Runs", icon: Activity },
    { id: "undo", label: "Reversible / Undo", icon: RotateCcw },
];

const RUN_STATUS_STYLE: Record<string, string> = {
    completed: "bg-emerald-500/12 text-emerald-700 dark:text-emerald-300",
    awaiting_approval: "bg-amber-500/12 text-amber-800 dark:text-amber-300",
    running: "bg-sky-500/12 text-sky-700 dark:text-sky-300",
    failed: "bg-red-500/12 text-red-700 dark:text-red-300",
    cancelled: "bg-surface-2 text-foreground-muted",
    queued: "bg-surface-2 text-foreground-muted",
};

export default function ApprovalsInboxPage() {
    const [tab, setTab] = useState<TabId>("pending");
    const [approvals, setApprovals] = useState<PendingApprovalItem[]>([]);
    const [runs, setRuns] = useState<AgentRunItem[]>([]);
    const [undoActions, setUndoActions] = useState<UndoActionItem[]>([]);
    const [undoingId, setUndoingId] = useState<string | null>(null);
    const [undoNotice, setUndoNotice] = useState<string | null>(null);
    const [pendingCount, setPendingCount] = useState<number>(0);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState<string | null>(null);

    const load = useCallback(async () => {
        setLoading(true);
        setError(null);
        try {
            if (tab === "runs") {
                const [runRows, pendRows] = await Promise.all([
                    fetchAgentRuns(),
                    fetchApprovals("pending"),
                ]);
                setRuns(runRows);
                setPendingCount(pendRows.length);
            } else if (tab === "undo") {
                const [undoRows, pendRows] = await Promise.all([
                    fetchUndoActions("all"),
                    fetchApprovals("pending"),
                ]);
                setUndoActions(undoRows);
                setPendingCount(pendRows.length);
            } else {
                const rows = await fetchApprovals(tab);
                setApprovals(rows);
                if (tab === "pending") setPendingCount(rows.length);
            }
        } catch (err: unknown) {
            setError(err instanceof Error ? err.message : "Failed to load approvals");
        } finally {
            setLoading(false);
        }
    }, [tab]);

    const handleUndo = async (item: UndoActionItem) => {
        setUndoingId(item.undoId);
        setError(null);
        setUndoNotice(null);
        try {
            const res = await triggerUndoAction(item.undoId);
            setUndoNotice(res.message || `Reverted "${item.title}".`);
            await load();
        } catch (err: unknown) {
            setError(err instanceof Error ? err.message : "Undo failed.");
        } finally {
            setUndoingId(null);
        }
    };

    useEffect(() => {
        let cancelled = false;
        (async () => {
            try {
                if (tab === "runs") {
                    const [runRows, pendRows] = await Promise.all([
                        fetchAgentRuns(),
                        fetchApprovals("pending"),
                    ]);
                    if (!cancelled) {
                        setRuns(runRows);
                        setPendingCount(pendRows.length);
                        setError(null);
                    }
                } else if (tab === "undo") {
                    const [undoRows, pendRows] = await Promise.all([
                        fetchUndoActions("all"),
                        fetchApprovals("pending"),
                    ]);
                    if (!cancelled) {
                        setUndoActions(undoRows);
                        setPendingCount(pendRows.length);
                        setError(null);
                    }
                } else {
                    const rows = await fetchApprovals(tab);
                    if (!cancelled) {
                        setApprovals(rows);
                        if (tab === "pending") setPendingCount(rows.length);
                        setError(null);
                    }
                }
            } catch (err: unknown) {
                if (!cancelled) setError(err instanceof Error ? err.message : "Failed to load approvals");
            } finally {
                if (!cancelled) setLoading(false);
            }
        })();
        return () => {
            cancelled = true;
        };
    }, [tab]);

    return (
        <div className="max-w-5xl mx-auto px-4 sm:px-6 lg:px-8 py-6 space-y-5">
            <header className="flex flex-wrap items-start justify-between gap-4">
                <div>
                    <div className="inline-flex items-center gap-2 text-[10px] font-bold uppercase tracking-[0.14em] text-accent">
                        <ShieldCheck size={13} />
                        Human-in-the-Loop Governance
                    </div>
                    <h1 className="text-2xl font-bold text-foreground mt-1">Approval Inbox</h1>
                    <p className="text-xs text-foreground-muted mt-1 max-w-2xl">
                        Review, edit payloads, approve, or reject Tier-3 actions proposed by your AI
                        agents before they execute, and inspect durable step-by-step run traces.
                    </p>
                </div>
                <button
                    type="button"
                    onClick={() => void load()}
                    disabled={loading}
                    className="btn-secondary rounded-xl px-3 py-2 text-xs font-semibold inline-flex items-center gap-1.5 disabled:opacity-50"
                >
                    <RefreshCw size={13} className={loading ? "animate-spin" : ""} />
                    Refresh
                </button>
            </header>

            <div className="flex flex-wrap gap-1.5 p-1 rounded-xl border border-border bg-surface/50 w-fit">
                {TABS.map(({ id, label, icon: Icon }) => {
                    const active = tab === id;
                    return (
                        <button
                            key={id}
                            type="button"
                            onClick={() => setTab(id)}
                            className={cn(
                                "inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition-colors",
                                active
                                    ? "bg-accent-muted text-accent shadow-sm"
                                    : "text-foreground-muted hover:text-foreground"
                            )}
                        >
                            <Icon size={13} />
                            {label}
                            {id === "pending" && pendingCount > 0 && (
                                <span className="rounded-full bg-amber-500 text-white px-1.5 py-0.5 text-[9px] font-bold leading-none tabular-nums">
                                    {pendingCount}
                                </span>
                            )}
                        </button>
                    );
                })}
            </div>

            {error && (
                <div className="rounded-xl border border-red-500/30 bg-red-500/10 px-4 py-3 text-xs text-red-700 dark:text-red-300">
                    {error}
                </div>
            )}
            {undoNotice && (
                <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-4 py-3 text-xs text-emerald-800 dark:text-emerald-300">
                    {undoNotice}
                </div>
            )}

            {loading ? (
                <div className="py-16 flex items-center justify-center text-foreground-muted gap-2 text-xs">
                    <Loader2 size={16} className="animate-spin" />
                    Loading…
                </div>
            ) : tab === "runs" ? (
                runs.length === 0 ? (
                    <div className="rounded-2xl border border-dashed border-border py-14 text-center text-xs text-foreground-muted">
                        No agent runs yet. Toggle <strong>Action Mode</strong> inside any Agent Workspace chat to start a run.
                    </div>
                ) : (
                    <div className="space-y-3">
                        {runs.map((run) => (
                            <div
                                key={run.runId}
                                className="rounded-2xl border border-border bg-surface/40 p-4 space-y-2"
                            >
                                <div className="flex flex-wrap items-start justify-between gap-2">
                                    <div className="min-w-0 flex-1">
                                        <div className="flex flex-wrap items-center gap-2 mb-1">
                                            <span className="font-mono text-[10px] text-foreground-muted">
                                                {run.runId}
                                            </span>
                                            <span className="text-[10px] rounded-md bg-surface-2 px-1.5 py-0.5 text-foreground-muted">
                                                {run.agentId}
                                            </span>
                                            {typeof run.metadata?.provider === "string" && (
                                                <span className="text-[10px] rounded-md bg-surface-2 px-1.5 py-0.5 text-foreground-muted">
                                                    {run.metadata.provider}
                                                    {typeof run.metadata?.model === "string"
                                                        ? ` / ${run.metadata.model}`
                                                        : ""}
                                                </span>
                                            )}
                                        </div>
                                        <p className="text-sm font-semibold text-foreground">{run.goal}</p>
                                    </div>
                                    <span
                                        className={cn(
                                            "rounded-full px-2.5 py-0.5 text-[10px] font-bold uppercase shrink-0",
                                            RUN_STATUS_STYLE[run.status] || "bg-surface-2 text-foreground-muted"
                                        )}
                                    >
                                        {run.status.replace("_", " ")}
                                    </span>
                                </div>
                                {run.error && (
                                    <p className="rounded-lg bg-red-500/10 border border-red-500/20 px-2.5 py-1.5 text-[11px] text-red-700 dark:text-red-300">
                                        {run.error}
                                    </p>
                                )}
                                <AgentStepTrace steps={run.steps || []} runId={run.runId} />
                            </div>
                        ))}
                    </div>
                )
            ) : tab === "undo" ? (
                undoActions.length === 0 ? (
                    <div className="rounded-2xl border border-dashed border-border py-14 text-center text-xs text-foreground-muted">
                        No reversible Tier-2 actions recorded yet. Draft ERP bills, draft POs, legal redline exports, renewal reminders, and workflow approvals appear here for 7 days.
                    </div>
                ) : (
                    <div className="space-y-3">
                        {undoActions.map((item) => {
                            const canUndo = item.status === "available";
                            return (
                                <div
                                    key={item.undoId}
                                    className="rounded-2xl border border-border bg-surface/40 p-4 flex flex-wrap items-start justify-between gap-3"
                                >
                                    <div className="min-w-0 flex-1 space-y-1">
                                        <div className="flex flex-wrap items-center gap-2">
                                            <span className="font-mono text-[10px] text-foreground-muted">
                                                {item.toolName}
                                            </span>
                                            <span className="text-[10px] rounded-md bg-surface-2 px-1.5 py-0.5 text-foreground-muted">
                                                {item.agentId}
                                            </span>
                                            <span
                                                className={cn(
                                                    "rounded-full px-2 py-0.5 text-[10px] font-bold uppercase",
                                                    item.status === "available"
                                                        ? "bg-sky-500/12 text-sky-700 dark:text-sky-300"
                                                        : item.status === "undone"
                                                          ? "bg-emerald-500/12 text-emerald-700 dark:text-emerald-300"
                                                          : "bg-red-500/12 text-red-700 dark:text-red-300"
                                                )}
                                            >
                                                {item.status}
                                            </span>
                                        </div>
                                        <p className="text-sm font-semibold text-foreground">{item.title}</p>
                                        {item.summary && (
                                            <p className="text-xs text-foreground-muted">{item.summary}</p>
                                        )}
                                        {item.undoResult && (
                                            <p className="text-xs text-emerald-700 dark:text-emerald-300">
                                                Reverted: {item.undoResult}
                                            </p>
                                        )}
                                        {item.undoError && (
                                            <p className="text-xs text-red-700 dark:text-red-300">
                                                Undo error: {item.undoError}
                                            </p>
                                        )}
                                    </div>
                                    {canUndo && (
                                        <button
                                            type="button"
                                            disabled={undoingId === item.undoId}
                                            onClick={() => void handleUndo(item)}
                                            className="inline-flex items-center gap-1.5 rounded-lg border border-rose-300 bg-rose-50 px-3 py-1.5 text-xs font-semibold text-rose-800 hover:bg-rose-100 disabled:opacity-50"
                                        >
                                            {undoingId === item.undoId ? (
                                                <Loader2 size={12} className="animate-spin" />
                                            ) : (
                                                <RotateCcw size={12} />
                                            )}
                                            Undo Action
                                        </button>
                                    )}
                                </div>
                            );
                        })}
                    </div>
                )
            ) : approvals.length === 0 ? (
                <div className="rounded-2xl border border-dashed border-border py-14 text-center text-xs text-foreground-muted">
                    {tab === "pending"
                        ? "All clear — no Tier-3 actions are waiting for your approval."
                        : `No ${tab} approvals found.`}
                </div>
            ) : (
                <div className="space-y-3">
                    {approvals.map((a) => (
                        <AgentApprovalCard
                            key={a.approvalId}
                            approval={a}
                            onResolved={() => void load()}
                        />
                    ))}
                </div>
            )}
        </div>
    );
}
