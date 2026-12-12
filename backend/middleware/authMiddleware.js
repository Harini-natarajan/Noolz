import Admin from '../models/Admin.js';
import AdminSession from '../models/AdminSession.js';
import { verifyAccessToken } from '../utils/generateToken.js';

const deny = (res, status, code, message) =>
  res.status(status).json({ success: false, code, message });

/**
 * Validates a session + admin pair against trusted server-side data.
 * Returns an error code string, or null when valid.
 */
export const checkSessionValidity = (session, admin) => {
  if (!session || !admin) return 'SESSION_REVOKED';
  if (String(session.admin) !== String(admin._id)) return 'SESSION_REVOKED';
  if (session.revokedAt) return 'SESSION_REVOKED';
  if (session.expiresAt <= new Date()) return 'SESSION_EXPIRED';
  if (!admin.isActive || admin.role !== 'admin') return 'ACCOUNT_DISABLED';
  if (admin.passwordChangedAt && session.createdAt < admin.passwordChangedAt) {
    return 'SESSION_REVOKED';
  }
  return null;
};

/**
 * Protect middleware: verifies the access JWT (signature, expiry, issuer, audience),
 * then verifies the server-side session and admin account. Role is read from the DB.
 */
export const protect = async (req, res, next) => {
  const header = req.headers.authorization || '';
  const [scheme, token, extra] = header.split(' ');

  if (scheme !== 'Bearer' || !token || extra) {
    return deny(res, 401, 'NO_TOKEN', 'Not authorized: authentication required');
  }

  let decoded;
  try {
    decoded = verifyAccessToken(token);
  } catch (error) {
    if (error.statusCode === 500) return next(error); // server misconfiguration
    if (error.name === 'TokenExpiredError') {
      return deny(res, 401, 'TOKEN_EXPIRED', 'Not authorized: access token has expired');
    }
    return deny(res, 401, 'INVALID_TOKEN', 'Not authorized: invalid token');
  }

  try {
    if (!decoded.sid || !decoded.sub) {
      return deny(res, 401, 'INVALID_TOKEN', 'Not authorized: invalid token');
    }
    const [session, admin] = await Promise.all([
      AdminSession.findById(decoded.sid).lean(),
      Admin.findById(decoded.sub).select('-password').lean(),
    ]);

    const problem = checkSessionValidity(session, admin);
    if (problem) {
      return deny(res, 401, problem, 'Not authorized: session is no longer valid');
    }

    req.admin = admin;
    req.sessionId = String(session._id);
    return next();
  } catch (error) {
    // Includes CastError for malformed ids: treat as invalid token
    if (error.name === 'CastError') {
      return deny(res, 401, 'INVALID_TOKEN', 'Not authorized: invalid token');
    }
    return next(error);
  }
};

/** Role check using the role loaded from the database (never from the client). */
export const requireAdmin = (req, res, next) => {
  if (!req.admin || req.admin.role !== 'admin') {
    return deny(res, 403, 'FORBIDDEN', 'Forbidden: admin privileges required');
  }
  next();
};
