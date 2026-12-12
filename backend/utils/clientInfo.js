import { isProduction } from '../config/env.js';

/** Best-effort client IP. Netlify's header is trusted only when running on Netlify/Lambda. */
export const getClientIp = (req) => {
  const onLambda = Boolean(process.env.AWS_LAMBDA_FUNCTION_NAME);
  if (onLambda && isProduction()) {
    const nf = req.headers['x-nf-client-connection-ip'];
    if (nf) return String(nf).slice(0, 64);
  }
  const xff = req.headers['x-forwarded-for'];
  if (xff) return String(xff).split(',')[0].trim().slice(0, 64);
  return String(req.socket?.remoteAddress || req.ip || 'unknown').slice(0, 64);
};

export const getUserAgent = (req) => String(req.headers['user-agent'] || '').slice(0, 300);
