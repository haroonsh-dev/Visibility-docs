"use client";

import React, { useEffect, useState } from "react";
import { motion } from "framer-motion";
import { ToastProvider, useToast } from "@/components/Toast";
import AuthLayout from "@/components/AuthLayout";
import { User, Lock, LogIn, Eye, EyeOff, AlertCircle } from "lucide-react";
import { useRouter } from "next/navigation";
import { enrichUserFromToken, getRedirectPath, resolvePostLoginPath } from "@/lib/auth";
import { ColorProvider } from "@/context/ColorContext";
import {
    getAuthValue,
    setAuthValue,
    clearAuthState,
    isTokenExpired,
    canRefreshSession,
    hasValidAccessToken,
} from "@/lib/authSession";
import { API_UNAVAILABLE_MESSAGE, getRequestErrorMessage } from "@/lib/apiErrors";
import { Button } from "@/components/ui";

const LOGIN_TIMEOUT_MS = 75_000;
const COLD_START_HINT_MS = 4_000;

function LoginForm() {
    const router = useRouter();
    const [identifier, setIdentifier] = useState("");
    const [password, setPassword] = useState("");
    const [showPassword, setShowPassword] = useState(false);
    const [isLoading, setIsLoading] = useState(false);
    const [isWaking, setIsWaking] = useState(false);
    const [formError, setFormError] = useState<string | null>(null);
    const [identifierFocused, setIdentifierFocused] = useState(false);
    const [passwordFocused, setPasswordFocused] = useState(false);
    const { showToast } = useToast();

    useEffect(() => {
        // Pre-warm the gateway silently so sleeping free-tier instances wake
        // while the user is typing their credentials instead of on submit.
        void fetch("/api/health", { cache: "no-store" }).catch(() => {});

        const token = getAuthValue("accessToken");
        const userRaw = getAuthValue("user");
        if (!token || !userRaw) return;

        if (isTokenExpired(token) && !canRefreshSession()) {
            clearAuthState();
            return;
        }

        if (!hasValidAccessToken() && !canRefreshSession()) {
            clearAuthState();
            return;
        }

        try {
            const parsedUser = JSON.parse(userRaw);
            void resolvePostLoginPath(parsedUser).then((path) => {
                router.replace(path);
            });
        } catch {
            clearAuthState();
        }
    }, [router]);

    const handleSubmit = async (e: React.FormEvent) => {
        e.preventDefault();
        setFormError(null);
        setIsLoading(true);
        setIsWaking(false);

        const wakingTimer = setTimeout(() => setIsWaking(true), COLD_START_HINT_MS);
        const controller = new AbortController();
        const timeoutTimer = setTimeout(() => controller.abort(), LOGIN_TIMEOUT_MS);
        let didSucceed = false;

        try {
            const res = await fetch("/api/auth/login", {
                method: "POST",
                body: JSON.stringify({ identifier: identifier.trim(), password }),
                headers: { "Content-Type": "application/json" },
                signal: controller.signal,
            });

            const data = await res.json().catch(() => ({}));
            if (!res.ok) {
                const payload = data as { message?: string; error?: string };
                const gatewayDown = res.status === 502 || res.status === 503 || res.status === 504;
                throw new Error(
                    payload.message ||
                        payload.error ||
                        (gatewayDown || res.status >= 500 ? API_UNAVAILABLE_MESSAGE : "Login failed")
                );
            }

            const accessToken = data?.data?.accessToken;
            if (!accessToken) {
                throw new Error("Unexpected login response from server. Please try again.");
            }

            setAuthValue("accessToken", accessToken);
            if (data.data?.refreshToken) setAuthValue("refreshToken", data.data.refreshToken);

            const normalizedUser = enrichUserFromToken(data.data?.user || null, accessToken);
            if (normalizedUser) setAuthValue("user", JSON.stringify(normalizedUser));
            if (data.data?.openRemoteToken) setAuthValue("openRemoteToken", data.data.openRemoteToken);
            if (normalizedUser?.permissions) setAuthValue("permissions", JSON.stringify(normalizedUser.permissions));

            showToast("Login successful! Welcome back.", "success");

            let redirectPath = getRedirectPath(normalizedUser?.accountType || "personal", normalizedUser?.role);
            if (normalizedUser?.role !== "superAdmin") {
                redirectPath = await resolvePostLoginPath(normalizedUser);
            }

            didSucceed = true;
            router.replace(redirectPath);
        } catch (error: unknown) {
            const msg =
                error instanceof Error && error.name === "AbortError"
                    ? "The server took too long to respond (it may be waking up). Please try again."
                    : getRequestErrorMessage(error, "Invalid credentials");
            setFormError(msg);
            showToast(msg, "error");
        } finally {
            clearTimeout(wakingTimer);
            clearTimeout(timeoutTimer);
            setIsWaking(false);
            if (!didSucceed) setIsLoading(false);
        }
    };

    return (
        <AuthLayout>
            <div className="space-y-6">
                <div className="space-y-1.5">
                    <h1 className="text-2xl sm:text-3xl font-bold tracking-tight text-foreground">
                        Welcome back
                    </h1>
                    <p className="text-sm text-foreground-muted leading-relaxed">
                        Sign in to your Visibility Docs AI workspace.
                    </p>
                </div>

                {formError && (
                    <div
                        role="alert"
                        className="flex items-start gap-2.5 rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-sm text-rose-800"
                    >
                        <AlertCircle size={16} className="mt-0.5 shrink-0 text-rose-600" />
                        <span className="leading-snug">{formError}</span>
                    </div>
                )}

                <form onSubmit={handleSubmit} className="space-y-4">
                    <div className="space-y-1.5">
                        <label className="text-[10px] font-semibold text-foreground-muted ml-0.5 uppercase tracking-wider">
                            Email or Username
                        </label>
                        <div className="relative">
                            <User
                                className={`absolute left-3.5 top-1/2 -translate-y-1/2 transition-colors ${
                                    identifierFocused ? "text-accent" : "text-foreground-muted"
                                }`}
                                size={16}
                            />
                            <input
                                type="text"
                                name="email"
                                autoComplete="username"
                                value={identifier}
                                onChange={(e) => {
                                    setIdentifier(e.target.value);
                                    if (formError) setFormError(null);
                                }}
                                onFocus={() => setIdentifierFocused(true)}
                                onBlur={() => setIdentifierFocused(false)}
                                className="w-full premium-input rounded-xl py-3.5 pl-10 pr-4 text-sm"
                                placeholder="name@company.com or username"
                                required
                            />
                        </div>
                    </div>

                    <div className="space-y-1.5">
                        <label className="text-[10px] font-semibold text-foreground-muted ml-0.5 uppercase tracking-wider">
                            Password
                        </label>
                        <div className="relative">
                            <Lock
                                className={`absolute left-3.5 top-1/2 -translate-y-1/2 transition-colors ${
                                    passwordFocused ? "text-accent" : "text-foreground-muted"
                                }`}
                                size={16}
                            />
                            <input
                                type={showPassword ? "text" : "password"}
                                name="password"
                                autoComplete="current-password"
                                value={password}
                                onChange={(e) => {
                                    setPassword(e.target.value);
                                    if (formError) setFormError(null);
                                }}
                                onFocus={() => setPasswordFocused(true)}
                                onBlur={() => setPasswordFocused(false)}
                                className="w-full premium-input rounded-xl py-3.5 pl-10 pr-12 text-sm"
                                placeholder="••••••••"
                                required
                            />
                            <button
                                type="button"
                                onClick={() => setShowPassword((v) => !v)}
                                className="absolute right-3.5 top-1/2 -translate-y-1/2 text-foreground-muted hover:text-accent transition-colors"
                                aria-label={showPassword ? "Hide password" : "Show password"}
                            >
                                {showPassword ? <EyeOff size={16} /> : <Eye size={16} />}
                            </button>
                        </div>
                    </div>

                    <motion.div whileTap={{ scale: 0.98 }}>
                        <Button type="submit" disabled={isLoading} className="w-full h-12 rounded-xl text-sm" size="lg">
                            {isLoading ? (
                                isWaking ? "Waking server…" : "Signing in…"
                            ) : (
                                <>
                                    <LogIn size={16} />
                                    Sign in
                                </>
                            )}
                        </Button>
                    </motion.div>

                    {isWaking && (
                        <p className="text-center text-xs text-foreground-muted leading-relaxed">
                            First request can take up to 30–60 seconds while the server wakes up.
                        </p>
                    )}
                </form>
            </div>
        </AuthLayout>
    );
}

export default function LoginPage() {
    return (
        <ColorProvider>
            <ToastProvider>
                <LoginForm />
            </ToastProvider>
        </ColorProvider>
    );
}
