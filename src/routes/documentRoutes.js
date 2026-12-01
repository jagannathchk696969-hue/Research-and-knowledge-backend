import { Router } from 'express';
import {
  deleteDocument,
  getDocument,
  listDocuments,
  uploadDocument,
} from '../controllers/documentController.js';
import { requireAuth } from '../middleware/auth.js';
import { pdfUploadMiddleware } from '../middleware/upload.js';
import { validate } from '../middleware/validate.js';
import { uuidParamSchema } from '../validators/researchValidators.js';

const router = Router();

router.use(requireAuth);

router.post('/upload', pdfUploadMiddleware.single('file'), uploadDocument);
router.get('/', listDocuments);
router.get('/:id', validate(uuidParamSchema, 'params'), getDocument);
router.delete('/:id', validate(uuidParamSchema, 'params'), deleteDocument);

export default router;

