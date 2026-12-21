"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import {
    AlertTriangle,
    Check,
    CheckCircle2,
    ChevronDown,
    ChevronUp,
    Loader2,
    Pencil,
    Plug,
    Plus,
    Power,
    RefreshCw,
    Server,
    ShieldAlert,
    ShieldCheck,
    Trash2,
    Wrench,
    X,
    XCircle,
} from "lucide-react";
import { PageHeader } from "@/components/ui";
import {
    createMcpServer,
    deleteMcpServer,
    listMcpServers,
    MCP_AGENT_SCOPES,
    MCP_POLICY_OPTIONS,
    syncMcpServer,
    testMcpServer,
    updateMcpServer,
    updateMcpToolPolicy,
    type McpAuthType,
    type McpServerConnection,
    type McpToolPolicy,
    type McpTransportType,
} from "@/lib/mcpServers";

type FormState = {
    name: string;
    url: string;
    transport: McpTransportType;
    authType: McpAuthType;
    bearerToken: string;
    headers: string;
    syncOnCreate: boolean;
};

const EMPTY_FORM: FormState = {
    name: "",
    url: "",
    transport: "streamable_http",
    authType: "bearer",
    bearerToken: "",
    headers: "",
    syncOnCreate: true,
};

const STARTER_PRESETS: Array<{ label: string; name: string; transport: McpTransportType; urlHint: string }> = [
    { label: "QuickBooks MCP", name: "QuickBooks", transport: "streamable_http", urlHint: "https://your-mcp-host/quickbooks/mcp" },
    { label: "Slack MCP", name: "Slack", transport: "streamable_http", urlHint: "https://your-mcp-host/slack/mcp" },
    { label: "Linear MCP", name: "Linear", transport: "streamable_http", urlHint: "https://mcp.linear.app/mcp" },
    { label: "Custom ERP MCP", name: "ERP", transport: "streamable_http", urlHint: "https://your-erp-mcp.example.com/mcp" },
];

function policyTone(policy: McpToolPolicy): string {
    if (policy === "auto") {
        return "border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300";
    }
    if (policy === "auto_audit") {
        return "border-sky-500/40 bg-sky-500/10 text-sky-700 dark:text-sky-300";
    }
    if (policy === "require_approval") {
        return "border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-300";
    }
    return "border-border bg-surface-muted text-foreground-muted";
}

function formatWhen(iso: string | null): string {
    if (!iso) return "Never";
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return "Never";
    return d.toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
}

function errMessage(err: unknown, fallback: string): string {
    return err instanceof Error && err.message ? err.message : fallback;
}

