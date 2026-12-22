import type { AnalyticsAgentId } from "@/lib/documentAgents";
import { isAnalyticsAgentId } from "@/lib/documentAgents";
import { getIntegrationById } from "@/lib/integrationCatalog";
import type { WorkspaceIntegration } from "@/lib/integrationConnections";

export type WorkspaceTopTab = "agent" | "dashboard" | "runs";
export type DashboardSubView = "overview" | "analytics" | "files" | "reports" | "fix";

/** Curated integrations per agent — accurate to toolRegistry & integrationCatalog (no irrelevant ERP copy). */
export const AGENT_TOOL_PROVIDER_IDS: Record<AnalyticsAgentId, string[]> = {
    finance_agent: ["odoo", "quickbooks", "xero", "stripe", "dynamics365", "sap", "google_ads", "google_drive", "slack"],
    procurement_agent: ["odoo", "quickbooks", "xero", "dynamics365", "sap", "google_drive", "clickup", "slack"],
    hr_agent: ["google_drive", "clickup", "docusign", "pandadoc", "notion", "email_inbox", "slack"],
    legal_agent: ["docusign", "pandadoc", "notion", "google_drive", "sharepoint", "hubspot", "slack"],
    compliance_agent: ["mastercontrol", "ignition", "fiix_upkeep", "google_drive", "sharepoint", "email_inbox", "slack"],
    marketing_agent: ["google_ads", "hubspot", "notion", "stripe", "email_inbox", "slack", "google_drive"],
    other_agent: ["google_drive", "notion", "slack", "clickup", "email_inbox", "custom_webhook"],
};

/** Short list shown by default on /agents directory cards (max 4 pills). */
export function getAgentFeaturedToolNames(agentId: AnalyticsAgentId, limit = 3): string[] {
    return (AGENT_TOOL_PROVIDER_IDS[agentId] || [])
        .slice(0, limit)
        .map((id) => getIntegrationById(id)?.name?.replace(/ \(.*\)$/, "").replace(/ eSignature$/, "").replace(/ CRM$/, "").replace(/ Accounting$/, "") || id);
}

/** Agents that open straight into the Agent Action Canvas even if documents exist. */
const ACTION_FIRST_AGENTS = new Set<AnalyticsAgentId>([
    "marketing_agent",
    "legal_agent",
    "other_agent",
]);

/** Adaptive Hybrid default tab: Agent Canvas when empty or action-heavy; Dashboard when data-heavy with files. */
export function getDefaultWorkspaceTab(agentId: AnalyticsAgentId, documentCount: number): WorkspaceTopTab {
    if (ACTION_FIRST_AGENTS.has(agentId)) return "agent";
    return documentCount > 0 ? "dashboard" : "agent";
}

/** Backwards-compatible mapping from legacy ?tab= URL params to the 3 new tabs. */
export function resolveInitialTabFromParams(
    tabParam: string | null | undefined,
    agentId: AnalyticsAgentId,
    documentCount: number
): { tab: WorkspaceTopTab; dashboardView: DashboardSubView } {
    switch (tabParam) {
        case "agent":
        case "ask":
            return { tab: "agent", dashboardView: "overview" };
        case "runs":
        case "approvals":
        case "rules":
            return { tab: "runs", dashboardView: "overview" };
        case "dashboard":
        case "home":
            return { tab: "dashboard", dashboardView: "overview" };
        case "charts":
        case "analytics":
            return { tab: "dashboard", dashboardView: "analytics" };
        case "files":
        case "portfolio":
            return { tab: "dashboard", dashboardView: "files" };
        case "reports":
            return { tab: "dashboard", dashboardView: "reports" };
        case "fix":
            return { tab: "dashboard", dashboardView: "fix" };
        default:
            return { tab: getDefaultWorkspaceTab(agentId, documentCount), dashboardView: "overview" };
    }
}

export type AgentToolSlot = {
    providerId: string;
    name: string;
    shortName: string;
    connection: WorkspaceIntegration | null;
    connected: boolean;
};

