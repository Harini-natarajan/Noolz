import express from 'express';
import {
  getHeroBanners,
  getActiveHeroBanners,
  getHeroBannerById,
  createHeroBanner,
  updateHeroBanner,
  deleteHeroBanner,
} from '../controllers/heroBannerController.js';
import { protect, requireAdmin } from '../middleware/authMiddleware.js';
import { uploadSingleImage } from '../middleware/uploadMiddleware.js';
import { auditAdminAction } from '../utils/audit.js';

const router = express.Router();

// Public route: fetch active banners for homepage carousel
router.get('/active', getActiveHeroBanners);

// Admin-only route: fetch all banners (active and inactive)
router.get('/', protect, requireAdmin, getHeroBanners);

// Get single banner details
router.get('/:id', getHeroBannerById);

// Admin-only mutations
router.post('/', protect, requireAdmin, auditAdminAction('BANNER_CREATE'), uploadSingleImage, createHeroBanner);
router.put('/:id', protect, requireAdmin, auditAdminAction('BANNER_UPDATE'), uploadSingleImage, updateHeroBanner);
router.delete('/:id', protect, requireAdmin, auditAdminAction('BANNER_DELETE'), deleteHeroBanner);

export default router;
