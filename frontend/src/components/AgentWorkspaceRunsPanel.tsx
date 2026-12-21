"use client";

import React, { useState } from "react";
import Link from "next/link";
import {
    Activity,
    CheckCircle2,
    Loader2,
    Play,
    Plus,
    RefreshCw,
    RotateCcw,
    ShieldCheck,
    Zap,
} from "lucide-react";
import AgentApprovalCard from "@/components/AgentApprovalCard";
import AgentStepTrace from "@/components/AgentStepTrace";
import {
    triggerUndoAction,
    type AgentRunItem,
    type PendingApprovalItem,
    type UndoActionItem,
} from "@/lib/agentRuns";
import { runAgentTriggerNow, type AgentTrigger } from "@/lib/agentTriggers";
import { cn } from "@/lib/utils";

type Props = {
    agentName: string;
    approvals: PendingApprovalItem[];
    runs: AgentRunItem[];
    undoActions: UndoActionItem[];
    triggers: AgentTrigger[];
    loading: boolean;
    onRefresh: () => void;
};

const RUN_STATUS_STYLE: Record<string, string> = {
    completed: "bg-emerald-500/12 text-emerald-700 dark:text-emerald-300",
    awaiting_approval: "bg-amber-500/15 text-amber-800 dark:text-amber-300",
    running: "bg-sky-500/12 text-sky-700 dark:text-sky-300",
    failed: "bg-rose-500/12 text-rose-700 dark:text-rose-300",
    cancelled: "bg-surface-2 text-foreground-muted",
    queued: "bg-surface-2 text-foreground-muted",
};

type Section = "all" | "approvals" | "runs" | "rules";