/** Returns curated tool slots for an agent, pairing live connections (active first) with unconnected recommendations. */
export function buildAgentToolSlots(
    agentId: AnalyticsAgentId,
    allConnections: WorkspaceIntegration[]
): { slots: AgentToolSlot[]; connectedCount: number; featuredCount: number } {
    const providerIds = AGENT_TOOL_PROVIDER_IDS[agentId] || [];
    const byProvider = new Map<string, WorkspaceIntegration>();

    // Prefer connections routed specifically to this agent, then any active org connection of that provider.
    for (const c of allConnections) {
        const existing = byProvider.get(c.providerId);
        if (!existing) {
            byProvider.set(c.providerId, c);
        } else if (c.defaultPhase3Agent === agentId && existing.defaultPhase3Agent !== agentId) {
            byProvider.set(c.providerId, c);
        } else if (c.isActive !== false && existing.isActive === false) {
            byProvider.set(c.providerId, c);
        }
    }

    const slots: AgentToolSlot[] = providerIds.map((pid) => {
        const item = getIntegrationById(pid);
        const rawName = item?.name || pid;
        const shortName = rawName
            .replace(/ \(.*\)$/, "")
            .replace(/ eSignature$/, "")
            .replace(/ CRM$/, "")
            .replace(/ Accounting$/, "");
        const conn = byProvider.get(pid) || null;
        return {
            providerId: pid,
            name: rawName,
            shortName,
            connection: conn,
            connected: Boolean(conn && conn.isActive !== false),
        };
    });

    // Include any extra live connections routed explicitly to this agent even if not in default list.
    for (const c of allConnections) {
        if (c.defaultPhase3Agent === agentId && !providerIds.includes(c.providerId)) {
            const item = getIntegrationById(c.providerId);
            const rawName = item?.name || c.providerId;
            slots.unshift({
                providerId: c.providerId,
                name: rawName,
                shortName: rawName.replace(/ \(.*\)$/, ""),
                connection: c,
                connected: c.isActive !== false,
            });
        }
    }

    // Show connected tools first for clarity.
    slots.sort((a, b) => Number(b.connected) - Number(a.connected));
    const connectedCount = slots.filter((s) => s.connected).length;
    return { slots, connectedCount, featuredCount: providerIds.length };
}

/** Concise starter prompts tailored for Action Mode on each agent's empty canvas. */
export const AGENT_STARTER_CARDS: Record<
    AnalyticsAgentId,
    Array<{ title: string; subtitle: string; prompt: string }>
> = {
    finance_agent: [
        {
            title: "Audit overdue invoices",
            subtitle: "Summarize unpaid vendors & aging gaps",
            prompt: "Chart AP aging and summarize overdue vendors with next actions",
        },
        {
            title: "Draft vendor bill in ERP",
            subtitle: "Prepare a draft bill with duplicate check",
            prompt: "List my recent invoices and prepare to create a draft bill in my connected ERP",
        },
        {
            title: "Check Stripe payment status",
            subtitle: "Inspect unpaid or open Stripe invoices",
            prompt: "List open and overdue Stripe invoices and summarize follow-ups needed",
        },
        {
            title: "Generate Finance report",
            subtitle: "Build an executive AP/AR summary",
            prompt: "Generate finance report",
        },
    ],
    procurement_agent: [
        {
            title: "Run 3-way PO matching",
            subtitle: "Spot variance between POs, delivery & bills",
            prompt: "Run 3-way PO matching for all documents in scope",
        },
        {
            title: "Spend by supplier",
            subtitle: "Chart committed spend & concentration",
            prompt: "Chart spend by supplier and summarize top risks",
        },
        {
            title: "List open purchase orders",
            subtitle: "Track pending deliveries & unmatched POs",
            prompt: "List unmatched POs and summarize pending deliveries",
        },
        {
            title: "Check ERP vendor orders",
            subtitle: "Query connected ERP for live PO status",
            prompt: "Look up open purchase orders in my connected ERP",
        },
    ],
    hr_agent: [
        {
            title: "Rank candidates",
            subtitle: "Compare CV scores across open applicants",
            prompt: "Show CV score ranking and shortlist top 5 candidates",
        },
        {
            title: "Check cert expiries",
            subtitle: "Flag upcoming training or safety renewals",
            prompt: "Which employee certificates are expiring soon?",
        },
        {
            title: "Draft outreach / offer",
            subtitle: "Approval-gated email or e-sign dispatch",
            prompt: "List top shortlisted candidates and draft interview outreach emails for my approval",
        },
        {
            title: "Generate HR report",
            subtitle: "Build a clean workforce snapshot",
            prompt: "Generate HR report",
        },
    ],
    legal_agent: [
        {
            title: "Contract risk summary",
            subtitle: "Highlight high-risk terms & missing clauses",
            prompt: "Chart risk flags by document and summarize top contract risks",
        },
        {
            title: "Export redline DOCX",
            subtitle: "Generate tracked changes review checklist",
            prompt: "Review our latest contract and export a redline checklist DOCX",
        },
        {
            title: "Check renewal deadlines",
            subtitle: "Create reminders for expiring agreements",
            prompt: "List upcoming contract renewals and suggest reminder actions",
        },
        {
            title: "Send for e-signature",
            subtitle: "DocuSign or PandaDoc (approval-gated)",
            prompt: "List agreements ready for signature and prepare an e-sign dispatch for approval",
        },
    ],
    compliance_agent: [
        {
            title: "Certificate expiry audit",
            subtitle: "Check certs expiring in 30 / 90 days",
            prompt: "Chart certificate expiry and flag urgent renewals",
        },
        {
            title: "Critical audit findings",
            subtitle: "Summarize open non-conformances",
            prompt: "Show critical compliance findings and recommended CAPA actions",
        },
        {
            title: "Draft NCR letter",
            subtitle: "Create formal non-conformance notice",
            prompt: "Generate NCR letter for top critical finding",
        },
        {
            title: "Generate compliance report",
            subtitle: "Full audit posture summary PDF",
            prompt: "Generate compliance report",
        },
    ],
    marketing_agent: [
        {
            title: "Audit Google Ads wasted spend",
            subtitle: "Find 0-conversion search terms & CPA/ROAS",
            prompt: "List my accessible Google Ads accounts, summarize LAST_30_DAYS performance, and highlight wasted spend search terms with 0 conversions",
        },
        {
            title: "Campaign performance table",
            subtitle: "Compare spend, clicks, CTR, CPA & ROAS",
            prompt: "Pull Google Ads campaign performance for LAST_30_DAYS and recommend budget reallocation",
        },
        {
            title: "Review HubSpot deals",
            subtitle: "Analyze pipeline value by stage",
            prompt: "Review open HubSpot deals and summarize pipeline status",
        },
        {
            title: "Draft brief in Notion",
            subtitle: "Turn ad performance or docs into a brief",
            prompt: "Draft a campaign brief page in Notion from our latest marketing context",
        },
    ],
    other_agent: [
        {
            title: "Summarize workspace files",
            subtitle: "Cross-document overview & key takeaways",
            prompt: "Summarize all documents in scope",
        },
        {
            title: "Document type mix",
            subtitle: "Visualize uploaded files by category",
            prompt: "Show document type mix",
        },
        {
            title: "Search Notion pages",
            subtitle: "Pull context from connected Notion workspace",
            prompt: "Search Notion for our latest project notes",
        },
        {
            title: "Review open tasks",
            subtitle: "Inspect synced ClickUp or Slack tasks",
            prompt: "Show open synced tasks and summarize next steps",
        },
    ],
};

