"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { AlertCircle, CheckCircle2, FileText, Loader2, Upload, X } from "lucide-react";
import { apiRequest } from "@/lib/apiClient";
import type { AnalyticsAgentId } from "@/lib/documentAgents";
import { cn } from "@/lib/utils";

type UploadItem = {
    id: string;
    name: string;
    size: number;
    status: "queued" | "uploading" | "processing" | "ready" | "duplicate" | "error";
    error?: string;
    documentId?: string;
};

type Props = {
    open: boolean;
    agentId: AnalyticsAgentId;
    agentName: string;
    accent: string;
    initialFiles?: File[] | null;
    onClose: () => void;
    onUploaded: () => void;
};

function formatBytes(bytes: number): string {
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

const ACCEPTED = ".pdf,.doc,.docx,.txt,.csv,.xls,.xlsx,.png,.jpg,.jpeg";

export default function AgentWorkspaceUploadModal({
    open,
    agentId,
    agentName,
    accent,
    initialFiles,
    onClose,
    onUploaded,
}: Props) {
    const [items, setItems] = useState<UploadItem[]>([]);
    const [dragging, setDragging] = useState(false);
    const [uploading, setUploading] = useState(false);
    const inputRef = useRef<HTMLInputElement>(null);
    const consumedInitialRef = useRef<File[] | null>(null);

    const uploadFiles = useCallback(
        async (fileList: File[]) => {
            if (!fileList.length) return;
            const entries: Array<{ file: File; id: string }> = fileList.map((file) => ({
                file,
                id: `up_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
            }));
            setItems((prev) => [
                ...entries.map((e) => ({
                    id: e.id,
                    name: e.file.name,
                    size: e.file.size,
                    status: "queued" as const,
                })),
                ...prev,
            ]);
            setUploading(true);
            let anySuccess = false;
            try {
                for (const entry of entries) {
                    setItems((prev) =>
                        prev.map((it) => (it.id === entry.id ? { ...it, status: "uploading" } : it))
                    );
                    try {
                        const form = new FormData();
                        form.append("file", entry.file);
                        form.append("phase3Agent", agentId);
                        const data = await apiRequest("/docs/documents", {
                            method: "POST",
                            body: form,
                            timeoutMs: 180_000,
                        });
                        const doc = data?.data?.document;
                        const failed = doc?.status === "failed" || Boolean(doc?.aiErrorMessage);
                        if (!failed) anySuccess = true;
                        setItems((prev) =>
                            prev.map((it) =>
                                it.id === entry.id
                                    ? {
                                          ...it,
                                          status: failed ? "error" : doc?.status === "ready" ? "ready" : "processing",
                                          documentId: doc?.documentId,
                                          error: doc?.aiErrorMessage || (failed ? "Processing failed" : undefined),
                                      }
                                    : it
                            )
                        );
                    } catch (err: unknown) {
                        const e = err as { status?: number; code?: string; message?: string };
                        const isDup =
                            e?.status === 409 ||
                            e?.code === "DUPLICATE_FILE" ||
                            e?.code === "DUPLICATE_CONTENT";
                        setItems((prev) =>
                            prev.map((it) =>
                                it.id === entry.id
                                    ? {
                                          ...it,
                                          status: isDup ? "duplicate" : "error",
                                          error: isDup ? "Already in vault" : e?.message || "Upload failed",
                                      }
                                    : it
                            )
                        );
                    }
                }
            } finally {
                setUploading(false);
                if (anySuccess) onUploaded();
            }
        },
        [agentId, onUploaded]
    );

    useEffect(() => {
        if (!open) {
            consumedInitialRef.current = null;
            return;
        }
        if (initialFiles && initialFiles.length > 0 && consumedInitialRef.current !== initialFiles) {
            consumedInitialRef.current = initialFiles;
            void uploadFiles(initialFiles);
        }
    }, [open, initialFiles, uploadFiles]);

    useEffect(() => {
        if (!open) return;
        const prevOverflow = document.body.style.overflow;
        document.body.style.overflow = "hidden";
        const onKey = (e: KeyboardEvent) => {
            if (e.key === "Escape" && !uploading) onClose();
        };
        document.addEventListener("keydown", onKey);
        return () => {
            document.body.style.overflow = prevOverflow;
            document.removeEventListener("keydown", onKey);
        };
    }, [open, uploading, onClose]);

    if (!open || typeof document === "undefined") return null;

    const handleClose = () => {
        if (uploading) return;
        setItems([]);
        onClose();
    };

    return createPortal(
        <div
            className="fixed inset-0 z-[200] flex items-center justify-center bg-slate-900/45 backdrop-blur-[4px] p-4"
            onClick={handleClose}
            role="dialog"
            aria-modal="true"
            aria-label={`Upload files to ${agentName}`}
        >
            <div
                className="w-full max-w-lg rounded-2xl border border-border bg-surface shadow-[0_24px_70px_-16px_rgba(15,23,42,0.32)] overflow-hidden animate-scale-in"
                onClick={(e) => e.stopPropagation()}
            >
                <div className="flex items-center justify-between px-5 py-4 border-b border-border/80">
                    <div>
                        <h2 className="text-[15px] font-semibold text-foreground tracking-tight">Upload to {agentName}</h2>
                        <p className="text-xs text-foreground-muted mt-0.5">
                            Files are tagged for {agentName} and indexed automatically.
                        </p>
                    </div>
                    <button
                        type="button"
                        onClick={handleClose}
                        disabled={uploading}
                        aria-label="Close upload dialog"
                        className="rounded-lg p-1.5 text-foreground-muted hover:text-foreground hover:bg-surface-2 disabled:opacity-40 transition-colors cursor-pointer"
                    >
                        <X size={16} />
                    </button>
                </div>

                <div className="p-5 space-y-4">
                    <div
                        onDragOver={(e) => {
                            e.preventDefault();
                            setDragging(true);
                        }}
                        onDragLeave={() => setDragging(false)}
                        onDrop={(e) => {
                            e.preventDefault();
                            setDragging(false);
                            const files = Array.from(e.dataTransfer.files || []);
                            if (files.length) void uploadFiles(files);
                        }}
                        onClick={() => inputRef.current?.click()}
                        className={cn(
                            "rounded-xl border border-dashed px-6 py-11 text-center cursor-pointer transition-all",
                            dragging
                                ? "border-sky-500 bg-sky-50/80 ring-2 ring-sky-200 dark:bg-sky-500/10"
                                : "border-border-strong/90 bg-background/55 hover:border-sky-300 hover:bg-sky-50/25"
                        )}
                    >
                        <input
                            ref={inputRef}
                            type="file"
                            multiple
                            accept={ACCEPTED}
                            className="hidden"
                            onChange={(e) => {
                                const files = Array.from(e.target.files || []);
                                e.target.value = "";
                                if (files.length) void uploadFiles(files);
                            }}
                        />
                        <div
                            className="h-11 w-11 rounded-2xl mx-auto flex items-center justify-center mb-3 shadow-xs"
                            style={{ backgroundColor: `${accent}16`, color: accent, border: `1px solid ${accent}28` }}
                        >
                            <Upload size={19} />
                        </div>
                        <p className="text-[14px] font-semibold text-foreground">Drop files here or click to browse</p>
                        <p className="text-[11.5px] text-foreground-muted mt-1">
                            PDF, DOCX, XLSX, CSV, TXT, PNG, JPG
                        </p>
                    </div>

                    {items.length > 0 && (
                        <div className="max-h-52 overflow-y-auto divide-y divide-border rounded-xl border border-border bg-background/70">
                            {items.map((it) => (
                                <div key={it.id} className="flex items-center gap-3 px-3.5 py-2.5 text-xs">
                                    <FileText size={14} className="text-foreground-muted shrink-0" />
                                    <div className="min-w-0 flex-1">
                                        <p className="font-medium text-foreground truncate">{it.name}</p>
                                        <p className="text-[10px] text-foreground-muted">
                                            {formatBytes(it.size)}
                                            {it.error ? ` · ${it.error}` : ""}
                                        </p>
                                    </div>
                                    <div className="shrink-0">
                                        {(it.status === "queued" || it.status === "uploading") && (
                                            <span className="inline-flex items-center gap-1 text-[10px] font-medium text-sky-700">
                                                <Loader2 size={12} className="animate-spin" /> Uploading
                                            </span>
                                        )}
                                        {it.status === "processing" && (
                                            <span className="inline-flex items-center gap-1 text-[10px] font-medium text-amber-700">
                                                <Loader2 size={12} className="animate-spin" /> Indexing
                                            </span>
                                        )}
                                        {it.status === "ready" && (
                                            <span className="inline-flex items-center gap-1 text-[10px] font-semibold text-emerald-700">
                                                <CheckCircle2 size={12} /> Ready
                                            </span>
                                        )}
                                        {it.status === "duplicate" && (
                                            <span className="text-[10px] font-medium text-foreground-muted">
                                                Duplicate
                                            </span>
                                        )}
                                        {it.status === "error" && (
                                            <span className="inline-flex items-center gap-1 text-[10px] font-semibold text-rose-600">
                                                <AlertCircle size={12} /> Error
                                            </span>
                                        )}
                                    </div>
                                </div>
                            ))}
                        </div>
                    )}
                </div>

                <div className="flex items-center justify-end gap-2 px-5 py-3.5 border-t border-border/80 bg-surface-2/35">
                    <button
                        type="button"
                        onClick={handleClose}
                        disabled={uploading}
                        className="rounded-lg border border-border bg-surface px-4 py-1.5 text-xs font-medium text-foreground hover:bg-surface-2 disabled:opacity-50 transition-colors cursor-pointer"
                    >
                        {items.length > 0 && !uploading ? "Done" : "Close"}
                    </button>
                </div>
            </div>
        </div>,
        document.body
    );
}
