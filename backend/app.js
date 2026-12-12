import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import cookieParser from 'cookie-parser';

import authRoutes from './routes/authRoutes.js';
import productRoutes from './routes/productRoutes.js';
import stockRoutes from './routes/stockRoutes.js';
import heroBannerRoutes from './routes/heroBannerRoutes.js';
import {
  enforceHttps,
  corsOptions,
  sanitizeRequest,
  errorHandler,
} from './middleware/securityMiddleware.js';

const app = express();

app.disable('x-powered-by');
app.set('trust proxy', 1);

// Security headers (HSTS, nosniff, frameguard, referrer policy, CSP for API responses ...)
app.use(
  helmet({
    crossOriginResourcePolicy: { policy: 'same-site' },
    hsts: { maxAge: 31536000, includeSubDomains: true },
  })
);

app.use(enforceHttps);

// Strict origin allowlist (see config/env.js getAllowedOrigins)
app.use(cors(corsOptions()));

app.use(cookieParser());

// Body size limits (Netlify Functions cap request bodies at ~6MB anyway)
app.use(express.json({ limit: '6mb' }));
app.use(express.urlencoded({ extended: false, limit: '1mb' }));

// Strip MongoDB operator keys ($ne, $where, ...) from body/query/params
app.use(sanitizeRequest);

// Health Check (no internal details)
app.get('/api/health', (req, res) => {
  res.status(200).json({ status: 'success' });
});

// API Routes
app.use('/api/auth', authRoutes);
app.use('/api/products', productRoutes);
app.use('/api/stock', stockRoutes);
app.use('/api/hero-banners', heroBannerRoutes);

// 404 Handler
app.use((req, res) => {
  res.status(404).json({
    success: false,
    message: 'API endpoint not found.',
  });
});

// Central error handler (no stack traces / internals)
app.use(errorHandler);

export default app;
