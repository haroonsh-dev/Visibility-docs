"use client";

import React, { useState } from "react";
import {
    CheckCircle2,
    Clock,
    Code2,
    Loader2,
    ShieldAlert,
    XCircle,
} from "lucide-react";
import {
    approvePendingApproval,
    rejectPendingApproval,
    type PendingApprovalItem,
} from "@/lib/agentRuns";
import { cn } from "@/lib/utils";

type Props = {
    approval: PendingApprovalItem;
    compact?: boolean;
    onResolved?: (outcome: {
        action: "approved" | "rejected";
        approval: PendingApprovalItem;
        resumedReply?: string;
        resumedSteps?: Array<Record<string, unknown>>;
        nextApprovals?: PendingApprovalItem[];
    }) => void;
};

function formatExpiry(iso: string): string {
    const ms = new Date(iso).getTime() - Date.now();
    if (Number.isNaN(ms)) return "";
    if (ms <= 0) return "Expired";
    const mins = Math.floor(ms / 60_000);
    if (mins < 60) return `Expires in ${mins}m`;
    const hrs = Math.floor(mins / 60);
    return `Expires in ${hrs}h`;
}

const STATUS_BADGE: Record<string, string> = {
    pending: "bg-amber-500/12 text-amber-800 dark:text-amber-300 border-amber-500/30",
    executed: "bg-emerald-500/12 text-emerald-700 dark:text-emerald-300 border-emerald-500/30",
    rejected: "bg-red-500/12 text-red-700 dark:text-red-300 border-red-500/30",
    cancelled: "bg-surface-2 text-foreground-muted border-border",
    expired: "bg-surface-2 text-foreground-muted border-border",
    failed: "bg-red-500/12 text-red-700 dark:text-red-300 border-red-500/30",
};

