/**
 * Central environment helpers. No secret has a hardcoded default.
 */

/** True on production (NODE_ENV=production, or running inside a deployed Netlify/Lambda function). */
export const isProduction = () => {
  if (process.env.NODE_ENV === 'production') return true;
  const onLambda = Boolean(process.env.AWS_LAMBDA_FUNCTION_NAME);
  const netlifyLocal = Boolean(process.env.NETLIFY_DEV || process.env.NETLIFY_LOCAL);
  return onLambda && !netlifyLocal;
};

/** Returns JWT secrets or throws a clear (non-leaking) configuration error. */
export const getJwtSecrets = () => {
  const access = process.env.JWT_ACCESS_SECRET;
  const refresh = process.env.JWT_REFRESH_SECRET;

  if (!access || !refresh) {
    const err = new Error('Server authentication is not configured.');
    console.error('[Config] JWT_ACCESS_SECRET and JWT_REFRESH_SECRET must both be set.');
    err.statusCode = 500;
    throw err;
  }
  if (access === refresh) {
    console.error('[Config] JWT_ACCESS_SECRET and JWT_REFRESH_SECRET must be different.');
    const err = new Error('Server authentication is not configured.');
    err.statusCode = 500;
    throw err;
  }
  if (isProduction() && (access.length < 32 || refresh.length < 32)) {
    console.error('[Config] JWT secrets must be at least 32 characters in production.');
    const err = new Error('Server authentication is not configured.');
    err.statusCode = 500;
    throw err;
  }
  return { access, refresh };
};

/** Strict CORS / CSRF origin allowlist. Localhost is allowed only outside production. */
export const getAllowedOrigins = () => {
  const list = [
    'https://noolzcoin.netlify.app',
    'https://noolz.co.in',
    'https://www.noolz.co.in',
  ];
  if (process.env.CLIENT_URL) list.push(process.env.CLIENT_URL);
  if (process.env.ALLOWED_ORIGINS) {
    list.push(...process.env.ALLOWED_ORIGINS.split(',').map((s) => s.trim()));
  }
  if (!isProduction()) {
    list.push('http://localhost:5173', 'http://localhost:3000', 'http://localhost:8888');
  }
  return [...new Set(list.filter(Boolean).map((o) => o.replace(/\/+$/, '')))];
};
