import express from 'express';
import {
  loginAdmin,
  refreshAccessToken,
  logoutAdmin,
  getAdminProfile,
  listSessions,
  revokeSessionById,
  revokeOtherSessions,
  changePassword,
  getAuditLog,
} from '../controllers/authController.js';
import { protect, requireAdmin } from '../middleware/authMiddleware.js';
import { requireCsrfHeader, noStore } from '../middleware/securityMiddleware.js';

const router = express.Router();

router.use(noStore);

// Public auth routes (login is throttled in the controller; cookie routes need CSRF header)
router.post('/login', loginAdmin);
router.post('/refresh', requireCsrfHeader, refreshAccessToken);
router.post('/logout', requireCsrfHeader, logoutAdmin);

// Everything below requires a valid access token + admin role (verified server-side)
router.use(protect, requireAdmin);

router.get('/me', getAdminProfile);
router.get('/sessions', listSessions);
router.post('/sessions/revoke-others', revokeOtherSessions);
router.delete('/sessions/:id', revokeSessionById);
router.post('/change-password', changePassword);
router.get('/audit-log', getAuditLog);

export default router;
