import { Router } from 'express';
import { authenticate, requirePermission } from '../middleware/auth';
import { PERMISSIONS } from '../types/permissions';
import {
    createMcpServer,
    deleteMcpServer,
    listMcpServers,
    syncMcpServer,
    testMcpServer,
    updateMcpServer,
    updateMcpToolPolicy,
} from '../controllers/mcpServersController';

const router = Router();

router.use(authenticate, requirePermission(PERMISSIONS.PAGE_INTEGRATIONS));

router.get('/', listMcpServers);
router.post('/', createMcpServer);
router.patch('/:connectionId', updateMcpServer);
router.delete('/:connectionId', deleteMcpServer);
router.post('/:connectionId/sync', syncMcpServer);
router.post('/:connectionId/test', testMcpServer);
router.patch('/:connectionId/tool-policy', updateMcpToolPolicy);

export default router;
