import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import {
  env,
  isBrevoConfigured,
  isGeminiConfigured,
  isSupabaseConfigured,
  isTavilyConfigured,
} from './config/env.js';
import authRoutes from './routes/authRoutes.js';
import researchRoutes from './routes/researchRoutes.js';
import documentRoutes from './routes/documentRoutes.js';
import reportRoutes from './routes/reportRoutes.js';
import dashboardRoutes from './routes/dashboardRoutes.js';
import { errorHandler, notFoundHandler } from './middleware/errorHandler.js';

export function createApp() {
  const app = express();

  app.use(
    helmet({
      crossOriginResourcePolicy: { policy: 'cross-origin' },
    })
  );

  const allowedOrigins = env.FRONTEND_URL.split(',')
    .map((o) => o.trim().replace(/\/+$/, ''))
    .filter(Boolean);
  const usingDefaultFrontendUrl =
    allowedOrigins.length === 1 && allowedOrigins[0] === 'http://localhost:5173';

  app.use(
    cors({
      origin(origin, callback) {
        if (!origin) {
          callback(null, true);
          return;
        }
        const normalizedOrigin = origin.replace(/\/+$/, '');
        if (
          allowedOrigins.includes(normalizedOrigin) ||
          env.NODE_ENV === 'development' ||
          (usingDefaultFrontendUrl && /^https:\/\/[a-z0-9-]+\.vercel\.app$/i.test(normalizedOrigin))
        ) {
          callback(null, true);
        } else {
          callback(new Error(`CORS origin not permitted: ${origin}`));
        }
      },
      credentials: true,
    })
  );

  app.use(express.json({ limit: '2mb' }));
  app.use(express.urlencoded({ extended: true }));

  app.get('/api/health', (_req, res) => {
    res.status(200).json({
      success: true,
      service: 'ResearchX AI Backend',
      status: 'healthy',
      integrations: {
        supabase: isSupabaseConfigured(),
        gemini: isGeminiConfigured(),
        tavily: isTavilyConfigured(),
        brevo: isBrevoConfigured(),
      },
      timestamp: new Date().toISOString(),
    });
  });

  app.use('/api/auth', authRoutes);
  app.use('/api/research', researchRoutes);
  app.use('/api/documents', documentRoutes);
  app.use('/api/reports', reportRoutes);
  app.use('/api/dashboard', dashboardRoutes);

  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}

