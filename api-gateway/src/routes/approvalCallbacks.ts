import { Router } from 'express';
import {
    handleSlackApprovalCallback,
    previewEmailApproval,
    respondEmailApproval,
} from '../controllers/approvalCallbacksController';

const router = Router();

// Public webhook/signed-token callback endpoints (auth verified via Slack HMAC-SHA256 or signed approval token).
router.post('/slack', handleSlackApprovalCallback);
router.get('/email/preview', previewEmailApproval);
router.post('/email/respond', respondEmailApproval);

export default router;
