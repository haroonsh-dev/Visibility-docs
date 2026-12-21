"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import {
    AlertTriangle,
    Check,
    Clock,
    Eye,
    Loader2,
    Pencil,
    Play,
    Plus,
    Power,
    ShieldCheck,
    Trash2,
    X,
    Zap,
} from "lucide-react";
import { PageHeader } from "@/components/ui";
import {
    createAgentTrigger,
    deleteAgentTrigger,
    listAgentTriggers,
    runAgentTriggerNow,
    TRIGGER_AGENT_OPTIONS,
    updateAgentTrigger,
    WEEKDAYS,
    type AgentTrigger,
    type AgentTriggerKind,
    type AgentTriggerSchedule,
    type AgentTriggerTemplate,
    type InboundEmailProvider,
} from "@/lib/agentTriggers";

type FormState = {
    name: string;
    description: string;
    agentId: string;
    triggerType: AgentTriggerKind;
    schedule: AgentTriggerSchedule;
    runAtUtc: string;
    dayOfWeek: number;
    documentClassifications: string;
    emailProvider: InboundEmailProvider;
    emailSubjectFilter: string;
    emailSenderFilter: string;
    goalPrompt: string;
    shadowMode: boolean;
};

const EMPTY_FORM: FormState = {
    name: "",
    description: "",
    agentId: "finance_agent",
    triggerType: "schedule",
    schedule: "daily",
    runAtUtc: "08:00",
    dayOfWeek: 1,
    documentClassifications: "",
    emailProvider: "imap",
    emailSubjectFilter: "",
    emailSenderFilter: "",
    goalPrompt: "",
    shadowMode: true,
};

function errMessage(err: unknown, fallback: string): string {
    return err instanceof Error && err.message ? err.message : fallback;
}

function formatWhen(iso: string | null): string {
    if (!iso) return "—";
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return "—";
    return d.toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
}

