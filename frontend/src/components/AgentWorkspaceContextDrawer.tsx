"use client";

import React, { useState } from "react";
import Link from "next/link";
import {
    FileText,
    Loader2,
    Plus,
    RefreshCw,
    Trash2,
    Upload,
    Zap,
} from "lucide-react";
import type { AgentTrigger } from "@/lib/agentTriggers";
import type { AgentThread, AgentToolSlot } from "@/lib/agentWorkspaceTools";
import { supportsManualSync } from "@/lib/integrationConnections";
import type { PortfolioFile } from "@/lib/agentWorkspaceKpis";
import { cn } from "@/lib/utils";

type Props = {
    agentName: string;
    accent: string;
    toolSlots: AgentToolSlot[];
    syncingId: string | null;
    onSyncConnection?: (connectionId: string) => void;
    onConnectTool: (providerId: string) => void;
    connectingProviderId: string | null;
    portfolio: PortfolioFile[];
    onOpenUpload: (initialFiles?: File[]) => void;
    triggers: AgentTrigger[];
    threads: AgentThread[];
    activeThreadId: string;
    onSelectThread: (threadId: string) => void;
    onNewThread: () => void;
    onDeleteThread: (threadId: string) => void;
};

export default function AgentWorkspaceContextDrawer({
    agentName,
    accent,
    toolSlots,
    syncingId,
    onSyncConnection,
    onConnectTool,
    connectingProviderId,
    portfolio,
    onOpenUpload,
    triggers,
    threads,
    activeThreadId,
    onSelectThread,
    onNewThread,
    onDeleteThread,
}: Props) {
    const [showAllTools, setShowAllTools] = useState(false);
    const [dropActive, setDropActive] = useState(false);

    const visibleTools = showAllTools ? toolSlots : toolSlots.slice(0, 4);
    const hiddenCount = Math.max(0, toolSlots.length - 4);
    const nonEmptyThreads = threads.filter((t) => t.messages.length > 0 || t.id === activeThreadId);

    return (
        <aside className="flex flex-col h-full min-h-0 overflow-y-auto border-l border-border bg-surface/55 divide-y divide-border/80">
            {/* TOOLS */}
            <section className="p-4 space-y-2.5">
                <div className="flex items-center justify-between">
                    <h3 className="text-[10px] font-bold uppercase tracking-[0.08em] text-foreground-muted">
                        Tools
                    </h3>
                    <Link href="/admin/integrations" className="text-[10px] font-medium text-sky-600 hover:underline">
                        All apps
                    </Link>
                </div>
                <div className="space-y-1.5">
                    {visibleTools.map((slot) => {
                        const isBusySync = slot.connection && syncingId === slot.connection.connectionId;
                        const isBusyConnect = connectingProviderId === slot.providerId;
                        const canSync =
                            slot.connected &&
                            slot.connection &&
                            onSyncConnection &&
                            supportsManualSync(slot.providerId);

                        return (
                            <div
                                key={`${slot.providerId}-${slot.connection?.connectionId || "rec"}`}
                                className="flex items-center justify-between gap-2 py-1"
                            >
                                <div className="flex items-center gap-2 min-w-0">
                                    <span
                                        className={cn(
                                            "h-1.5 w-1.5 rounded-full shrink-0",
                                            slot.connected ? "bg-emerald-500" : "bg-border-strong"
                                        )}
                                    />
                                    <span className="text-[12.5px] font-medium text-foreground truncate">
                                        {slot.shortName}
                                    </span>
                                </div>
                                {slot.connected ? (
                                    <div className="flex items-center gap-1.5 shrink-0">
                                        <span className="text-[10.5px] font-medium text-emerald-700 dark:text-emerald-400">
                                            Connected
                                        </span>
                                        {canSync && slot.connection && (
                                            <button
                                                type="button"
                                                onClick={() => onSyncConnection(slot.connection!.connectionId)}
                                                disabled={Boolean(isBusySync)}
                                                title="Sync now"
                                                aria-label={`Sync ${slot.shortName}`}
                                                className="p-1 rounded text-foreground-muted hover:text-foreground hover:bg-surface-2 disabled:opacity-40"
                                            >
                                                <RefreshCw size={11} className={isBusySync ? "animate-spin" : ""} />
                                            </button>
                                        )}
                                    </div>
                                ) : (
                                    <button
                                        type="button"
                                        onClick={() => onConnectTool(slot.providerId)}
                                        disabled={isBusyConnect}
                                        className="inline-flex items-center gap-1 rounded-md border border-border bg-surface px-2 py-0.5 text-[11px] font-medium text-foreground hover:bg-surface-2 transition-colors disabled:opacity-50 shrink-0"
                                    >
                                        {isBusyConnect && <Loader2 size={10} className="animate-spin" />}
                                        Connect
                                    </button>
                                )}
                            </div>
                        );
                    })}
                </div>
                {hiddenCount > 0 && (
                    <button
                        type="button"
                        onClick={() => setShowAllTools((v) => !v)}
                        className="text-[11px] font-medium text-foreground-muted hover:text-foreground"
                    >
                        {showAllTools ? "Show less" : `+${hiddenCount} more tools`}
                    </button>
                )}
            </section>

            {/* KNOWLEDGE */}
            <section className="p-4 space-y-2.5">
                <div className="flex items-center justify-between">
                    <h3 className="text-[10px] font-bold uppercase tracking-[0.08em] text-foreground-muted">
                        Knowledge
                    </h3>
                    <span className="text-[10.5px] text-foreground-muted tabular-nums">
                        {portfolio.length} {portfolio.length === 1 ? "doc" : "docs"}
                    </span>
                </div>

                <div
                    onDragOver={(e) => {
                        e.preventDefault();
                        setDropActive(true);
                    }}
                    onDragLeave={() => setDropActive(false)}
                    onDrop={(e) => {
                        e.preventDefault();
                        setDropActive(false);
                        const files = Array.from(e.dataTransfer.files || []);
                        if (files.length) onOpenUpload(files);
                    }}
                    onClick={() => onOpenUpload()}
                    role="button"
                    tabIndex={0}
                    onKeyDown={(e) => {
                        if (e.key === "Enter" || e.key === " ") {
                            e.preventDefault();
                            onOpenUpload();
                        }
                    }}
                    className={cn(
                        "rounded-lg border border-dashed px-3 py-3 text-center cursor-pointer transition-colors",
                        dropActive
                            ? "border-sky-500 bg-sky-50/70"
                            : "border-border-strong bg-background/70 hover:bg-surface-2/60"
                    )}
                >
                    <p className="inline-flex items-center gap-1.5 text-[11px] font-medium text-foreground-muted">
                        <Upload size={11} style={{ color: accent }} />
                        Drop PDF or add to {agentName}
                    </p>
                </div>

                {portfolio.length > 0 && (
                    <div className="space-y-1 pt-0.5">
                        {portfolio.slice(0, 3).map((f) => (
                            <Link
                                key={f.documentId}
                                href={`/documents/${f.documentId}/details`}
                                className="flex items-center gap-2 rounded-md px-1.5 py-1 text-[11.5px] text-foreground hover:bg-surface-2 transition-colors"
                            >
                                <FileText size={12} className="text-foreground-muted shrink-0" />
                                <span className="truncate">{f.filename}</span>
                            </Link>
                        ))}
                    </div>
                )}
            </section>

            {/* AUTOMATIONS */}
            <section className="p-4 space-y-2.5">
                <div className="flex items-center justify-between">
                    <h3 className="text-[10px] font-bold uppercase tracking-[0.08em] text-foreground-muted">
                        Automations
                    </h3>
                </div>
                {triggers.length === 0 ? (
                    <p className="text-[11.5px] text-foreground-muted">No triggers for {agentName} yet.</p>
                ) : (
                    <div className="space-y-1.5">
                        {triggers.slice(0, 3).map((tr) => (
                            <div key={tr.triggerId} className="flex items-center justify-between gap-2 text-[12px]">
                                <span className="truncate text-foreground font-medium inline-flex items-center gap-1.5 min-w-0">
                                    <Zap size={11} className="text-foreground-muted shrink-0" />
                                    <span className="truncate">{tr.name}</span>
                                </span>
                                <span
                                    className={cn(
                                        "shrink-0 rounded-full px-1.5 py-0.5 text-[9.5px] font-semibold",
                                        !tr.isActive
                                            ? "bg-surface-2 text-foreground-muted"
                                            : tr.shadowMode
                                              ? "bg-amber-100 text-amber-800 dark:bg-amber-500/20 dark:text-amber-300"
                                              : "bg-emerald-100 text-emerald-700 dark:bg-emerald-500/20 dark:text-emerald-300"
                                    )}
                                >
                                    {!tr.isActive ? "Paused" : tr.shadowMode ? "Shadow" : "Live"}
                                </span>
                            </div>
                        ))}
                    </div>
                )}
                <Link
                    href="/triggers"
                    className="inline-flex items-center gap-1 text-[11.5px] font-medium text-foreground-muted hover:text-foreground transition-colors"
                >
                    <Plus size={12} /> New trigger
                </Link>
            </section>

            {/* THREADS */}
            <section className="p-4 space-y-2">
                <h3 className="text-[10px] font-bold uppercase tracking-[0.08em] text-foreground-muted">
                    Threads
                </h3>
                <div className="space-y-0.5">
                    {nonEmptyThreads.slice(0, 6).map((thr) => {
                        const isActive = thr.id === activeThreadId;
                        return (
                            <div
                                key={thr.id}
                                className={cn(
                                    "group flex items-center gap-1 rounded-lg transition-colors",
                                    isActive ? "bg-surface-2/90" : "hover:bg-surface-2/50"
                                )}
                            >
                                <button
                                    type="button"
                                    onClick={() => onSelectThread(thr.id)}
                                    className={cn(
                                        "flex-1 min-w-0 text-left px-2 py-1.5 text-[12px] truncate",
                                        isActive ? "font-semibold text-foreground" : "text-foreground-muted hover:text-foreground"
                                    )}
                                >
                                    {thr.title}
                                </button>
                                {nonEmptyThreads.length > 1 && (
                                    <button
                                        type="button"
                                        onClick={() => onDeleteThread(thr.id)}
                                        aria-label="Delete thread"
                                        className="opacity-0 group-hover:opacity-100 p-1 mr-1 rounded text-foreground-muted hover:text-rose-600 transition-opacity"
                                    >
                                        <Trash2 size={11} />
                                    </button>
                                )}
                            </div>
                        );
                    })}
                </div>
                <button
                    type="button"
                    onClick={onNewThread}
                    className="inline-flex items-center gap-1 text-[11.5px] font-medium text-foreground-muted hover:text-foreground transition-colors pt-0.5"
                >
                    <Plus size={12} /> New thread
                </button>
            </section>
        </aside>
    );
}
