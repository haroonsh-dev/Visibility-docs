/**
 * Reversible Tier-2 Undo / Compensation Service (Phase 3 Connector Depth).
 *
 * Captures undo snapshots for reversible mutating tool executions:
 *   - `erp.create_draft_bill`        -> voids/cancels/deletes draft bill in Odoo/QBO/Xero/D365/SAP
 *   - `erp.create_purchase_order`    -> cancels/deletes draft PO in ERP
 *   - `legal.create_renewal_reminders` -> removes created AgentTrigger reminders & doc metadata entries
 *   - `legal.export_redline_docx`    -> removes generated DOCX file from disk
 *   - `workflow.approve`             -> restores document workflow stage back to prior state
 */
import fs from 'fs';
import mongoose from 'mongoose';
import { v4 as uuidv4 } from 'uuid';
import UndoAction, { type IUndoAction } from '../models/UndoAction';
import AgentTrigger from '../models/AgentTrigger';
import Document from '../models/Document';
import { recordActivity } from './activityLog';
import type { AuthUser } from './accessScope';
import { erpVoidDraftObject, resolveErpConnection } from './erpWriteBackAdapters';
import IntegrationConnection from '../models/IntegrationConnection';
import { stripeDeleteOrVoidInvoice } from './stripeService';

const UNDO_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days

const REVERSIBLE_TOOLS = new Set([
    'erp.create_draft_bill',
    'erp.create_purchase_order',
    'legal.create_renewal_reminders',
    'legal.export_redline_docx',
    'stripe.create_draft_invoice',
    'workflow.approve',
]);

export function isReversibleTool(toolName: string): boolean {
    return REVERSIBLE_TOOLS.has(toolName);
}

export async function recordUndoSnapshot(params: {
    organizationId: string;
    runId: string;
    agentId: string;
    toolName: string;
    executedByUserId: string;
    args: Record<string, unknown>;
    outputData: Record<string, unknown>;
    outputSummary: string;
    beforeSnapshot?: Record<string, unknown>;
}): Promise<IUndoAction | null> {
    if (mongoose.connection.readyState !== 1) return null;
    if (!isReversibleTool(params.toolName)) return null;

    let title = `Undo ${params.toolName}`;
    let payload: Record<string, unknown> = {};

    if (params.toolName === 'erp.create_draft_bill') {
        const billId = String(params.outputData.billId || '');
        const provider = String(params.outputData.provider || 'odoo');
        if (!billId) return null;
        title = `Cancel/void draft ${provider} bill ${params.outputData.name || billId}`;
        payload = {
            kind: 'erp_void',
            erpKind: 'bill',
            provider,
            objectId: billId,
            connectionId: params.args.connectionId || null,
            documentId: params.args.documentId || null,
        };
    } else if (params.toolName === 'erp.create_purchase_order') {
        const poId = String(params.outputData.poId || '');
        const provider = String(params.outputData.provider || 'odoo');
        if (!poId) return null;
        title = `Cancel/void draft ${provider} PO ${params.outputData.name || poId}`;
        payload = {
            kind: 'erp_void',
            erpKind: 'po',
            provider,
            objectId: poId,
            connectionId: params.args.connectionId || null,
        };
    } else if (params.toolName === 'legal.create_renewal_reminders') {
        const triggerIds = Array.isArray(params.outputData.triggerIds)
            ? (params.outputData.triggerIds as string[]).filter(Boolean)
            : Array.isArray(params.outputData.reminders)
              ? (params.outputData.reminders as Array<{ triggerId?: string }>)
                    .map((r) => String(r.triggerId || ''))
                    .filter(Boolean)
              : [];
        if (!triggerIds.length) return null;
        title = `Remove ${triggerIds.length} renewal reminder trigger(s)`;
        payload = {
            kind: 'delete_triggers',
            triggerIds,
            documentId: params.args.documentId || null,
        };
    } else if (params.toolName === 'legal.export_redline_docx') {
        const filePath = String(params.outputData.filePath || '');
        const filename = String(params.outputData.filename || '');
        if (!filePath) return null;
        title = `Delete exported redline ${filename}`;
        payload = {
            kind: 'delete_file',
            filePath,
            filename,
        };
    } else if (params.toolName === 'workflow.approve') {
        const documentId = String(params.args.documentId || params.outputData.documentId || '');
        if (!documentId) return null;
        title = `Revert approval on ${documentId}`;
        payload = {
            kind: 'restore_workflow',
            documentId,
            previousStatus: params.beforeSnapshot?.status || 'ready',
            previousWorkflowExecution: params.beforeSnapshot?.workflowExecution ?? null,
        };
    } else if (params.toolName === 'stripe.create_draft_invoice') {
        const invoiceId = String(params.outputData.invoiceId || '');
        if (!invoiceId) return null;
        title = `Delete draft Stripe invoice ${invoiceId}`;
        payload = {
            kind: 'stripe_void',
            invoiceId,
            connectionId: params.outputData.connectionId || params.args.connectionId || null,
        };
    }

    return UndoAction.create({
        undoId: `undo_${uuidv4().replace(/-/g, '').slice(0, 16)}`,
        organizationId: params.organizationId,
        runId: params.runId,
        agentId: params.agentId,
        toolName: params.toolName,
        title,
        summary: params.outputSummary || '',
        status: 'available',
        compensationPayload: payload,
        executedByUserId: params.executedByUserId,
        expiresAt: new Date(Date.now() + UNDO_TTL_MS),
    });
}

