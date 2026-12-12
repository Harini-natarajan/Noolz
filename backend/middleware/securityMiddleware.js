import { getAllowedOrigins, isProduction } from '../config/env.js';

/** Force HTTPS in production (Netlify terminates TLS and sets x-forwarded-proto). */
export const enforceHttps = (req, res, next) => {
  if (isProduction() && req.headers['x-forwarded-proto'] === 'http') {
    if (req.method === 'GET' || req.method === 'HEAD') {
      return res.redirect(308, `https://${req.headers.host}${req.originalUrl}`);
    }
    return res.status(403).json({ success: false, message: 'HTTPS is required.' });
  }
  next();
};

/** CORS options with a strict allowlist (no wildcard, no reflected arbitrary origins). */
export const corsOptions = () => {
  const allowed = getAllowedOrigins();
  return {
    origin: (origin, callback) => {
      // No Origin header = same-origin navigation / server-to-server; CORS doesn't apply.
      if (!origin || allowed.includes(origin)) return callback(null, true);
      return callback(null, false); // omit CORS headers: browser blocks the response
    },
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization', 'X-Requested-With'],
    maxAge: 600,
  };
};

/** Removes MongoDB operator keys ($where, $ne, ...) from user-supplied objects. */
const stripOperators = (value, depth = 0) => {
  if (depth > 10 || value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map((v) => stripOperators(v, depth + 1));
  const clean = {};
  for (const [key, val] of Object.entries(value)) {
    if (key.startsWith('$') || key === '__proto__' || key === 'constructor' || key === 'prototype') {
      continue;
    }
    clean[key] = stripOperators(val, depth + 1);
  }
  return clean;
};

export const sanitizeRequest = (req, res, next) => {
  if (req.body) req.body = stripOperators(req.body);
  if (req.query) {
    const cleanQuery = stripOperators(req.query);
    for (const k of Object.keys(req.query)) delete req.query[k];
    Object.assign(req.query, cleanQuery);
  }
  if (req.params) req.params = stripOperators(req.params);
  next();
};

/**
 * CSRF defence for cookie-authenticated endpoints (refresh / logout):
 *  - the refresh cookie is SameSite=Strict and scoped to /api/auth
 *  - a custom header is required (cross-site forms cannot set it, and
 *    cross-origin fetches need a CORS preflight, which only allowlisted origins pass)
 *  - if an Origin header is present it must be allowlisted
 */
export const requireCsrfHeader = (req, res, next) => {
  const origin = req.headers.origin;
  const allowed = getAllowedOrigins();
  if (req.headers['x-requested-with'] !== 'noolz-admin' || (origin && !allowed.includes(origin))) {
    return res.status(403).json({
      success: false,
      code: 'CSRF_REJECTED',
      message: 'Request rejected.',
    });
  }
  next();
};

/** Never cache authentication responses. */
export const noStore = (req, res, next) => {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Pragma', 'no-cache');
  next();
};

/** Central error handler: never leaks stack traces or internals. */
export const errorHandler = (err, req, res, next) => { // eslint-disable-line no-unused-vars
  let status = err.statusCode || err.status || 500;
  let message = 'Internal Server Error';

  if (err.type === 'entity.too.large') {
    status = 413;
    message = 'Request body is too large.';
  } else if (err.type === 'entity.parse.failed' || err instanceof SyntaxError) {
    status = 400;
    message = 'Malformed request body.';
  } else if (err.name === 'MulterError') {
    status = 400;
    message = err.code === 'LIMIT_FILE_SIZE' ? 'Image is too large (max 5MB).' : 'Invalid file upload.';
  } else if (err.name === 'ValidationError') {
    status = 400;
    message = Object.values(err.errors || {}).map((e) => e.message).join(', ') || 'Validation failed.';
  } else if (err.code === 11000) {
    status = 409;
    message = 'A record with those details already exists.';
  } else if (err.name === 'CastError') {
    status = 400;
    message = 'Invalid identifier supplied.';
  } else if (err.isOperational || (status >= 400 && status < 500)) {
    message = err.message || 'Bad request.';
  }

  // Log message only (no stack, no request bodies, no headers)
  console.error(`[Server Error] ${req.method} ${req.path} -> ${status}: ${err.message}`);

  res.status(status).json({ success: false, message });
};
