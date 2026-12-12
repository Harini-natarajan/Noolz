import AuditLog from '../models/AuditLog.js';
import { getClientIp, getUserAgent } from './clientInfo.js';

/** Write an audit entry. Never throws and never logs secrets. */
export const logAudit = async (req, action, { admin = null, success = true, meta = {} } = {}) => {
  try {
    const who = admin || req?.admin || null;
    await AuditLog.create({
      action,
      success,
      admin: who?._id || null,
      username: who?.username || null,
      ip: req ? getClientIp(req) : '',
      userAgent: req ? getUserAgent(req) : '',
      meta,
    });
  } catch (err) {
    console.error('[Audit] Failed to write audit log:', err.message);
  }
};

/**
 * Route middleware: records an audit entry for important admin actions
 * once the response finishes (success or failure by status code).
 */
export const auditAdminAction = (action, describe) => (req, res, next) => {
  res.on('finish', () => {
    const meta = { method: req.method, status: res.statusCode };
    if (req.params?.id) meta.targetId = String(req.params.id).slice(0, 40);
    if (req.params?.productId) meta.targetId = String(req.params.productId).slice(0, 40);
    if (typeof describe === 'function') Object.assign(meta, describe(req));
    logAudit(req, action, { success: res.statusCode < 400, meta });
  });
  next();
};
