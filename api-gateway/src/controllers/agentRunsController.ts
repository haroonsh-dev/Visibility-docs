import fs from 'fs';
import path from 'path';
import { Request, Response, NextFunction } from 'express';
import AgentRun from '../models/AgentRun';
import PendingApproval from '../models/PendingApproval';
import UndoAction from '../models/UndoAction';
import { executeUndoAction } from '../services/undoCompensationService';
import { AI_MODEL_CATALOG } from '../constants/aiModels';
import { listAvailableProviders } from '../agentRuntime/llmProviderAdapter';
import mongoose from 'mongoose';
import { listToolCatalogSummary, toolToJsonSchema } from '../agentRuntime/toolRegistry';
import { loadDynamicMcpToolsForOrg } from '../services/mcpClientService';
import {
    approveAndResumeRun,
    rejectApprovalAndUpdateRun,
    runAgentLoop,
} from '../agentRuntime/runtime';

export const getProviders = async (req: Request, res: Response, next: NextFunction) => {
    try {
        const orgId = String(req.user.organizationId || '');
        const providers = await listAvailableProviders(orgId);
        res.json({ success: true, data: { providers, modelCatalog: AI_MODEL_CATALOG } });
    } catch (err) {
        next(err);
    }
};

export const getTools = async (req: Request, res: Response, next: NextFunction) => {
    try {
        const builtin = listToolCatalogSummary().map((t) => ({ ...t, source: 'builtin' as const }));
        const orgId = String(req.user?.organizationId || `personal_${req.user?.userId || ''}`);
        const agentFilter = String(req.query.agentId || '').trim().toLowerCase();
        const mcpTools =
            mongoose.connection.readyState === 1 && orgId
                ? (await loadDynamicMcpToolsForOrg(orgId, agentFilter || '')).map((t) => ({
                      name: t.name,
                      description: t.description,
                      agentIds: t.agentIds,
                      riskTier: t.riskTier,
                      requiredPermission: t.requiredPermission || null,
                      parameters: toolToJsonSchema(t),
                      source: 'mcp' as const,
                      mcpMeta: t.mcpMeta || null,
                  }))
                : [];
        res.json({ success: true, data: { tools: [...builtin, ...mcpTools] } });
    } catch (err) {
        next(err);
    }
};

export const startAgentRun = async (req: Request, res: Response, next: NextFunction) => {
    try {
        const message = String(req.body.message || req.body.goal || '').trim();
        if (!message) {
            return res.status(400).json({ success: false, message: 'message is required' });
        }
        const agentId = String(req.body.agentId || req.body.phase3Agent || 'other_agent').trim();
        const sessionId = req.body.sessionId ? String(req.body.sessionId) : null;
        const documentIds = Array.isArray(req.body.documentIds)
            ? (req.body.documentIds as string[]).filter(Boolean)
            : undefined;
        const preferredProvider = req.body.provider ? String(req.body.provider).trim() : null;
        const preferredModel = req.body.model ? String(req.body.model).trim() : null;
        const maxSteps = req.body.maxSteps ? Number(req.body.maxSteps) : undefined;

        const result = await runAgentLoop({
            user: req.user,
            agentId,
            message,
            sessionId,
            documentIds,
            preferredProvider,
            preferredModel,
            maxSteps,
        });
        res.json({ success: true, data: result });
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

export const listAgentRuns = async (req: Request, res: Response, next: NextFunction) => {
    try {
        const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 30));
        const filter: Record<string, unknown> = {};
        if (req.user.role !== 'superAdmin') {
            filter.organizationId = String(req.user.organizationId || `personal_${req.user.userId}`);
        }
        if (req.user.role !== 'admin' && req.user.role !== 'superAdmin') {
            filter.userId = req.user.userId;
        }
        if (req.query.status && req.query.status !== 'all') {
            filter.status = String(req.query.status);
        }
        if (req.query.agentId) {
            filter.agentId = String(req.query.agentId);
        }

        const runs = await AgentRun.find(filter)
            .select('-messages')
            .sort({ createdAt: -1 })
            .limit(limit)
            .lean();
        res.json({ success: true, data: { runs } });
    } catch (err) {
        next(err);
    }
};

export const getAgentRunById = async (req: Request, res: Response, next: NextFunction) => {
    try {
        const runId = String(req.params.runId || '');
        const filter: Record<string, unknown> = { runId };
        if (req.user.role !== 'superAdmin') {
            filter.organizationId = String(req.user.organizationId || `personal_${req.user.userId}`);
        }
        const run = await AgentRun.findOne(filter).select('-messages').lean();
        if (!run) {
            return res.status(404).json({ success: false, message: 'Agent run not found' });
        }
        if (req.user.role !== 'admin' && req.user.role !== 'superAdmin' && run.userId !== req.user.userId) {
            return res.status(403).json({ success: false, message: 'Forbidden' });
        }
        const approvals = await PendingApproval.find({ runId: run.runId }).sort({ createdAt: -1 }).lean();
        res.json({ success: true, data: { run, approvals } });
    } catch (err) {
        next(err);
    }
};

