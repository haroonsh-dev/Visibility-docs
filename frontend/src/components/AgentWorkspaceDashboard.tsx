"use client";

import React, { useMemo } from "react";
import Link from "next/link";
import {
    AlertCircle,
    Download,
    MessageSquare,
    Plug,
    Sparkles,
    Upload,
} from "lucide-react";
import ChatAnalyticsSidePanel, { type AnalyticsPanelView } from "@/components/ChatAnalyticsSidePanel";
import AgentChartPreviews from "@/components/AgentChartPreviews";
import AgentPortfolioPanel from "@/components/AgentPortfolioPanel";
import AgentReportsPanel from "@/components/AgentReportsPanel";
import AgentAnalyticsEmptyState from "@/components/AgentAnalyticsEmptyState";
import AgentFinanceAnalyticsPanel from "@/components/AgentFinanceAnalyticsPanel";
import AgentFinancePortfolioPanel from "@/components/AgentFinancePortfolioPanel";
import AgentFinanceReportsPanel from "@/components/AgentFinanceReportsPanel";
import AgentFinanceRegisterTable from "@/components/AgentFinanceRegisterTable";
import AgentHrAnalyticsPanel from "@/components/AgentHrAnalyticsPanel";
import AgentHrPortfolioPanel from "@/components/AgentHrPortfolioPanel";
import AgentHrOutreachPanel from "@/components/AgentHrOutreachPanel";
import AgentHrReportsPanel from "@/components/AgentHrReportsPanel";
import AgentHrShortlistTable from "@/components/AgentHrShortlistTable";
import AgentProcurementAnalyticsPanel from "@/components/AgentProcurementAnalyticsPanel";
import AgentProcurementPortfolioPanel from "@/components/AgentProcurementPortfolioPanel";
import AgentProcurementReviewPanel from "@/components/AgentProcurementReviewPanel";
import AgentProcurementRegisterTable from "@/components/AgentProcurementRegisterTable";
import AgentComplianceAnalyticsPanel from "@/components/AgentComplianceAnalyticsPanel";
import AgentCompliancePortfolioPanel from "@/components/AgentCompliancePortfolioPanel";
import AgentComplianceReportsPanel from "@/components/AgentComplianceReportsPanel";
import AgentComplianceRegisterTable from "@/components/AgentComplianceRegisterTable";
import { downloadVisualsCsv } from "@/lib/analyticsExport";
import { extractVendorRegister, type FinanceSnapshot } from "@/lib/agentWorkspaceFinance";
import { resolveCvShortlist, type CvPendingShortlistRow, type CvShortlistRow, type HrWorkforceSnapshot } from "@/lib/agentWorkspaceHr";
import { extractCertRegister, type ComplianceSnapshot } from "@/lib/agentWorkspaceCompliance";
import { extractOrderRegister, type ProcurementSnapshot } from "@/lib/agentWorkspaceProcurement";
import type { AgentWorkspaceMeta } from "@/lib/agentWorkspace";
import type { WorkspaceMetrics } from "@/lib/agentWorkspaceInsights";
import type { PortfolioFile, SpotlightKpi } from "@/lib/agentWorkspaceKpis";
import type { DashboardSubView } from "@/lib/agentWorkspaceTools";
import type { AnalyticsAgentId } from "@/lib/documentAgents";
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
    subView: DashboardSubView;
    onSubViewChange: (v: DashboardSubView) => void;
    hrReportsView: "reports" | "outreach";
    onHrReportsViewChange: (v: "reports" | "outreach") => void;
    visuals: ChatVisualSpec[];
    loading: boolean;
    documentCount?: number;
    scopeMode: "all" | "selected";
    coverage: FinanceAnalyticsCoverage | ComplianceAnalyticsCoverage | AgentAnalyticsCoverage | null;
    metrics: WorkspaceMetrics;
    kpis: SpotlightKpi[];
    portfolio: PortfolioFile[];
    portfolioLoading: boolean;
    vaultDocs: Array<{
        documentId: string;
        originalFilename: string;
        classification?: string | null;
        status?: string | null;
        createdAt?: string | null;
        metadata?: {
            phase3Agent?: string;
            cvScore?: number;
            shortlistApproved?: boolean;
            pipelineStatus?: string;
        } | null;
    }>;
    connectedToolsCount: number;
    pendingApprovalsCount: number;
    view: AnalyticsPanelView;
    onViewChange: (v: AnalyticsPanelView) => void;
    onRefresh: () => void;
    onOpenAgent: (prompt?: string) => void;
    onOpenUpload: () => void;
    financeSnapshot: FinanceSnapshot | null;
    hrSnapshot: HrWorkforceSnapshot | null;
    procSnapshot: ProcurementSnapshot | null;
    compSnapshot: ComplianceSnapshot | null;
    hrShortlist: CvShortlistRow[];
    hrPendingShortlistRows: CvPendingShortlistRow[];
    hrPendingShortlistIds: string[];
    hrShortlistLoading: boolean;
    hrShortlistApproving: boolean;
    hrShortlistApprovingId: string | null;
    onApproveShortlist: (documentIds: string[]) => Promise<void>;
    onOpenFullChat: (prompt?: string) => void;
};

