import express from 'express';
import {
  getStockOverview,
  updateVariantStock,
  adjustVariantStock,
  getStockHistory,
  getStockAlerts,
} from '../controllers/stockController.js';
import { protect, requireAdmin } from '../middleware/authMiddleware.js';
import { auditAdminAction } from '../utils/audit.js';

const router = express.Router();

// All stock routes are strictly protected for administrators
router.use(protect, requireAdmin);

router.get('/overview', getStockOverview);
router.get('/alerts', getStockAlerts);
router.get('/history', getStockHistory);
router.put('/:productId', auditAdminAction('STOCK_UPDATE'), updateVariantStock);
router.post('/:productId/adjust', auditAdminAction('STOCK_ADJUST'), adjustVariantStock);

export default router;