export default function TriggersPage() {
    const [triggers, setTriggers] = useState<AgentTrigger[]>([]);
    const [templates, setTemplates] = useState<AgentTriggerTemplate[]>([]);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState<string | null>(null);
    const [notice, setNotice] = useState<string | null>(null);

    const [modalOpen, setModalOpen] = useState(false);
    const [templatesOpen, setTemplatesOpen] = useState(false);
    const [editing, setEditing] = useState<AgentTrigger | null>(null);
    const [form, setForm] = useState<FormState>(EMPTY_FORM);
    const [saving, setSaving] = useState(false);
    const [busyId, setBusyId] = useState<string | null>(null);

    const load = useCallback(async () => {
        try {
            const data = await listAgentTriggers();
            setTriggers(data.triggers);
            setTemplates(data.templates);
        } catch (err: unknown) {
            setError(errMessage(err, "Failed to load triggers."));
        } finally {
            setLoading(false);
        }
    }, []);

    useEffect(() => {
        let cancelled = false;
        (async () => {
            try {
                const data = await listAgentTriggers();
                if (!cancelled) {
                    setTriggers(data.triggers);
                    setTemplates(data.templates);
                }
            } catch (err: unknown) {
                if (!cancelled) setError(errMessage(err, "Failed to load triggers."));
            } finally {
                if (!cancelled) setLoading(false);
            }
        })();
        return () => {
            cancelled = true;
        };
    }, []);

    useEffect(() => {
        if (!modalOpen && !templatesOpen) return;
        const onKeyDown = (e: KeyboardEvent) => {
            if (e.key === "Escape") {
                if (modalOpen) setModalOpen(false);
                if (templatesOpen) setTemplatesOpen(false);
            }
        };
        window.addEventListener("keydown", onKeyDown);
        return () => window.removeEventListener("keydown", onKeyDown);
    }, [modalOpen, templatesOpen]);

    const summary = useMemo(() => {
        return {
            total: triggers.length,
            active: triggers.filter((t) => t.isActive).length,
            shadow: triggers.filter((t) => t.shadowMode).length,
            runs: triggers.reduce((acc, t) => acc + (t.runCount || 0), 0),
        };
    }, [triggers]);

    const openCreate = (tpl?: AgentTriggerTemplate) => {
        setEditing(null);
        setForm(
            tpl
                ? {
                      name: tpl.name,
                      description: tpl.description,
                      agentId: tpl.agentId,
                      triggerType: tpl.triggerType,
                      schedule: tpl.schedule,
                      runAtUtc: tpl.runAtUtc,
                      dayOfWeek: tpl.dayOfWeek,
                      documentClassifications: tpl.documentClassifications.join(", "),
                      emailProvider: tpl.emailProvider || "imap",
                      emailSubjectFilter: tpl.emailSubjectFilter || "",
                      emailSenderFilter: tpl.emailSenderFilter || "",
                      goalPrompt: tpl.goalPrompt,
                      shadowMode: true,
                  }
                : EMPTY_FORM
        );
        setError(null);
        setModalOpen(true);
    };

    const openEdit = (trig: AgentTrigger) => {
        setEditing(trig);
        setForm({
            name: trig.name,
            description: trig.description || "",
            agentId: trig.agentId,
            triggerType: trig.triggerType,
            schedule: trig.schedule,
            runAtUtc: trig.runAtUtc || "08:00",
            dayOfWeek: trig.dayOfWeek ?? 1,
            documentClassifications: (trig.documentClassifications || []).join(", "),
            emailProvider: trig.emailProvider || "imap",
            emailSubjectFilter: trig.emailSubjectFilter || "",
            emailSenderFilter: trig.emailSenderFilter || "",
            goalPrompt: trig.goalPrompt,
            shadowMode: trig.shadowMode !== false,
        });
        setError(null);
        setModalOpen(true);
    };

    const replaceTrigger = (updated: AgentTrigger) => {
        setTriggers((prev) => prev.map((t) => (t.triggerId === updated.triggerId ? updated : t)));
    };

    const handleSave = async (e: React.FormEvent) => {
        e.preventDefault();
        if (!form.name.trim() || !form.goalPrompt.trim()) {
            setError("Name and goal prompt are required.");
            return;
        }
        setSaving(true);
        setError(null);
        setNotice(null);
        const classifications = form.documentClassifications
            .split(",")
            .map((x) => x.trim().toLowerCase())
            .filter(Boolean);
        try {
            if (editing) {
                const updated = await updateAgentTrigger(editing.triggerId, {
                    name: form.name.trim(),
                    description: form.description.trim(),
                    agentId: form.agentId,
                    triggerType: form.triggerType,
                    schedule: form.schedule,
                    runAtUtc: form.runAtUtc,
                    dayOfWeek: form.dayOfWeek,
                    documentClassifications: classifications,
                    emailProvider: form.triggerType === "on_email_attachment_received" ? form.emailProvider : null,
                    emailSubjectFilter: form.triggerType === "on_email_attachment_received" ? form.emailSubjectFilter.trim() || null : null,
                    emailSenderFilter: form.triggerType === "on_email_attachment_received" ? form.emailSenderFilter.trim() || null : null,
                    goalPrompt: form.goalPrompt.trim(),
                    shadowMode: form.shadowMode,
                });
                replaceTrigger(updated);
                setNotice(`Updated "${updated.name}".`);
            } else {
                const created = await createAgentTrigger({
                    name: form.name.trim(),
                    description: form.description.trim(),
                    agentId: form.agentId,
                    triggerType: form.triggerType,
                    schedule: form.schedule,
                    runAtUtc: form.runAtUtc,
                    dayOfWeek: form.dayOfWeek,
                    documentClassifications: classifications,
                    emailProvider: form.triggerType === "on_email_attachment_received" ? form.emailProvider : null,
                    emailSubjectFilter: form.triggerType === "on_email_attachment_received" ? form.emailSubjectFilter.trim() || null : null,
                    emailSenderFilter: form.triggerType === "on_email_attachment_received" ? form.emailSenderFilter.trim() || null : null,
                    goalPrompt: form.goalPrompt.trim(),
                    shadowMode: form.shadowMode,
                });
                setTriggers((prev) => [created, ...prev]);
                setNotice(`Created "${created.name}" (${created.shadowMode ? "Shadow Mode" : "Live"}).`);
            }
            setModalOpen(false);
        } catch (err: unknown) {
            setError(errMessage(err, "Failed to save trigger."));
        } finally {
            setSaving(false);
        }
    };

    const handleRunNow = async (trig: AgentTrigger) => {
        setBusyId(trig.triggerId);
        setError(null);
        setNotice(null);
        try {
            const res = await runAgentTriggerNow(trig.triggerId);
            if (res.trigger) replaceTrigger(res.trigger);
            setNotice(
                `${trig.shadowMode ? "[Shadow Dry-Run]" : "[Live]"} "${trig.name}" finished (${res.run?.status || "done"}).`
            );
        } catch (err: unknown) {
            setError(errMessage(err, "Trigger run failed."));
            void load();
        } finally {
            setBusyId(null);
        }
    };

    const handleToggleShadow = async (trig: AgentTrigger) => {
        setBusyId(trig.triggerId);
        setError(null);
        try {
            const updated = await updateAgentTrigger(trig.triggerId, { shadowMode: !trig.shadowMode });
            replaceTrigger(updated);
        } catch (err: unknown) {
            setError(errMessage(err, "Failed to toggle shadow mode."));
        } finally {
            setBusyId(null);
        }
    };

    const handleToggleActive = async (trig: AgentTrigger) => {
        setBusyId(trig.triggerId);
        setError(null);
        try {
            const updated = await updateAgentTrigger(trig.triggerId, { isActive: !trig.isActive });
            replaceTrigger(updated);
        } catch (err: unknown) {
            setError(errMessage(err, "Failed to update trigger status."));
        } finally {
            setBusyId(null);
        }
    };

    const handleDelete = async (trig: AgentTrigger) => {
        if (!window.confirm(`Delete trigger "${trig.name}"?`)) return;
        setBusyId(trig.triggerId);
        setError(null);
        try {
            await deleteAgentTrigger(trig.triggerId);
            setTriggers((prev) => prev.filter((t) => t.triggerId !== trig.triggerId));
            setNotice(`Removed "${trig.name}".`);
        } catch (err: unknown) {
            setError(errMessage(err, "Failed to delete trigger."));
        } finally {
            setBusyId(null);
        }
    };

    return (
        <div className="p-4 sm:p-6 lg:p-8 max-w-6xl mx-auto space-y-6">
            <PageHeader
                title="Automations"
                subtitle="Schedule recurring agents or react to newly processed documents. New triggers start in Shadow (Dry-Run) mode."
                actions={
                    <div className="flex items-center gap-2 relative">
                        {templates.length > 0 && (
                            <div className="relative">
                                <button
                                    type="button"
                                    onClick={() => setTemplatesOpen((v) => !v)}
                                    className="inline-flex items-center gap-1.5 rounded-xl border border-border bg-white dark:bg-surface px-3.5 py-2 text-sm font-semibold text-foreground hover:border-sky-600/50 hover:text-sky-700 transition cursor-pointer"
                                >
                                    <Zap size={14} />
                                    Templates
                                </button>
                                {templatesOpen && (
                                    <div className="absolute right-0 mt-2 w-72 rounded-2xl border border-border bg-white dark:bg-surface shadow-xl p-1.5 z-40 space-y-0.5">
                                        {templates.map((tpl) => (
                                            <button
                                                key={tpl.id}
                                                type="button"
                                                onClick={() => {
                                                    setTemplatesOpen(false);
                                                    openCreate(tpl);
                                                }}
                                                className="w-full text-left rounded-xl px-3 py-2 hover:bg-surface-2 transition cursor-pointer"
                                            >
                                                <p className="text-xs font-semibold text-foreground">{tpl.name}</p>
                                                <p className="text-[11px] text-foreground-muted line-clamp-1 mt-0.5">
                                                    {tpl.description}
                                                </p>
                                            </button>
                                        ))}
                                    </div>
                                )}
                            </div>
                        )}
                        <button
                            type="button"
                            onClick={() => openCreate()}
                            className="inline-flex items-center gap-1.5 rounded-xl bg-sky-700 px-4 py-2 text-sm font-semibold text-white shadow-sm hover:bg-sky-800 transition cursor-pointer"
                        >
                            <Plus size={15} />
                            New Trigger
                        </button>
                    </div>
                }
            />

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 sm:gap-3">
                {[
                    { label: "Triggers", value: summary.total, tone: "text-foreground" },
                    { label: "Active", value: summary.active, tone: "text-emerald-700 dark:text-emerald-300" },
                    { label: "Shadow Mode", value: summary.shadow, tone: "text-amber-700 dark:text-amber-300" },
                    { label: "Total Runs", value: summary.runs, tone: "text-foreground" },
                ].map((s) => (
                    <div key={s.label} className="rounded-2xl border border-border bg-surface px-4 py-3">
                        <p className="text-[10px] sm:text-[11px] font-semibold uppercase tracking-wide text-foreground-muted">
                            {s.label}
                        </p>
                        <p className={`mt-1 text-xl sm:text-2xl font-bold tabular-nums ${s.tone}`}>{s.value}</p>
                    </div>
                ))}
            </div>

            <div className="rounded-2xl border border-border bg-surface px-4 py-3 text-xs text-foreground-muted flex items-start gap-2.5">
                <ShieldCheck size={16} className="text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5" />
                <div>
                    <span className="font-semibold text-foreground">Shadow / Dry-Run first:</span>{" "}
                    In Shadow Mode, read tools run normally while write and high-risk actions are simulated and logged as recommendations — zero side effects. Flip a trigger to{" "}
                    <span className="font-semibold text-foreground">Live</span> once accuracy looks right (Tier-3 actions still pause for approval).
                </div>
            </div>

            {error && (
                <div className="rounded-xl border border-red-500/30 bg-red-500/10 text-red-700 dark:text-red-300 px-4 py-3 text-sm flex items-center justify-between gap-2">
                    <span className="flex items-center gap-2">
                        <AlertTriangle size={16} className="shrink-0" />
                        {error}
                    </span>
                    <button type="button" onClick={() => setError(null)} aria-label="Dismiss error" className="cursor-pointer">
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
                    <button type="button" onClick={() => setNotice(null)} aria-label="Dismiss notice" className="cursor-pointer">
                        <X size={14} />
                    </button>
                </div>
            )}

            {loading ? (
                <div className="rounded-2xl border border-border bg-surface p-10 flex items-center justify-center gap-2 text-sm text-foreground-muted">
                    <Loader2 size={16} className="animate-spin" />
                    Loading triggers…
                </div>
            ) : triggers.length === 0 ? (
                <div className="rounded-2xl border border-dashed border-border bg-surface p-8 text-center space-y-4">
                    <div className="mx-auto flex h-11 w-11 items-center justify-center rounded-2xl bg-sky-500/10 text-sky-700 dark:text-sky-300">
                        <Clock size={20} />
                    </div>
                    <div className="space-y-1">
                        <h3 className="text-base font-semibold text-foreground">No autonomous triggers yet</h3>
                        <p className="text-sm text-foreground-muted max-w-lg mx-auto">
                            Start from a template below — every template runs safely in Shadow Mode until you switch it Live.
                        </p>
                    </div>
                    <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
                        {templates.map((tpl) => (
                            <button
                                key={tpl.id}
                                type="button"
                                onClick={() => openCreate(tpl)}
                                className="rounded-xl border border-border bg-white dark:bg-surface-muted px-3 py-1.5 text-xs font-medium text-foreground hover:border-sky-600/60 hover:text-sky-700 transition cursor-pointer"
                            >
                                + {tpl.name}
                            </button>
                        ))}
                    </div>
                </div>
            ) : (
                <div className="space-y-3">
                    {triggers.map((trig) => {
                        const isBusy = busyId === trig.triggerId;
                        return (
                            <div
                                key={trig.triggerId}
                                className="rounded-2xl border border-border bg-surface p-4 sm:p-5 flex flex-col gap-3 lg:flex-row lg:items-start lg:justify-between shadow-sm"
                            >
                                <div className="min-w-0 space-y-1.5 flex-1">
                                    <div className="flex flex-wrap items-center gap-2">
                                        <h3 className="text-base font-semibold text-foreground">{trig.name}</h3>
                                        <span className="rounded-md border border-border bg-white dark:bg-surface-muted px-1.5 py-0.5 text-[10px] font-semibold uppercase text-foreground-muted">
                                            {trig.agentId.replace("_agent", "")}
                                        </span>
                                        <span className="inline-flex items-center gap-1 rounded-md border border-border bg-white dark:bg-surface-muted px-1.5 py-0.5 text-[10px] font-semibold text-foreground-muted">
                                            {trig.triggerType === "schedule" ? <Clock size={10} /> : <Zap size={10} />}
                                            {trig.triggerType === "schedule"
                                                ? `${trig.schedule} · ${trig.runAtUtc} UTC`
                                                : `on processed${trig.documentClassifications.length ? ` (${trig.documentClassifications.join(", ")})` : ""}`}
                                        </span>
                                        {trig.shadowMode ? (
                                            <span className="inline-flex items-center gap-1 rounded-md border border-amber-500/30 bg-amber-500/10 px-1.5 py-0.5 text-[10px] font-semibold text-amber-700 dark:text-amber-300">
                                                <Eye size={10} /> Shadow Mode
                                            </span>
                                        ) : (
                                            <span className="rounded-md border border-emerald-500/30 bg-emerald-500/10 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-700 dark:text-emerald-300">
                                                Live
                                            </span>
                                        )}
                                        {!trig.isActive && (
                                            <span className="rounded-md border border-border bg-surface-muted px-1.5 py-0.5 text-[10px] font-semibold uppercase text-foreground-muted">
                                                Paused
                                            </span>
                                        )}
                                    </div>
                                    <p className="text-xs text-foreground-muted leading-relaxed">{trig.goalPrompt}</p>
                                    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-foreground-muted">
                                        <span>Runs: <strong className="text-foreground">{trig.runCount}</strong></span>
                                        <span>Last: {formatWhen(trig.lastRunAt)} ({trig.lastStatus})</span>
                                        {trig.triggerType === "schedule" && (
                                            <span>Next: {formatWhen(trig.nextRunAt)}</span>
                                        )}
                                        {trig.lastRunId && (
                                            <Link href="/approvals" className="text-sky-700 dark:text-sky-400 hover:underline font-medium">
                                                View runs →
                                            </Link>
                                        )}
                                    </div>
                                    {trig.lastError && trig.lastStatus === "error" && (
                                        <p className="text-xs text-red-700 dark:text-red-300">Last error: {trig.lastError}</p>
                                    )}
                                </div>
                                <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                                    <button
                                        type="button"
                                        disabled={isBusy}
                                        onClick={() => void handleRunNow(trig)}
                                        className="inline-flex items-center gap-1 rounded-lg border border-border bg-white dark:bg-surface-muted px-2.5 py-1.5 text-xs font-medium text-foreground hover:border-sky-600/50 disabled:opacity-50 cursor-pointer"
                                    >
                                        {isBusy ? <Loader2 size={12} className="animate-spin" /> : <Play size={12} />}
                                        Run Now
                                    </button>
                                    <button
                                        type="button"
                                        disabled={isBusy}
                                        onClick={() => void handleToggleShadow(trig)}
                                        className="inline-flex items-center gap-1 rounded-lg border border-border bg-white dark:bg-surface-muted px-2.5 py-1.5 text-xs font-medium text-foreground hover:border-sky-600/50 disabled:opacity-50 cursor-pointer"
                                    >
                                        {trig.shadowMode ? "Go Live" : "Shadow"}
                                    </button>
                                    <button
                                        type="button"
                                        disabled={isBusy}
                                        onClick={() => void handleToggleActive(trig)}
                                        title={trig.isActive ? "Pause trigger" : "Enable trigger"}
                                        className="rounded-lg border border-border bg-white dark:bg-surface-muted p-1.5 text-foreground-muted hover:text-foreground disabled:opacity-50 cursor-pointer"
                                    >
                                        <Power size={13} className={trig.isActive ? "text-emerald-600 dark:text-emerald-400" : ""} />
                                    </button>
                                    <button
                                        type="button"
                                        onClick={() => openEdit(trig)}
                                        title="Edit trigger"
                                        className="rounded-lg border border-border bg-white dark:bg-surface-muted p-1.5 text-foreground-muted hover:text-foreground cursor-pointer"
                                    >
                                        <Pencil size={13} />
                                    </button>
                                    <button
                                        type="button"
                                        disabled={isBusy}
                                        onClick={() => void handleDelete(trig)}
                                        title="Delete trigger"
                                        className="rounded-lg border border-border bg-white dark:bg-surface-muted p-1.5 text-foreground-muted hover:text-red-600 disabled:opacity-50 cursor-pointer"
                                    >
                                        <Trash2 size={13} />
                                    </button>
                                </div>
                            </div>
                        );
                    })}
                </div>
            )}

            {modalOpen && (
                <div
                    role="dialog"
                    aria-modal="true"
                    aria-labelledby="trigger-modal-title"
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
                            <h2 id="trigger-modal-title" className="text-base font-semibold text-foreground">
                                {editing ? `Edit ${editing.name}` : "New Autonomous Trigger"}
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
                                Trigger Name
                                <input
                                    type="text"
                                    required
                                    value={form.name}
                                    onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))}
                                    placeholder="Daily Expiry Watcher"
                                    className="w-full rounded-lg border border-border bg-surface px-3 py-2 text-sm text-foreground outline-none focus:border-sky-600"
                                />
                            </label>
                            <label className="space-y-1 text-xs font-medium text-foreground">
                                Agent
                                <select
                                    value={form.agentId}
                                    onChange={(e) => setForm((f) => ({ ...f, agentId: e.target.value }))}
                                    className="w-full rounded-lg border border-border bg-surface px-3 py-2 text-sm text-foreground outline-none focus:border-sky-600"
                                >
                                    {TRIGGER_AGENT_OPTIONS.map((a) => (
                                        <option key={a.id} value={a.id}>{a.label}</option>
                                    ))}
                                </select>
                            </label>
                        </div>

                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                            <label className="space-y-1 text-xs font-medium text-foreground">
                                Trigger Type
                                <select
                                    value={form.triggerType}
                                    onChange={(e) => setForm((f) => ({ ...f, triggerType: e.target.value as AgentTriggerKind }))}
                                    className="w-full rounded-lg border border-border bg-surface px-3 py-2 text-sm text-foreground outline-none focus:border-sky-600"
                                >
                                    <option value="schedule">Scheduled (Cron)</option>
                                    <option value="on_document_processed">On Document Processed</option>
                                    <option value="on_email_attachment_received">On Email Attachment (IMAP / Gmail / Graph)</option>
                                </select>
                            </label>

                            {form.triggerType === "schedule" ? (
                                <label className="space-y-1 text-xs font-medium text-foreground">
                                    Frequency
                                    <select
                                        value={form.schedule}
                                        onChange={(e) => setForm((f) => ({ ...f, schedule: e.target.value as AgentTriggerSchedule }))}
                                        className="w-full rounded-lg border border-border bg-surface px-3 py-2 text-sm text-foreground outline-none focus:border-sky-600"
                                    >
                                        <option value="hourly">Hourly</option>
                                        <option value="daily">Daily</option>
                                        <option value="weekly">Weekly</option>
                                    </select>
                                </label>
                            ) : form.triggerType === "on_email_attachment_received" ? (
                                <label className="space-y-1 text-xs font-medium text-foreground">
                                    Email Provider
                                    <select
                                        value={form.emailProvider}
                                        onChange={(e) => setForm((f) => ({ ...f, emailProvider: e.target.value as InboundEmailProvider }))}
                                        className="w-full rounded-lg border border-border bg-surface px-3 py-2 text-sm text-foreground outline-none focus:border-sky-600"
                                    >
                                        <option value="imap">IMAP Mailbox</option>
                                        <option value="gmail">Gmail API</option>
                                        <option value="graph">Microsoft Graph Mail</option>
                                    </select>
                                </label>
                            ) : (
                                <label className="space-y-1 text-xs font-medium text-foreground">
                                    Document Types (optional)
                                    <input
                                        type="text"
                                        value={form.documentClassifications}
                                        onChange={(e) => setForm((f) => ({ ...f, documentClassifications: e.target.value }))}
                                        placeholder="invoice, purchase_order"
                                        className="w-full rounded-lg border border-border bg-surface px-3 py-2 text-sm text-foreground outline-none focus:border-sky-600"
                                    />
                                </label>
                            )}
                        </div>

                        {form.triggerType === "on_email_attachment_received" && (
                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                                <label className="space-y-1 text-xs font-medium text-foreground">
                                    Subject Filter (optional)
                                    <input
                                        type="text"
                                        value={form.emailSubjectFilter}
                                        onChange={(e) => setForm((f) => ({ ...f, emailSubjectFilter: e.target.value }))}
                                        placeholder="invoice"
                                        className="w-full rounded-lg border border-border bg-surface px-3 py-2 text-sm text-foreground outline-none focus:border-sky-600"
                                    />
                                </label>
                                <label className="space-y-1 text-xs font-medium text-foreground">
                                    Sender Filter (optional)
                                    <input
                                        type="text"
                                        value={form.emailSenderFilter}
                                        onChange={(e) => setForm((f) => ({ ...f, emailSenderFilter: e.target.value }))}
                                        placeholder="billing@vendor.com"
                                        className="w-full rounded-lg border border-border bg-surface px-3 py-2 text-sm text-foreground outline-none focus:border-sky-600"
                                    />
                                </label>
                            </div>
                        )}

                        {form.triggerType === "schedule" && form.schedule !== "hourly" && (
                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                                <label className="space-y-1 text-xs font-medium text-foreground">
                                    Time (UTC)
                                    <input
                                        type="time"
                                        value={form.runAtUtc}
                                        onChange={(e) => setForm((f) => ({ ...f, runAtUtc: e.target.value }))}
                                        className="w-full rounded-lg border border-border bg-surface px-3 py-2 text-sm text-foreground outline-none focus:border-sky-600"
                                    />
                                </label>
                                {form.schedule === "weekly" && (
                                    <label className="space-y-1 text-xs font-medium text-foreground">
                                        Day of Week
                                        <select
                                            value={form.dayOfWeek}
                                            onChange={(e) => setForm((f) => ({ ...f, dayOfWeek: Number(e.target.value) }))}
                                            className="w-full rounded-lg border border-border bg-surface px-3 py-2 text-sm text-foreground outline-none focus:border-sky-600"
                                        >
                                            {WEEKDAYS.map((d) => (
                                                <option key={d.value} value={d.value}>{d.label}</option>
                                            ))}
                                        </select>
                                    </label>
                                )}
                            </div>
                        )}

                        <label className="block space-y-1 text-xs font-medium text-foreground">
                            Goal Prompt
                            <textarea
                                rows={3}
                                required
                                value={form.goalPrompt}
                                onChange={(e) => setForm((f) => ({ ...f, goalPrompt: e.target.value }))}
                                placeholder="Check overdue invoices and propose follow-up tasks…"
                                className="w-full rounded-lg border border-border bg-surface px-3 py-2 text-sm text-foreground outline-none focus:border-sky-600"
                            />
                            {form.triggerType === "on_document_processed" && (
                                <span className="block text-[11px] font-normal text-foreground-muted">
                                    Supports <code>{"{{documentId}}"}</code>, <code>{"{{filename}}"}</code>, and <code>{"{{classification}}"}</code>.
                                </span>
                            )}
                        </label>

                        <label className="flex items-start gap-2 text-xs text-foreground cursor-pointer">
                            <input
                                type="checkbox"
                                checked={form.shadowMode}
                                onChange={(e) => setForm((f) => ({ ...f, shadowMode: e.target.checked }))}
                                className="mt-0.5"
                            />
                            <span>
                                <strong>Shadow / Dry-Run Mode</strong> (recommended) — simulate write/high-risk tools as recommendations with zero side effects.
                            </span>
                        </label>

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
                                {editing ? "Save Changes" : "Create Trigger"}
                            </button>
                        </div>
                    </form>
                </div>
            )}
        </div>
    );
}