function isMeaningfulValue(val: string): boolean {
    const trimmed = val.trim();
    return Boolean(trimmed && trimmed !== "—" && trimmed !== "0" && trimmed !== "0%");
}

export default function AgentWorkspaceDashboard({
    agentId,
    meta,
    subView,
    onSubViewChange,
    hrReportsView,
    onHrReportsViewChange,
    visuals,
    loading,
    documentCount,
    scopeMode,
    coverage,
    metrics,
    kpis,
    portfolio,
    portfolioLoading,
    vaultDocs,
    connectedToolsCount,
    pendingApprovalsCount,
    view,
    onViewChange,
    onRefresh,
    onOpenAgent,
    onOpenUpload,
    financeSnapshot,
    hrSnapshot,
    procSnapshot,
    compSnapshot,
    hrShortlist,
    hrPendingShortlistRows,
    hrPendingShortlistIds,
    hrShortlistLoading,
    hrShortlistApproving,
    hrShortlistApprovingId,
    onApproveShortlist,
    onOpenFullChat,
}: Props) {
    const skippedFiles = useMemo(() => portfolio.filter((f) => !f.inCharts), [portfolio]);
    const fixCount = skippedFiles.length;

    const subTabs: Array<{ id: DashboardSubView; label: string; count?: number }> = [
        { id: "overview", label: "Overview" },
        { id: "analytics", label: "Analytics" },
        { id: "files", label: "Files", count: portfolio.length || undefined },
        { id: "reports", label: "Reports" },
        ...(fixCount > 0 ? [{ id: "fix" as DashboardSubView, label: "Fix", count: fixCount }] : []),
    ];

    // Option B rule: only show flat, real stat cards — never empty zero-boxes.
    const overviewStats = useMemo(() => {
        const cards: Array<{ label: string; value: string; hint?: string; tone?: "default" | "warn" | "ok" }> = [];
        for (const k of kpis) {
            if (k.label === "Readiness" && metrics.totalDocs === 0) continue;
            if (k.label === "Charts" && visuals.length === 0) continue;
            if (k.label === "Issues" && metrics.skippedDocs === 0) continue;
            if (!isMeaningfulValue(k.value) && metrics.totalDocs === 0) continue;
            if (k.label === "Portfolio") {
                cards.push({
                    label: "Documents",
                    value: String(metrics.totalDocs),
                    hint: metrics.chartedDocs > 0 ? `${metrics.chartedDocs} chart-ready` : undefined,
                });
                continue;
            }
            if (isMeaningfulValue(k.value)) {
                cards.push({
                    label: k.label,
                    value: k.value,
                    hint: k.hint,
                    tone: k.tone === "warn" ? "warn" : k.tone === "success" ? "ok" : "default",
                });
            }
        }
        if (connectedToolsCount > 0 && cards.length < 4) {
            cards.push({
                label: "Tools live",
                value: String(connectedToolsCount),
                hint: "Connected",
                tone: "ok",
            });
        }
        if (pendingApprovalsCount > 0 && cards.length < 4) {
            cards.push({
                label: "Approvals",
                value: String(pendingApprovalsCount),
                hint: "Awaiting review",
                tone: "warn",
            });
        }
        return cards.slice(0, 4);
    }, [kpis, metrics.totalDocs, metrics.chartedDocs, metrics.skippedDocs, visuals.length, connectedToolsCount, pendingApprovalsCount]);

    const cvShortlist = useMemo(
        () => (agentId === "hr_agent" ? resolveCvShortlist(hrShortlist, visuals, 8) : []),
        [agentId, hrShortlist, visuals]
    );

    const registerSection = useMemo(() => {
        if (agentId === "finance_agent") {
            const rows = extractVendorRegister(visuals, 8);
            if (!rows.length) return null;
            return <AgentFinanceRegisterTable rows={rows} accent={meta.accent} onAsk={(p) => onOpenAgent(p)} title="AP Vendor Register" />;
        }
        if (agentId === "hr_agent") {
            if (!cvShortlist.length && !hrPendingShortlistRows.length) return null;
            return (
                <AgentHrShortlistTable
                    rows={cvShortlist}
                    pendingRows={hrPendingShortlistRows}
                    accent={meta.accent}
                    loading={hrShortlistLoading}
                    onAsk={(p) => onOpenAgent(p)}
                    onOpenOutreach={() => {
                        onSubViewChange("reports");
                        onHrReportsViewChange("outreach");
                    }}
                    onApproveOne={(documentId) => onApproveShortlist([documentId])}
                    onApproveAllPending={
                        hrPendingShortlistIds.length
                            ? () => onApproveShortlist(hrPendingShortlistIds)
                            : undefined
                    }
                    approving={hrShortlistApproving}
                    approvingDocumentId={hrShortlistApprovingId}
                />
            );
        }
        if (agentId === "compliance_agent") {
            const rows = extractCertRegister(visuals, 8);
            if (!rows.length) return null;
            return <AgentComplianceRegisterTable rows={rows} accent={meta.accent} onAsk={(p) => onOpenAgent(p)} />;
        }
        if (agentId === "procurement_agent") {
            const rows = extractOrderRegister(visuals, 8);
            if (!rows.length) return null;
            return <AgentProcurementRegisterTable rows={rows} accent={meta.accent} onAsk={(p) => onOpenAgent(p)} />;
        }
        return null;
    }, [
        agentId,
        visuals,
        meta.accent,
        onOpenAgent,
        cvShortlist,
        hrPendingShortlistRows,
        hrPendingShortlistIds,
        hrShortlistLoading,
        hrShortlistApproving,
        hrShortlistApprovingId,
        onApproveShortlist,
        onSubViewChange,
        onHrReportsViewChange,
    ]);

    const renderOverview = () => {
        if (!loading && metrics.totalDocs === 0 && visuals.length === 0) {
            return (
                <div className="rounded-2xl border border-border bg-surface px-6 py-14 text-center max-w-xl mx-auto mt-6">
                    <div
                        className="h-11 w-11 rounded-xl mx-auto flex items-center justify-center mb-3"
                        style={{ backgroundColor: meta.accentMuted, color: meta.accent }}
                    >
                        <meta.icon size={20} />
                    </div>
                    <h3 className="text-[15px] font-semibold text-foreground">
                        No documents for {meta.shortName} yet
                    </h3>
                    <p className="text-xs text-foreground-muted mt-1.5 max-w-sm mx-auto leading-relaxed">
                        {meta.tagline}. Upload files to build tables and charts, or start directly in the Agent tab with your connected apps.
                    </p>
                    <div className="flex flex-wrap justify-center gap-2 mt-6">
                        <button
                            type="button"
                            onClick={onOpenUpload}
                            className="inline-flex items-center gap-1.5 rounded-lg bg-sky-600 px-4 py-2 text-xs font-semibold text-white hover:bg-sky-700 transition-colors"
                        >
                            <Upload size={14} /> Upload files
                        </button>
                        <button
                            type="button"
                            onClick={() => onOpenAgent()}
                            className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-surface px-4 py-2 text-xs font-medium text-foreground hover:bg-surface-2 transition-colors"
                        >
                            <MessageSquare size={14} /> Open Agent
                        </button>
                        <Link
                            href="/admin/integrations"
                            className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-surface px-4 py-2 text-xs font-medium text-foreground-muted hover:text-foreground hover:bg-surface-2 transition-colors"
                        >
                            <Plug size={13} /> Connect tools
                        </Link>
                    </div>
                </div>
            );
        }

        return (
            <div className="space-y-5">
                {fixCount > 0 && (
                    <div className="rounded-xl border border-amber-200 bg-amber-50/70 px-4 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs">
                        <span className="inline-flex items-center gap-2 text-amber-900">
                            <AlertCircle size={14} className="text-amber-600 shrink-0" />
                            <span>
                                <strong>{fixCount}</strong> {fixCount === 1 ? "file needs" : "files need"} extraction review before appearing in charts.
                            </span>
                        </span>
                        <button
                            type="button"
                            onClick={() => onSubViewChange("fix")}
                            className="text-xs font-semibold text-amber-800 hover:underline"
                        >
                            Review files →
                        </button>
                    </div>
                )}

                {overviewStats.length > 0 && (
                    <div
                        className={cn(
                            "grid gap-3",
                            overviewStats.length === 1
                                ? "grid-cols-1 max-w-xs"
                                : overviewStats.length === 2
                                  ? "grid-cols-2"
                                  : overviewStats.length === 3
                                    ? "grid-cols-1 sm:grid-cols-3"
                                    : "grid-cols-2 lg:grid-cols-4"
                        )}
                    >
                        {overviewStats.map((s) => (
                            <div
                                key={s.label}
                                className="rounded-xl border border-border bg-surface px-4 py-3.5"
                            >
                                <p className="text-[10.5px] font-semibold uppercase tracking-wider text-foreground-muted">
                                    {s.label}
                                </p>
                                <p
                                    className={cn(
                                        "text-2xl font-semibold tracking-tight tabular-nums mt-1",
                                        s.tone === "warn"
                                            ? "text-amber-700"
                                            : s.tone === "ok"
                                              ? "text-emerald-700"
                                              : "text-foreground"
                                    )}
                                >
                                    {s.value}
                                </p>
                                {s.hint && (
                                    <p className="text-[11px] text-foreground-muted mt-0.5 truncate">{s.hint}</p>
                                )}
                            </div>
                        ))}
                    </div>
                )}

                {registerSection}

                {visuals.length > 0 && (
                    <section className="rounded-2xl border border-border bg-surface overflow-hidden">
                        <div className="px-4 py-3 border-b border-border flex items-center justify-between gap-2">
                            <h3 className="text-[13px] font-semibold text-foreground">Key metrics &amp; charts</h3>
                            <div className="flex items-center gap-3">
                                <button
                                    type="button"
                                    onClick={() => downloadVisualsCsv(visuals, `${agentId}-export.csv`)}
                                    className="inline-flex items-center gap-1 text-[11px] font-medium text-foreground-muted hover:text-foreground"
                                >
                                    <Download size={12} /> Export CSV
                                </button>
                                <button
                                    type="button"
                                    onClick={() => onSubViewChange("analytics")}
                                    className="text-[11px] font-semibold text-sky-600 hover:underline"
                                >
                                    All charts →
                                </button>
                            </div>
                        </div>
                        <div className="p-4">
                            <AgentChartPreviews
                                visuals={visuals}
                                maxCharts={2}
                                onOpenCharts={() => onSubViewChange("analytics")}
                                hideHeader
                            />
                        </div>
                    </section>
                )}

                {!registerSection && visuals.length === 0 && portfolio.length > 0 && (
                    <section className="rounded-2xl border border-border bg-surface p-5 flex flex-wrap items-center justify-between gap-3">
                        <div>
                            <p className="text-[13px] font-semibold text-foreground">
                                {portfolio.length} {portfolio.length === 1 ? "document" : "documents"} indexed
                            </p>
                            <p className="text-xs text-foreground-muted mt-0.5">
                                View files or ask {meta.shortName} to summarize and generate charts.
                            </p>
                        </div>
                        <div className="flex gap-2">
                            <button
                                type="button"
                                onClick={() => onSubViewChange("files")}
                                className="rounded-lg border border-border bg-background px-3 py-1.5 text-xs font-medium hover:bg-surface-2"
                            >
                                View files
                            </button>
                            <button
                                type="button"
                                onClick={() => onOpenAgent(`Summarize all ${meta.shortName.toLowerCase()} documents in scope`)}
                                className="rounded-lg bg-sky-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-sky-700"
                            >
                                Ask {meta.shortName}
                            </button>
                        </div>
                    </section>
                )}
            </div>
        );
    };

    const renderAnalytics = () => (
        <div className="flex flex-col">
            {agentId === "finance_agent" && financeSnapshot ? (
                <AgentFinanceAnalyticsPanel
                    accent={meta.accent}
                    snapshot={financeSnapshot}
                    visuals={visuals}
                    loading={loading}
                    documentCount={documentCount}
                    scopeMode={scopeMode}
                    coverage={coverage}
                    view={view}
                    onViewChange={onViewChange}
                    onRefresh={onRefresh}
                    onRunPrompt={(p) => onOpenAgent(p)}
                    onClose={() => onSubViewChange("overview")}
                />
            ) : agentId === "hr_agent" && hrSnapshot ? (
                <AgentHrAnalyticsPanel
                    accent={meta.accent}
                    snapshot={hrSnapshot}
                    visuals={visuals}
                    loading={loading}
                    documentCount={documentCount}
                    scopeMode={scopeMode}
                    coverage={coverage}
                    view={view}
                    onViewChange={onViewChange}
                    onRefresh={onRefresh}
                    onRunPrompt={(p) => onOpenAgent(p)}
                    onClose={() => onSubViewChange("overview")}
                    onOpenOutreach={() => {
                        onSubViewChange("reports");
                        onHrReportsViewChange("outreach");
                    }}
                    hrShortlist={hrShortlist}
                    hrPendingShortlistRows={hrPendingShortlistRows}
                    hrPendingShortlistIds={hrPendingShortlistIds}
                    hrShortlistLoading={hrShortlistLoading}
                    hrShortlistApproving={hrShortlistApproving}
                    hrShortlistApprovingId={hrShortlistApprovingId}
                    onApproveShortlist={onApproveShortlist}
                />
            ) : agentId === "procurement_agent" && procSnapshot ? (
                <AgentProcurementAnalyticsPanel
                    accent={meta.accent}
                    snapshot={procSnapshot}
                    visuals={visuals}
                    loading={loading}
                    documentCount={documentCount}
                    scopeMode={scopeMode}
                    coverage={coverage}
                    view={view}
                    onViewChange={onViewChange}
                    onRefresh={onRefresh}
                    onRunPrompt={(p) => onOpenAgent(p)}
                    onClose={() => onSubViewChange("overview")}
                />
            ) : agentId === "compliance_agent" && compSnapshot ? (
                <AgentComplianceAnalyticsPanel
                    accent={meta.accent}
                    snapshot={compSnapshot}
                    visuals={visuals}
                    loading={loading}
                    documentCount={documentCount}
                    scopeMode={scopeMode}
                    coverage={coverage}
                    view={view}
                    onViewChange={onViewChange}
                    onRefresh={onRefresh}
                    onRunPrompt={(p) => onOpenAgent(p)}
                    onClose={() => onSubViewChange("overview")}
                />
            ) : !loading && visuals.length === 0 ? (
                <div className="rounded-2xl border border-border bg-surface overflow-hidden">
                    <AgentAnalyticsEmptyState
                        agentId={agentId}
                        meta={meta}
                        documentCount={documentCount}
                        onRunPrompt={(p) => onOpenAgent(p)}
                        onOpenCharts={() => onSubViewChange("analytics")}
                    />
                </div>
            ) : (
                <div className="rounded-2xl border border-border bg-surface overflow-hidden">
                    <ChatAnalyticsSidePanel
                        layout="page"
                        open
                        onClose={() => onSubViewChange("overview")}
                        agentId={agentId}
                        visuals={visuals}
                        loading={loading}
                        onRefresh={onRefresh}
                        view={view}
                        onViewChange={onViewChange}
                        documentCount={documentCount}
                        unifiedHeader
                        suppressCoverageBanner
                        scopeMode={scopeMode}
                        coverage={coverage}
                        scopeDocCount={documentCount}
                        onRunPrompt={(p) => onOpenAgent(p)}
                    />
                </div>
            )}
        </div>
    );

    const renderFiles = () =>
        agentId === "finance_agent" ? (
            <AgentFinancePortfolioPanel
                files={portfolio}
                vaultDocs={vaultDocs}
                loading={portfolioLoading}
                accent={meta.accent}
                onAskFix={(filename) => onOpenAgent(`Fix ${filename} for charts`)}
            />
        ) : agentId === "hr_agent" ? (
            <AgentHrPortfolioPanel
                files={portfolio}
                vaultDocs={vaultDocs}
                loading={portfolioLoading}
                accent={meta.accent}
                onAskFix={(filename) => onOpenAgent(`Fix ${filename} for charts`)}
            />
        ) : agentId === "procurement_agent" ? (
            <AgentProcurementPortfolioPanel
                files={portfolio}
                vaultDocs={vaultDocs}
                loading={portfolioLoading}
                accent={meta.accent}
                onAskFix={(filename) => onOpenAgent(`Fix ${filename} for charts`)}
            />
        ) : agentId === "compliance_agent" ? (
            <AgentCompliancePortfolioPanel
                files={portfolio}
                vaultDocs={vaultDocs}
                loading={portfolioLoading}
                accent={meta.accent}
                onAskFix={(filename) => onOpenAgent(`Fix ${filename} for charts`)}
            />
        ) : (
            <AgentPortfolioPanel
                files={portfolio}
                loading={portfolioLoading}
                accent={meta.accent}
                onAskFix={(filename) => onOpenAgent(`Fix ${filename} for charts`)}
            />
        );

    const renderReports = () => (
        <div className="space-y-4">
            {agentId === "finance_agent" && financeSnapshot && (
                <AgentFinanceReportsPanel
                    snapshot={financeSnapshot}
                    accent={meta.accent}
                    visuals={visuals}
                    onRunInChat={(p) => onOpenAgent(p)}
                />
            )}
            {agentId === "hr_agent" && hrSnapshot && (
                <>
                    <div className="flex gap-1 p-1 rounded-xl border border-border bg-surface w-fit">
                        <button
                            type="button"
                            onClick={() => onHrReportsViewChange("reports")}
                            className={cn(
                                "rounded-lg px-3 py-1.5 text-xs font-semibold transition-colors",
                                hrReportsView === "reports"
                                    ? "bg-sky-600/12 text-sky-700"
                                    : "text-foreground-muted hover:text-foreground"
                            )}
                        >
                            Reports &amp; PDFs
                        </button>
                        <button
                            type="button"
                            onClick={() => onHrReportsViewChange("outreach")}
                            className={cn(
                                "rounded-lg px-3 py-1.5 text-xs font-semibold transition-colors",
                                hrReportsView === "outreach"
                                    ? "bg-sky-600/12 text-sky-700"
                                    : "text-foreground-muted hover:text-foreground"
                            )}
                        >
                            Candidate outreach
                        </button>
                    </div>
                    {hrReportsView === "reports" ? (
                        <AgentHrReportsPanel
                            snapshot={hrSnapshot}
                            accent={meta.accent}
                            visuals={visuals}
                            hrShortlist={hrShortlist}
                            onOpenOutreach={() => onHrReportsViewChange("outreach")}
                            onRunInChat={(p) => onOpenAgent(p)}
                        />
                    ) : (
                        <AgentHrOutreachPanel
                            accent={meta.accent}
                            accentMuted={meta.accentMuted}
                            onRunInChat={(p) => onOpenAgent(p)}
                        />
                    )}
                </>
            )}
            {agentId === "procurement_agent" && procSnapshot && (
                <AgentProcurementReviewPanel
                    snapshot={procSnapshot}
                    accent={meta.accent}
                    visuals={visuals}
                    onRunInChat={(p) => onOpenAgent(p)}
                />
            )}
            {agentId === "compliance_agent" && compSnapshot && (
                <AgentComplianceReportsPanel
                    snapshot={compSnapshot}
                    accent={meta.accent}
                    visuals={visuals}
                    onRunInChat={(p) => onOpenAgent(p)}
                />
            )}
            {agentId !== "hr_agent" && (
                <AgentReportsPanel
                    agentId={agentId}
                    accent={meta.accent}
                    accentMuted={meta.accentMuted}
                    shortName={meta.shortName}
                    visuals={visuals}
                    onRunInChat={(p) => onOpenAgent(p)}
                    onOpenFullChat={onOpenFullChat}
                />
            )}
        </div>
    );

    const renderFix = () => (
        <div className="space-y-3 max-w-4xl">
            <div className="rounded-xl border border-amber-200 bg-amber-50/70 px-4 py-3 flex flex-wrap items-center justify-between gap-3">
                <div>
                    <p className="text-[13px] font-semibold text-foreground">Files needing attention</p>
                    <p className="text-xs text-foreground-muted mt-0.5">
                        {fixCount === 0
                            ? "All portfolio files are indexed and chart-ready."
                            : `${fixCount} ${fixCount === 1 ? "file is" : "files are"} missing structured fields for charts.`}
                    </p>
                </div>
                {fixCount > 0 && (
                    <button
                        type="button"
                        onClick={() => onOpenAgent("Why are some files not in charts? Summarize fixes needed.")}
                        className="rounded-lg border border-border bg-surface px-3 py-1.5 text-xs font-medium hover:bg-surface-2"
                    >
                        Ask {meta.shortName} to diagnose
                    </button>
                )}
            </div>

            {skippedFiles.length === 0 ? (
                <div className="rounded-2xl border border-border bg-surface py-12 text-center">
                    <Sparkles size={24} className="mx-auto text-emerald-500 mb-2" />
                    <p className="text-xs font-semibold text-foreground">All clear</p>
                </div>
            ) : (
                <div className="rounded-xl border border-border bg-surface divide-y divide-border overflow-hidden">
                    {skippedFiles.map((f) => (
                        <div key={f.documentId} className="px-4 py-3 flex flex-wrap items-center gap-3">
                            <AlertCircle size={15} className="text-amber-600 shrink-0" />
                            <div className="flex-1 min-w-0">
                                <Link
                                    href={`/documents/${f.documentId}/details`}
                                    className="text-[13px] font-medium text-foreground hover:text-sky-600 truncate block"
                                >
                                    {f.filename}
                                </Link>
                                <p className="text-[11px] text-foreground-muted">{f.detail || f.status}</p>
                            </div>
                            <button
                                type="button"
                                onClick={() => onOpenAgent(`Why is ${f.filename} not in charts?`)}
                                className="rounded-lg border border-border bg-background px-2.5 py-1 text-[11px] font-medium hover:bg-surface-2"
                            >
                                Ask AI
                            </button>
                            <Link href={`/documents/${f.documentId}/details`} className="text-[11px] font-semibold text-sky-600 hover:underline">
                                Open →
                            </Link>
                        </div>
                    ))}
                </div>
            )}
        </div>
    );

    return (
        <div className="max-w-6xl mx-auto px-4 sm:px-6 py-5 space-y-5">
            {/* Minimal sub-nav pill row */}
            <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-1">
                    {subTabs.map((t) => (
                        <button
                            key={t.id}
                            type="button"
                            onClick={() => onSubViewChange(t.id)}
                            className={cn(
                                "inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition-colors",
                                subView === t.id
                                    ? "bg-sky-600/12 text-sky-700 font-semibold"
                                    : "text-foreground-muted hover:text-foreground hover:bg-surface-2"
                            )}
                        >
                            {t.label}
                            {t.count !== undefined && (
                                <span
                                    className={cn(
                                        "rounded-full px-1.5 py-0.5 text-[10px] tabular-nums leading-none",
                                        t.id === "fix"
                                            ? "bg-amber-100 text-amber-800"
                                            : "bg-surface-2 text-foreground-muted"
                                    )}
                                >
                                    {t.count}
                                </span>
                            )}
                        </button>
                    ))}
                </div>
            </div>

            {subView === "overview" && renderOverview()}
            {subView === "analytics" && renderAnalytics()}
            {subView === "files" && renderFiles()}
            {subView === "reports" && renderReports()}
            {subView === "fix" && renderFix()}
        </div>
    );
}
