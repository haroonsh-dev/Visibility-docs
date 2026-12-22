"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import {
    CheckCircle2,
    ChevronDown,
    FileText,
    Plus,
    RefreshCw,
    ShieldAlert,
    X,
    XCircle,
    Zap,
} from "lucide-react";
import { type AnalyticsPanelView } from "@/components/ChatAnalyticsSidePanel";
import AgentApprovalCard from "@/components/AgentApprovalCard";
import AgentStepTrace from "@/components/AgentStepTrace";
import WorkspaceChatMarkdown from "@/components/WorkspaceChatMarkdown";
import AgentWorkspaceComposer from "@/components/AgentWorkspaceComposer";
import AgentThinkingIndicator from "@/components/AgentThinkingIndicator";
import AgentWorkspaceContextDrawer from "@/components/AgentWorkspaceContextDrawer";
import AgentWorkspaceArtifactPane, { type WorkspaceArtifact } from "@/components/AgentWorkspaceArtifactPane";
import AgentWorkspaceDashboard from "@/components/AgentWorkspaceDashboard";
import AgentWorkspaceRunsPanel from "@/components/AgentWorkspaceRunsPanel";
import AgentWorkspaceUploadModal from "@/components/AgentWorkspaceUploadModal";
import {
    fetchAgentProviders,
    fetchAgentRuns,
    fetchApprovals,
    fetchUndoActions,
    type AgentProviderOption,
    type AgentRunItem,
    type AgentStepTraceItem,
    type PendingApprovalItem,
    type UndoActionItem,
} from "@/lib/agentRuns";
import { listAgentTriggers, type AgentTrigger } from "@/lib/agentTriggers";
import type { AnalyticsAgentId } from "@/lib/documentAgents";
import { agentChatPath } from "@/lib/documentAgents";
import type { AgentWorkspaceMeta } from "@/lib/agentWorkspace";
import {
    AGENT_STARTER_CARDS,
    buildAgentToolSlots,
    createEmptyThread,
    loadAgentThreads,
    makeThreadTitle,
    resolveInitialTabFromParams,
    saveAgentThreads,
    type AgentThread,
    type AgentThreadMessage,
    type DashboardSubView,
    type WorkspaceTopTab,
} from "@/lib/agentWorkspaceTools";
import { deriveWorkspaceMetrics } from "@/lib/agentWorkspaceInsights";
import { deriveSpotlightKpis, mergePortfolioFiles } from "@/lib/agentWorkspaceKpis";
import { deriveFinanceSnapshot } from "@/lib/agentWorkspaceFinance";
import { deriveHrWorkforceSnapshot } from "@/lib/agentWorkspaceHr";
import { deriveProcurementSnapshot } from "@/lib/agentWorkspaceProcurement";
import { deriveComplianceSnapshot } from "@/lib/agentWorkspaceCompliance";
import { useAgentPortfolio } from "@/hooks/useAgentPortfolio";
import { useHrShortlist } from "@/hooks/useHrShortlist";
import { usePermissions } from "@/context/PermissionsContext";
import {
    fetchOAuthStatuses,
    startProviderOAuth,
    type OAuthStatusResponse,
} from "@/lib/integrationLinks";
import { apiRequest } from "@/lib/apiClient";
import type { WorkspaceIntegration } from "@/lib/integrationConnections";
import type {
    AgentAnalyticsCoverage,
    ChatVisualSpec,
    ComplianceAnalyticsCoverage,
    FinanceAnalyticsCoverage,
} from "@/types/chatVisuals";
import { cn } from "@/lib/utils";

type Props = {
    agentId: AnalyticsAgentId;
    meta: AgentWorkspaceMeta;
    visuals: ChatVisualSpec[];
    loading: boolean;
    documentCount?: number;
    scopeMode: "all" | "selected";
    coverage: FinanceAnalyticsCoverage | ComplianceAnalyticsCoverage | AgentAnalyticsCoverage | null;
    integrations: WorkspaceIntegration[];
    allIntegrations: WorkspaceIntegration[];
    view: AnalyticsPanelView;
    onViewChange: (view: AnalyticsPanelView) => void;
    onRefresh: () => void;
    onSyncIntegration?: (connectionId: string) => Promise<string | undefined>;
    tabParam?: string | null;
    initialPrompt?: string | null;
};

function summarizeStepPill(step: AgentStepTraceItem): string {
    const tool = step.toolName || step.kind;
    const out = step.output;
    if (step.status === "awaiting_approval") return `${tool} · needs approval`;
    if (step.status === "failed") return `${tool} · failed`;
    if (out && typeof out === "object") {
        if (typeof out.summary === "string" && out.summary.trim()) {
            const s = out.summary.trim();
            return `${tool} · ${s.length > 36 ? `${s.slice(0, 34)}…` : s}`;
        }
        if (Array.isArray(out.results)) return `${tool} · ${out.results.length} found`;
        if (Array.isArray(out.contacts)) return `${tool} · ${out.contacts.length} contacts`;
        if (Array.isArray(out.deals)) return `${tool} · ${out.deals.length} deals`;
        if (Array.isArray(out.invoices)) return `${tool} · ${out.invoices.length} invoices`;
        if (Array.isArray(out.pages)) return `${tool} · ${out.pages.length} pages`;
        if (typeof out.count === "number") return `${tool} · ${out.count}`;
    }
    return tool;
}

