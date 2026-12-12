import mongoose from 'mongoose';
import bcrypt from 'bcryptjs';
import Admin, { BCRYPT_ROUNDS } from '../models/Admin.js';
import AdminSession from '../models/AdminSession.js';
import AuditLog from '../models/AuditLog.js';
import {
  generateAccessToken,
  generateRefreshToken,
  verifyRefreshToken,
  verifyAccessToken,
  hashToken,
} from '../utils/generateToken.js';
import { isProduction } from '../config/env.js';
import { getClientIp, getUserAgent } from '../utils/clientInfo.js';
import { logAudit } from '../utils/audit.js';
import {
  buildKeys,
  getRetryAfterSeconds,
  recordFailure,
  clearFailures,
  passwordChangeKeys,
} from '../utils/loginThrottle.js';

const REFRESH_COOKIE = 'noolz_rt';
const LEGACY_COOKIE = 'refreshToken'; // pre-hardening cookie, cleared on login/logout
const COOKIE_PATH = '/api/auth'; // refresh cookie is only ever sent to auth endpoints
const MAX_SESSION_AGE_MS = 30 * 24 * 60 * 60 * 1000; // absolute session lifetime
const MAX_ACTIVE_SESSIONS = 10;
const ROTATION_GRACE_MS = 20 * 1000; // tolerate a parallel-tab refresh race
const PASSWORD_MIN = 12;

/** Cookie options: HttpOnly, Secure in production, SameSite=Strict, scoped path. */
export const getCookieOptions = (expiresAt) => ({
  httpOnly: true,
  secure: isProduction(),
  sameSite: 'strict',
  path: COOKIE_PATH,
  expires: expiresAt,
});

export const getClearCookieOptions = () => ({
  httpOnly: true,
  secure: isProduction(),
  sameSite: 'strict',
  path: COOKIE_PATH,
});

const clearAuthCookies = (res) => {
  res.clearCookie(REFRESH_COOKIE, getClearCookieOptions());
  res.clearCookie(LEGACY_COOKIE, { httpOnly: true, secure: isProduction(), sameSite: 'strict', path: '/' });
  res.clearCookie(LEGACY_COOKIE, getClearCookieOptions());
};

const publicAdmin = (admin) => ({
  id: admin._id,
  username: admin.username,
  email: admin.email,
  role: admin.role,
});

const asString = (v) => (typeof v === 'string' ? v : '');

// Lazily-built hash used to keep response time similar when the account doesn't exist
let dummyHashPromise = null;
const getDummyHash = () => {
  if (!dummyHashPromise) dummyHashPromise = bcrypt.hash('noolz-timing-equalizer', BCRYPT_ROUNDS);
  return dummyHashPromise;
};

/** Create a session row + token pair. */
const startSession = async (admin, req, res) => {
  const sessionId = new mongoose.Types.ObjectId();
  const refreshToken = generateRefreshToken(admin, sessionId);
  const expiresAt = new Date(
    Math.min(
      (JSON.parse(Buffer.from(refreshToken.split('.')[1], 'base64url').toString()).exp || 0) * 1000,
      Date.now() + MAX_SESSION_AGE_MS
    )
  );

  await AdminSession.create({
    _id: sessionId,
    admin: admin._id,
    tokenHash: hashToken(refreshToken),
    userAgent: getUserAgent(req),
    ip: getClientIp(req),
    expiresAt,
  });

  // Keep the number of concurrent sessions bounded: revoke the oldest extras
  const active = await AdminSession.find({
    admin: admin._id,
    revokedAt: null,
    expiresAt: { $gt: new Date() },
  })
    .sort({ createdAt: -1 })
    .select('_id')
    .lean();
  if (active.length > MAX_ACTIVE_SESSIONS) {
    const extras = active.slice(MAX_ACTIVE_SESSIONS).map((s) => s._id);
    await AdminSession.updateMany(
      { _id: { $in: extras } },
      { $set: { revokedAt: new Date(), revokedReason: 'session_limit' } }
    );
  }

  res.cookie(REFRESH_COOKIE, refreshToken, getCookieOptions(expiresAt));
  return { sessionId, accessToken: generateAccessToken(admin, sessionId) };
};

const revokeSession = (sessionId, reason) =>
  AdminSession.updateOne(
    { _id: sessionId, revokedAt: null },
    { $set: { revokedAt: new Date(), revokedReason: reason } }
  );

/**
 * @route   POST /api/auth/login
 * @access  Public (rate limited, generic errors)
 */
