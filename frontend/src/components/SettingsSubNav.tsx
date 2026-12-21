"use client";

import React, { useEffect } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import {
    Activity,
    ArrowLeft,
    Building2,
    CreditCard,
    Mail,
    Plug,
    Server,
    ShieldCheck,
    Sparkles,
    UserCog,
    X,
} from "lucide-react";
import type { PageAccessKey } from "@/lib/permissions";
import { cn } from "@/lib/utils";

export type SettingsGroupKey = "ai" | "connections" | "organization";

export type SettingsTab = {
    href: string;
    label: string;
    group: SettingsGroupKey;
    icon: React.ComponentType<{ size?: number; className?: string }>;
    roles: string[];
    allow?: (ctx: { role: string; canAccessPage: (page: PageAccessKey) => boolean }) => boolean;
    matchExact?: boolean;
};

const GROUP_LABELS: Array<{ key: SettingsGroupKey; label: string }> = [
    { key: "ai", label: "AI & Safety" },
    { key: "connections", label: "Connections" },
    { key: "organization", label: "Organization" },
];

const SUPER_ADMIN_SETTINGS_ROUTES = new Set([
    "/admin/settings",
    "/admin/governance",
    "/admin/admins",
    "/admin/plans",
    "/activity",
]);

export const SETTINGS_TABS: SettingsTab[] = [
    {
        href: "/admin/settings",
        label: "AI Engine",
        group: "ai",
        icon: Sparkles,
        roles: ["admin", "superAdmin", "team"],
        allow: ({ role, canAccessPage }) =>
            role === "admin" || role === "superAdmin" || canAccessPage("settings"),
    },
    {
        href: "/admin/governance",
        label: "Guardrails",
        group: "ai",
        icon: ShieldCheck,
        roles: ["admin", "superAdmin", "team"],
        allow: ({ role, canAccessPage }) =>
            role === "admin" || role === "superAdmin" || canAccessPage("settings"),
    },
    {
        href: "/admin/integrations",
        label: "Integrations",
        group: "connections",
        icon: Plug,
        roles: ["admin", "team"],
        matchExact: true,
        allow: ({ role, canAccessPage }) => role === "admin" || canAccessPage("integrations"),
    },
    {
        href: "/admin/integrations/mcp",
        label: "MCP Servers",
        group: "connections",
        icon: Server,
        roles: ["admin", "team"],
        allow: ({ role, canAccessPage }) => role === "admin" || canAccessPage("integrations"),
    },
    {
        href: "/admin/departments",
        label: "Organization",
        group: "organization",
        icon: Building2,
        roles: ["admin"],
    },
    {
        href: "/admin/admins",
        label: "Admins",
        group: "organization",
        icon: UserCog,
        roles: ["superAdmin"],
    },
    {
        href: "/admin/plans",
        label: "Billing",
        group: "organization",
        icon: CreditCard,
        roles: ["superAdmin"],
    },
    {
        href: "/plans",
        label: "Billing",
        group: "organization",
        icon: CreditCard,
        roles: ["admin", "team"],
        allow: ({ role, canAccessPage }) => role === "admin" || canAccessPage("plans"),
    },
    {
        href: "/admin/email-reports",
        label: "Reports",
        group: "organization",
        icon: Mail,
        roles: ["admin", "team"],
        allow: ({ role, canAccessPage }) => role === "admin" || canAccessPage("email_reports"),
    },
    {
        href: "/activity",
        label: "Activity",
        group: "organization",
        icon: Activity,
        roles: ["admin", "superAdmin", "team"],
        allow: ({ role, canAccessPage }) =>
            role === "admin" || role === "superAdmin" || canAccessPage("activity"),
    },
];

const SETTINGS_ROUTE_PREFIXES = [
    "/admin/settings",
    "/admin/governance",
    "/admin/integrations",
    "/admin/departments",
    "/admin/admins",
    "/admin/plans",
    "/plans",
    "/admin/email-reports",
    "/activity",
];

export function isSettingsRoute(pathname: string | null | undefined): boolean {
    if (!pathname) return false;
    return SETTINGS_ROUTE_PREFIXES.some((p) => pathname === p || pathname.startsWith(`${p}/`));
}

export function getVisibleSettingsTabs(
    role: string,
    canAccessPage: (page: PageAccessKey) => boolean
): SettingsTab[] {
    const isSuperAdmin = role === "superAdmin";
    return SETTINGS_TABS.filter((tab) => {
        if (!tab.roles.includes(role)) return false;
        if (isSuperAdmin && !SUPER_ADMIN_SETTINGS_ROUTES.has(tab.href)) return false;
        return tab.allow ? tab.allow({ role, canAccessPage }) : true;
    });
}

