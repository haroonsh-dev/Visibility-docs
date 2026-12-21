"use client";

import React from "react";
import { Download, FileText, NotebookPen, X } from "lucide-react";
import ChatAgentVisuals from "@/components/ChatAgentVisuals";
import WorkspaceChatMarkdown from "@/components/WorkspaceChatMarkdown";
import { downloadVisualsCsv } from "@/lib/analyticsExport";
import type { ChatVisualSpec } from "@/types/chatVisuals";

export type WorkspaceArtifact = {
    id: string;
    title: string;
    kind: "visuals" | "markdown";
    visuals?: ChatVisualSpec[];
    markdown?: string;
    createdAt: string;
};

type Props = {
    artifact: WorkspaceArtifact;
    notionConnected: boolean;
    onSaveToNotion?: (artifact: WorkspaceArtifact) => void;
    onClose: () => void;
};

export default function AgentWorkspaceArtifactPane({
    artifact,
    notionConnected,
    onSaveToNotion,
    onClose,
}: Props) {
    const visuals = artifact.visuals || [];

    return (
        <aside className="flex flex-col h-full min-h-0 bg-background/70 border-l border-border">
            <div className="shrink-0 flex items-center justify-between gap-2 px-4 py-3 border-b border-border bg-surface">
                <div className="flex items-center gap-2 min-w-0">
                    <FileText size={15} className="text-sky-600 shrink-0" />
                    <h3 className="text-[13px] font-semibold text-foreground truncate">{artifact.title}</h3>
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                    {notionConnected && onSaveToNotion && (
                        <button
                            type="button"
                            onClick={() => onSaveToNotion(artifact)}
                            className="inline-flex items-center gap-1 rounded-lg border border-border bg-surface px-2.5 py-1 text-[11px] font-medium text-foreground hover:bg-surface-2 transition-colors"
                        >
                            <NotebookPen size={12} />
                            Save to Notion
                        </button>
                    )}
                    {visuals.length > 0 && (
                        <button
                            type="button"
                            onClick={() =>
                                downloadVisualsCsv(
                                    visuals,
                                    `${artifact.title.toLowerCase().replace(/[^a-z0-9]+/g, "-") || "artifact"}.csv`
                                )
                            }
                            className="inline-flex items-center gap-1 rounded-lg border border-border bg-surface px-2.5 py-1 text-[11px] font-medium text-foreground hover:bg-surface-2 transition-colors"
                        >
                            <Download size={12} />
                            CSV
                        </button>
                    )}
                    <button
                        type="button"
                        onClick={onClose}
                        aria-label="Close preview"
                        className="rounded-lg p-1.5 text-foreground-muted hover:text-foreground hover:bg-surface-2 transition-colors"
                    >
                        <X size={15} />
                    </button>
                </div>
            </div>

            <div className="flex-1 min-h-0 overflow-y-auto p-4 sm:p-5">
                <div className="rounded-2xl border border-border bg-surface p-4 sm:p-5 shadow-xs space-y-4">
                    {artifact.kind === "visuals" && visuals.length > 0 ? (
                        <>
                            <ChatAgentVisuals visuals={visuals} embedded />
                            {artifact.markdown && (
                                <div className="pt-3 border-t border-border text-[13px] text-foreground">
                                    <WorkspaceChatMarkdown content={artifact.markdown} />
                                </div>
                            )}
                        </>
                    ) : artifact.markdown ? (
                        <div className="text-[13.5px] leading-relaxed text-foreground">
                            <WorkspaceChatMarkdown content={artifact.markdown} />
                        </div>
                    ) : (
                        <p className="text-xs text-foreground-muted">Nothing to preview yet.</p>
                    )}
                </div>
            </div>
        </aside>
    );
}