export const listApprovals = async (req: Request, res: Response, next: NextFunction) => {
    try {
        const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 50));
        const statusParam = String(req.query.status || 'pending');
        const filter: Record<string, unknown> = {};
        if (req.user.role !== 'superAdmin') {
            filter.organizationId = String(req.user.organizationId || `personal_${req.user.userId}`);
        }
        if (req.user.role !== 'admin' && req.user.role !== 'superAdmin') {
            filter.requestedByUserId = req.user.userId;
        }

        // Lazily expire overdue pending rows
        if (filter.organizationId) {
            await PendingApproval.updateMany(
                {
                    organizationId: filter.organizationId,
                    status: 'pending',
                    expiresAt: { $lte: new Date() },
                },
                { $set: { status: 'expired' } }
            );
        }

        if (statusParam === 'pending') {
            filter.status = 'pending';
        } else if (statusParam === 'rejected') {
            filter.status = { $in: ['rejected', 'cancelled', 'expired'] };
        } else if (statusParam !== 'all') {
            filter.status = statusParam;
        }

        if (req.query.agentId) {
            filter.agentId = String(req.query.agentId);
        }

        const approvals = await PendingApproval.find(filter)
            .sort({ createdAt: -1 })
            .limit(limit)
            .lean();
        res.json({ success: true, data: { approvals } });
    } catch (err) {
        next(err);
    }
};

export const getPendingApprovalCount = async (req: Request, res: Response, next: NextFunction) => {
    try {
        const filter: Record<string, unknown> = {
            status: 'pending',
            expiresAt: { $gt: new Date() },
        };
        if (req.user.role !== 'superAdmin') {
            filter.organizationId = String(req.user.organizationId || `personal_${req.user.userId}`);
        }
        if (req.user.role !== 'admin' && req.user.role !== 'superAdmin') {
            filter.requestedByUserId = req.user.userId;
        }
        const count = await PendingApproval.countDocuments(filter);
        res.json({ success: true, data: { count } });
    } catch (err) {
        next(err);
    }
};

export const approveAction = async (req: Request, res: Response, next: NextFunction) => {
    try {
        const approvalId = String(req.params.approvalId || '');
        const overrideArgs =
            req.body?.overrideArgs && typeof req.body.overrideArgs === 'object' && !Array.isArray(req.body.overrideArgs)
                ? (req.body.overrideArgs as Record<string, unknown>)
                : undefined;
        const notes = req.body?.notes ? String(req.body.notes) : null;
        const result = await approveAndResumeRun({
            user: req.user,
            approvalId,
            overrideArgs,
            notes,
        });
        res.json({ success: true, data: result });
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

export const rejectAction = async (req: Request, res: Response, next: NextFunction) => {
    try {
        const approvalId = String(req.params.approvalId || '');
        const notes = req.body?.notes ? String(req.body.notes) : null;
        const approval = await rejectApprovalAndUpdateRun({
            user: req.user,
            approvalId,
            notes,
        });
        res.json({ success: true, data: { approval } });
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

export const listUndoActions = async (req: Request, res: Response, next: NextFunction) => {
    try {
        const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 40));
        const filter: Record<string, unknown> = {};
        if (req.user.role !== 'superAdmin') {
            filter.organizationId = String(req.user.organizationId || `personal_${req.user.userId}`);
        }
        if (req.user.role !== 'admin' && req.user.role !== 'superAdmin') {
            filter.executedByUserId = req.user.userId;
        }
        if (req.query.status && req.query.status !== 'all') {
            filter.status = String(req.query.status);
        }
        if (req.query.agentId) {
            filter.agentId = String(req.query.agentId);
        }
        const actions = await UndoAction.find(filter)
            .sort({ createdAt: -1 })
            .limit(limit)
            .lean();
        res.json({ success: true, data: { actions } });
    } catch (err) {
        next(err);
    }
};

export const undoAgentAction = async (req: Request, res: Response, next: NextFunction) => {
    try {
        const undoId = String(req.params.undoId || '');
        const result = await executeUndoAction({ user: req.user, undoId });
        res.json({ success: true, data: result });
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

export const downloadRedlineDocx = async (req: Request, res: Response, next: NextFunction) => {
    try {
        const rawFilename = String(req.params.filename || '');
        const safeName = path.basename(rawFilename);
        if (!safeName || !safeName.toLowerCase().endsWith('.docx') || safeName !== rawFilename) {
            return res.status(400).json({ success: false, message: 'Invalid filename.' });
        }
        const orgSlug = String(req.user.organizationId || `personal_${req.user.userId}`).replace(
            /[^a-zA-Z0-9_-]/g,
            '_'
        );
        const filePath = path.resolve(process.cwd(), 'uploads', 'redlines', orgSlug, safeName);
        if (!fs.existsSync(filePath)) {
            return res.status(404).json({ success: false, message: 'Redline file not found.' });
        }
        res.setHeader(
            'Content-Type',
            'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
        );
        res.setHeader('Content-Disposition', `attachment; filename="${safeName}"`);
        fs.createReadStream(filePath).pipe(res);
    } catch (err) {
        next(err);
    }
};