export default function AgentWorkspaceRunsPanel({
    agentName,
    approvals,
    runs,
    undoActions,
    triggers,
    loading,
    onRefresh,
}: Props) {
    const [section, setSection] = useState<Section>("all");
    const [undoingId, setUndoingId] = useState<string | null>(null);
    const [runningTriggerId, setRunningTriggerId] = useState<string | null>(null);
    const [notice, setNotice] = useState<{ tone: "ok" | "err"; text: string } | null>(null);

    const handleUndo = async (item: UndoActionItem) => {
        setUndoingId(item.undoId);
        setNotice(null);
        try {
            const res = await triggerUndoAction(item.undoId);
            setNotice({ tone: "ok", text: res?.message || `Reverted "${item.title}".` });
            onRefresh();
        } catch (err: unknown) {
            setNotice({ tone: "err", text: err instanceof Error ? err.message : "Undo failed." });
        } finally {
            setUndoingId(null);
        }
    };

    const handleRunTrigger = async (tr: AgentTrigger) => {
        setRunningTriggerId(tr.triggerId);
        setNotice(null);
        try {
            await runAgentTriggerNow(tr.triggerId, true);
            setNotice({ tone: "ok", text: `Ran "${tr.name}" in dry-run (Shadow) mode.` });
            onRefresh();
        } catch (err: unknown) {
            setNotice({ tone: "err", text: err instanceof Error ? err.message : "Failed to run trigger." });
        } finally {
            setRunningTriggerId(null);
        }
    };

    const showApprovals = section === "all" || section === "approvals";
    const showRuns = section === "all" || section === "runs";
    const showRules = section === "all" || section === "rules";

    const availableUndo = undoActions.filter((u) => u.status === "available");

    return (
        <div className="max-w-4xl mx-auto px-4 sm:px-6 py-6 space-y-6">
            <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex flex-wrap items-center gap-1.5">
                    {(
                        [
                            { id: "all", label: "Overview" },
                            { id: "approvals", label: `Approvals${approvals.length ? ` (${approvals.length})` : ""}` },
                            { id: "runs", label: `Runs (${runs.length})` },
                            { id: "rules", label: `Automations (${triggers.length})` },
                        ] as Array<{ id: Section; label: string }>
                    ).map((s) => (
                        <button
                            key={s.id}
                            type="button"
                            onClick={() => setSection(s.id)}
                            className={cn(
                                "rounded-lg px-3 py-1.5 text-xs font-medium transition-colors",
                                section === s.id
                                    ? "bg-sky-600/12 text-sky-700 font-semibold"
                                    : "text-foreground-muted hover:text-foreground hover:bg-surface-2"
                            )}
                        >
                            {s.label}
                        </button>
                    ))}
                </div>
                <div className="flex items-center gap-2">
                    <button
                        type="button"
                        onClick={onRefresh}
                        disabled={loading}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-surface px-3 py-1.5 text-xs font-medium text-foreground hover:bg-surface-2 disabled:opacity-50"
                    >
                        <RefreshCw size={12} className={loading ? "animate-spin" : ""} />
                        Refresh
                    </button>
                    <Link
                        href="/triggers"
                        className="inline-flex items-center gap-1.5 rounded-lg bg-sky-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-sky-700 transition-colors"
                    >
                        <Plus size={12} /> New trigger
                    </Link>
                </div>
            </div>

            {notice && (
                <div
                    className={cn(
                        "rounded-xl border px-4 py-2.5 text-xs font-medium flex items-center justify-between gap-2",
                        notice.tone === "ok"
                            ? "border-emerald-200 bg-emerald-50 text-emerald-800"
                            : "border-rose-200 bg-rose-50 text-rose-700"
                    )}
                >
                    <span>{notice.text}</span>
                    <button type="button" onClick={() => setNotice(null)} className="text-[11px] underline">
                        Dismiss
                    </button>
                </div>
            )}

            {/* Pending Approvals */}
            {showApprovals && (
                <section className="space-y-2.5">
                    <div className="flex items-center justify-between">
                        <h3 className="text-xs font-semibold uppercase tracking-wider text-foreground-muted inline-flex items-center gap-1.5">
                            <ShieldCheck size={13} /> Pending approvals
                        </h3>
                        <Link href="/approvals" className="text-xs font-medium text-sky-600 hover:underline">
                            Open full inbox
                        </Link>
                    </div>
                    {approvals.length === 0 ? (
                        <div className="rounded-xl border border-border bg-surface px-4 py-5 flex items-center gap-2.5 text-xs text-foreground-muted">
                            <CheckCircle2 size={15} className="text-emerald-500 shrink-0" />
                            No pending approvals for {agentName}.
                        </div>
                    ) : (
                        <div className="space-y-3">
                            {approvals.map((apr) => (
                                <AgentApprovalCard
                                    key={apr.approvalId}
                                    approval={apr}
                                    onResolved={() => onRefresh()}
                                />
                            ))}
                        </div>
                    )}
                </section>
            )}

            {/* Reversible / Undo */}
            {showRuns && availableUndo.length > 0 && (
                <section className="space-y-2.5">
                    <h3 className="text-xs font-semibold uppercase tracking-wider text-foreground-muted inline-flex items-center gap-1.5">
                        <RotateCcw size={13} /> Reversible actions
                    </h3>
                    <div className="rounded-xl border border-border bg-surface divide-y divide-border overflow-hidden">
                        {availableUndo.map((u) => (
                            <div key={u.undoId} className="px-4 py-3 flex items-center justify-between gap-3">
                                <div className="min-w-0">
                                    <p className="text-xs font-semibold text-foreground truncate">{u.title}</p>
                                    <p className="text-[11px] text-foreground-muted truncate mt-0.5">
                                        {u.summary} · <span className="font-mono">{u.toolName}</span>
                                    </p>
                                </div>
                                <button
                                    type="button"
                                    disabled={undoingId === u.undoId}
                                    onClick={() => void handleUndo(u)}
                                    className="inline-flex items-center gap-1 rounded-lg border border-border bg-background px-2.5 py-1 text-[11px] font-semibold text-foreground hover:bg-surface-2 disabled:opacity-50 shrink-0"
                                >
                                    {undoingId === u.undoId ? (
                                        <Loader2 size={11} className="animate-spin" />
                                    ) : (
                                        <RotateCcw size={11} />
                                    )}
                                    Undo
                                </button>
                            </div>
                        ))}
                    </div>
                </section>
            )}

            {/* Automations / Triggers */}
            {showRules && (
                <section className="space-y-2.5">
                    <h3 className="text-xs font-semibold uppercase tracking-wider text-foreground-muted inline-flex items-center gap-1.5">
                        <Zap size={13} /> Automations
                    </h3>
                    {triggers.length === 0 ? (
                        <div className="rounded-xl border border-border bg-surface px-4 py-6 text-center space-y-2">
                            <p className="text-xs text-foreground-muted">
                                No automated rules configured for {agentName} yet.
                            </p>
                            <Link href="/triggers" className="text-xs font-semibold text-sky-600 hover:underline">
                                Browse starter templates
                            </Link>
                        </div>
                    ) : (
                        <div className="rounded-xl border border-border bg-surface divide-y divide-border overflow-hidden">
                            {triggers.map((tr) => (
                                <div key={tr.triggerId} className="px-4 py-3 flex flex-wrap items-center justify-between gap-3">
                                    <div className="min-w-0 flex-1">
                                        <div className="flex flex-wrap items-center gap-2">
                                            <p className="text-[13px] font-semibold text-foreground truncate">{tr.name}</p>
                                            <span
                                                className={cn(
                                                    "rounded-full px-2 py-0.5 text-[10px] font-semibold",
                                                    !tr.isActive
                                                        ? "bg-surface-2 text-foreground-muted"
                                                        : tr.shadowMode
                                                          ? "bg-amber-100 text-amber-800"
                                                          : "bg-emerald-100 text-emerald-700"
                                                )}
                                            >
                                                {!tr.isActive ? "Paused" : tr.shadowMode ? "Shadow Mode" : "Live"}
                                            </span>
                                        </div>
                                        <p className="text-[11px] text-foreground-muted mt-0.5 truncate">
                                            {tr.description || tr.goalPrompt}
                                        </p>
                                    </div>
                                    <button
                                        type="button"
                                        disabled={runningTriggerId === tr.triggerId}
                                        onClick={() => void handleRunTrigger(tr)}
                                        className="inline-flex items-center gap-1 rounded-lg border border-border bg-background px-2.5 py-1 text-[11px] font-medium text-foreground hover:bg-surface-2 disabled:opacity-50 shrink-0"
                                    >
                                        {runningTriggerId === tr.triggerId ? (
                                            <Loader2 size={11} className="animate-spin" />
                                        ) : (
                                            <Play size={11} />
                                        )}
                                        Dry run
                                    </button>
                                </div>
                            ))}
                        </div>
                    )}
                </section>
            )}

            {/* Recent Runs */}
            {showRuns && (
                <section className="space-y-2.5">
                    <h3 className="text-xs font-semibold uppercase tracking-wider text-foreground-muted inline-flex items-center gap-1.5">
                        <Activity size={13} /> Recent runs
                    </h3>
                    {runs.length === 0 ? (
                        <div className="rounded-xl border border-border bg-surface px-4 py-6 text-center text-xs text-foreground-muted">
                            No Action Mode runs recorded for {agentName} yet. Run a prompt in the Agent tab to see full traces here.
                        </div>
                    ) : (
                        <div className="space-y-2.5">
                            {runs.slice(0, 15).map((run) => (
                                <div key={run.runId} className="rounded-xl border border-border bg-surface p-4 space-y-2">
                                    <div className="flex flex-wrap items-start justify-between gap-2">
                                        <div className="min-w-0 flex-1">
                                            <p className="text-[13px] font-semibold text-foreground">{run.goal}</p>
                                            <p className="text-[10.5px] text-foreground-muted mt-0.5 tabular-nums">
                                                {new Date(run.createdAt).toLocaleString()} · {run.triggerType}
                                            </p>
                                        </div>
                                        <span
                                            className={cn(
                                                "shrink-0 rounded-full px-2 py-0.5 text-[10px] font-semibold capitalize",
                                                RUN_STATUS_STYLE[run.status] || RUN_STATUS_STYLE.queued
                                            )}
                                        >
                                            {run.status.replace(/_/g, " ")}
                                        </span>
                                    </div>
                                    {run.error && (
                                        <p className="rounded-lg bg-rose-50 border border-rose-200 px-3 py-1.5 text-[11px] text-rose-700">
                                            {run.error}
                                        </p>
                                    )}
                                    {run.steps && run.steps.length > 0 && (
                                        <AgentStepTrace steps={run.steps} runId={run.runId} />
                                    )}
                                </div>
                            ))}
                        </div>
                    )}
                </section>
            )}
        </div>
    );
}
