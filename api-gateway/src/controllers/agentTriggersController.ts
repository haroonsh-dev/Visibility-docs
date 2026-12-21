import { Request, Response, NextFunction } from 'express';
import { v4 as uuidv4 } from 'uuid';
import AgentTrigger, {
    type AgentTriggerKind,
    type AgentTriggerSchedule,
    type InboundEmailProvider,
} from '../models/AgentTrigger';
import { recordActivityFromReq } from '../services/activityLog';
import {
    computeNextTriggerRunAt,
    executeAgentTrigger,
    STARTER_TRIGGER_TEMPLATES,
} from '../services/agentTriggerService';

const ALLOWED_AGENTS = new Set([
    'finance_agent',
    'hr_agent',
    'compliance_agent',
    'procurement_agent',
    'legal_agent',
    'other_agent',
]);

function getOrgId(req: Request): string {
    return String(req.user?.organizationId || `personal_${req.user?.userId || 'anon'}`);
}

function parseKind(raw: unknown): AgentTriggerKind {
    const v = String(raw || '').toLowerCase();
    if (v === 'on_document_processed') return 'on_document_processed';
    if (v === 'on_email_attachment_received') return 'on_email_attachment_received';
    return 'schedule';
}

function parseEmailProvider(raw: unknown): InboundEmailProvider | null {
    const v = String(raw || '').toLowerCase();
    if (v === 'imap' || v === 'gmail' || v === 'graph') return v;
    return null;
}

function parseSchedule(raw: unknown): AgentTriggerSchedule {
    const v = String(raw || 'daily').toLowerCase();
    if (v === 'hourly' || v === 'weekly') return v;
    return 'daily';
}

function parseRunAtUtc(raw: unknown): string {
    const s = String(raw || '08:00').trim();
    return /^\d{1,2}:\d{2}$/.test(s) ? s : '08:00';
}

function parseClassifications(raw: unknown): string[] {
    if (!Array.isArray(raw)) {
        if (typeof raw === 'string' && raw.trim()) {
            return raw
                .split(',')
                .map((x) => x.trim().toLowerCase())
                .filter(Boolean);
        }
        return [];
    }
    return [...new Set(raw.map((x) => String(x || '').trim().toLowerCase()).filter(Boolean))];
}

export const listAgentTriggers = async (req: Request, res: Response, next: NextFunction) => {
    try {
        const organizationId = getOrgId(req);
        const triggers = await AgentTrigger.find({ organizationId })
            .sort({ createdAt: -1 })
            .lean();
        res.json({
            success: true,
            data: { triggers, templates: STARTER_TRIGGER_TEMPLATES },
        });
    } catch (err) {
        next(err);
    }
};

export const createAgentTrigger = async (req: Request, res: Response, next: NextFunction) => {
    try {
        const organizationId = getOrgId(req);
        const name = String(req.body?.name || '').trim();
        const goalPrompt = String(req.body?.goalPrompt || '').trim();
        if (!name || !goalPrompt) {
            return res.status(400).json({
                success: false,
                message: 'name and goalPrompt are required.',
            });
        }

        const rawAgent = String(req.body?.agentId || 'finance_agent').trim().toLowerCase();
        const agentId = ALLOWED_AGENTS.has(rawAgent) ? rawAgent : 'finance_agent';
        const triggerType = parseKind(req.body?.triggerType);
        const schedule = parseSchedule(req.body?.schedule);
        const runAtUtc = parseRunAtUtc(req.body?.runAtUtc);
        const dayOfWeek = Math.min(6, Math.max(0, Number(req.body?.dayOfWeek ?? 1)));
        const isActive = req.body?.isActive !== false;
        const shadowMode = req.body?.shadowMode !== false; // Safe default: Shadow / Dry-Run

        const nextRunAt =
            triggerType === 'schedule' && isActive
                ? computeNextTriggerRunAt({ schedule, runAtUtc, dayOfWeek })
                : null;

        const triggerId = `trg_${uuidv4().replace(/-/g, '').slice(0, 16)}`;
        const created = await AgentTrigger.create({
            triggerId,
            organizationId,
            name,
            description: String(req.body?.description || '').trim(),
            agentId,
            triggerType,
            schedule,
            runAtUtc,
            dayOfWeek,
            documentClassifications: parseClassifications(req.body?.documentClassifications),
            emailProvider: triggerType === 'on_email_attachment_received' ? parseEmailProvider(req.body?.emailProvider) || 'imap' : null,
            emailConnectionId: req.body?.emailConnectionId ? String(req.body.emailConnectionId).trim() : null,
            emailSubjectFilter: req.body?.emailSubjectFilter ? String(req.body.emailSubjectFilter).trim() : null,
            emailSenderFilter: req.body?.emailSenderFilter ? String(req.body.emailSenderFilter).trim() : null,
            goalPrompt,
            shadowMode,
            isActive,
            nextRunAt,
            lastStatus: 'never',
            createdBy: req.user.userId,
        });

        await recordActivityFromReq(req, {
            action: 'agent_trigger.create',
            category: 'admin',
            outcome: 'success',
            resourceType: 'agent_trigger',
            resourceId: triggerId,
            metadata: { name, agentId, triggerType, shadowMode },
        });

        res.status(201).json({ success: true, data: { trigger: created } });
    } catch (err) {
        next(err);
    }
};