export const loginAdmin = async (req, res, next) => {
  try {
    const body = req.body || {};
    const rawId = asString(body.identifier) || asString(body.username) || asString(body.email);
    const identifier = rawId.trim().toLowerCase();
    const password = asString(body.password);

    if (!identifier || !password || identifier.length > 254 || password.length > 128) {
      return res.status(400).json({
        success: false,
        message: 'Please provide both username/email and password',
      });
    }

    const ip = getClientIp(req);
    const keys = buildKeys({ ip, identifier });

    const retryAfter = await getRetryAfterSeconds(keys);
    if (retryAfter > 0) {
      res.setHeader('Retry-After', String(retryAfter));
      return res.status(429).json({
        success: false,
        code: 'RATE_LIMITED',
        retryAfter,
        message: `Too many failed attempts. Please try again in ${retryAfter} seconds.`,
      });
    }

    const admin = await Admin.findOne({
      $or: [{ username: identifier }, { email: identifier }],
    }).select('+password');

    const passwordOk = admin
      ? await admin.matchPassword(password)
      : (await bcrypt.compare(password, await getDummyHash()), false);

    if (!admin || !passwordOk || !admin.isActive || admin.role !== 'admin') {
      await recordFailure(keys);
      await logAudit(req, 'LOGIN_FAILED', {
        admin: admin && passwordOk ? admin : null,
        success: false,
        meta: {
          identifierHash: hashToken(identifier).slice(0, 12),
          reason: !admin ? 'unknown_account' : !passwordOk ? 'bad_password' : 'account_disabled',
        },
      });
      // Same message and status for every failure reason (no account enumeration)
      return res.status(401).json({ success: false, message: 'Invalid credentials' });
    }

    await clearFailures(keys);

    // Upgrade older, weaker bcrypt hashes transparently (does not touch passwordChangedAt)
    if (bcrypt.getRounds(admin.password) < BCRYPT_ROUNDS) {
      await Admin.updateOne(
        { _id: admin._id },
        { $set: { password: await bcrypt.hash(password, BCRYPT_ROUNDS) } }
      );
    }

    const { accessToken } = await startSession(admin, req, res);
    res.clearCookie(LEGACY_COOKIE, { httpOnly: true, secure: isProduction(), sameSite: 'strict', path: '/' });
    await logAudit(req, 'LOGIN_SUCCESS', { admin });

    res.status(200).json({
      success: true,
      message: 'Login successful',
      accessToken,
      admin: publicAdmin(admin),
    });
  } catch (error) {
    next(error);
  }
};

/**
 * Rotate refresh token and issue a new access token.
 * @route   POST /api/auth/refresh
 * @access  Public (requires valid refresh cookie + CSRF header)
 */
export const refreshAccessToken = async (req, res, next) => {
  try {
    const refreshToken = req.cookies?.[REFRESH_COOKIE];
    const fail = (status, code, message, clear = true) => {
      if (clear) clearAuthCookies(res);
      return res.status(status).json({ success: false, code, message });
    };

    if (!refreshToken || typeof refreshToken !== 'string') {
      return fail(401, 'NO_REFRESH_TOKEN', 'Please log in.', false);
    }

    let decoded;
    try {
      decoded = verifyRefreshToken(refreshToken);
    } catch (err) {
      if (err.statusCode === 500) return next(err);
      return fail(401, 'INVALID_REFRESH_TOKEN', 'Session expired. Please log in again.');
    }

    const session = await AdminSession.findById(decoded.sid);
    if (!session || String(session.admin) !== String(decoded.sub)) {
      return fail(401, 'SESSION_REVOKED', 'Session expired. Please log in again.');
    }

    const presentedHash = hashToken(refreshToken);

    if (presentedHash !== session.tokenHash) {
      const isRecentPrev =
        session.prevTokenHash === presentedHash &&
        session.rotatedAt &&
        Date.now() - session.rotatedAt.getTime() < ROTATION_GRACE_MS;

      if (isRecentPrev) {
        // Benign race (e.g. two tabs). Don't revoke; client retries with the new cookie.
        return fail(401, 'REFRESH_RACE', 'Please retry.', false);
      }

      // A rotated-out token was replayed: assume theft and kill this session.
      await revokeSession(session._id, 'reuse_detected');
      await logAudit(req, 'REFRESH_TOKEN_REUSE', {
        success: false,
        admin: { _id: session.admin },
        meta: { sessionId: String(session._id) },
      });
      return fail(401, 'REVOKED_TOKEN', 'Session expired. Please log in again.');
    }

    const admin = await Admin.findById(session.admin).select('-password');
    const tooOld = Date.now() - session.createdAt.getTime() > MAX_SESSION_AGE_MS;
    if (!admin || session.revokedAt || session.expiresAt <= new Date() || tooOld ||
        !admin.isActive || admin.role !== 'admin' ||
        (admin.passwordChangedAt && session.createdAt < admin.passwordChangedAt)) {
      await revokeSession(session._id, 'invalid_on_refresh');
      return fail(401, 'SESSION_REVOKED', 'Session expired. Please log in again.');
    }

    // Rotate (atomic: only succeeds if nobody else rotated first)
    const newRefreshToken = generateRefreshToken(admin, session._id);
    const newExp = JSON.parse(Buffer.from(newRefreshToken.split('.')[1], 'base64url').toString()).exp * 1000;
    const expiresAt = new Date(Math.min(newExp, session.createdAt.getTime() + MAX_SESSION_AGE_MS));

    const rotated = await AdminSession.findOneAndUpdate(
      { _id: session._id, tokenHash: presentedHash, revokedAt: null },
      {
        $set: {
          prevTokenHash: presentedHash,
          tokenHash: hashToken(newRefreshToken),
          rotatedAt: new Date(),
          lastUsedAt: new Date(),
          expiresAt,
          ip: getClientIp(req),
          userAgent: getUserAgent(req),
        },
      },
      { new: true }
    );
    if (!rotated) {
      return fail(401, 'REFRESH_RACE', 'Please retry.', false);
    }

    res.cookie(REFRESH_COOKIE, newRefreshToken, getCookieOptions(expiresAt));
    res.status(200).json({
      success: true,
      message: 'Access token refreshed successfully',
      accessToken: generateAccessToken(admin, session._id),
      admin: publicAdmin(admin),
    });
  } catch (error) {
    next(error);
  }
};

