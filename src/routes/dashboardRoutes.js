import { Router } from 'express';
import { getDashboardRecent, getDashboardStats } from '../controllers/dashboardController.js';
import { requireAuth } from '../middleware/auth.js';

const router = Router();

router.use(requireAuth);

router.get('/stats', getDashboardStats);
router.get('/recent', getDashboardRecent);

export default router;