/** Persisted per-agent chat thread model (localStorage). */
export type AgentThreadMessage = {
    id: string;
    role: "user" | "assistant";
    content: string;
    runId?: string;
    provider?: string | null;
    model?: string | null;
    fallbackFrom?: { provider: string; model: string; reason: string } | null;
    steps?: Array<Record<string, unknown>>;
    pendingApprovals?: Array<Record<string, unknown>>;
    artifact?: {
        id: string;
        title: string;
        kind: "visuals" | "markdown";
        visuals?: Array<Record<string, unknown>>;
        markdown?: string;
        createdAt: string;
    };
    createdAt: string;
};

export type AgentThread = {
    id: string;
    title: string;
    sessionId: string | null;
    updatedAt: string;
    messages: AgentThreadMessage[];
};

const MAX_THREADS_PER_AGENT = 12;

export function threadStorageKey(agentId: string) {
    return `vb-agent-threads-v1:${agentId}`;
}

export function loadAgentThreads(agentId: string): AgentThread[] {
    if (typeof window === "undefined") return [];
    try {
        const raw = window.localStorage.getItem(threadStorageKey(agentId));
        if (!raw) return [];
        const parsed = JSON.parse(raw);
        if (!Array.isArray(parsed)) return [];
        return parsed.filter((t): t is AgentThread => t && typeof t.id === "string" && Array.isArray(t.messages));
    } catch {
        return [];
    }
}

export function saveAgentThreads(agentId: string, threads: AgentThread[]): void {
    if (typeof window === "undefined") return;
    try {
        const trimmed = [...threads]
            .sort((a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime())
            .slice(0, MAX_THREADS_PER_AGENT);
        window.localStorage.setItem(threadStorageKey(agentId), JSON.stringify(trimmed));
    } catch {
        // Ignore quota errors gracefully.
    }
}

export function createEmptyThread(title = "New conversation"): AgentThread {
    return {
        id: `thr_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
        title,
        sessionId: null,
        updatedAt: new Date().toISOString(),
        messages: [],
    };
}

export function makeThreadTitle(prompt: string): string {
    const clean = prompt.trim().replace(/\s+/g, " ");
    return clean.length > 42 ? `${clean.slice(0, 40)}…` : clean || "Conversation";
}

export function orderedAgentIds(options: Array<{ value: string }>): AnalyticsAgentId[] {
    return options
        .map((o) => o.value)
        .filter((id): id is AnalyticsAgentId => isAnalyticsAgentId(id));
}