export default function AgentApprovalCard({ approval, compact = false, onResolved }: Props) {
    const [status, setStatus] = useState(approval.status);
    const [editing, setEditing] = useState(false);
    const [jsonDraft, setJsonDraft] = useState(() =>
        JSON.stringify(approval.rawArgs || {}, null, 2)
    );
    const [notes, setNotes] = useState("");
    const [busy, setBusy] = useState<"approve" | "reject" | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [resultSummary, setResultSummary] = useState<string | null>(
        typeof approval.executionResult?.summary === "string"
            ? approval.executionResult.summary
            : approval.executionError || null
    );

    const isPending = status === "pending";

    const handleApprove = async () => {
        if (busy || !isPending) return;
        setError(null);
        let overrideArgs: Record<string, unknown> | undefined;
        if (editing) {
            try {
                const parsed = JSON.parse(jsonDraft);
                if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
                    setError("Payload must be a JSON object.");
                    return;
                }
                overrideArgs = parsed as Record<string, unknown>;
            } catch {
                setError("Invalid JSON in edited payload.");
                return;
            }
        }
        setBusy("approve");
        try {
            const res = await approvePendingApproval(approval.approvalId, {
                overrideArgs,
                notes: notes.trim() || undefined,
            });
            setStatus(res.approval?.status || "executed");
            const summary =
                typeof res.executionResult?.summary === "string"
                    ? res.executionResult.summary
                    : "Approved and executed.";
            setResultSummary(summary);
            onResolved?.({
                action: "approved",
                approval: res.approval,
                resumedReply: res.run?.reply,
                resumedSteps: res.run?.steps as unknown as Array<Record<string, unknown>>,
                nextApprovals: res.run?.pendingApprovals,
            });
        } catch (err: unknown) {
            const msg = err instanceof Error ? err.message : "Failed to approve action";
            setError(msg);
        } finally {
            setBusy(null);
        }
    };

    const handleReject = async () => {
        if (busy || !isPending) return;
        setError(null);
        setBusy("reject");
        try {
            const res = await rejectPendingApproval(
                approval.approvalId,
                notes.trim() || "Rejected by reviewer"
            );
            setStatus(res.approval?.status || "rejected");
            setResultSummary("Rejected — action was not executed.");
            onResolved?.({ action: "rejected", approval: res.approval });
        } catch (err: unknown) {
            const msg = err instanceof Error ? err.message : "Failed to reject action";
            setError(msg);
        } finally {
            setBusy(null);
        }
    };

    const previewEntries = Object.entries(approval.payloadPreview || {});

    return (
        <div
            className={cn(
                "rounded-xl border overflow-hidden transition-colors",
                isPending
                    ? "border-amber-500/40 bg-amber-500/5"
                    : "border-border bg-surface/60"
            )}
        >
            <div className={cn("flex items-start justify-between gap-2 border-b border-border/70", compact ? "px-3 py-2" : "px-4 py-3")}>
                <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-1.5 mb-1">
                        <span className="inline-flex items-center gap-1 text-[9px] font-bold uppercase tracking-wider px-1.5 py-0.5 rounded-full bg-red-500/12 text-red-700 dark:text-red-300">
                            <ShieldAlert size={10} />
                            Tier 3 · Approval
                        </span>
                        <span className="font-mono text-[9px] px-1.5 py-0.5 rounded-md bg-surface-2 text-foreground-muted">
                            {approval.toolName}
                        </span>
                        <span className="text-[9px] px-1.5 py-0.5 rounded-md bg-surface-2 text-foreground-muted">
                            {approval.agentId.replace("_agent", "")}
                        </span>
                    </div>
                    <p className={cn("font-semibold text-foreground", compact ? "text-xs" : "text-sm")}>
                        {approval.title}
                    </p>
                </div>
                <span
                    className={cn(
                        "shrink-0 rounded-full border px-2 py-0.5 text-[9px] font-bold uppercase",
                        STATUS_BADGE[status] || STATUS_BADGE.pending
                    )}
                >
                    {status}
                </span>
            </div>

            <div className={cn("space-y-2.5", compact ? "p-3" : "p-4")}>
                {!editing && previewEntries.length > 0 && (
                    <dl className="grid grid-cols-1 sm:grid-cols-2 gap-1.5 text-[11px]">
                        {previewEntries.map(([k, v]) => (
                            <div
                                key={k}
                                className="rounded-lg border border-border/70 bg-background/70 px-2.5 py-1.5"
                            >
                                <dt className="text-[9px] uppercase tracking-wider text-foreground-muted font-semibold">
                                    {k}
                                </dt>
                                <dd className="text-foreground break-words mt-0.5">
                                    {typeof v === "object" ? JSON.stringify(v) : String(v ?? "—")}
                                </dd>
                            </div>
                        ))}
                    </dl>
                )}

                {editing && (
                    <div>
                        <label className="block text-[10px] font-semibold text-foreground-muted mb-1">
                            Edit payload (JSON)
                        </label>
                        <textarea
                            value={jsonDraft}
                            onChange={(e) => setJsonDraft(e.target.value)}
                            rows={compact ? 5 : 7}
                            className="w-full rounded-lg border border-border bg-background p-2 font-mono text-[11px] text-foreground focus:outline-none focus:ring-2 focus:ring-accent/40"
                        />
                    </div>
                )}

                {isPending && (
                    <div className="space-y-2">
                        <input
                            type="text"
                            value={notes}
                            onChange={(e) => setNotes(e.target.value)}
                            placeholder="Optional reviewer note…"
                            className="w-full rounded-lg border border-border bg-background px-2.5 py-1.5 text-[11px] text-foreground placeholder:text-foreground-muted focus:outline-none focus:ring-2 focus:ring-accent/40"
                        />
                        <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="flex items-center gap-2">
                                <button
                                    type="button"
                                    onClick={() => setEditing((v) => !v)}
                                    className="inline-flex items-center gap-1 rounded-lg border border-border bg-background px-2 py-1 text-[10px] font-semibold text-foreground-muted hover:text-foreground hover:bg-surface-2 transition-colors"
                                >
                                    <Code2 size={11} />
                                    {editing ? "Preview" : "Edit payload"}
                                </button>
                                <span className="inline-flex items-center gap-1 text-[10px] text-foreground-muted">
                                    <Clock size={10} />
                                    {formatExpiry(approval.expiresAt)}
                                </span>
                            </div>
                            <div className="flex items-center gap-2">
                                <button
                                    type="button"
                                    disabled={busy !== null}
                                    onClick={() => void handleReject()}
                                    className="inline-flex items-center gap-1 rounded-lg border border-red-500/35 bg-red-500/10 px-2.5 py-1.5 text-[11px] font-semibold text-red-700 dark:text-red-300 hover:bg-red-500/20 disabled:opacity-50 transition-colors"
                                >
                                    {busy === "reject" ? (
                                        <Loader2 size={12} className="animate-spin" />
                                    ) : (
                                        <XCircle size={12} />
                                    )}
                                    Reject
                                </button>
                                <button
                                    type="button"
                                    disabled={busy !== null}
                                    onClick={() => void handleApprove()}
                                    className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-3 py-1.5 text-[11px] font-semibold text-white hover:bg-emerald-700 disabled:opacity-50 transition-colors"
                                >
                                    {busy === "approve" ? (
                                        <Loader2 size={12} className="animate-spin" />
                                    ) : (
                                        <CheckCircle2 size={12} />
                                    )}
                                    Approve &amp; Execute
                                </button>
                            </div>
                        </div>
                    </div>
                )}

                {!isPending && resultSummary && (
                    <p
                        className={cn(
                            "rounded-lg px-2.5 py-1.5 text-[11px] border",
                            status === "executed"
                                ? "border-emerald-500/25 bg-emerald-500/8 text-emerald-800 dark:text-emerald-300"
                                : "border-border bg-surface-2/60 text-foreground-muted"
                        )}
                    >
                        {resultSummary}
                    </p>
                )}

                {error && (
                    <p className="rounded-lg border border-red-500/30 bg-red-500/10 px-2.5 py-1.5 text-[11px] text-red-700 dark:text-red-300">
                        {error}
                    </p>
                )}
            </div>
        </div>
    );
}
