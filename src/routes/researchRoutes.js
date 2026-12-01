import { Router } from 'express';
import {
  askFollowUp,
  cancelSession,
  deleteSession,
  getSessionDetail,
  getSessionStatus,
  listSessions,
  startResearch,
  streamSessionEvents,
} from '../controllers/researchController.js';
import { requireAuth } from '../middleware/auth.js';
import { validate } from '../middleware/validate.js';
import {
  followUpSchema,
  sessionIdParamSchema,
  startResearchSchema,
} from '../validators/researchValidators.js';

const router = Router();

router.use(requireAuth);

router.get('/', listSessions);
router.post('/start', validate(startResearchSchema), startResearch);
router.get('/:sessionId', validate(sessionIdParamSchema, 'params'), getSessionDetail);
router.get('/:sessionId/status', validate(sessionIdParamSchema, 'params'), getSessionStatus);
router.get('/:sessionId/events', validate(sessionIdParamSchema, 'params'), streamSessionEvents);
router.post(
  '/:sessionId/followup',
  validate(sessionIdParamSchema, 'params'),
  validate(followUpSchema),
  askFollowUp
);
router.post('/:sessionId/cancel', validate(sessionIdParamSchema, 'params'), cancelSession);
router.delete('/:sessionId', validate(sessionIdParamSchema, 'params'), deleteSession);

export default router;

