"use client";

import React, { Suspense, useEffect, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import {
    AlertTriangle,
    CheckCircle2,
    Loader2,
    ShieldAlert,
    XCircle,
} from "lucide-react";

type PreviewPayload = {
    action: "approve" | "reject";
    approval: {
        approvalId: string;
        runId: string;
        agentId: string;
        toolName: string;
        riskTier: string;
        title: string;
        payloadPreview: Record<string, unknown>;
        status: string;
        expiresAt: string;
        decisionNotes?: string | null;
        decidedAt?: string | null;
    };
};

const API_BASE = (process.env.NEXT_PUBLIC_API_URL || "/api").replace(/\/$/, "");

function RespondContent() {
    const searchParams = useSearchParams();
    const token = searchParams.get("token") || "";

    const [loading, setLoading] = useState(true);
    const [submitting, setSubmitting] = useState(false);
    const [preview, setPreview] = useState<PreviewPayload | null>(null);
    const [notes, setNotes] = useState("");
    const [error, setError] = useState<string | null>(null);
    const [doneMessage, setDoneMessage] = useState<string | null>(null);

    useEffect(() => {
        if (!token) return;
        let cancelled = false;
        (async () => {
            try {
                const res = await fetch(
                    `${API_BASE}/docs/approvals/callbacks/email/preview?token=${encodeURIComponent(token)}`
                );
                const json = await res.json();
                if (!res.ok || !json?.success) {
                    throw new Error(json?.message || "Invalid or expired approval link.");
                }
                if (!cancelled) setPreview(json.data as PreviewPayload);
            } catch (err: unknown) {
                if (!cancelled) {
                    setError(err instanceof Error ? err.message : "Could not load approval details.");
                }
            } finally {
                if (!cancelled) setLoading(false);
            }
        })();
        return () => {
            cancelled = true;
        };
    }, [token]);

    const handleConfirm = async () => {
        if (!token || !preview || submitting) return;
        setSubmitting(true);
        setError(null);
        try {
            const res = await fetch(`${API_BASE}/docs/approvals/callbacks/email/respond`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ token, notes: notes.trim() || undefined }),
            });
            const json = await res.json();
            if (!res.ok || !json?.success) {
                throw new Error(json?.message || "Failed to submit approval decision.");
            }
            setDoneMessage(
                preview.action === "approve"
                    ? json?.data?.executionSummary || "Action approved and executed successfully."
                    : "Action rejected. The paused agent run will not execute it."
            );
            setPreview((prev) =>
                prev
                    ? {
                          ...prev,
                          approval: {
                              ...prev.approval,
                              status: preview.action === "approve" ? "executed" : "rejected",
                          },
                      }
                    : prev
            );
        } catch (err: unknown) {
            setError(err instanceof Error ? err.message : "Could not submit decision.");
        } finally {
            setSubmitting(false);
        }
    };

    const isApprove = preview?.action === "approve";
    const isPending = preview?.approval.status === "pending";
    const effectiveLoading = Boolean(token) && loading;
    const displayError = !token ? "Missing approval token in URL." : error;

    return (
        <div className="min-h-screen bg-slate-50 flex items-center justify-center p-4">
            <div className="w-full max-w-xl rounded-2xl border border-slate-200 bg-white shadow-sm p-6 sm:p-8 space-y-5">
                <div className="flex items-start gap-3">
                    <div className="rounded-xl bg-amber-100 text-amber-700 p-2.5 shrink-0">
                        <ShieldAlert size={20} />
                    </div>
                    <div className="min-w-0">
                        <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                            Visibility Docs AI · Signed Action Approval
                        </p>
                        <h1 className="text-lg font-bold text-slate-900 mt-0.5">
                            {effectiveLoading
                                ? "Loading approval request…"
                                : preview
                                  ? preview.approval.title
                                  : "Approval Link"}
                        </h1>
                    </div>
                </div>

                {effectiveLoading && (
                    <div className="flex items-center gap-2 text-sm text-slate-600 py-4">
                        <Loader2 size={16} className="animate-spin" />
                        Verifying signed link…
                    </div>
                )}

                {displayError && (
                    <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700 flex items-start gap-2">
                        <AlertTriangle size={16} className="shrink-0 mt-0.5" />
                        <span>{displayError}</span>
                    </div>
                )}

                {doneMessage && (
                    <div
                        className={`rounded-xl border px-4 py-3 text-sm flex items-start gap-2 ${
                            isApprove
                                ? "border-emerald-200 bg-emerald-50 text-emerald-800"
                                : "border-slate-200 bg-slate-100 text-slate-800"
                        }`}
                    >
                        {isApprove ? (
                            <CheckCircle2 size={16} className="shrink-0 mt-0.5" />
                        ) : (
                            <XCircle size={16} className="shrink-0 mt-0.5" />
                        )}
                        <span>{doneMessage}</span>
                    </div>
                )}

                {preview && !effectiveLoading && (
                    <div className="space-y-4">
                        <div className="grid grid-cols-2 gap-3 text-xs">
                            <div className="rounded-lg bg-slate-50 border border-slate-200 p-2.5">
                                <p className="text-slate-500 font-medium">Agent</p>
                                <p className="font-mono font-semibold text-slate-900 mt-0.5">
                                    {preview.approval.agentId}
                                </p>
                            </div>
                            <div className="rounded-lg bg-slate-50 border border-slate-200 p-2.5">
                                <p className="text-slate-500 font-medium">Tool</p>
                                <p className="font-mono font-semibold text-slate-900 mt-0.5 break-all">
                                    {preview.approval.toolName}
                                </p>
                            </div>
                            <div className="rounded-lg bg-slate-50 border border-slate-200 p-2.5">
                                <p className="text-slate-500 font-medium">Status</p>
                                <p className="font-semibold uppercase text-slate-900 mt-0.5">
                                    {preview.approval.status}
                                </p>
                            </div>
                            <div className="rounded-lg bg-slate-50 border border-slate-200 p-2.5">
                                <p className="text-slate-500 font-medium">Expires</p>
                                <p className="text-slate-900 mt-0.5">
                                    {new Date(preview.approval.expiresAt).toLocaleString()}
                                </p>
                            </div>
                        </div>

                        <div>
                            <p className="text-xs font-semibold text-slate-700 mb-1.5">
                                Payload Preview
                            </p>
                            <pre className="rounded-xl bg-slate-900 text-slate-100 p-3 text-xs overflow-x-auto max-h-60">
                                {JSON.stringify(preview.approval.payloadPreview, null, 2)}
                            </pre>
                        </div>

                        {isPending && !doneMessage && (
                            <>
                                <label className="block space-y-1 text-xs font-medium text-slate-700">
                                    Optional Reviewer Notes
                                    <textarea
                                        rows={2}
                                        value={notes}
                                        onChange={(e) => setNotes(e.target.value)}
                                        placeholder="Add context for the audit log…"
                                        className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 outline-none focus:border-sky-600"
                                    />
                                </label>

                                <div className="flex flex-wrap items-center gap-3 pt-1">
                                    <button
                                        type="button"
                                        disabled={submitting}
                                        onClick={() => void handleConfirm()}
                                        className={`inline-flex items-center gap-2 rounded-xl px-4 py-2.5 text-sm font-semibold text-white cursor-pointer disabled:opacity-60 ${
                                            isApprove
                                                ? "bg-emerald-700 hover:bg-emerald-800"
                                                : "bg-red-700 hover:bg-red-800"
                                        }`}
                                    >
                                        {submitting && <Loader2 size={14} className="animate-spin" />}
                                        {isApprove ? "Confirm Approve & Execute" : "Confirm Reject"}
                                    </button>
                                    <Link
                                        href="/approvals"
                                        className="rounded-xl border border-slate-300 px-4 py-2.5 text-sm font-semibold text-slate-700 hover:bg-slate-100"
                                    >
                                        Open Approvals Inbox
                                    </Link>
                                </div>
                            </>
                        )}

                        {(!isPending || doneMessage) && (
                            <div className="pt-1">
                                <Link
                                    href="/approvals"
                                    className="inline-flex items-center rounded-xl border border-slate-300 px-4 py-2 text-sm font-semibold text-slate-800 hover:bg-slate-100"
                                >
                                    Go to Approvals Inbox
                                </Link>
                            </div>
                        )}
                    </div>
                )}
            </div>
        </div>
    );
}

export default function ApprovalRespondPage() {
    return (
        <Suspense
            fallback={
                <div className="min-h-screen flex items-center justify-center bg-slate-50 text-slate-600 text-sm">
                    Loading…
                </div>
            }
        >
            <RespondContent />
        </Suspense>
    );
}