export const updateAgentTrigger = async (req: Request, res: Response, next: NextFunction) => {
    try {
        const organizationId = getOrgId(req);
        const triggerId = String(req.params.triggerId || '');
        const doc = await AgentTrigger.findOne({ triggerId, organizationId });
        if (!doc) {
            return res.status(404).json({ success: false, message: 'Trigger not found.' });
        }

        if (req.body?.name !== undefined) {
            const name = String(req.body.name || '').trim();
            if (!name) return res.status(400).json({ success: false, message: 'name cannot be empty.' });
            doc.name = name;
        }
        if (req.body?.description !== undefined) doc.description = String(req.body.description || '').trim();
        if (req.body?.goalPrompt !== undefined) {
            const goalPrompt = String(req.body.goalPrompt || '').trim();
            if (!goalPrompt) {
                return res.status(400).json({ success: false, message: 'goalPrompt cannot be empty.' });
            }
            doc.goalPrompt = goalPrompt;
        }
        if (req.body?.agentId !== undefined) {
            const a = String(req.body.agentId || '').trim().toLowerCase();
            if (ALLOWED_AGENTS.has(a)) doc.agentId = a;
        }
        if (req.body?.triggerType !== undefined) doc.triggerType = parseKind(req.body.triggerType);
        if (req.body?.schedule !== undefined) doc.schedule = parseSchedule(req.body.schedule);
        if (req.body?.runAtUtc !== undefined) doc.runAtUtc = parseRunAtUtc(req.body.runAtUtc);
        if (req.body?.dayOfWeek !== undefined) {
            doc.dayOfWeek = Math.min(6, Math.max(0, Number(req.body.dayOfWeek)));
        }
        if (req.body?.documentClassifications !== undefined) {
            doc.documentClassifications = parseClassifications(req.body.documentClassifications);
        }
        if (req.body?.emailProvider !== undefined) {
            doc.emailProvider = parseEmailProvider(req.body.emailProvider);
        }
        if (req.body?.emailConnectionId !== undefined) {
            doc.emailConnectionId = req.body.emailConnectionId ? String(req.body.emailConnectionId).trim() : null;
        }
        if (req.body?.emailSubjectFilter !== undefined) {
            doc.emailSubjectFilter = req.body.emailSubjectFilter ? String(req.body.emailSubjectFilter).trim() : null;
        }
        if (req.body?.emailSenderFilter !== undefined) {
            doc.emailSenderFilter = req.body.emailSenderFilter ? String(req.body.emailSenderFilter).trim() : null;
        }
        if (req.body?.shadowMode !== undefined) doc.shadowMode = Boolean(req.body.shadowMode);
        if (req.body?.isActive !== undefined) doc.isActive = Boolean(req.body.isActive);

        doc.nextRunAt =
            doc.triggerType === 'schedule' && doc.isActive
                ? computeNextTriggerRunAt({
                      schedule: doc.schedule,
                      runAtUtc: doc.runAtUtc,
                      dayOfWeek: doc.dayOfWeek,
                  })
                : null;

        await doc.save();
        await recordActivityFromReq(req, {
            action: 'agent_trigger.update',
            category: 'admin',
            outcome: 'success',
            resourceType: 'agent_trigger',
            resourceId: triggerId,
            metadata: { isActive: doc.isActive, shadowMode: doc.shadowMode },
        });

        res.json({ success: true, data: { trigger: doc } });
    } catch (err) {
        next(err);
    }
};

export const deleteAgentTrigger = async (req: Request, res: Response, next: NextFunction) => {
    try {
        const organizationId = getOrgId(req);
        const triggerId = String(req.params.triggerId || '');
        const deleted = await AgentTrigger.findOneAndDelete({ triggerId, organizationId }).lean();
        if (!deleted) {
            return res.status(404).json({ success: false, message: 'Trigger not found.' });
        }
        await recordActivityFromReq(req, {
            action: 'agent_trigger.delete',
            category: 'admin',
            outcome: 'success',
            resourceType: 'agent_trigger',
            resourceId: triggerId,
            metadata: { name: deleted.name },
        });
        res.json({ success: true, data: { deleted: true, triggerId } });
    } catch (err) {
        next(err);
    }
};

export const runAgentTriggerNow = async (req: Request, res: Response, next: NextFunction) => {
    try {
        const organizationId = getOrgId(req);
        const triggerId = String(req.params.triggerId || '');
        const trigger = await AgentTrigger.findOne({ triggerId, organizationId });
        if (!trigger) {
            return res.status(404).json({ success: false, message: 'Trigger not found.' });
        }
        const shadowOverride =
            typeof req.body?.shadowMode === 'boolean' ? req.body.shadowMode : undefined;

        const runResult = await executeAgentTrigger(trigger, {
            actorOverride: req.user,
            shadowModeOverride: shadowOverride,
        });
        const reloaded = await AgentTrigger.findOne({ triggerId, organizationId }).lean();
        res.json({ success: true, data: { trigger: reloaded, run: runResult } });
    } catch (err: any) {
        if (err?.statusCode) {
            return res.status(err.statusCode).json({
                success: false,
                code: err.code,
                message: err.message,
            });
        }
        next(err);
    }
};