/**
 * Revoke the current session server-side and clear cookies.
 * @route   POST /api/auth/logout
 */
export const logoutAdmin = async (req, res, next) => {
  try {
    let sessionId = null;
    let adminId = null;

    const cookieToken = req.cookies?.[REFRESH_COOKIE];
    if (typeof cookieToken === 'string' && cookieToken) {
      try {
        const decoded = verifyRefreshToken(cookieToken, { ignoreExpiration: true });
        sessionId = decoded.sid;
        adminId = decoded.sub;
      } catch {
        // invalid cookie: nothing to revoke
      }
    }

    if (!sessionId) {
      const [scheme, token] = (req.headers.authorization || '').split(' ');
      if (scheme === 'Bearer' && token) {
        try {
          const decoded = verifyAccessToken(token);
          sessionId = decoded.sid;
          adminId = decoded.sub;
        } catch {
          // ignore
        }
      }
    }

    if (sessionId && mongoose.isValidObjectId(sessionId)) {
      await revokeSession(sessionId, 'logout');
      await logAudit(req, 'LOGOUT', { admin: { _id: adminId }, meta: { sessionId: String(sessionId) } });
    }

    clearAuthCookies(res);
    res.status(200).json({ success: true, message: 'Logged out successfully' });
  } catch (error) {
    next(error);
  }
};

/** @route GET /api/auth/me  (admin only) */
export const getAdminProfile = async (req, res, next) => {
  try {
    res.status(200).json({
      success: true,
      admin: {
        id: req.admin._id,
        username: req.admin.username,
        email: req.admin.email,
        role: req.admin.role,
        createdAt: req.admin.createdAt,
      },
    });
  } catch (error) {
    next(error);
  }
};

/** @route GET /api/auth/sessions */
export const listSessions = async (req, res, next) => {
  try {
    const sessions = await AdminSession.find({
      admin: req.admin._id,
      revokedAt: null,
      expiresAt: { $gt: new Date() },
    })
      .sort({ lastUsedAt: -1 })
      .select('ip userAgent createdAt lastUsedAt expiresAt')
      .lean();

    res.status(200).json({
      success: true,
      sessions: sessions.map((s) => ({
        id: s._id,
        ip: s.ip,
        userAgent: s.userAgent,
        createdAt: s.createdAt,
        lastUsedAt: s.lastUsedAt,
        current: String(s._id) === req.sessionId,
      })),
    });
  } catch (error) {
    next(error);
  }
};

