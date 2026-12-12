import jwt from 'jsonwebtoken';
import crypto from 'crypto';
import { getJwtSecrets } from '../config/env.js';

const ISSUER = 'noolz-api';
const ACCESS_AUDIENCE = 'noolz-admin';
const REFRESH_AUDIENCE = 'noolz-admin-refresh';
const ALGORITHM = 'HS256';

/** SHA-256 hex digest (used to store refresh tokens / throttle keys safely). */
export const hashToken = (value) =>
  crypto.createHash('sha256').update(String(value)).digest('hex');

/**
 * Short-lived access token (default 15 minutes), bound to a server-side session.
 * The role is NOT carried in the token; the server always re-reads it from the DB.
 */
export const generateAccessToken = (admin, sessionId) =>
  jwt.sign(
    { sid: String(sessionId), jti: crypto.randomUUID() },
    getJwtSecrets().access,
    {
      algorithm: ALGORITHM,
      expiresIn: process.env.JWT_ACCESS_EXPIRE || '15m',
      issuer: ISSUER,
      audience: ACCESS_AUDIENCE,
      subject: String(admin._id || admin.id),
    }
  );

/** Refresh token (default 7 days). Rotated on every use and stored hashed. */
export const generateRefreshToken = (admin, sessionId) =>
  jwt.sign(
    { sid: String(sessionId), jti: crypto.randomUUID() },
    getJwtSecrets().refresh,
    {
      algorithm: ALGORITHM,
      expiresIn: process.env.JWT_REFRESH_EXPIRE || '7d',
      issuer: ISSUER,
      audience: REFRESH_AUDIENCE,
      subject: String(admin._id || admin.id),
    }
  );

export const verifyAccessToken = (token) =>
  jwt.verify(token, getJwtSecrets().access, {
    algorithms: [ALGORITHM],
    issuer: ISSUER,
    audience: ACCESS_AUDIENCE,
  });

export const verifyRefreshToken = (token, { ignoreExpiration = false } = {}) =>
  jwt.verify(token, getJwtSecrets().refresh, {
    algorithms: [ALGORITHM],
    issuer: ISSUER,
    audience: REFRESH_AUDIENCE,
    ignoreExpiration,
  });
