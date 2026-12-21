import { Router } from 'express';
import { authenticate, requirePermission } from '../middleware/auth';
import { PERMISSIONS } from '../types/permissions';
import {
    createAgentTrigger,
    deleteAgentTrigger,
    listAgentTriggers,
    runAgentTriggerNow,
    updateAgentTrigger,
} from '../controllers/agentTriggersController';

const router = Router();

router.use(authenticate, requirePermission(PERMISSIONS.PAGE_SETTINGS));

router.get('/', listAgentTriggers);
router.post('/', createAgentTrigger);
router.patch('/:triggerId', updateAgentTrigger);
router.delete('/:triggerId', deleteAgentTrigger);
router.post('/:triggerId/run', runAgentTriggerNow);

export default router;