export default function McpServersPage() {
    const [servers, setServers] = useState<McpServerConnection[]>([]);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState<string | null>(null);
    const [notice, setNotice] = useState<string | null>(null);

    const [modalOpen, setModalOpen] = useState(false);
    const [editing, setEditing] = useState<McpServerConnection | null>(null);
    const [form, setForm] = useState<FormState>(EMPTY_FORM);
    const [saving, setSaving] = useState(false);

    const [expanded, setExpanded] = useState<Record<string, boolean>>({});
    const [busyId, setBusyId] = useState<string | null>(null);
    const [busyToolKey, setBusyToolKey] = useState<string | null>(null);
    const [testResults, setTestResults] = useState<
        Record<string, { ok: boolean; message: string }>
    >({});

    const load = useCallback(async () => {
        setLoading(true);
        setError(null);
        try {
            const list = await listMcpServers();
            setServers(list);
            setExpanded((prev) => {
                const next = { ...prev };
                for (const s of list) {
                    if (next[s.connectionId] === undefined) {
                        next[s.connectionId] = list.length <= 3;
                    }
                }
                return next;
            });
        } catch (err: unknown) {
            setError(errMessage(err, "Failed to load MCP servers."));
        } finally {
            setLoading(false);
        }
    }, []);

    useEffect(() => {
        void load();
    }, [load]);

    const summary = useMemo(() => {
        const totalTools = servers.reduce((acc, s) => acc + (s.toolCount || 0), 0);
        const approvalTools = servers.reduce((acc, s) => acc + (s.requireApprovalCount || 0), 0);
        const activeCount = servers.filter((s) => s.isActive).length;
        return {
            servers: servers.length,
            active: activeCount,
            tools: totalTools,
            approvalTools,
        };
    }, [servers]);

    const openCreate = (preset?: { name: string; transport: McpTransportType; urlHint: string }) => {
        setEditing(null);
        setForm({
            ...EMPTY_FORM,
            name: preset?.name || "",
            transport: preset?.transport || "streamable_http",
            url: preset?.urlHint || "",
        });
        setError(null);
        setModalOpen(true);
    };

    const openEdit = (server: McpServerConnection) => {
        setEditing(server);
        setForm({
            name: server.name,
            url: server.url,
            transport: server.transport,
            authType: server.authType,
            bearerToken: "",
            headers: "",
            syncOnCreate: false,
        });
        setError(null);
        setModalOpen(true);
    };

    const replaceServer = (updated: McpServerConnection) => {
        setServers((prev) =>
            prev.map((s) => (s.connectionId === updated.connectionId ? updated : s))
        );
    };

    const handleSave = async (e: React.FormEvent) => {
        e.preventDefault();
        if (!form.name.trim() || !form.url.trim()) {
            setError("Server name and URL are required.");
            return;
        }
        setSaving(true);
        setError(null);
        setNotice(null);
        try {
            if (editing) {
                const updated = await updateMcpServer(editing.connectionId, {
                    name: form.name.trim(),
                    url: form.url.trim(),
                    transport: form.transport,
                    authType: form.authType,
                    ...(form.authType === "bearer" || form.authType === "oauth_bearer"
                        ? form.bearerToken.trim()
                            ? { bearerToken: form.bearerToken.trim() }
                            : {}
                        : {}),
                    ...(form.authType === "headers" && form.headers.trim()
                        ? { headers: form.headers.trim() }
                        : {}),
                });
                replaceServer(updated);
                setNotice(`Updated "${updated.name}".`);
            } else {
                const { server, syncError } = await createMcpServer({
                    name: form.name.trim(),
                    url: form.url.trim(),
                    transport: form.transport,
                    authType: form.authType,
                    bearerToken:
                        form.authType === "bearer" || form.authType === "oauth_bearer"
                            ? form.bearerToken.trim() || undefined
                            : undefined,
                    headers: form.authType === "headers" ? form.headers.trim() || undefined : undefined,
                    syncOnCreate: form.syncOnCreate,
                });
                setServers((prev) => [server, ...prev]);
                setExpanded((prev) => ({ ...prev, [server.connectionId]: true }));
                if (syncError) {
                    setError(`Saved "${server.name}", but initial sync failed: ${syncError}`);
                } else {
                    setNotice(
                        `Connected "${server.name}" and discovered ${server.toolCount} tool${server.toolCount === 1 ? "" : "s"}.`
                    );
                }
            }
            setModalOpen(false);
        } catch (err: unknown) {
            setError(errMessage(err, "Failed to save MCP server."));
        } finally {
            setSaving(false);
        }
    };

    const handleSync = async (server: McpServerConnection) => {
        setBusyId(server.connectionId);
        setError(null);
        setNotice(null);
        try {
            const updated = await syncMcpServer(server.connectionId);
            replaceServer(updated);
            setExpanded((prev) => ({ ...prev, [server.connectionId]: true }));
            setTestResults((prev) => ({
                ...prev,
                [server.connectionId]: {
                    ok: true,
                    message: `Synced ${updated.toolCount} tool${updated.toolCount === 1 ? "" : "s"}.`,
                },
            }));
        } catch (err: unknown) {
            setTestResults((prev) => ({
                ...prev,
                [server.connectionId]: {
                    ok: false,
                    message: errMessage(err, "Sync failed."),
                },
            }));
            void load();
        } finally {
            setBusyId(null);
        }
    };

    const handleTest = async (server: McpServerConnection) => {
        setBusyId(server.connectionId);
        setError(null);
        try {
            const res = await testMcpServer(server.connectionId);
            setTestResults((prev) => ({
                ...prev,
                [server.connectionId]: res.ok
                    ? {
                          ok: true,
                          message: `Reachable (${res.latencyMs ?? 0}ms) · ${res.toolCount ?? 0} tool(s)${
                              res.serverInfo?.name ? ` · ${res.serverInfo.name}` : ""
                          }`,
                      }
                    : { ok: false, message: res.error || "Connection failed." },
            }));
        } catch (err: unknown) {
            setTestResults((prev) => ({
                ...prev,
                [server.connectionId]: { ok: false, message: errMessage(err, "Test failed.") },
            }));
        } finally {
            setBusyId(null);
        }
    };

    const handleToggleActive = async (server: McpServerConnection) => {
        setBusyId(server.connectionId);
        setError(null);
        try {
            const updated = await updateMcpServer(server.connectionId, { isActive: !server.isActive });
            replaceServer(updated);
        } catch (err: unknown) {
            setError(errMessage(err, "Failed to update server status."));
        } finally {
            setBusyId(null);
        }
    };

    const handleDelete = async (server: McpServerConnection) => {
        if (!window.confirm(`Delete MCP server "${server.name}" and all its tool policies?`)) return;
        setBusyId(server.connectionId);
        setError(null);
        try {
            await deleteMcpServer(server.connectionId);
            setServers((prev) => prev.filter((s) => s.connectionId !== server.connectionId));
            setNotice(`Removed "${server.name}".`);
        } catch (err: unknown) {
            setError(errMessage(err, "Failed to delete MCP server."));
        } finally {
            setBusyId(null);
        }
    };

    const handlePolicyChange = async (
        server: McpServerConnection,
        rawName: string,
        policy: McpToolPolicy
    ) => {
        const key = `${server.connectionId}:${rawName}`;
        setBusyToolKey(key);
        setError(null);
        try {
            const updated = await updateMcpToolPolicy(server.connectionId, { rawName, policy });
            replaceServer(updated);
        } catch (err: unknown) {
            setError(errMessage(err, "Failed to update tool policy."));
        } finally {
            setBusyToolKey(null);
        }
    };

    const handleAgentToggle = async (
        server: McpServerConnection,
        rawName: string,
        currentAgents: string[],
        toggleId: string
    ) => {
        let next: string[];
        if (toggleId === "*") {
            next = ["*"];
        } else {
            const withoutAll = currentAgents.filter((a) => a !== "*");
            next = withoutAll.includes(toggleId)
                ? withoutAll.filter((a) => a !== toggleId)
                : [...withoutAll, toggleId];
            if (!next.length) next = ["*"];
        }
        const key = `${server.connectionId}:${rawName}`;
        setBusyToolKey(key);
        setError(null);
        try {
            const updated = await updateMcpToolPolicy(server.connectionId, {
                rawName,
                allowedAgents: next,
            });
            replaceServer(updated);
        } catch (err: unknown) {
            setError(errMessage(err, "Failed to update agent scope."));
        } finally {
            setBusyToolKey(null);
        }
    };

    return (
        <div className="p-4 sm:p-6 lg:p-8 max-w-6xl mx-auto space-y-6">
            <PageHeader
                title="Integrations"
                subtitle="Connect remote MCP servers and control per-tool approval stakes for your Action Mode agents."
                actions={
                    <button
                        type="button"
                        onClick={() => openCreate()}
                        className="inline-flex items-center gap-1.5 rounded-xl bg-sky-700 px-4 py-2 text-sm font-semibold text-white shadow-sm hover:bg-sky-800 transition cursor-pointer"
                    >
                        <Plus size={15} />
                        Add MCP Server
                    </button>
                }
            />

            {/* Top section switcher */}
            <div className="inline-flex rounded-xl border border-border bg-surface p-1 gap-1">
                <Link
                    href="/admin/integrations"
                    className="inline-flex items-center gap-1.5 rounded-lg px-3.5 py-1.5 text-xs font-semibold text-foreground-muted hover:text-foreground transition"
                >
                    <Plug size={13} />
                    Native &amp; ERP Integrations
                </Link>
                <span className="inline-flex items-center gap-1.5 rounded-lg px-3.5 py-1.5 text-xs font-semibold bg-accent/12 text-accent">
                    <Server size={13} />
                    MCP Servers · Tools &amp; Stakes
                </span>
            </div>

            {/* Summary strip */}
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 sm:gap-3">
                {[
                    { label: "Servers", value: summary.servers, tone: "text-foreground" },
                    { label: "Active", value: summary.active, tone: "text-emerald-700 dark:text-emerald-300" },
                    { label: "Tools Discovered", value: summary.tools, tone: "text-foreground" },
                    { label: "Require Approval", value: summary.approvalTools, tone: "text-amber-700 dark:text-amber-300" },
                ].map((item) => (
                    <div key={item.label} className="rounded-2xl border border-border bg-surface px-4 py-3">
                        <p className="text-[10px] sm:text-[11px] font-semibold uppercase tracking-wide text-foreground-muted">
                            {item.label}
                        </p>
                        <p className={`mt-1 text-xl sm:text-2xl font-bold tabular-nums ${item.tone}`}>
                            {item.value}
                        </p>
                    </div>
                ))}
            </div>

            {/* Fail-safe policy notice */}
            <div className="rounded-2xl border border-border bg-surface px-4 py-3 text-xs text-foreground-muted flex items-start gap-2.5">
                <ShieldCheck size={16} className="text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5" />
                <div>
                    <span className="font-semibold text-foreground">Safe-by-default tool governance:</span>{" "}
                    Newly discovered remote tools marked <code className="text-[11px]">readOnlyHint: true</code> start on{" "}
                    <span className="font-semibold text-emerald-700 dark:text-emerald-300">Auto</span>. All write or unannotated tools start on{" "}
                    <span className="font-semibold text-amber-700 dark:text-amber-300">Require Approval</span> and pause in your Approvals inbox before executing.
                    Credentials are encrypted at rest with AES-256-GCM.
                </div>
            </div>

            {error && (
                <div className="rounded-xl border border-red-500/30 bg-red-500/10 text-red-700 dark:text-red-300 px-4 py-3 text-sm flex items-center justify-between gap-2">
                    <span className="flex items-center gap-2">
                        <AlertTriangle size={16} className="shrink-0" />
                        {error}
                    </span>
                    <button type="button" onClick={() => setError(null)} className="opacity-70 hover:opacity-100 cursor-pointer">
                        <X size={14} />
                    </button>
                </div>
            )}

            {notice && (
                <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 px-4 py-3 text-sm flex items-center justify-between gap-2">
                    <span className="flex items-center gap-2">
                        <Check size={16} className="shrink-0" />
                        {notice}
                    </span>
                    <button type="button" onClick={() => setNotice(null)} className="opacity-70 hover:opacity-100 cursor-pointer">
                        <X size={14} />
                    </button>
                </div>
            )}

            {loading ? (
                <div className="rounded-2xl border border-border bg-surface p-10 flex items-center justify-center gap-2 text-sm text-foreground-muted">
                    <Loader2 size={16} className="animate-spin" />
                    Loading MCP servers…
                </div>
            ) : servers.length === 0 ? (
                <div className="rounded-2xl border border-dashed border-border bg-surface p-8 text-center space-y-4">
                    <div className="mx-auto flex h-11 w-11 items-center justify-center rounded-2xl bg-accent/10 text-accent">
                        <Server size={20} />
                    </div>
                    <div className="space-y-1">
                        <h3 className="text-base font-semibold text-foreground">No remote MCP servers connected</h3>
                        <p className="text-sm text-foreground-muted max-w-lg mx-auto">
                            Add any Streamable HTTP or SSE MCP server so your Finance, HR, Procurement, Legal, and Compliance agents can invoke external tools under your approval rules.
                        </p>
                    </div>
                    <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
                        {STARTER_PRESETS.map((preset) => (
                            <button
                                key={preset.label}
                                type="button"
                                onClick={() => openCreate(preset)}
                                className="rounded-xl border border-border bg-white dark:bg-surface-muted px-3 py-1.5 text-xs font-medium text-foreground hover:border-accent/60 hover:text-accent transition cursor-pointer"
                            >
                                + {preset.label}
                            </button>
                        ))}
                    </div>
                </div>
            ) : (
                <div className="space-y-4">
                    {servers.map((server) => {
                        const isBusy = busyId === server.connectionId;
                        const isExpanded = Boolean(expanded[server.connectionId]);
                        const result = testResults[server.connectionId];
                        return (
                            <div
                                key={server.connectionId}
                                className="rounded-2xl border border-border bg-surface shadow-sm"
                            >
                                {/* Header */}
                                <div className="p-4 sm:p-5 flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                                    <div className="min-w-0 space-y-1.5">
                                        <div className="flex flex-wrap items-center gap-2">
                                            <h3 className="text-base font-semibold text-foreground truncate">
                                                {server.name}
                                            </h3>
                                            <span className="rounded-md border border-border bg-white dark:bg-surface-muted px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-foreground-muted">
                                                {server.transport === "sse" ? "SSE" : "Streamable HTTP"}
                                            </span>
                                            {!server.isActive ? (
                                                <span className="rounded-md border border-border bg-surface-muted px-1.5 py-0.5 text-[10px] font-semibold uppercase text-foreground-muted">
                                                    Paused
                                                </span>
                                            ) : server.lastStatus === "ok" ? (
                                                <span className="inline-flex items-center gap-1 rounded-md border border-emerald-500/30 bg-emerald-500/10 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-700 dark:text-emerald-300">
                                                    <CheckCircle2 size={10} /> Healthy
                                                </span>
                                            ) : server.lastStatus === "error" ? (
                                                <span className="inline-flex items-center gap-1 rounded-md border border-red-500/30 bg-red-500/10 px-1.5 py-0.5 text-[10px] font-semibold text-red-700 dark:text-red-300">
                                                    <XCircle size={10} /> Error
                                                </span>
                                            ) : (
                                                <span className="rounded-md border border-amber-500/30 bg-amber-500/10 px-1.5 py-0.5 text-[10px] font-semibold text-amber-700 dark:text-amber-300">
                                                    Not synced
                                                </span>
                                            )}
                                        </div>
                                        <p className="text-xs font-mono text-foreground-muted break-all">
                                            {server.url}
                                        </p>
                                        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-foreground-muted">
                                            <span>
                                                Prefix: <code className="text-foreground">mcp__{server.slug}__*</code>
                                            </span>
                                            <span>
                                                Auth:{" "}
                                                <span className="text-foreground">
                                                    {server.authType === "none"
                                                        ? "None"
                                                        : server.secretHint
                                                          ? `${server.authType} (${server.secretHint})`
                                                          : server.authType}
                                                </span>
                                            </span>
                                            <span>Synced: {formatWhen(server.lastSyncedAt)}</span>
                                            <span>
                                                Tools: <strong className="text-foreground">{server.toolCount}</strong>
                                            </span>
                                        </div>
                                        {server.lastError && server.lastStatus === "error" && (
                                            <p className="text-xs text-red-700 dark:text-red-300 pt-0.5">
                                                Last sync error: {server.lastError}
                                            </p>
                                        )}
                                        {result && (
                                            <div
                                                className={`inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-xs mt-1 ${
                                                    result.ok
                                                        ? "bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"
                                                        : "bg-red-500/10 text-red-700 dark:text-red-300"
                                                }`}
                                            >
                                                {result.ok ? <CheckCircle2 size={12} /> : <XCircle size={12} />}
                                                {result.message}
                                            </div>
                                        )}
                                    </div>

                                    <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                                        <button
                                            type="button"
                                            disabled={isBusy}
                                            onClick={() => void handleSync(server)}
                                            className="inline-flex items-center gap-1 rounded-lg border border-border bg-white dark:bg-surface-muted px-2.5 py-1.5 text-xs font-medium text-foreground hover:border-accent/50 disabled:opacity-50 cursor-pointer"
                                        >
                                            {isBusy ? <Loader2 size={12} className="animate-spin" /> : <RefreshCw size={12} />}
                                            Sync
                                        </button>
                                        <button
                                            type="button"
                                            disabled={isBusy}
                                            onClick={() => void handleTest(server)}
                                            className="inline-flex items-center gap-1 rounded-lg border border-border bg-white dark:bg-surface-muted px-2.5 py-1.5 text-xs font-medium text-foreground hover:border-accent/50 disabled:opacity-50 cursor-pointer"
                                        >
                                            Test
                                        </button>
                                        <button
                                            type="button"
                                            disabled={isBusy}
                                            onClick={() => void handleToggleActive(server)}
                                            title={server.isActive ? "Pause server" : "Enable server"}
                                            className="inline-flex items-center justify-center rounded-lg border border-border bg-white dark:bg-surface-muted p-1.5 text-foreground-muted hover:text-foreground disabled:opacity-50 cursor-pointer"
                                        >
                                            <Power size={13} className={server.isActive ? "text-emerald-600 dark:text-emerald-400" : ""} />
                                        </button>
                                        <button
                                            type="button"
                                            onClick={() => openEdit(server)}
                                            title="Edit server"
                                            className="inline-flex items-center justify-center rounded-lg border border-border bg-white dark:bg-surface-muted p-1.5 text-foreground-muted hover:text-foreground cursor-pointer"
                                        >
                                            <Pencil size={13} />
                                        </button>
                                        <button
                                            type="button"
                                            disabled={isBusy}
                                            onClick={() => void handleDelete(server)}
                                            title="Delete server"
                                            className="inline-flex items-center justify-center rounded-lg border border-border bg-white dark:bg-surface-muted p-1.5 text-foreground-muted hover:text-red-600 dark:hover:text-red-400 disabled:opacity-50 cursor-pointer"
                                        >
                                            <Trash2 size={13} />
                                        </button>
                                    </div>
                                </div>

                                {/* Tools & Stakes toggle bar */}
                                <div className="border-t border-border px-4 sm:px-5 py-2.5 flex items-center justify-between">
                                    <button
                                        type="button"
                                        onClick={() =>
                                            setExpanded((prev) => ({
                                                ...prev,
                                                [server.connectionId]: !isExpanded,
                                            }))
                                        }
                                        className="inline-flex items-center gap-1.5 text-xs font-semibold text-foreground hover:text-accent cursor-pointer"
                                    >
                                        <Wrench size={12} />
                                        Tools &amp; Stakes ({server.toolCount})
                                        {isExpanded ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
                                    </button>
                                    {server.requireApprovalCount > 0 && (
                                        <span className="inline-flex items-center gap-1 text-[11px] font-medium text-amber-700 dark:text-amber-300">
                                            <ShieldAlert size={12} />
                                            {server.requireApprovalCount} gated
                                        </span>
                                    )}
                                </div>

                                {/* Tools matrix */}
                                {isExpanded && (
                                    <div className="border-t border-border divide-y divide-border">
                                        {server.discoveredTools.length === 0 ? (
                                            <div className="px-5 py-6 text-xs text-foreground-muted text-center">
                                                No tools discovered yet. Click <strong>Sync</strong> to fetch tool definitions from this server.
                                            </div>
                                        ) : (
                                            server.discoveredTools.map((tool) => {
                                                const key = `${server.connectionId}:${tool.rawName}`;
                                                const isToolBusy = busyToolKey === key;
                                                const agents = tool.allowedAgents?.length ? tool.allowedAgents : ["*"];
                                                return (
                                                    <div
                                                        key={tool.rawName}
                                                        className="px-4 sm:px-5 py-3.5 flex flex-col gap-3 lg:flex-row lg:items-start lg:justify-between"
                                                    >
                                                        <div className="min-w-0 flex-1 space-y-1">
                                                            <div className="flex flex-wrap items-center gap-2">
                                                                <code className="text-xs font-semibold text-foreground">
                                                                    {tool.rawName}
                                                                </code>
                                                                {tool.readOnlyHint && (
                                                                    <span className="rounded px-1.5 py-0.5 text-[10px] font-medium bg-emerald-500/10 text-emerald-700 dark:text-emerald-300">
                                                                        read-only
                                                                    </span>
                                                                )}
                                                                {tool.destructiveHint && (
                                                                    <span className="rounded px-1.5 py-0.5 text-[10px] font-medium bg-red-500/10 text-red-700 dark:text-red-300">
                                                                        destructive
                                                                    </span>
                                                                )}
                                                            </div>
                                                            {tool.description && (
                                                                <p className="text-xs text-foreground-muted leading-relaxed">
                                                                    {tool.description}
                                                                </p>
                                                            )}
                                                            <div className="flex flex-wrap items-center gap-1 pt-1">
                                                                <span className="text-[10px] font-semibold uppercase tracking-wide text-foreground-muted mr-1">
                                                                    Agents:
                                                                </span>
                                                                {MCP_AGENT_SCOPES.map((scope) => {
                                                                    const active =
                                                                        scope.id === "*"
                                                                            ? agents.includes("*")
                                                                            : !agents.includes("*") && agents.includes(scope.id);
                                                                    return (
                                                                        <button
                                                                            key={scope.id}
                                                                            type="button"
                                                                            disabled={isToolBusy}
                                                                            onClick={() =>
                                                                                void handleAgentToggle(
                                                                                    server,
                                                                                    tool.rawName,
                                                                                    agents,
                                                                                    scope.id
                                                                                )
                                                                            }
                                                                            className={`rounded-md px-2 py-0.5 text-[10px] font-medium border transition cursor-pointer disabled:opacity-50 ${
                                                                                active
                                                                                    ? "border-accent/50 bg-accent/12 text-accent"
                                                                                    : "border-border bg-white dark:bg-surface-muted text-foreground-muted hover:text-foreground"
                                                                            }`}
                                                                        >
                                                                            {scope.label}
                                                                        </button>
                                                                    );
                                                                })}
                                                            </div>
                                                        </div>

                                                        <div className="flex items-center gap-2 shrink-0">
                                                            {isToolBusy && <Loader2 size={13} className="animate-spin text-foreground-muted" />}
                                                            <select
                                                                aria-label={`Policy for ${tool.rawName}`}
                                                                value={tool.policy}
                                                                disabled={isToolBusy}
                                                                onChange={(e) =>
                                                                    void handlePolicyChange(
                                                                        server,
                                                                        tool.rawName,
                                                                        e.target.value as McpToolPolicy
                                                                    )
                                                                }
                                                                className={`rounded-lg border px-2.5 py-1.5 text-xs font-semibold outline-none cursor-pointer disabled:opacity-50 ${policyTone(
                                                                    tool.policy
                                                                )}`}
                                                            >
                                                                {MCP_POLICY_OPTIONS.map((opt) => (
                                                                    <option key={opt.value} value={opt.value} className="bg-white text-slate-900">
                                                                        {opt.label}
                                                                    </option>
                                                                ))}
                                                            </select>
                                                        </div>
                                                    </div>
                                                );
                                            })
                                        )}
                                    </div>
                                )}
                            </div>
                        );
                    })}
                </div>
            )}

            {/* Add / Edit Modal */}
            {modalOpen && (
                <div
                    role="dialog"
                    aria-modal="true"
                    aria-labelledby="mcp-server-modal-title"
                    onKeyDown={(e) => {
                        if (e.key === "Escape") setModalOpen(false);
                    }}
                    className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-xs"
                >
                    <form
                        onSubmit={handleSave}
                        className="w-full max-w-lg rounded-2xl border border-border bg-white dark:bg-surface p-5 sm:p-6 shadow-xl space-y-4"
                    >
                        <div className="flex items-center justify-between">
                            <h2 id="mcp-server-modal-title" className="text-base font-semibold text-foreground">
                                {editing ? `Edit ${editing.name}` : "Add Remote MCP Server"}
                            </h2>
                            <button
                                type="button"
                                aria-label="Close modal"
                                onClick={() => setModalOpen(false)}
                                className="rounded-lg p-1 text-foreground-muted hover:text-foreground cursor-pointer"
                            >
                                <X size={16} />
                            </button>
                        </div>

                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                            <label className="space-y-1 text-xs font-medium text-foreground">
                                Server Name
                                <input
                                    type="text"
                                    required
                                    value={form.name}
                                    onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))}
                                    placeholder="e.g. QuickBooks"
                                    className="w-full rounded-lg border border-border bg-surface px-3 py-2 text-sm text-foreground outline-none focus:border-accent"
                                />
                            </label>
                            <label className="space-y-1 text-xs font-medium text-foreground">
                                Transport
                                <select
                                    value={form.transport}
                                    onChange={(e) =>
                                        setForm((f) => ({ ...f, transport: e.target.value as McpTransportType }))
                                    }
                                    className="w-full rounded-lg border border-border bg-surface px-3 py-2 text-sm text-foreground outline-none focus:border-accent"
                                >
                                    <option value="streamable_http">Streamable HTTP (Recommended)</option>
                                    <option value="sse">SSE (Legacy)</option>
                                </select>
                            </label>
                        </div>

                        <label className="block space-y-1 text-xs font-medium text-foreground">
                            Endpoint URL
                            <input
                                type="url"
                                required
                                value={form.url}
                                onChange={(e) => setForm((f) => ({ ...f, url: e.target.value }))}
                                placeholder="https://mcp.example.com/mcp"
                                className="w-full rounded-lg border border-border bg-surface px-3 py-2 text-sm font-mono text-foreground outline-none focus:border-accent"
                            />
                            <span className="block text-[11px] font-normal text-foreground-muted">
                                Requires HTTPS (or <code>http://localhost</code> in local dev). Private cloud metadata hosts are blocked.
                            </span>
                        </label>

                        <label className="block space-y-1 text-xs font-medium text-foreground">
                            Authentication
                            <select
                                value={form.authType}
                                onChange={(e) =>
                                    setForm((f) => ({ ...f, authType: e.target.value as McpAuthType }))
                                }
                                className="w-full rounded-lg border border-border bg-surface px-3 py-2 text-sm text-foreground outline-none focus:border-accent"
                            >
                                <option value="none">None</option>
                                <option value="bearer">Bearer Token</option>
                                <option value="oauth_bearer">OAuth 2.1 Access Token (Bearer)</option>
                                <option value="headers">Custom HTTP Headers</option>
                            </select>
                        </label>

                        {(form.authType === "bearer" || form.authType === "oauth_bearer") && (
                            <label className="block space-y-1 text-xs font-medium text-foreground">
                                {form.authType === "oauth_bearer" ? "OAuth Access Token" : "Bearer Token"}
                                <input
                                    type="password"
                                    value={form.bearerToken}
                                    onChange={(e) => setForm((f) => ({ ...f, bearerToken: e.target.value }))}
                                    placeholder={
                                        editing?.hasSecret
                                            ? "Leave blank to keep saved token"
                                            : "Paste token…"
                                    }
                                    className="w-full rounded-lg border border-border bg-surface px-3 py-2 text-sm font-mono text-foreground outline-none focus:border-accent"
                                />
                            </label>
                        )}

                        {form.authType === "headers" && (
                            <label className="block space-y-1 text-xs font-medium text-foreground">
                                Custom Headers (JSON or <code>Key: Value</code> lines)
                                <textarea
                                    rows={3}
                                    value={form.headers}
                                    onChange={(e) => setForm((f) => ({ ...f, headers: e.target.value }))}
                                    placeholder={
                                        editing?.hasSecret
                                            ? "Leave blank to keep saved headers"
                                            : "X-API-Key: your-key\nX-Workspace-Id: ws_123"
                                    }
                                    className="w-full rounded-lg border border-border bg-surface px-3 py-2 text-xs font-mono text-foreground outline-none focus:border-accent"
                                />
                            </label>
                        )}

                        {!editing && (
                            <label className="flex items-center gap-2 text-xs text-foreground cursor-pointer">
                                <input
                                    type="checkbox"
                                    checked={form.syncOnCreate}
                                    onChange={(e) => setForm((f) => ({ ...f, syncOnCreate: e.target.checked }))}
                                />
                                Discover tools immediately after saving
                            </label>
                        )}

                        <div className="flex items-center justify-end gap-2 pt-2">
                            <button
                                type="button"
                                onClick={() => setModalOpen(false)}
                                className="rounded-lg border border-border px-3.5 py-2 text-xs font-semibold text-foreground hover:bg-surface-muted cursor-pointer"
                            >
                                Cancel
                            </button>
                            <button
                                type="submit"
                                disabled={saving}
                                className="inline-flex items-center gap-1.5 rounded-lg bg-sky-700 px-4 py-2 text-xs font-semibold text-white hover:bg-sky-800 disabled:opacity-60 cursor-pointer"
                            >
                                {saving && <Loader2 size={13} className="animate-spin" />}
                                {editing ? "Save Changes" : "Connect Server"}
                            </button>
                        </div>
                    </form>
                </div>
            )}
        </div>
    );
}