function shouldCreateMarkdownArtifact(content: string): boolean {
    if (content.length < 420) return false;
    const hasTable = /\|.+\|\s*\n\s*\|[\s:-]+\|/.test(content);
    const headingCount = (content.match(/^#{1,3}\s+/gm) || []).length;
    return hasTable || headingCount >= 2;
}

function extractArtifactTitle(content: string, fallback: string): string {
    const h = content.match(/^#{1,3}\s+(.+)$/m);
    if (h?.[1]) return h[1].replace(/\*\*/g, "").trim().slice(0, 60);
    return fallback;
}

function classifyErrorMessage(content: string): {
    isError: boolean;
    title: string;
    summary: string;
    showSettingsLink: boolean;
} {
    const raw = String(content || "");
    const lower = raw.toLowerCase();
    const isProviderErr =
        raw.startsWith("All configured AI providers failed:") ||
        raw.startsWith("Selected model ") ||
        raw.startsWith("Selected AI provider ");
    if (!isProviderErr && !lower.includes("request timed out waiting for the agent")) {
        return { isError: false, title: "", summary: raw, showSettingsLink: false };
    }
    if (lower.includes("(429)") || lower.includes("quota exceeded") || lower.includes("rate limit")) {
        return {
            isError: true,
            title: "Provider quota / rate limit reached",
            summary: "The configured model temporarily ran out of free-tier quota or hit a rate limit. Retry shortly, switch models, or add a backup key.",
            showSettingsLink: true,
        };
    }
    if (lower.includes("(503)") || lower.includes("high demand") || lower.includes("overloaded")) {
        return {
            isError: true,
            title: "Upstream model overloaded (503)",
            summary: "The AI provider is temporarily experiencing high demand. Try again, switch to a faster model, or add a backup key.",
            showSettingsLink: true,
        };
    }
    if (lower.includes("timed out") || lower.includes("timeout")) {
        return {
            isError: true,
            title: "Request timed out",
            summary: "The AI model took too long to respond. Try again, switch to a faster model, or add a backup provider key.",
            showSettingsLink: true,
        };
    }
    return {
        isError: true,
        title: "AI provider request failed",
        summary: "The request could not be completed by the configured model. Check your API key or try again.",
        showSettingsLink: true,
    };
}

function toWorkspaceArtifact(raw: AgentThreadMessage["artifact"]): WorkspaceArtifact | null {
    if (!raw) return null;
    return {
        id: raw.id,
        title: raw.title,
        kind: raw.kind,
        visuals: (raw.visuals as unknown as ChatVisualSpec[] | undefined) || undefined,
        markdown: raw.markdown,
        createdAt: raw.createdAt,
    };
}

export default function AgentWorkspaceShell({
    agentId,
    meta,
    visuals,
    loading,
    documentCount,
    scopeMode,
    coverage,
    integrations,
    allIntegrations,
    view,
    onViewChange,
    onRefresh,
    onSyncIntegration,
    tabParam,
    initialPrompt,
}: Props) {
    const router = useRouter();
    const { role, canAccessPage } = usePermissions();
    const canLoadTriggers = role === "admin" || role === "superAdmin" || canAccessPage("settings");
    const canLoadOAuth = role === "admin" || (role === "team" && canAccessPage("integrations"));
    const Icon = meta.icon;

    // Tab + Adaptive Hybrid default
    const initialResolved = resolveInitialTabFromParams(
        tabParam,
        agentId,
        documentCount ?? 0
    );
    const [pickedTab, setPickedTab] = useState<WorkspaceTopTab | null>(
        tabParam ? initialResolved.tab : initialPrompt ? "agent" : null
    );
    const [dashboardView, setDashboardView] = useState<DashboardSubView>(initialResolved.dashboardView);
    const [hrReportsView, setHrReportsView] = useState<"reports" | "outreach">("reports");

    // Drawer & Artifact split pane (separate desktop/mobile states avoid hydration flicker & mobile auto-open)
    const [desktopDrawerOpen, setDesktopDrawerOpen] = useState(true);
    const [mobileDrawerOpen, setMobileDrawerOpen] = useState(false);
    const [activeArtifact, setActiveArtifact] = useState<WorkspaceArtifact | null>(null);
    const [expandedTraces, setExpandedTraces] = useState<Record<string, boolean>>({});

    // Upload modal
    const [uploadOpen, setUploadOpen] = useState(false);
    const [uploadInitialFiles, setUploadInitialFiles] = useState<File[] | null>(null);

    // Threads & chat state
    const [threads, setThreads] = useState<AgentThread[]>([]);
    const [activeThreadId, setActiveThreadId] = useState<string>("");
    const [hydratedThreads, setHydratedThreads] = useState(false);
    const [input, setInput] = useState("");
    const [sending, setSending] = useState(false);
    const [agentMode, setAgentMode] = useState(true); // Action Mode ON by default
    const [providers, setProviders] = useState<AgentProviderOption[]>([]);
    const [providersLoaded, setProvidersLoaded] = useState(false);
    const [selectedProvider, setSelectedProvider] = useState<string>("");
    const scrollRef = useRef<HTMLDivElement>(null);
    const abortRef = useRef<AbortController | null>(null);
    const sentInitialPromptRef = useRef(false);

    // Runs, approvals, undo, triggers scoped to this agent
    const [agentRuns, setAgentRuns] = useState<AgentRunItem[]>([]);
    const [agentApprovals, setAgentApprovals] = useState<PendingApprovalItem[]>([]);
    const [agentUndo, setAgentUndo] = useState<UndoActionItem[]>([]);
    const [agentTriggers, setAgentTriggers] = useState<AgentTrigger[]>([]);
    const [opsLoading, setOpsLoading] = useState(false);

    // Integration quick-connect
    const [oauthStatuses, setOauthStatuses] = useState<OAuthStatusResponse | null>(null);
    const [syncingId, setSyncingId] = useState<string | null>(null);
    const [connectingProviderId, setConnectingProviderId] = useState<string | null>(null);
    const [toastBanner, setToastBanner] = useState<{ tone: "ok" | "err"; text: string } | null>(null);

    const { docs: vaultDocs, loading: portfolioLoading, refresh: refreshPortfolio } = useAgentPortfolio(agentId);

    const portfolio = useMemo(
        () => mergePortfolioFiles(coverage, vaultDocs),
        [coverage, vaultDocs]
    );

    const metrics = useMemo(() => {
        const base = deriveWorkspaceMetrics(documentCount, coverage, integrations.length);
        if (portfolio.length <= base.totalDocs) return base;
        const totalDocs = portfolio.length;
        const chartedDocs = portfolio.filter((f) => f.inCharts).length;
        const skippedDocs = Math.max(0, totalDocs - chartedDocs);
        const healthScore = totalDocs > 0 ? Math.round((chartedDocs / totalDocs) * 100) : 0;
        const healthLabel: typeof base.healthLabel =
            totalDocs === 0 ? "Empty" : healthScore >= 85 ? "Ready" : healthScore >= 45 ? "Partial" : "Needs work";
        return { ...base, totalDocs, chartedDocs, skippedDocs, healthScore, healthLabel };
    }, [documentCount, coverage, integrations.length, portfolio]);

    // Adaptive Hybrid: derive tab from agentId + doc count until user explicitly clicks a tab.
    const tab: WorkspaceTopTab =
        pickedTab ?? resolveInitialTabFromParams(null, agentId, metrics.totalDocs).tab;
    const setTab = useCallback((next: WorkspaceTopTab) => setPickedTab(next), []);

    const spotlight = useMemo(
        () => deriveSpotlightKpis(agentId, visuals, coverage, metrics),
        [agentId, visuals, coverage, metrics]
    );

    const {
        rows: hrShortlist,
        pendingRows: hrPendingShortlistRows,
        pendingDocumentIds: hrPendingShortlistIds,
        loading: hrShortlistLoading,
        approving: hrShortlistApproving,
        approvingDocumentId: hrShortlistApprovingId,
        refresh: refreshHrShortlist,
        approve: approveHrShortlist,
    } = useHrShortlist(agentId === "hr_agent");

    const hrSnapshot = useMemo(
        () =>
            agentId === "hr_agent"
                ? deriveHrWorkforceSnapshot(vaultDocs, portfolio, visuals, coverage, metrics, {
                      shortlist: hrShortlist,
                      pendingShortlistIds: hrPendingShortlistIds,
                      pendingShortlistRows: hrPendingShortlistRows,
                  })
                : null,
        [agentId, vaultDocs, portfolio, visuals, coverage, metrics, hrShortlist, hrPendingShortlistIds, hrPendingShortlistRows]
    );
    const procSnapshot = useMemo(
        () =>
            agentId === "procurement_agent"
                ? deriveProcurementSnapshot(vaultDocs, visuals, coverage, metrics)
                : null,
        [agentId, vaultDocs, visuals, coverage, metrics]
    );
    const compSnapshot = useMemo(
        () =>
            agentId === "compliance_agent"
                ? deriveComplianceSnapshot(vaultDocs, visuals, coverage, metrics)
                : null,
        [agentId, vaultDocs, visuals, coverage, metrics]
    );
    const financeSnapshot = useMemo(
        () =>
            agentId === "finance_agent"
                ? deriveFinanceSnapshot(vaultDocs, visuals, coverage, metrics)
                : null,
        [agentId, vaultDocs, visuals, coverage, metrics]
    );

    // Load agent tool slots from live org connections
    const { slots: toolSlots, connectedCount, featuredCount } = useMemo(
        () => buildAgentToolSlots(agentId, allIntegrations),
        [agentId, allIntegrations]
    );
    const notionConnected = useMemo(
        () => allIntegrations.some((c) => c.providerId === "notion" && c.isActive !== false),
        [allIntegrations]
    );

    // Load persisted threads per agent (deferred via microtask to avoid sync setState in effect)
    useEffect(() => {
        let cancelled = false;
        queueMicrotask(() => {
            if (cancelled) return;
            const existing = loadAgentThreads(agentId);
            if (existing.length > 0) {
                setThreads(existing);
                setActiveThreadId(existing[0].id);
            } else {
                const fresh = createEmptyThread();
                setThreads([fresh]);
                setActiveThreadId(fresh.id);
            }
            setHydratedThreads(true);
        });
        return () => {
            cancelled = true;
        };
    }, [agentId]);

    useEffect(() => {
        if (!hydratedThreads) return;
        saveAgentThreads(agentId, threads);
    }, [agentId, threads, hydratedThreads]);

    // Load configured backend LLM providers (exact saved model IDs only)
    useEffect(() => {
        let cancelled = false;
        void fetchAgentProviders()
            .then((rows) => {
                if (cancelled) return;
                setProviders(rows);
                setSelectedProvider((prev) => {
                    const validKeys = rows
                        .filter((r) => Boolean(r.model?.trim()))
                        .map((r) => `${r.provider}::${r.model.trim()}`);
                    if (prev && validKeys.includes(prev)) return prev;
                    return validKeys[0] || "";
                });
            })
            .catch(() => {
                if (!cancelled) {
                    setProviders([]);
                    setSelectedProvider("");
                }
            })
            .finally(() => {
                if (!cancelled) setProvidersLoaded(true);
            });
        return () => {
            cancelled = true;
        };
    }, []);

    // Load runs, approvals, undo, triggers for this agent
    const loadOps = useCallback(async () => {
        setOpsLoading(true);
        try {
            const [runsRes, aprRes, undoRes, trigRes] = await Promise.all([
                fetchAgentRuns(undefined, agentId).catch(() => []),
                fetchApprovals("pending", agentId).catch(() => []),
                fetchUndoActions("all", agentId).catch(() => []),
                canLoadTriggers
                    ? listAgentTriggers().catch(() => ({ triggers: [], templates: [] }))
                    : Promise.resolve({ triggers: [], templates: [] }),
            ]);
            setAgentRuns(runsRes);
            setAgentApprovals(aprRes);
            setAgentUndo(undoRes);
            setAgentTriggers(trigRes.triggers.filter((t) => t.agentId === agentId));
        } finally {
            setOpsLoading(false);
        }
    }, [agentId, canLoadTriggers]);

    useEffect(() => {
        let cancelled = false;
        (async () => {
            const [runsRes, aprRes, undoRes, trigRes] = await Promise.all([
                fetchAgentRuns(undefined, agentId).catch(() => []),
                fetchApprovals("pending", agentId).catch(() => []),
                fetchUndoActions("all", agentId).catch(() => []),
                canLoadTriggers
                    ? listAgentTriggers().catch(() => ({ triggers: [], templates: [] }))
                    : Promise.resolve({ triggers: [], templates: [] }),
            ]);
            if (cancelled) return;
            setAgentRuns(runsRes);
            setAgentApprovals(aprRes);
            setAgentUndo(undoRes);
            setAgentTriggers(trigRes.triggers.filter((t) => t.agentId === agentId));
        })();
        return () => {
            cancelled = true;
        };
    }, [agentId, canLoadTriggers]);

    // Fetch OAuth status silently (for 1-click Connect inside Tools drawer)
    useEffect(() => {
        if (!canLoadOAuth) return;
        let cancelled = false;
        void fetchOAuthStatuses()
            .then((data) => {
                if (!cancelled) setOauthStatuses(data);
            })
            .catch(() => {
                /* optional */
            });
        return () => {
            cancelled = true;
        };
    }, [canLoadOAuth]);

    // Listen for OAuth popup completion
    useEffect(() => {
        const onMessage = (event: MessageEvent) => {
            if (event.origin !== window.location.origin) return;
            const data = event.data as { type?: string; status?: string; message?: string; providerId?: string } | null;
            if (!data || data.type !== "vd_oauth_result") return;
            setConnectingProviderId(null);
            if (data.status === "success") {
                setToastBanner({ tone: "ok", text: data.message || `Connected ${data.providerId || "tool"}.` });
                onRefresh();
            } else {
                setToastBanner({ tone: "err", text: data.message || "Connection failed." });
            }
        };
        window.addEventListener("message", onMessage);
        return () => window.removeEventListener("message", onMessage);
    }, [onRefresh]);

    const activeThread = useMemo(
        () => threads.find((t) => t.id === activeThreadId) || threads[0] || null,
        [threads, activeThreadId]
    );

    const handleRefreshAll = useCallback(() => {
        onRefresh();
        void refreshPortfolio();
        void loadOps();
        if (agentId === "hr_agent") void refreshHrShortlist();
    }, [onRefresh, refreshPortfolio, loadOps, agentId, refreshHrShortlist]);

    const sendMessage = useCallback(
        async (text: string) => {
            const trimmed = text.trim();
            if (!trimmed || sending || !activeThread) return;
            setInput("");
            const targetThreadId = activeThread.id;
            const currentSessionId = activeThread.sessionId;
            const nowIso = new Date().toISOString();

            const userMsg: AgentThreadMessage = {
                id: `u_${Date.now()}`,
                role: "user",
                content: trimmed,
                createdAt: nowIso,
            };

            setThreads((prev) =>
                prev.map((thr) =>
                    thr.id === targetThreadId
                        ? {
                              ...thr,
                              title: thr.messages.length === 0 ? makeThreadTitle(trimmed) : thr.title,
                              updatedAt: nowIso,
                              messages: [...thr.messages, userMsg],
                          }
                        : thr
                )
            );
            setSending(true);
            abortRef.current?.abort();
            abortRef.current = new AbortController();

            requestAnimationFrame(() => {
                scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior: "smooth" });
            });

            try {
                const body: Record<string, unknown> = {
                    message: trimmed,
                    phase3Agent: agentId,
                };
                if (currentSessionId) body.sessionId = currentSessionId;
                if (agentMode) {
                    body.agentMode = true;
                    if (selectedProvider) {
                        const [prov, mod] = selectedProvider.split("::");
                        if (prov) body.provider = prov;
                        if (mod) body.model = mod;
                    }
                }
                const data = await apiRequest("/docs/chat", {
                    method: "POST",
                    body: JSON.stringify(body),
                    signal: abortRef.current.signal,
                    timeoutMs: agentMode ? 180_000 : 90_000,
                });
                const nextSessionId = data?.data?.sessionId ? String(data.data.sessionId) : currentSessionId;
                const reply = String(data?.data?.reply || "No response.");
                const replyVisuals = Array.isArray(data?.data?.visuals)
                    ? (data.data.visuals as ChatVisualSpec[])
                    : [];
                const steps = Array.isArray(data?.data?.steps)
                    ? (data.data.steps as AgentStepTraceItem[])
                    : undefined;
                const pendingApprovals = Array.isArray(data?.data?.pendingApprovals)
                    ? (data.data.pendingApprovals as PendingApprovalItem[])
                    : undefined;

                let artifact: AgentThreadMessage["artifact"];
                if (replyVisuals.length > 0) {
                    const artId = `art_${Date.now()}`;
                    artifact = {
                        id: artId,
                        title: replyVisuals[0]?.title || `${meta.shortName} Analytics`,
                        kind: "visuals",
                        visuals: replyVisuals as unknown as Array<Record<string, unknown>>,
                        markdown: reply.length > 180 ? reply : undefined,
                        createdAt: new Date().toISOString(),
                    };
                    setActiveArtifact(toWorkspaceArtifact(artifact));
                } else if (shouldCreateMarkdownArtifact(reply)) {
                    const artId = `art_${Date.now()}`;
                    artifact = {
                        id: artId,
                        title: extractArtifactTitle(reply, `${meta.shortName} Brief`),
                        kind: "markdown",
                        markdown: reply,
                        createdAt: new Date().toISOString(),
                    };
                }

                const assistantMsg: AgentThreadMessage = {
                    id: `a_${Date.now()}`,
                    role: "assistant",
                    content: reply,
                    runId: data?.data?.runId,
                    provider: data?.data?.provider || null,
                    model: data?.data?.model || null,
                    fallbackFrom: data?.data?.fallbackFrom || null,
                    steps: steps as unknown as Array<Record<string, unknown>> | undefined,
                    pendingApprovals: pendingApprovals as unknown as Array<Record<string, unknown>> | undefined,
                    artifact,
                    createdAt: new Date().toISOString(),
                };

                setThreads((prev) =>
                    prev.map((thr) =>
                        thr.id === targetThreadId
                            ? {
                                  ...thr,
                                  sessionId: nextSessionId || null,
                                  updatedAt: new Date().toISOString(),
                                  messages: [...thr.messages, assistantMsg],
                              }
                            : thr
                    )
                );

                const shouldRefresh =
                    data?.data?.model === "agent-analytics" ||
                    replyVisuals.length > 0 ||
                    Boolean(steps && steps.length > 0) ||
                    Boolean(pendingApprovals && pendingApprovals.length > 0);
                if (shouldRefresh) {
                    handleRefreshAll();
                }
            } catch (e: unknown) {
                if (e instanceof Error && e.name === "AbortError") return;
                const msg = e instanceof Error && e.message ? e.message : "Request failed. Please try again.";
                setThreads((prev) =>
                    prev.map((thr) =>
                        thr.id === targetThreadId
                            ? {
                                  ...thr,
                                  updatedAt: new Date().toISOString(),
                                  messages: [
                                      ...thr.messages,
                                      {
                                          id: `e_${Date.now()}`,
                                          role: "assistant",
                                          content: msg,
                                          createdAt: new Date().toISOString(),
                                      },
                                  ],
                              }
                            : thr
                    )
                );
            } finally {
                setSending(false);
                requestAnimationFrame(() => {
                    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior: "smooth" });
                });
            }
        },
        [activeThread, sending, agentId, agentMode, selectedProvider, meta.shortName, handleRefreshAll]
    );

    // Handle ?q= initial prompt from /agents quick-launch bar
    useEffect(() => {
        if (!hydratedThreads || !activeThread || !initialPrompt || sentInitialPromptRef.current) return;
        sentInitialPromptRef.current = true;
        setTab("agent");
        if (typeof window !== "undefined") {
            const url = new URL(window.location.href);
            url.searchParams.delete("q");
            window.history.replaceState({}, "", url.pathname + url.search);
        }
        void sendMessage(initialPrompt);
    }, [hydratedThreads, activeThread, initialPrompt, sendMessage, setTab]);

    const handleNewThread = () => {
        const fresh = createEmptyThread();
        setThreads((prev) => [fresh, ...prev]);
        setActiveThreadId(fresh.id);
        setActiveArtifact(null);
        setTab("agent");
    };

    const handleDeleteThread = (threadId: string) => {
        setThreads((prev) => {
            const next = prev.filter((t) => t.id !== threadId);
            if (!next.length) {
                const fresh = createEmptyThread();
                setActiveThreadId(fresh.id);
                return [fresh];
            }
            if (activeThreadId === threadId) {
                setActiveThreadId(next[0].id);
                setActiveArtifact(null);
            }
            return next;
        });
    };

    const handleOpenAgentWithPrompt = (prompt?: string) => {
        setTab("agent");
        if (prompt) void sendMessage(prompt);
    };

    const handleConnectTool = async (providerId: string) => {
        const oauthInfo = oauthStatuses?.providers[providerId];
        const canInstantPopup =
            oauthInfo && (oauthInfo.configured || oauthInfo.nangoConfigured) && !oauthInfo.supportsDualOAuth;
        if (canInstantPopup) {
            setConnectingProviderId(providerId);
            try {
                const started = await startProviderOAuth({ providerId });
                if (started.mode === "nango") {
                    router.push(`/admin/integrations?connect=${encodeURIComponent(providerId)}`);
                    setConnectingProviderId(null);
                    return;
                }
                const popup = window.open(
                    started.authorizeUrl,
                    `vd_oauth_${providerId}`,
                    "width=580,height=720,menubar=no,toolbar=no,status=no"
                );
                if (!popup) {
                    setConnectingProviderId(null);
                    router.push(`/admin/integrations?connect=${encodeURIComponent(providerId)}`);
                }
            } catch {
                setConnectingProviderId(null);
                router.push(`/admin/integrations?connect=${encodeURIComponent(providerId)}`);
            }
            return;
        }
        router.push(`/admin/integrations?connect=${encodeURIComponent(providerId)}`);
    };

    const handleSyncConnection = async (connectionId: string) => {
        if (!onSyncIntegration) return;
        setSyncingId(connectionId);
        try {
            const message = await onSyncIntegration(connectionId);
            setToastBanner({ tone: "ok", text: message || "Sync complete." });
            handleRefreshAll();
        } catch (e: unknown) {
            setToastBanner({ tone: "err", text: e instanceof Error ? e.message : "Sync failed." });
        } finally {
            setSyncingId(null);
        }
    };

    const handleApproveShortlist = async (documentIds: string[]) => {
        await approveHrShortlist(documentIds);
        void refreshPortfolio();
        onRefresh();
    };

    const handleSaveArtifactToNotion = (artifact: WorkspaceArtifact) => {
        const content = artifact.markdown || `Summary for ${artifact.title}`;
        void sendMessage(`Save this into a new Notion page titled "${artifact.title}":\n\n${content.slice(0, 2000)}`);
    };

    const openUploadModal = (initialFiles?: File[]) => {
        setUploadInitialFiles(initialFiles && initialFiles.length > 0 ? initialFiles : null);
        setUploadOpen(true);
    };

    const topTabs: Array<{ id: WorkspaceTopTab; label: string; badge?: number }> = [
        { id: "agent", label: "Agent" },
        { id: "dashboard", label: "Dashboard" },
        { id: "runs", label: "Runs & Rules", badge: agentApprovals.length || undefined },
    ];

    const messages = activeThread?.messages || [];
    const starterCards = AGENT_STARTER_CARDS[agentId] || [];

    const handleToggleToolsDrawer = () => {
        if (activeArtifact) {
            setActiveArtifact(null);
            setDesktopDrawerOpen(true);
            return;
        }
        if (typeof window !== "undefined" && window.innerWidth < 1280) {
            setMobileDrawerOpen((v) => !v);
        } else {
            setDesktopDrawerOpen((v) => !v);
        }
    };

    const showArtifactSplit = tab === "agent" && Boolean(activeArtifact);
    const showDesktopDrawer = !showArtifactSplit && desktopDrawerOpen;
    const showMobileDrawer = !showArtifactSplit && mobileDrawerOpen;

    return (
        <div className="flex flex-col h-full min-h-0 bg-background overflow-hidden">
            {/* Slim single-row 52px top bar (Option C) */}
            <header className="shrink-0 h-[52px] border-b border-border bg-surface px-4 sm:px-5 flex items-center justify-between gap-3">
                <div className="flex items-center gap-5 min-w-0 h-full">
                    <div className="flex items-center gap-2.5 shrink-0">
                        <div
                            className="h-7 w-7 rounded-lg flex items-center justify-center shrink-0"
                            style={{ backgroundColor: meta.accentMuted, color: meta.accent }}
                        >
                            <Icon size={15} />
                        </div>
                        <span className="text-[14px] font-semibold tracking-tight text-foreground truncate">
                            {meta.shortName}
                        </span>
                    </div>

                    <nav className="flex items-center gap-1 h-full overflow-x-auto scrollbar-none" aria-label="Workspace sections">
                        {topTabs.map((t) => {
                            const active = tab === t.id;
                            return (
                                <button
                                    key={t.id}
                                    type="button"
                                    onClick={() => setTab(t.id)}
                                    className={cn(
                                        "relative h-full px-3 inline-flex items-center gap-1.5 text-[13px] whitespace-nowrap transition-colors shrink-0",
                                        active
                                            ? "font-semibold text-foreground"
                                            : "font-medium text-foreground-muted hover:text-foreground"
                                    )}
                                >
                                    {t.label}
                                    {t.badge !== undefined && t.badge > 0 && (
                                        <span className="rounded-full bg-amber-500 text-white px-1.5 py-0.5 text-[9.5px] font-bold leading-none tabular-nums">
                                            {t.badge}
                                        </span>
                                    )}
                                    {active && (
                                        <span className="absolute bottom-0 left-2 right-2 h-[2px] rounded-full bg-sky-600" />
                                    )}
                                </button>
                            );
                        })}
                    </nav>
                </div>

                <div className="flex items-center gap-2 shrink-0">
                    {tab !== "agent" && (
                        <button
                            type="button"
                            onClick={handleRefreshAll}
                            disabled={loading || opsLoading}
                            aria-label="Refresh workspace"
                            title="Refresh"
                            className="hidden sm:inline-flex h-8 w-8 items-center justify-center rounded-lg border border-border bg-surface text-foreground-muted hover:text-foreground hover:bg-surface-2 disabled:opacity-50"
                        >
                            <RefreshCw size={13} className={loading || opsLoading ? "animate-spin" : ""} />
                        </button>
                    )}

                    <button
                        type="button"
                        onClick={handleToggleToolsDrawer}
                        aria-pressed={showDesktopDrawer || showMobileDrawer}
                        className={cn(
                            "inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-[12px] font-medium transition-colors",
                            showDesktopDrawer || showMobileDrawer
                                ? "border-sky-300 bg-sky-50 text-sky-800 dark:bg-sky-500/15 dark:text-sky-300"
                                : "border-border bg-surface text-foreground hover:bg-surface-2"
                        )}
                    >
                        <Zap size={12} className={connectedCount > 0 ? "text-amber-500 fill-amber-400" : "text-foreground-muted"} />
                        <span className="hidden sm:inline">Tools</span>
                        <span className="tabular-nums text-[11px] opacity-80">
                            {connectedCount}/{featuredCount}
                        </span>
                    </button>

                    <button
                        type="button"
                        onClick={() => openUploadModal()}
                        className="inline-flex items-center gap-1.5 rounded-lg bg-sky-600 px-3 py-1.5 text-[12px] font-semibold text-white hover:bg-sky-700 transition-colors"
                    >
                        <Plus size={13} strokeWidth={2.5} />
                        <span className="hidden sm:inline">Upload</span>
                    </button>
                </div>
            </header>

            {toastBanner && (
                <div
                    className={cn(
                        "shrink-0 px-4 py-2 text-xs font-medium flex items-center justify-between gap-2 border-b",
                        toastBanner.tone === "ok"
                            ? "bg-emerald-50 border-emerald-200 text-emerald-800"
                            : "bg-rose-50 border-rose-200 text-rose-700"
                    )}
                    role="status"
                >
                    <span>{toastBanner.text}</span>
                    <button
                        type="button"
                        onClick={() => setToastBanner(null)}
                        aria-label="Dismiss message"
                        className="p-0.5 rounded hover:bg-black/5"
                    >
                        <X size={13} />
                    </button>
                </div>
            )}

            {/* Main workspace body */}
            <div className="flex-1 min-h-0 flex overflow-hidden relative">
                {/* Left / Center Stage */}
                <div
                    className={cn(
                        "min-w-0 min-h-0 flex flex-col flex-1",
                        showArtifactSplit && "xl:w-1/2 xl:flex-none"
                    )}
                >
                    {tab === "agent" && (
                        <>
                            <div ref={scrollRef} className="flex-1 min-h-0 overflow-y-auto px-4 sm:px-6">
                                <div className="max-w-3xl mx-auto pt-6 sm:pt-8 pb-8 space-y-6">
                                    {messages.length === 0 ? (
                                        <div className="pt-4 sm:pt-10 space-y-7">
                                            <div className="text-center space-y-2.5">
                                                <div
                                                    className="h-12 w-12 rounded-2xl mx-auto flex items-center justify-center"
                                                    style={{ backgroundColor: meta.accentMuted, color: meta.accent }}
                                                >
                                                    <Icon size={22} />
                                                </div>
                                                <h1 className="text-xl sm:text-2xl font-semibold tracking-tight text-foreground">
                                                    {meta.shortName} Agent
                                                </h1>
                                                <p className="text-[13px] text-foreground-muted max-w-md mx-auto leading-relaxed">
                                                    {meta.tagline}
                                                </p>
                                            </div>

                                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 max-w-2xl mx-auto">
                                                {starterCards.map((card) => (
                                                    <button
                                                        key={card.title}
                                                        type="button"
                                                        onClick={() => void sendMessage(card.prompt)}
                                                        className="text-left rounded-xl border border-border bg-surface px-4 py-3 hover:border-sky-300 hover:bg-surface-2/40 transition-all group"
                                                    >
                                                        <p className="text-[13px] font-semibold text-foreground group-hover:text-sky-700 transition-colors">
                                                            {card.title}
                                                        </p>
                                                        <p className="text-[11.5px] text-foreground-muted mt-0.5 line-clamp-1">
                                                            {card.subtitle}
                                                        </p>
                                                    </button>
                                                ))}
                                            </div>
                                        </div>
                                    ) : (
                                        messages.map((m) => {
                                            const steps = (m.steps || []) as unknown as AgentStepTraceItem[];
                                            const approvals = (m.pendingApprovals || []) as unknown as PendingApprovalItem[];
                                            const isTraceOpen = Boolean(expandedTraces[m.id]);

                                            if (m.role === "user") {
                                                return (
                                                    <div key={m.id} className="flex justify-end">
                                                        <div className="max-w-[82%] rounded-2xl bg-surface-2/90 border border-border/70 px-4 py-2.5 text-[14px] leading-relaxed text-foreground">
                                                            {m.content}
                                                        </div>
                                                    </div>
                                                );
                                            }

                                            return (
                                                <div key={m.id} className="space-y-2.5">
                                                    {/* Compact tool trace pills (Option A / C) */}
                                                    {steps.length > 0 && (
                                                        <div className="flex flex-wrap items-center gap-1.5">
                                                            {steps.map((step) => {
                                                                const ok = step.status === "completed";
                                                                const fail = step.status === "failed";
                                                                const apr = step.status === "awaiting_approval";
                                                                return (
                                                                    <button
                                                                        key={step.stepIndex}
                                                                        type="button"
                                                                        onClick={() =>
                                                                            setExpandedTraces((prev) => ({
                                                                                ...prev,
                                                                                [m.id]: !prev[m.id],
                                                                            }))
                                                                        }
                                                                        className={cn(
                                                                            "inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-[11px] font-medium transition-colors",
                                                                            ok
                                                                                ? "border-emerald-200 bg-emerald-50 text-emerald-800 hover:bg-emerald-100/70"
                                                                                : fail
                                                                                  ? "border-rose-200 bg-rose-50 text-rose-700"
                                                                                  : apr
                                                                                    ? "border-amber-200 bg-amber-50 text-amber-800"
                                                                                    : "border-border bg-surface text-foreground-muted"
                                                                        )}
                                                                    >
                                                                        {ok ? (
                                                                            <CheckCircle2 size={12} className="shrink-0" />
                                                                        ) : fail ? (
                                                                            <XCircle size={12} className="shrink-0" />
                                                                        ) : apr ? (
                                                                            <ShieldAlert size={12} className="shrink-0" />
                                                                        ) : null}
                                                                        <span className="truncate max-w-[260px]">
                                                                            {summarizeStepPill(step)}
                                                                        </span>
                                                                        <ChevronDown
                                                                            size={10}
                                                                            className={cn(
                                                                                "opacity-60 transition-transform",
                                                                                isTraceOpen && "rotate-180"
                                                                            )}
                                                                        />
                                                                    </button>
                                                                );
                                                            })}
                                                        </div>
                                                    )}

                                                    {isTraceOpen && steps.length > 0 && (
                                                        <AgentStepTrace steps={steps} runId={m.runId} defaultOpen />
                                                    )}

                                                    {/* Clean borderless assistant prose OR compact inline error card */}
                                                    {(() => {
                                                        const errInfo = m.id.startsWith("e_")
                                                            ? (() => {
                                                                  const c = classifyErrorMessage(m.content);
                                                                  return c.isError
                                                                      ? c
                                                                      : {
                                                                            isError: true,
                                                                            title: "Something went wrong",
                                                                            summary: m.content,
                                                                            showSettingsLink: false,
                                                                        };
                                                              })()
                                                            : classifyErrorMessage(m.content);
                                                        if (errInfo.isError) {
                                                            return (
                                                                <div className="rounded-xl border border-amber-200 bg-amber-50/75 px-4 py-3 text-[13px] text-amber-950 space-y-1.5 max-w-[68ch]">
                                                                    <div className="flex items-start justify-between gap-3">
                                                                        <p className="font-semibold text-amber-900">{errInfo.title}</p>
                                                                        {errInfo.showSettingsLink && (
                                                                            <button
                                                                                type="button"
                                                                                onClick={() => router.push("/admin/settings")}
                                                                                className="shrink-0 text-[11.5px] font-medium text-sky-700 hover:text-sky-800 hover:underline cursor-pointer"
                                                                            >
                                                                                AI Engine Config →
                                                                            </button>
                                                                        )}
                                                                    </div>
                                                                    <p className="text-[12.5px] leading-relaxed text-amber-900/90">
                                                                        {errInfo.summary}
                                                                    </p>
                                                                    {m.content !== errInfo.summary && (
                                                                        <details className="pt-1">
                                                                            <summary className="text-[11px] font-medium text-amber-800/80 cursor-pointer hover:text-amber-950">
                                                                                Technical details
                                                                            </summary>
                                                                            <pre className="mt-1.5 whitespace-pre-wrap break-words rounded-lg border border-amber-200/80 bg-white/70 p-2 text-[10.5px] font-mono text-amber-900/90">
                                                                                {m.content}
                                                                            </pre>
                                                                        </details>
                                                                    )}
                                                                </div>
                                                            );
                                                        }
                                                        return (
                                                            <div className="text-[14px] leading-relaxed text-foreground">
                                                                <WorkspaceChatMarkdown content={m.content} />
                                                            </div>
                                                        );
                                                    })()}

                                                    {/* Clickable Artifact chip card (Option C) */}
                                                    {m.artifact && (
                                                        <button
                                                            type="button"
                                                            onClick={() => setActiveArtifact(toWorkspaceArtifact(m.artifact))}
                                                            className={cn(
                                                                "inline-flex items-center gap-2.5 rounded-xl border px-3.5 py-2.5 text-left transition-all",
                                                                activeArtifact?.id === m.artifact.id
                                                                    ? "border-sky-400 bg-sky-50/80 text-sky-900"
                                                                    : "border-border bg-surface hover:border-sky-300 hover:bg-sky-50/40"
                                                            )}
                                                        >
                                                            <FileText size={15} className="text-sky-600 shrink-0" />
                                                            <span className="text-[12.5px] font-semibold truncate max-w-[280px]">
                                                                {m.artifact.title}
                                                            </span>
                                                            <span className="text-[11px] font-medium text-sky-600 shrink-0">
                                                                {activeArtifact?.id === m.artifact.id
                                                                    ? "Preview open"
                                                                    : "Open preview →"}
                                                            </span>
                                                        </button>
                                                    )}

                                                    {/* Inline Tier-3 Approval Cards */}
                                                    {approvals.length > 0 && (
                                                        <div className="space-y-2.5 pt-1">
                                                            {approvals.map((apr) => (
                                                                <AgentApprovalCard
                                                                    key={apr.approvalId}
                                                                    approval={apr}
                                                                    onResolved={(outcome) => {
                                                                        if (outcome.resumedReply && activeThread) {
                                                                            const targetId = activeThread.id;
                                                                            setThreads((prev) =>
                                                                                prev.map((thr) =>
                                                                                    thr.id === targetId
                                                                                        ? {
                                                                                              ...thr,
                                                                                              updatedAt: new Date().toISOString(),
                                                                                              messages: [
                                                                                                  ...thr.messages,
                                                                                                  {
                                                                                                      id: `res_${Date.now()}`,
                                                                                                      role: "assistant",
                                                                                                      content: outcome.resumedReply!,
                                                                                                      runId: apr.runId,
                                                                                                      steps: outcome.resumedSteps,
                                                                                                      pendingApprovals: outcome.nextApprovals as unknown as Array<Record<string, unknown>> | undefined,
                                                                                                      createdAt: new Date().toISOString(),
                                                                                                  },
                                                                                              ],
                                                                                          }
                                                                                        : thr
                                                                                )
                                                                            );
                                                                        }
                                                                        handleRefreshAll();
                                                                    }}
                                                                />
                                                            ))}
                                                        </div>
                                                    )}

                                                    {m.model && (
                                                        <div className="flex flex-wrap items-center gap-2 text-[10px] font-mono">
                                                            <span
                                                                className="text-foreground-muted"
                                                                title={m.provider || undefined}
                                                            >
                                                                {m.model}
                                                            </span>
                                                            {m.fallbackFrom && (
                                                                <span
                                                                    title={m.fallbackFrom.reason}
                                                                    className="rounded-md border border-amber-400/50 bg-amber-50 px-1.5 py-0.5 text-[9.5px] font-sans text-amber-800"
                                                                >
                                                                    Fallback from {m.fallbackFrom.provider}/{m.fallbackFrom.model}
                                                                </span>
                                                            )}
                                                        </div>
                                                    )}
                                                </div>
                                            );
                                        })
                                    )}

                                    {sending && (
                                        <AgentThinkingIndicator
                                            agentMode={agentMode}
                                            accent={meta.accent}
                                        />
                                    )}
                                </div>
                            </div>

                            {/* Floating bottom composer */}
                            <div className="shrink-0 relative px-4 sm:px-6 pb-4 pt-3 bg-background">
                                <div className="pointer-events-none absolute -top-6 left-0 right-0 h-6 bg-linear-to-t from-background to-transparent" />
                                <div className="max-w-3xl mx-auto">
                                    <AgentWorkspaceComposer
                                        idPrefix={agentId}
                                        value={input}
                                        onChange={setInput}
                                        onSend={() => void sendMessage(input)}
                                        onStop={() => {
                                            abortRef.current?.abort();
                                            setSending(false);
                                        }}
                                        onAttachClick={() => openUploadModal()}
                                        sending={sending}
                                        placeholder={`Ask or tell ${meta.shortName} what to do…`}
                                        agentMode={agentMode}
                                        onToggleAgentMode={() => setAgentMode((v) => !v)}
                                        providers={providers}
                                        providersLoaded={providersLoaded}
                                        selectedProvider={selectedProvider}
                                        onSelectedProviderChange={setSelectedProvider}
                                    />
                                </div>
                            </div>
                        </>
                    )}

                    {tab === "dashboard" && (
                        <div className="flex-1 min-h-0 overflow-y-auto">
                            <AgentWorkspaceDashboard
                                agentId={agentId}
                                meta={meta}
                                subView={dashboardView}
                                onSubViewChange={setDashboardView}
                                hrReportsView={hrReportsView}
                                onHrReportsViewChange={setHrReportsView}
                                visuals={visuals}
                                loading={loading}
                                documentCount={documentCount}
                                scopeMode={scopeMode}
                                coverage={coverage}
                                metrics={metrics}
                                kpis={spotlight}
                                portfolio={portfolio}
                                portfolioLoading={portfolioLoading}
                                vaultDocs={vaultDocs}
                                connectedToolsCount={connectedCount}
                                pendingApprovalsCount={agentApprovals.length}
                                view={view}
                                onViewChange={onViewChange}
                                onRefresh={handleRefreshAll}
                                onOpenAgent={handleOpenAgentWithPrompt}
                                onOpenUpload={() => openUploadModal()}
                                financeSnapshot={financeSnapshot}
                                hrSnapshot={hrSnapshot}
                                procSnapshot={procSnapshot}
                                compSnapshot={compSnapshot}
                                hrShortlist={hrShortlist}
                                hrPendingShortlistRows={hrPendingShortlistRows}
                                hrPendingShortlistIds={hrPendingShortlistIds}
                                hrShortlistLoading={hrShortlistLoading}
                                hrShortlistApproving={hrShortlistApproving}
                                hrShortlistApprovingId={hrShortlistApprovingId}
                                onApproveShortlist={handleApproveShortlist}
                                onOpenFullChat={(p) => {
                                    const base = agentChatPath(agentId);
                                    router.push(p ? `${base}&q=${encodeURIComponent(p)}` : base);
                                }}
                            />
                        </div>
                    )}

                    {tab === "runs" && (
                        <div className="flex-1 min-h-0 overflow-y-auto">
                            <AgentWorkspaceRunsPanel
                                agentName={meta.shortName}
                                approvals={agentApprovals}
                                runs={agentRuns}
                                undoActions={agentUndo}
                                triggers={agentTriggers}
                                loading={opsLoading}
                                onRefresh={() => void loadOps()}
                            />
                        </div>
                    )}
                </div>

                {/* Right Pane: Live Artifact Split (Option C) */}
                {showArtifactSplit && activeArtifact && (
                    <div className="hidden xl:flex xl:w-1/2 min-h-0 flex-col">
                        <AgentWorkspaceArtifactPane
                            artifact={activeArtifact}
                            notionConnected={notionConnected}
                            onSaveToNotion={handleSaveArtifactToNotion}
                            onClose={() => setActiveArtifact(null)}
                        />
                    </div>
                )}

                {/* Mobile/Laptop Artifact Overlay */}
                {showArtifactSplit && activeArtifact && (
                    <div className="xl:hidden fixed inset-0 z-40 flex justify-end bg-black/30 backdrop-blur-xs">
                        <div className="w-full max-w-2xl h-full bg-surface shadow-2xl">
                            <AgentWorkspaceArtifactPane
                                artifact={activeArtifact}
                                notionConnected={notionConnected}
                                onSaveToNotion={handleSaveArtifactToNotion}
                                onClose={() => setActiveArtifact(null)}
                            />
                        </div>
                    </div>
                )}

                {/* Right Pane: Context Drawer (Option A) — Desktop docked */}
                {showDesktopDrawer && (
                    <div className="hidden xl:block w-[296px] shrink-0 h-full min-h-0">
                        <AgentWorkspaceContextDrawer
                            agentName={meta.shortName}
                            accent={meta.accent}
                            toolSlots={toolSlots}
                            syncingId={syncingId}
                            onSyncConnection={onSyncIntegration ? handleSyncConnection : undefined}
                            onConnectTool={(pid) => void handleConnectTool(pid)}
                            connectingProviderId={connectingProviderId}
                            portfolio={portfolio}
                            onOpenUpload={openUploadModal}
                            triggers={agentTriggers}
                            threads={threads}
                            activeThreadId={activeThreadId}
                            onSelectThread={(tid) => {
                                setActiveThreadId(tid);
                                setActiveArtifact(null);
                                setTab("agent");
                            }}
                            onNewThread={handleNewThread}
                            onDeleteThread={handleDeleteThread}
                        />
                    </div>
                )}

                {/* Mobile/Laptop Context Drawer Overlay */}
                {showMobileDrawer && (
                    <div
                        className="xl:hidden fixed inset-0 z-40 flex justify-end bg-black/30 backdrop-blur-xs"
                        onClick={() => setMobileDrawerOpen(false)}
                    >
                        <div
                            className="w-[300px] max-w-[90vw] h-full bg-surface shadow-2xl flex flex-col"
                            onClick={(e) => e.stopPropagation()}
                        >
                            <div className="shrink-0 flex items-center justify-between px-4 py-3 border-b border-border">
                                <span className="text-xs font-semibold text-foreground">{meta.shortName} Context</span>
                                <button
                                    type="button"
                                    onClick={() => setMobileDrawerOpen(false)}
                                    aria-label="Close drawer"
                                    className="rounded-lg p-1 text-foreground-muted hover:text-foreground hover:bg-surface-2"
                                >
                                    <X size={15} />
                                </button>
                            </div>
                            <div className="flex-1 min-h-0">
                                <AgentWorkspaceContextDrawer
                                    agentName={meta.shortName}
                                    accent={meta.accent}
                                    toolSlots={toolSlots}
                                    syncingId={syncingId}
                                    onSyncConnection={onSyncIntegration ? handleSyncConnection : undefined}
                                    onConnectTool={(pid) => void handleConnectTool(pid)}
                                    connectingProviderId={connectingProviderId}
                                    portfolio={portfolio}
                                    onOpenUpload={(files) => {
                                        setMobileDrawerOpen(false);
                                        openUploadModal(files);
                                    }}
                                    triggers={agentTriggers}
                                    threads={threads}
                                    activeThreadId={activeThreadId}
                                    onSelectThread={(tid) => {
                                        setActiveThreadId(tid);
                                        setActiveArtifact(null);
                                        setTab("agent");
                                        setMobileDrawerOpen(false);
                                    }}
                                    onNewThread={() => {
                                        handleNewThread();
                                        setMobileDrawerOpen(false);
                                    }}
                                    onDeleteThread={handleDeleteThread}
                                />
                            </div>
                        </div>
                    </div>
                )}
            </div>

            <AgentWorkspaceUploadModal
                open={uploadOpen}
                agentId={agentId}
                agentName={meta.shortName}
                accent={meta.accent}
                initialFiles={uploadInitialFiles}
                onClose={() => {
                    setUploadOpen(false);
                    setUploadInitialFiles(null);
                }}
                onUploaded={handleRefreshAll}
            />
        </div>
    );
}
