"use client";

import React, { useEffect, useState } from "react";
import { Check, Copy, ExternalLink, Loader2, ShieldCheck, Sparkles } from "lucide-react";
import {
    completeNangoOAuth,
    INTEGRATION_LINKS,
    startProviderOAuth,
    type OAuthFamily,
    type OAuthProviderStatus,
} from "@/lib/integrationLinks";

type Props = {
    providerId: string;
    providerName: string;
    oauthStatus?: OAuthProviderStatus | null;
    slackInteractivityUrl?: string | null;
    connectionId?: string | null;
    isConnected?: boolean;
    onOAuthConnected?: (payload: { connectionId?: string | null; message: string }) => void;
    onOAuthError?: (message: string) => void;
    compact?: boolean;
};

export default function IntegrationQuickConnect({
    providerId,
    providerName,
    oauthStatus,
    slackInteractivityUrl,
    connectionId,
    isConnected,
    onOAuthConnected,
    onOAuthError,
    compact = false,
}: Props) {
    const meta = INTEGRATION_LINKS[providerId];
    const [connectingFamily, setConnectingFamily] = useState<string | null>(null);
    const [copiedKey, setCopiedKey] = useState<string | null>(null);

    useEffect(() => {
        const onMessage = (event: MessageEvent) => {
            const data = event.data;
            if (!data) return;

            // Direct OAuth callback (strict same-origin)
            if (event.origin === window.location.origin && data.type === "vd_oauth_result" && data.providerId === providerId) {
                setConnectingFamily(null);
                if (data.ok) {
                    onOAuthConnected?.({
                        connectionId: data.connectionId || null,
                        message: String(data.message || `Connected ${providerName}.`),
                    });
                } else {
                    onOAuthError?.(String(data.message || "OAuth authorization failed."));
                }
                return;
            }

            // Nango Connect UI popup completion (allow only nango.dev or same-origin self-host)
            const isTrustedNangoOrigin =
                event.origin === window.location.origin ||
                /^https:\/\/([a-z0-9-]+\.)?nango\.dev$/i.test(event.origin);
            if (
                isTrustedNangoOrigin &&
                data.eventType === "connect" &&
                data.payload?.connectionId &&
                data.payload?.providerConfigKey &&
                connectingFamily
            ) {
                void completeNangoOAuth({
                    providerId,
                    providerConfigKey: String(data.payload.providerConfigKey),
                    nangoConnectionId: String(data.payload.connectionId),
                    connectionId: connectionId || undefined,
                    oauthFamily: oauthStatus?.oauthFamily,
                })
                    .then((res) => {
                        setConnectingFamily(null);
                        onOAuthConnected?.({
                            connectionId: res.connectionId,
                            message: `Connected ${providerName} via Nango OAuth (tokens synced locally).`,
                        });
                    })
                    .catch((err: unknown) => {
                        setConnectingFamily(null);
                        onOAuthError?.(err instanceof Error ? err.message : "Failed to finalize Nango connection.");
                    });
            }
        };
        window.addEventListener("message", onMessage);
        return () => window.removeEventListener("message", onMessage);
    }, [providerId, providerName, connectionId, oauthStatus?.oauthFamily, connectingFamily, onOAuthConnected, onOAuthError]);

    if (!meta) return null;

    const copyText = async (key: string, value: string) => {
        try {
            await navigator.clipboard.writeText(value);
            setCopiedKey(key);
            setTimeout(() => setCopiedKey((prev) => (prev === key ? null : prev)), 1800);
        } catch {
            onOAuthError?.("Could not copy URL to clipboard.");
        }
    };

    const launchOAuth = async (familyOverride?: OAuthFamily) => {
        const key = familyOverride || oauthStatus?.oauthFamily || providerId;
        setConnectingFamily(key);
        try {
            const data = await startProviderOAuth({
                providerId,
                oauthFamily: familyOverride,
                connectionId: connectionId || undefined,
            });
            const width = 560;
            const height = 700;
            const left = Math.max(0, window.screenX + (window.outerWidth - width) / 2);
            const top = Math.max(0, window.screenY + (window.outerHeight - height) / 2);
            const popup = window.open(
                data.authorizeUrl,
                `vd_oauth_${providerId}`,
                `popup=yes,width=${width},height=${height},left=${left},top=${top},noopener=no`
            );
            if (!popup) {
                setConnectingFamily(null);
                window.location.href = data.authorizeUrl;
            }
        } catch (err: unknown) {
            setConnectingFamily(null);
            const msg = err instanceof Error ? err.message : "Failed to start OAuth sign-in.";
            onOAuthError?.(msg);
        }
    };

    const oauthConfigured = Boolean(oauthStatus?.configured || oauthStatus?.nangoConfigured);
    const usesNango = !oauthStatus?.configured && Boolean(oauthStatus?.nangoConfigured);

    return (
        <div className="rounded-2xl border border-sky-500/25 bg-sky-500/5 p-3.5 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0">
                    <div className="h-7 w-7 rounded-lg bg-sky-500/15 text-sky-700 dark:text-sky-300 flex items-center justify-center shrink-0">
                        <Sparkles size={14} />
                    </div>
                    <div className="min-w-0">
                        <p className="text-xs font-semibold text-foreground">
                            {oauthConfigured ? "1-Click OAuth Connect" : "Direct Setup Links"}
                        </p>
                        {!compact && (
                            <p className="text-[11px] text-foreground-muted leading-snug">
                                {meta.docsHint}
                            </p>
                        )}
                    </div>
                </div>
                <a
                    href={meta.setupUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 rounded-lg border border-border bg-white dark:bg-surface px-2.5 py-1.5 text-[11px] font-semibold text-foreground hover:border-sky-600/50 hover:text-sky-700 transition shrink-0"
                >
                    {meta.setupLabel}
                    <ExternalLink size={11} />
                </a>
            </div>

            {oauthStatus && (
                <div className="space-y-2">
                    {oauthConfigured ? (
                        <div className="flex flex-wrap items-center gap-2">
                            {oauthStatus.supportsDualOAuth ? (
                                <>
                                    <button
                                        type="button"
                                        disabled={Boolean(connectingFamily)}
                                        onClick={() => void launchOAuth("google")}
                                        className="btn-gradient rounded-xl px-3.5 py-2 text-xs font-semibold inline-flex items-center gap-1.5 disabled:opacity-60"
                                    >
                                        {connectingFamily === "google" ? (
                                            <Loader2 size={13} className="animate-spin" />
                                        ) : (
                                            <ExternalLink size={13} />
                                        )}
                                        {isConnected ? "Reconnect Gmail" : "Connect with Google"}
                                    </button>
                                    <button
                                        type="button"
                                        disabled={Boolean(connectingFamily)}
                                        onClick={() => void launchOAuth("microsoft")}
                                        className="btn-secondary rounded-xl px-3.5 py-2 text-xs font-semibold inline-flex items-center gap-1.5 disabled:opacity-60"
                                    >
                                        {connectingFamily === "microsoft" ? (
                                            <Loader2 size={13} className="animate-spin" />
                                        ) : (
                                            <ExternalLink size={13} />
                                        )}
                                        Connect with Microsoft
                                    </button>
                                </>
                            ) : (
                                <button
                                    type="button"
                                    disabled={Boolean(connectingFamily)}
                                    onClick={() => void launchOAuth()}
                                    className="btn-gradient rounded-xl px-3.5 py-2 text-xs font-semibold inline-flex items-center gap-1.5 disabled:opacity-60"
                                >
                                    {connectingFamily ? (
                                        <Loader2 size={13} className="animate-spin" />
                                    ) : (
                                        <ExternalLink size={13} />
                                    )}
                                    {isConnected
                                        ? `Reconnect ${oauthStatus.displayName}`
                                        : `Connect with ${oauthStatus.displayName}`}
                                </button>
                            )}
                            <span className="inline-flex items-center gap-1 text-[10px] text-emerald-700 dark:text-emerald-300 font-medium">
                                <ShieldCheck size={12} />{" "}
                                {usesNango ? "Nango OAuth · tokens synced locally" : "PKCE + CSRF protected"}
                            </span>
                        </div>
                    ) : (
                        <p className="text-[11px] text-foreground-muted leading-relaxed rounded-xl border border-dashed border-border bg-white/70 dark:bg-surface/60 px-3 py-2">
                            Want instant 1-click sign-in popup? Register your own app via the link above and set{" "}
                            <code className="text-foreground font-mono text-[10px]">
                                {oauthStatus.missingEnvVars.join(", ")}
                            </code>{" "}
                            (free, zero lock-in), or set{" "}
                            <code className="text-foreground font-mono text-[10px]">NANGO_SECRET_KEY</code> in{" "}
                            <code className="text-foreground font-mono text-[10px]">api-gateway/.env</code>.
                        </p>
                    )}

                    <div className="space-y-1.5">
                        <div className="flex items-center gap-2 rounded-lg border border-border bg-white dark:bg-surface px-2.5 py-1.5">
                            <span className="text-[10px] font-semibold uppercase tracking-wide text-foreground-muted shrink-0">
                                Callback URL
                            </span>
                            <code className="text-[10px] font-mono text-foreground truncate flex-1">
                                {oauthStatus.callbackUrl}
                            </code>
                            <button
                                type="button"
                                aria-label="Copy OAuth callback URL"
                                onClick={() => void copyText("oauth_cb", oauthStatus.callbackUrl)}
                                className="rounded p-1 hover:bg-surface-2 text-foreground-muted hover:text-foreground shrink-0"
                            >
                                {copiedKey === "oauth_cb" ? (
                                    <Check size={12} className="text-emerald-600" />
                                ) : (
                                    <Copy size={12} />
                                )}
                            </button>
                        </div>

                        {providerId === "slack" && slackInteractivityUrl && (
                            <div className="flex items-center gap-2 rounded-lg border border-border bg-white dark:bg-surface px-2.5 py-1.5">
                                <span className="text-[10px] font-semibold uppercase tracking-wide text-foreground-muted shrink-0">
                                    Interactivity
                                </span>
                                <code className="text-[10px] font-mono text-foreground truncate flex-1">
                                    {slackInteractivityUrl}
                                </code>
                                <button
                                    type="button"
                                    aria-label="Copy Slack interactivity URL"
                                    onClick={() => void copyText("slack_int", slackInteractivityUrl)}
                                    className="rounded p-1 hover:bg-surface-2 text-foreground-muted hover:text-foreground shrink-0"
                                >
                                    {copiedKey === "slack_int" ? (
                                        <Check size={12} className="text-emerald-600" />
                                    ) : (
                                        <Copy size={12} />
                                    )}
                                </button>
                            </div>
                        )}
                    </div>
                </div>
            )}

            {meta.extraLinks && meta.extraLinks.length > 0 && (
                <div className="flex flex-wrap items-center gap-2">
                    {meta.extraLinks.map((lnk) => (
                        <a
                            key={lnk.url}
                            href={lnk.url}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1 text-[11px] font-medium text-sky-700 dark:text-sky-300 hover:underline"
                        >
                            {lnk.label}
                            <ExternalLink size={10} />
                        </a>
                    ))}
                </div>
            )}
        </div>
    );
}
