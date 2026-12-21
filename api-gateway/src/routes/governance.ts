import { Router } from 'express';
import { authenticate, requirePermission } from '../middleware/auth';
import { PERMISSIONS } from '../types/permissions';
import {
    createAutonomyRule,
    deleteAutonomyRule,
    getActionCredits,
    getGovernanceOverview,
    listGuardrailEvents,
    simulateGovernanceDecision,
    updateAutonomyRule,
    updateGuardrailPolicy,
} from '../controllers/governanceController';

const router = Router();

router.use(authenticate, requirePermission(PERMISSIONS.PAGE_SETTINGS));

router.get('/', getGovernanceOverview);
router.get('/credits', getActionCredits);
router.patch('/policy', updateGuardrailPolicy);
router.post('/rules', createAutonomyRule);
router.patch('/rules/:ruleId', updateAutonomyRule);
router.delete('/rules/:ruleId', deleteAutonomyRule);
router.post('/simulate', simulateGovernanceDecision);
router.get('/events', listGuardrailEvents);

export default router;