/** @route DELETE /api/auth/sessions/:id */
export const revokeSessionById = async (req, res, next) => {
  try {
    const { id } = req.params;
    if (!mongoose.isValidObjectId(id)) {
      return res.status(404).json({ success: false, message: 'Session not found' });
    }
    const result = await AdminSession.updateOne(
      { _id: id, admin: req.admin._id, revokedAt: null },
      { $set: { revokedAt: new Date(), revokedReason: 'revoked_by_admin' } }
    );
    if (!result.modifiedCount) {
      return res.status(404).json({ success: false, message: 'Session not found' });
    }
    await logAudit(req, 'SESSION_REVOKED', { meta: { sessionId: id } });
    if (id === req.sessionId) clearAuthCookies(res);
    res.status(200).json({ success: true, message: 'Session revoked', current: id === req.sessionId });
  } catch (error) {
    next(error);
  }
};

/** @route POST /api/auth/sessions/revoke-others */
export const revokeOtherSessions = async (req, res, next) => {
  try {
    const result = await AdminSession.updateMany(
      { admin: req.admin._id, revokedAt: null, _id: { $ne: req.sessionId } },
      { $set: { revokedAt: new Date(), revokedReason: 'revoked_by_admin' } }
    );
    await logAudit(req, 'SESSIONS_REVOKED_OTHERS', { meta: { count: result.modifiedCount } });
    res.status(200).json({ success: true, revoked: result.modifiedCount });
  } catch (error) {
    next(error);
  }
};

const validateNewPassword = (password, admin, current) => {
  if (password.length < PASSWORD_MIN) return `New password must be at least ${PASSWORD_MIN} characters long.`;
  if (password.length > 128) return 'New password is too long (max 128 characters).';
  if (!/[a-z]/.test(password) || !/[A-Z]/.test(password) || !/\d/.test(password)) {
    return 'New password must include uppercase, lowercase and a number.';
  }
  if (password === current) return 'New password must be different from the current password.';
  const lower = password.toLowerCase();
  if (lower.includes(admin.username) || lower.includes(admin.email.split('@')[0])) {
    return 'New password must not contain your username or email.';
  }
  return null;
};

/**
 * Change password: requires the current password, revokes ALL sessions,
 * then starts a fresh session for the device that made the change.
 * @route   POST /api/auth/change-password
 */
export const changePassword = async (req, res, next) => {
  try {
    const currentPassword = asString(req.body?.currentPassword);
    const newPassword = asString(req.body?.newPassword);
    if (!currentPassword || !newPassword) {
      return res.status(400).json({ success: false, message: 'Current and new password are required.' });
    }

    const ip = getClientIp(req);
    const keys = passwordChangeKeys(String(req.admin._id), ip);
    const retryAfter = await getRetryAfterSeconds(keys);
    if (retryAfter > 0) {
      res.setHeader('Retry-After', String(retryAfter));
      return res.status(429).json({
        success: false,
        code: 'RATE_LIMITED',
        retryAfter,
        message: `Too many attempts. Please try again in ${retryAfter} seconds.`,
      });
    }

    const admin = await Admin.findById(req.admin._id).select('+password');
    if (!admin || !(await admin.matchPassword(currentPassword))) {
      await recordFailure(keys);
      await logAudit(req, 'PASSWORD_CHANGE_FAILED', { success: false });
      // 400 (not 401) so the client does not mistake this for an expired session
      return res.status(400).json({
        success: false,
        code: 'INVALID_CURRENT_PASSWORD',
        message: 'Current password is incorrect.',
      });
    }

    const problem = validateNewPassword(newPassword, admin, currentPassword);
    if (problem) {
      return res.status(400).json({ success: false, message: problem });
    }

    admin.password = newPassword; // hashed in pre-save hook (also sets passwordChangedAt)
    await admin.save();

    await AdminSession.updateMany(
      { admin: admin._id, revokedAt: null },
      { $set: { revokedAt: new Date(), revokedReason: 'password_changed' } }
    );
    await clearFailures(keys, ['pw']);

    const { accessToken } = await startSession(admin, req, res);
    await logAudit(req, 'PASSWORD_CHANGED', { admin });

    res.status(200).json({
      success: true,
      message: 'Password changed. All other sessions have been signed out.',
      accessToken,
      admin: publicAdmin(admin),
    });
  } catch (error) {
    next(error);
  }
};

/** @route GET /api/auth/audit-log  (admin only, read-only, latest 50 entries) */
export const getAuditLog = async (req, res, next) => {
  try {
    const entries = await AuditLog.find()
      .sort({ createdAt: -1 })
      .limit(50)
      .select('action success username ip createdAt meta')
      .lean();
    res.status(200).json({ success: true, entries });
  } catch (error) {
    next(error);
  }
};
