import { Router } from 'express';
import {
  exportReportPdf,
  getReport,
  listReports,
  toggleSaveReport,
} from '../controllers/reportController.js';
import { requireAuth } from '../middleware/auth.js';
import { validate } from '../middleware/validate.js';
import { uuidParamSchema } from '../validators/researchValidators.js';

const router = Router();

router.use(requireAuth);

router.get('/', listReports);
router.get('/:id', validate(uuidParamSchema, 'params'), getReport);
router.post('/:id/save', validate(uuidParamSchema, 'params'), toggleSaveReport);
router.get('/:id/pdf', validate(uuidParamSchema, 'params'), exportReportPdf);

export default router;

