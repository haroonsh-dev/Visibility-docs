import { Router } from 'express';
import { authenticate } from '../middleware/auth';
import {
    approveAction,
    downloadRedlineDocx,
    getAgentRunById,
    getPendingApprovalCount,
    getProviders,
    getTools,
    listAgentRuns,
    listApprovals,
    listUndoActions,
    rejectAction,
    startAgentRun,
    undoAgentAction,
} from '../controllers/agentRunsController';

const router = Router();

router.use(authenticate);

// Static routes before parametric /:runId
router.get('/providers', getProviders);
router.get('/tools', getTools);
router.get('/approvals/count', getPendingApprovalCount);
router.get('/approvals', listApprovals);
router.post('/approvals/:approvalId/approve', approveAction);
router.post('/approvals/:approvalId/reject', rejectAction);
router.get('/undo', listUndoActions);
router.post('/undo/:undoId', undoAgentAction);
router.get('/redlines/:filename', downloadRedlineDocx);

router.post('/', startAgentRun);
router.get('/', listAgentRuns);
router.get('/:runId', getAgentRunById);

export default router;