export function getFirstAllowedSettingsHref(
    role: string,
    canAccessPage: (page: PageAccessKey) => boolean
): string | null {
    const tabs = getVisibleSettingsTabs(role, canAccessPage);
    return tabs[0]?.href ?? null;
}

type Props = {
    role: string;
    canAccessPage: (page: PageAccessKey) => boolean;
    open?: boolean;
    onClose?: () => void;
    backHref?: string;
};

/**
 * Dedicated Claude / Linear-style Settings sidebar.
 * Replaces the main workspace sidebar entirely when inside any Settings route,
 * keeping vertical space open and eliminating stacked double navigation.
 */
export default function SettingsSubNav({
    role,
    canAccessPage,
    open = false,
    onClose,
    backHref = "/dashboard",
}: Props) {
    const pathname = usePathname();
    const tabs = React.useMemo(
        () => getVisibleSettingsTabs(role, canAccessPage),
        [role, canAccessPage]
    );

    useEffect(() => {
        if (!open) return;
        const onKey = (e: KeyboardEvent) => {
            if (e.key === "Escape") onClose?.();
        };
        document.addEventListener("keydown", onKey);
        return () => document.removeEventListener("keydown", onKey);
    }, [open, onClose]);

    const grouped = React.useMemo(
        () =>
            GROUP_LABELS.map((g) => ({
                ...g,
                items: tabs.filter((t) => t.group === g.key),
            })).filter((g) => g.items.length > 0),
        [tabs]
    );

    return (
        <>
            <button
                type="button"
                className={cn(
                    "lg:hidden fixed inset-0 z-40 bg-black/40 backdrop-blur-sm transition-opacity",
                    open ? "opacity-100 pointer-events-auto" : "opacity-0 pointer-events-none"
                )}
                aria-label="Close settings menu"
                onClick={onClose}
                tabIndex={open ? 0 : -1}
            />

            <aside
                aria-label="Settings navigation"
                className={cn(
                    "w-60 h-full flex flex-col overflow-hidden border-r border-border bg-surface",
                    "fixed inset-y-0 left-0 z-50 transition-transform duration-200 ease-out",
                    "lg:static lg:z-10 lg:translate-x-0 lg:shrink-0",
                    open ? "translate-x-0" : "-translate-x-full"
                )}
            >
                <div className="px-4 pt-4 pb-3 border-b border-border/70 space-y-3 shrink-0">
                    <div className="flex items-center justify-between gap-2">
                        <Link
                            href={backHref}
                            prefetch
                            onClick={() => onClose?.()}
                            className="inline-flex items-center gap-1.5 rounded-lg px-2 py-1.5 -ml-2 text-xs font-medium text-foreground-muted hover:text-foreground hover:bg-surface-2 transition-colors"
                        >
                            <ArrowLeft size={14} />
                            Back to app
                        </Link>
                        <button
                            type="button"
                            onClick={onClose}
                            className="lg:hidden rounded-lg p-1.5 text-foreground-muted hover:text-foreground hover:bg-surface-2"
                            aria-label="Close settings menu"
                        >
                            <X size={16} />
                        </button>
                    </div>
                    <h2 className="text-lg font-bold tracking-tight text-foreground">Settings</h2>
                </div>

                <nav className="flex-1 overflow-y-auto px-3 py-4 space-y-5">
                    {grouped.map((group) => (
                        <div key={group.key} className="space-y-1">
                            <p className="px-2.5 text-[10px] font-semibold uppercase tracking-wider text-foreground-muted">
                                {group.label}
                            </p>
                            <div className="space-y-0.5">
                                {group.items.map((tab) => {
                                    const Icon = tab.icon;
                                    const active = tab.matchExact
                                        ? pathname === tab.href
                                        : pathname === tab.href || pathname?.startsWith(`${tab.href}/`);
                                    return (
                                        <Link
                                            key={tab.href}
                                            href={tab.href}
                                            prefetch
                                            onClick={() => onClose?.()}
                                            className={cn(
                                                "flex items-center gap-2.5 rounded-lg px-2.5 py-2 text-[13px] font-medium transition-colors",
                                                active
                                                    ? "bg-sky-600/12 text-sky-700 dark:text-sky-300 font-semibold"
                                                    : "text-foreground-muted hover:text-foreground hover:bg-surface-2"
                                            )}
                                        >
                                            <Icon
                                                size={15}
                                                className={cn(
                                                    "shrink-0",
                                                    active ? "text-sky-700 dark:text-sky-300" : "opacity-75"
                                                )}
                                            />
                                            <span className="truncate">{tab.label}</span>
                                        </Link>
                                    );
                                })}
                            </div>
                        </div>
                    ))}
                </nav>
            </aside>
        </>
    );
}
