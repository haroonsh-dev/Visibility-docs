"use client";

import React, { Suspense, useEffect } from "react";
import Link from "next/link";
import Image from "next/image";
import { usePathname, useRouter } from "next/navigation";
import {
    ChevronDown, LogOut, User, X, Building2, Settings,
} from "lucide-react";
import { usePermissions } from "@/context/PermissionsContext";
import { clearAuthState, getStoredUser } from "@/lib/authSession";
import { apiRequest } from "@/lib/apiClient";
import SiteLogo from "@/assets/Logo/visibility docs light bg.png";
import { AGENT_WORKSPACE_META, agentWorkspacePath } from "@/lib/agentWorkspace";
import { isAnalyticsAgentId } from "@/lib/documentAgents";
import { usePlanAgents } from "@/hooks/usePlanAgents";
import { fetchPendingApprovalCount } from "@/lib/agentRuns";
import { cn } from "@/lib/utils";
import {
    getFirstAllowedSettingsHref,
    isSettingsRoute,
} from "@/components/SettingsSubNav";

type StoredUser = { fullName?: string; email?: string; username?: string; role?: string };
type DeptNav = { departmentId: string; name: string };
type SidebarProps = { open?: boolean; onClose?: () => void };

export function SidebarContent({ open = false, onClose }: SidebarProps) {
    const pathname = usePathname();
    const router = useRouter();
    const {
        role: permRole,
        canAccessPage,
        ready,
    } = usePermissions();
    const { agentOptions } = usePlanAgents();
    // Avoid reading localStorage during SSR/first paint (hydration mismatch)
    const [user, setUser] = React.useState<StoredUser | null>(null);
    const [mounted, setMounted] = React.useState(false);

    React.useEffect(() => {
        setMounted(true);
        setUser(getStoredUser<StoredUser>());
    }, []);

    const role = permRole || user?.role || "team";

    const [deptOpen, setDeptOpen] = React.useState(true);
    const [workspacesToggle, setWorkspacesToggle] = React.useState<boolean | null>(null);
    const [integrationsToggle, setIntegrationsToggle] = React.useState<boolean | null>(null);
    const [departments, setDepartments] = React.useState<DeptNav[]>([]);
    const [pendingApprovals, setPendingApprovals] = React.useState(0);
    const inAgentsRoute = Boolean(
        pathname === "/agents" || pathname?.startsWith("/agents/") || pathname?.startsWith("/chat")
    );
    const inIntegrationsRoute = Boolean(
        pathname === "/admin/integrations" || pathname?.startsWith("/admin/integrations/")
    );
    const workspacesOpen = workspacesToggle ?? inAgentsRoute;
    const integrationsOpen = integrationsToggle ?? inIntegrationsRoute;

    useEffect(() => {
        if (!mounted || !ready) return;
        let cancelled = false;
        (async () => {
            try {
                const res = await apiRequest("/docs/departments");
                if (!cancelled) setDepartments(res?.data?.departments || []);
            } catch { if (!cancelled) setDepartments([]); }
        })();
        return () => { cancelled = true; };
    }, [role, mounted, ready]);

    useEffect(() => {
        if (!mounted || !ready) return;
        let cancelled = false;
        const loadCount = async () => {
            try {
                const c = await fetchPendingApprovalCount();
                if (!cancelled) setPendingApprovals(c);
            } catch {
                if (!cancelled) setPendingApprovals(0);
            }
        };
        void loadCount();
        const timer = setInterval(() => void loadCount(), 30_000);
        return () => {
            cancelled = true;
            clearInterval(timer);
        };
    }, [mounted, ready, pathname]);

    const isSuperAdmin = role === "superAdmin";
    const canSeeDepts =
        role === "admin" ||
        isSuperAdmin ||
        canAccessPage("departments");

    const nav: { href: string; label: string; roles: string[]; allow?: () => boolean }[] = [
        {
            href: "/dashboard",
            label: "Dashboard",
            roles: ["superAdmin", "admin", "team", "service_account"],
            allow: () => role === "admin" || role === "superAdmin" || canAccessPage("dashboard"),
        },
        {
            href: departments[0] ? `/departments/${departments[0].departmentId}` : "/documents",
            label: "Department",
            roles: ["team"],
            allow: () =>
                !canAccessPage("documents") &&
                canAccessPage("departments") &&
                departments.length > 0,
        },
        {
            href: "/documents",
            label: "Document Vault",
            roles: ["superAdmin", "admin", "team", "service_account"],
            allow: () => role === "admin" || role === "superAdmin" || canAccessPage("documents"),
        },
        { href: "/admin/documents", label: "Document Vault", roles: ["superAdmin"] },
        {
            href: "/agents",
            label: "AI Workspaces",
            roles: ["superAdmin", "admin", "team", "service_account"],
            allow: () => role === "admin" || role === "superAdmin" || canAccessPage("chat"),
        },
        {
            href: "/approvals",
            label: "Approvals",
            roles: ["superAdmin", "admin", "team"],
            allow: () => role === "admin" || role === "superAdmin" || canAccessPage("chat"),
        },
        {
            href: "/triggers",
            label: "Automations",
            roles: ["superAdmin", "admin", "team"],
            allow: () => role === "admin" || role === "superAdmin" || canAccessPage("settings"),
        },
        {
            href: "/admin/integrations",
            label: "Integrations",
            roles: ["admin", "team"],
            allow: () => role === "admin" || canAccessPage("integrations"),
        },
    ];

    const settingsHref = React.useMemo(
        () => (mounted && ready ? getFirstAllowedSettingsHref(role, canAccessPage) : null),
        [mounted, ready, role, canAccessPage]
    );
    const settingsActive = isSettingsRoute(pathname);

    // Until client has hydrated auth, render a stable baseline nav (no permission gates)
    // so server HTML and first client paint match.
    const visibleNav = React.useMemo(() => {
        if (!mounted || !ready) {
            return nav.filter((n) => n.roles.includes("team") && !n.allow);
        }
        return nav
            .filter((n) => n.roles.includes(role) && (n.allow ? n.allow() : true))
            .filter((n) => !isSuperAdmin || ["/dashboard", "/admin/documents", "/search", "/chat", "/approvals", "/triggers"].includes(n.href));
    }, [mounted, ready, role, isSuperAdmin, canAccessPage, departments]);

    const logout = () => { clearAuthState(); router.replace("/login"); };

    // Prefetch workspace routes so first click is not waiting on Turbopack compile.
    useEffect(() => {
        if (!mounted || !ready) return;
        const hrefs = [
            ...visibleNav.map((item) => item.href),
            "/profile",
            "/admin/settings",
            "/admin/integrations",
            "/documents",
            "/agents",
            "/chat",
            "/dashboard",
            ...agentOptions.map((a) => agentWorkspacePath(a.value)),
        ];
        for (const href of [...new Set(hrefs)]) {
            try {
                router.prefetch(href);
            } catch {
                /* ignore */
            }
        }
    }, [mounted, ready, router, visibleNav, agentOptions]);

    useEffect(() => {
        if (!open) return;
        const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose?.(); };
        document.addEventListener("keydown", onKey);
        return () => document.removeEventListener("keydown", onKey);
    }, [open, onClose]);

    return (
        <>
            <button type="button"
                className={cn("lg:hidden fixed inset-0 z-40 bg-black/40 backdrop-blur-sm transition-opacity", open ? "opacity-100 pointer-events-auto" : "opacity-0 pointer-events-none")}
                aria-label="Close menu" onClick={onClose} tabIndex={open ? 0 : -1}
            />

            <aside className={cn(
                "w-60 h-full flex flex-col overflow-hidden border-r border-border bg-surface text-foreground",
                "fixed inset-y-0 left-0 z-50 transition-transform duration-200 ease-out",
                "lg:static lg:z-10 lg:translate-x-0 lg:shrink-0",
                open ? "translate-x-0" : "-translate-x-full"
            )}>
                {/* Logo */}
                <div className="px-4 py-3 border-b border-border/70 relative z-1 flex items-center justify-between gap-2 bg-surface min-h-16 shrink-0">
                    <Link
                        href="/dashboard"
                        onClick={() => onClose?.()}
                        className="flex-1 flex items-center min-w-0 min-h-10"
                    >
                        <Image
                            src={SiteLogo}
                            alt="Visibility Docs"
                            className="h-9 w-auto max-w-44 object-contain object-left"
                            priority
                            sizes="176px"
                        />
                    </Link>
                    <button type="button" onClick={onClose}
                        className="lg:hidden rounded-lg p-2 min-h-9 min-w-9 flex items-center justify-center shrink-0 text-foreground-muted hover:text-foreground hover:bg-surface-2 transition-colors"
                        aria-label="Close menu">
                        <X size={16} />
                    </button>
                </div>

                {/* Navigation */}
                <nav className="flex-1 px-3 py-3 space-y-0.5 overflow-y-auto relative z-1">
                    {visibleNav.map(({ href, label }) => {
                        const active =
                            pathname === href ||
                            pathname?.startsWith(`${href}/`) ||
                            (href === "/agents" && (pathname?.startsWith("/agents/") || pathname?.startsWith("/chat")));
                        const showDeptDropdown = href === "/documents" && canSeeDepts && departments.length > 0;
                        const workspaceAgentItems =
                            href === "/agents"
                                ? agentOptions.filter((a) => isAnalyticsAgentId(a.value))
                                : [];
                        const showWorkspacesDropdown = href === "/agents" && workspaceAgentItems.length > 0;
                        const showIntegrationsDropdown = href === "/admin/integrations";
                        const isItemActive =
                            href === "/agents"
                                ? pathname === "/agents"
                                : href === "/admin/integrations"
                                  ? pathname === "/admin/integrations"
                                  : active && !pathname?.startsWith("/departments/");

                        return (
                            <div key={href}>
                                <div className="flex items-center gap-1">
                                    <Link
                                        href={href}
                                        prefetch
                                        onClick={() => onClose?.()}
                                        onMouseEnter={() => {
                                            try {
                                                router.prefetch(href);
                                            } catch {
                                                /* ignore */
                                            }
                                        }}
                                        className={cn(
                                            "flex-1 flex items-center gap-2.5 rounded-lg px-3 py-2 text-[13px] font-medium transition-colors min-h-9",
                                            isItemActive
                                                ? "bg-sky-600/12 text-sky-700 dark:text-sky-300 font-semibold"
                                                : (href === "/agents" && inAgentsRoute) ||
                                                    (href === "/admin/integrations" && inIntegrationsRoute)
                                                  ? "text-foreground font-semibold hover:bg-surface-2"
                                                  : "text-foreground-muted hover:text-foreground hover:bg-surface-2"
                                        )}
                                    >
                                        <span className="truncate">{label}</span>
                                        {href === "/approvals" && pendingApprovals > 0 && (
                                            <span className="ml-auto rounded-full bg-amber-500 text-white px-1.5 py-0.5 text-[9px] font-bold leading-none tabular-nums">
                                                {pendingApprovals}
                                            </span>
                                        )}
                                    </Link>
                                    {showDeptDropdown && (
                                        <button type="button" onClick={() => setDeptOpen((o) => !o)}
                                            className="p-1.5 rounded-lg min-h-8 min-w-8 flex items-center justify-center text-foreground-muted hover:text-foreground hover:bg-surface-2 transition-colors"
                                            aria-label="Toggle departments">
                                            <ChevronDown size={14} className={cn("transition-transform", deptOpen ? "rotate-180" : "")} />
                                        </button>
                                    )}
                                    {showWorkspacesDropdown && (
                                        <button type="button" onClick={() => setWorkspacesToggle(!workspacesOpen)}
                                            className="p-1.5 rounded-lg min-h-8 min-w-8 flex items-center justify-center text-foreground-muted hover:text-foreground hover:bg-surface-2 transition-colors"
                                            aria-label="Toggle AI workspaces"
                                            aria-expanded={workspacesOpen}>
                                            <ChevronDown size={14} className={cn("transition-transform", workspacesOpen ? "rotate-180" : "")} />
                                        </button>
                                    )}
                                    {showIntegrationsDropdown && (
                                        <button type="button" onClick={() => setIntegrationsToggle(!integrationsOpen)}
                                            className="p-1.5 rounded-lg min-h-8 min-w-8 flex items-center justify-center text-foreground-muted hover:text-foreground hover:bg-surface-2 transition-colors"
                                            aria-label="Toggle integrations"
                                            aria-expanded={integrationsOpen}>
                                            <ChevronDown size={14} className={cn("transition-transform", integrationsOpen ? "rotate-180" : "")} />
                                        </button>
                                    )}
                                </div>
                                {showIntegrationsDropdown && integrationsOpen && (
                                    <div className="ml-4 pl-3 border-l border-border/80 space-y-0.5 mb-1 mt-0.5">
                                        <Link
                                            href="/admin/integrations/mcp"
                                            prefetch
                                            onClick={() => onClose?.()}
                                            className={cn(
                                                "flex items-center gap-2 px-2.5 py-1.5 rounded-md text-[12px] font-medium transition-colors",
                                                pathname === "/admin/integrations/mcp" ||
                                                    pathname?.startsWith("/admin/integrations/mcp/")
                                                    ? "bg-sky-600/10 text-sky-700 dark:text-sky-300 font-semibold"
                                                    : "text-foreground-muted hover:text-foreground hover:bg-surface-2"
                                            )}
                                        >
                                            <span className="truncate">MCP Servers</span>
                                        </Link>
                                    </div>
                                )}
                                {showWorkspacesDropdown && workspacesOpen && (
                                    <div className="ml-4 pl-3 border-l border-border/80 space-y-0.5 mb-1 mt-0.5">
                                        {workspaceAgentItems.map((agent) => {
                                            const meta = AGENT_WORKSPACE_META[agent.value as keyof typeof AGENT_WORKSPACE_META];
                                            if (!meta) return null;
                                            const aHref = agentWorkspacePath(agent.value);
                                            const aActive = pathname === aHref || pathname?.startsWith(`${aHref}/`);
                                            return (
                                                <Link
                                                    key={agent.value}
                                                    href={aHref}
                                                    prefetch
                                                    onClick={() => onClose?.()}
                                                    className={cn(
                                                        "flex items-center gap-2 px-2.5 py-1.5 rounded-md text-[12px] font-medium transition-colors",
                                                        aActive
                                                            ? "bg-sky-600/10 text-sky-700 dark:text-sky-300 font-semibold"
                                                            : "text-foreground-muted hover:text-foreground hover:bg-surface-2"
                                                    )}
                                                >
                                                    <span
                                                        className="h-1.5 w-1.5 rounded-full shrink-0"
                                                        style={{ backgroundColor: aActive ? meta.accent : `${meta.accent}99` }}
                                                    />
                                                    <span className="truncate">{meta.shortName}</span>
                                                </Link>
                                            );
                                        })}
                                    </div>
                                )}
                                {showDeptDropdown && deptOpen && (
                                    <div className="ml-4 pl-3 border-l border-border/80 space-y-0.5 mb-1 mt-0.5">
                                        {departments.map((d) => {
                                            const dActive = pathname === `/departments/${d.departmentId}`;
                                            return (
                                                <Link key={d.departmentId} href={`/departments/${d.departmentId}`} onClick={() => onClose?.()}
                                                    className={cn(
                                                        "flex items-center gap-2 px-2.5 py-1.5 rounded-md text-[11px] font-medium transition-colors",
                                                        dActive
                                                            ? "text-sky-700 dark:text-sky-300 bg-sky-600/10 font-semibold"
                                                            : "text-foreground-muted hover:text-foreground hover:bg-surface-2"
                                                    )}>
                                                    <Building2 size={11} className="shrink-0 opacity-70" />
                                                    <span className="truncate">{d.name}</span>
                                                </Link>
                                            );
                                        })}
                                    </div>
                                )}
                            </div>
                        );
                    })}
                </nav>

                {/* Bottom */}
                <div className="px-3 py-3 border-t border-border/70 space-y-0.5 relative z-1 shrink-0">
                    {settingsHref && (
                        <Link
                            href={settingsHref}
                            prefetch
                            onClick={() => onClose?.()}
                            className={cn(
                                "w-full flex items-center gap-2.5 rounded-lg px-3 py-2 text-[13px] font-medium transition-colors min-h-9",
                                settingsActive
                                    ? "bg-sky-600/12 text-sky-700 dark:text-sky-300 font-semibold"
                                    : "text-foreground-muted hover:text-foreground hover:bg-surface-2"
                            )}
                        >
                            <Settings size={15} className="shrink-0 opacity-80" />
                            Settings
                        </Link>
                    )}
                    <Link href="/profile" onClick={() => onClose?.()}
                        className={cn(
                            "w-full flex items-center gap-2.5 rounded-lg px-3 py-2 text-[13px] font-medium transition-colors min-h-9",
                            pathname === "/profile"
                                ? "bg-sky-600/12 text-sky-700 dark:text-sky-300 font-semibold"
                                : "text-foreground-muted hover:text-foreground hover:bg-surface-2"
                        )}>
                        <User size={15} className="shrink-0 opacity-80" />
                        Profile
                    </Link>
                    <button type="button" onClick={logout}
                        className="w-full flex items-center gap-2.5 px-3 py-2 rounded-lg text-[13px] font-medium text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-500/10 transition-colors min-h-9 cursor-pointer">
                        <LogOut size={15} className="shrink-0 opacity-85" />
                        Sign out
                    </button>
                </div>
            </aside>
        </>
    );
}

export default function Sidebar(props: SidebarProps) {
    return (
        <Suspense fallback={null}>
            <SidebarContent {...props} />
        </Suspense>
    );
}