export async function executeUndoAction(params: {
    user: AuthUser;
    undoId: string;
}): Promise<{ undo: IUndoAction; message: string }> {
    const query: Record<string, unknown> = { undoId: params.undoId };
    if (params.user.role !== 'superAdmin') {
        query.organizationId = String(params.user.organizationId || '');
    }
    const existing = await UndoAction.findOne(query).lean();
    if (!existing) {
        throw Object.assign(new Error('Undo action not found.'), { statusCode: 404 });
    }
    const isAdmin = params.user.role === 'admin' || params.user.role === 'superAdmin';
    if (!isAdmin && existing.executedByUserId !== params.user.userId) {
        throw Object.assign(new Error('Forbidden: only an admin or the original actor can undo this action.'), {
            statusCode: 403,
        });
    }
    if (existing.status !== 'available') {
        throw Object.assign(new Error(`Undo action is already "${existing.status}".`), { statusCode: 409 });
    }
    if (new Date(existing.expiresAt).getTime() <= Date.now()) {
        await UndoAction.updateOne({ undoId: existing.undoId }, { $set: { status: 'expired' } });
        throw Object.assign(new Error('Undo window has expired.'), { statusCode: 410 });
    }

    // Atomic claim prevents double-compensation
    const claimed = await UndoAction.findOneAndUpdate(
        { undoId: existing.undoId, organizationId: existing.organizationId, status: 'available' },
        { $set: { status: 'undone', undoneByUserId: params.user.userId, undoneAt: new Date() } },
        { returnDocument: 'after' }
    );
    if (!claimed) {
        throw Object.assign(new Error('Undo action was already claimed or executed.'), { statusCode: 409 });
    }

    const p = (existing.compensationPayload || {}) as Record<string, unknown>;
    let message = '';
    try {
        if (p.kind === 'erp_void') {
            const conn = await resolveErpConnection(existing.organizationId, {
                connectionId: p.connectionId ? String(p.connectionId) : undefined,
                provider: p.provider ? String(p.provider) : undefined,
            });
            const res = await erpVoidDraftObject(
                conn,
                p.erpKind === 'po' ? 'po' : 'bill',
                String(p.objectId || '')
            );
            message = res.note;
            if (p.documentId && p.erpKind === 'bill') {
                await Document.updateOne(
                    { documentId: String(p.documentId), organizationId: existing.organizationId },
                    { $set: { 'metadata.erpWriteBack.state': 'voided_by_undo' } }
                );
            }
        } else if (p.kind === 'delete_triggers') {
            const ids = Array.isArray(p.triggerIds) ? (p.triggerIds as string[]) : [];
            const del = await AgentTrigger.deleteMany({
                organizationId: existing.organizationId,
                triggerId: { $in: ids },
            });
            if (p.documentId) {
                await Document.updateOne(
                    { documentId: String(p.documentId), organizationId: existing.organizationId },
                    { $unset: { 'metadata.renewalReminders': '' } }
                );
            }
            message = `Removed ${del.deletedCount} renewal reminder trigger(s).`;
        } else if (p.kind === 'delete_file') {
            const filePath = String(p.filePath || '');
            if (filePath && fs.existsSync(filePath)) {
                fs.unlinkSync(filePath);
            }
            message = `Deleted redline export ${p.filename || ''}.`;
        } else if (p.kind === 'restore_workflow') {
            const doc = await Document.findOne({
                documentId: String(p.documentId || ''),
                organizationId: existing.organizationId,
            });
            if (!doc) throw new Error(`Document "${p.documentId}" no longer exists.`);
            doc.status = String(p.previousStatus || 'ready') as typeof doc.status;
            const prevExec = p.previousWorkflowExecution;
            if (prevExec && typeof prevExec === 'object') {
                doc.metadata = { ...(doc.metadata || {}), workflowExecution: prevExec };
            } else if (doc.metadata && 'workflowExecution' in doc.metadata) {
                const nextMeta = { ...doc.metadata };
                delete nextMeta.workflowExecution;
                doc.metadata = nextMeta;
            }
            doc.markModified('metadata');
            await doc.save();
            message = `Restored workflow state for ${doc.originalFilename}.`;
        } else if (p.kind === 'stripe_void') {
            const stripeQuery: Record<string, unknown> = {
                organizationId: existing.organizationId,
                providerId: 'stripe',
                isActive: true,
            };
            if (p.connectionId) stripeQuery.connectionId = String(p.connectionId);
            const conn = await IntegrationConnection.findOne(stripeQuery).sort({ updatedAt: -1 });
            if (!conn) throw new Error('Active Stripe connection not found for Undo.');
            const res = await stripeDeleteOrVoidInvoice(conn, String(p.invoiceId || ''));
            if (!res.ok) throw new Error(res.note);
            message = res.note;
        } else {
            throw new Error(`Unknown compensation kind: ${String(p.kind)}`);
        }

        claimed.undoResult = message;
        claimed.undoError = null;
        await claimed.save();

        await recordActivity({
            actorUserId: params.user.userId,
            actorRole: params.user.role,
            organizationId: existing.organizationId,
            action: `agent_undo.${existing.toolName}`,
            category: 'admin',
            outcome: 'success',
            resourceType: 'undo_action',
            resourceId: existing.undoId,
            metadata: { runId: existing.runId, message },
        });
        return { undo: claimed, message };
    } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        await UndoAction.updateOne(
            { undoId: existing.undoId },
            { $set: { status: 'failed', undoError: msg } }
        );
        throw err;
    }
}
