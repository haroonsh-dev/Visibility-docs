"use client";

import React, { useMemo } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { cn } from "@/lib/utils";

type Props = {
    content: string;
    className?: string;
    compact?: boolean;
};

const DOC_LINE_RE = /^(?:[-*•]\s+)?(.+?)\s+\(([^()]{1,60})\)\s+[—–-]\s+ID:\s+(doc_[a-zA-Z0-9-]+)\s*$/;

/**
 * Upgrades legacy flat model outputs like:
 *   `246910_digilog_invoice.pdf (Invoice) — ID: doc_b33c38e2-...`
 * into a clean grouped Markdown table with clickable document links (and no UUID clutter).
 * Leaves standard Markdown untouched.
 */
function normalizeChatMarkdown(raw: string): string {
    // Strip redundant backticks around clickable link labels (e.g. [`file.pdf`](/documents/doc_...))
    // so filenames render as clean links without double code-pill + underline chrome.
    const cleaned = raw
        .replace(/\[`([^`\]]+)`\]\(/g, "[$1](")
        .replace(/\]\s+,/g, "],");
    const lines = cleaned.split(/\r?\n/);
    const out: string[] = [];
    let i = 0;

    while (i < lines.length) {
        const match = lines[i].match(DOC_LINE_RE);
        if (!match) {
            out.push(lines[i]);
            i++;
            continue;
        }

        const run: Array<{ filename: string; docType: string; id: string }> = [];
        while (i < lines.length) {
            const m = lines[i].match(DOC_LINE_RE);
            if (!m) break;
            run.push({ filename: m[1].trim(), docType: m[2].trim(), id: m[3].trim() });
            i++;
        }

        if (run.length < 2) {
            const item = run[0];
            out.push(`- [${item.filename}](/documents/${item.id}) · ${item.docType}`);
            continue;
        }

        out.push("");
        out.push("| Document | Type |");
        out.push("| --- | --- |");
        for (const item of run) {
            const safeName = item.filename.replace(/\|/g, "\\|");
            const safeType = item.docType.replace(/\|/g, "\\|");
            out.push(`| [${safeName}](/documents/${item.id}) | ${safeType} |`);
        }
        out.push("");
    }

    return out.join("\n");
}

export default function WorkspaceChatMarkdown({ content, className, compact = false }: Props) {
    const normalized = useMemo(() => normalizeChatMarkdown(content || ""), [content]);

    return (
        <div
            className={cn(
                compact
                    ? "text-[12.5px] leading-[1.6] text-foreground"
                    : "text-[14px] leading-[1.68] text-foreground max-w-[72ch]",
                className
            )}
        >
            <ReactMarkdown
                remarkPlugins={[remarkGfm]}
                components={{
                    h1: ({ children }) => (
                        <h1
                            className={cn(
                                "font-semibold tracking-tight text-foreground first:mt-0",
                                compact ? "text-[14.5px] mt-3.5 mb-1.5" : "text-[17px] mt-5 mb-2.5"
                            )}
                        >
                            {children}
                        </h1>
                    ),
                    h2: ({ children }) => (
                        <h2
                            className={cn(
                                "font-semibold tracking-tight text-foreground first:mt-0",
                                compact ? "text-[13.5px] mt-3 mb-1.5" : "text-[15.5px] mt-5 mb-2"
                            )}
                        >
                            {children}
                        </h2>
                    ),
                    h3: ({ children }) => (
                        <h3
                            className={cn(
                                "font-semibold text-foreground first:mt-0",
                                compact ? "text-[12.5px] mt-2.5 mb-1" : "text-[14px] mt-4 mb-1.5"
                            )}
                        >
                            {children}
                        </h3>
                    ),
                    p: ({ children }) => (
                        <p className={cn("last:mb-0", compact ? "mb-2" : "mb-3")}>{children}</p>
                    ),
                    strong: ({ children }) => (
                        <strong className="font-semibold text-foreground">{children}</strong>
                    ),
                    em: ({ children }) => <em className="italic text-foreground/90">{children}</em>,
                    hr: () => <hr className="my-4 border-border/70" />,
                    blockquote: ({ children }) => (
                        <blockquote className="my-3 border-l-2 border-sky-400/70 pl-3.5 py-0.5 text-foreground-muted">
                            {children}
                        </blockquote>
                    ),
                    ul: ({ children }) => (
                        <ul
                            className={cn(
                                "list-disc pl-5 marker:text-foreground-muted/60",
                                compact ? "my-1.5 space-y-1" : "my-2.5 space-y-1.5"
                            )}
                        >
                            {children}
                        </ul>
                    ),
                    ol: ({ children }) => (
                        <ol
                            className={cn(
                                "list-decimal pl-5 marker:text-foreground-muted/70",
                                compact ? "my-1.5 space-y-1" : "my-2.5 space-y-1.5"
                            )}
                        >
                            {children}
                        </ol>
                    ),
                    li: ({ children }) => <li className="pl-0.5 leading-[1.62]">{children}</li>,
                    table: ({ children }) => (
                        <div className="my-3.5 overflow-x-auto rounded-xl border border-border bg-surface shadow-[0_1px_2px_rgba(15,23,42,0.03)]">
                            <table
                                className={cn(
                                    "w-full border-collapse",
                                    compact ? "text-[11.5px]" : "text-[13px]"
                                )}
                            >
                                {children}
                            </table>
                        </div>
                    ),
                    thead: ({ children }) => (
                        <thead className="bg-surface-2/65 border-b border-border">{children}</thead>
                    ),
                    tbody: ({ children }) => <tbody className="divide-y divide-border/60">{children}</tbody>,
                    tr: ({ children }) => (
                        <tr className="transition-colors hover:bg-surface-2/35">{children}</tr>
                    ),
                    th: ({ children }) => (
                        <th
                            className={cn(
                                "text-left font-semibold text-foreground-muted whitespace-nowrap",
                                compact ? "px-2.5 py-1.5 text-[10.5px]" : "px-3.5 py-2.5 text-[11.5px] uppercase tracking-wider"
                            )}
                        >
                            {children}
                        </th>
                    ),
                    td: ({ children }) => (
                        <td
                            className={cn(
                                "align-top text-foreground leading-snug break-words",
                                compact ? "px-2.5 py-1.5" : "px-3.5 py-2.5"
                            )}
                        >
                            {children}
                        </td>
                    ),
                    code: ({ children, className: codeClass }) => {
                        const isBlock = Boolean(codeClass);
                        if (isBlock) return <code className={codeClass}>{children}</code>;
                        return (
                            <code
                                className={cn(
                                    "rounded-md border border-border/60 bg-surface-2 px-1.5 py-0.5 font-mono text-foreground",
                                    compact ? "text-[10.5px]" : "text-[12px]"
                                )}
                            >
                                {children}
                            </code>
                        );
                    },
                    pre: ({ children }) => (
                        <pre className="my-3 overflow-x-auto rounded-xl border border-border bg-surface-2/80 p-3.5 text-[12px] leading-relaxed font-mono whitespace-pre-wrap text-foreground">
                            {children}
                        </pre>
                    ),
                    a: ({ href, children }) => {
                        const isInternal = Boolean(href?.startsWith("/"));
                        return (
                            <a
                                href={href}
                                className="font-medium text-sky-700 hover:text-sky-800 dark:text-sky-400 underline decoration-sky-300/80 hover:decoration-sky-600 underline-offset-2 transition-colors"
                                target={isInternal ? undefined : "_blank"}
                                rel={isInternal ? undefined : "noopener noreferrer"}
                            >
                                {children}
                            </a>
                        );
                    },
                }}
            >
                {normalized}
            </ReactMarkdown>
        </div>
    );
}
