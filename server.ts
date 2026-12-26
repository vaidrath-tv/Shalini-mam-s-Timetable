import dotenv from 'dotenv';
dotenv.config();
import http from 'node:http';
import express from 'express';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ensureLocalSchemaReady } from './src/db/index.ts';
import apiRouter from './src/server/routes.ts';
import { ensurePermanentLeadershipAccounts } from './src/server/seed.ts';
import {
  backfillDefaultPasswordsForExistingAccounts,
  migratePendingGoogleAccounts,
} from './src/server/googleAccountService.ts';
import { startEventLifecycleScheduler } from './src/server/improvementsRoutes.ts';
import { startExamReminderScheduler } from './src/server/examService.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

async function startServer() {
  // Fail fast at startup if the persistent database is missing or unreachable (no PGlite fallback in production).
  await ensureLocalSchemaReady();
  await ensurePermanentLeadershipAccounts();
  await migratePendingGoogleAccounts().catch((err) => {
    console.warn('[auth] Pending Google account migration warning:', err instanceof Error ? err.message : err);
  });
  await backfillDefaultPasswordsForExistingAccounts()
    .then((res) => {
      if (res.configured && res.updated > 0) {
        console.log(`[auth] Backfilled default initial password policy for ${res.updated} passwordless Student/CR/Faculty account(s) (72h expiry, forced change).`);
      }
    })
    .catch((err) => {
      console.warn('[auth] Default password backfill warning:', err instanceof Error ? err.message : err);
    });

  const app = express();
  const httpServer = http.createServer(app);
  const PORT = Number(process.env.PORT) || 3000;

  app.set('trust proxy', 1);
  app.use(express.json({ limit: '16mb' }));
  app.use(express.urlencoded({ extended: true, limit: '16mb' }));

  // Basic security headers (compatible with AI Studio iframe preview)
  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    next();
  });

  // Health check
  app.get('/api/health', (_req, res) => {
    res.json({ status: 'ok', service: 'VVCE SmartCampus' });
  });

  // Mount REST API
  app.use('/api', apiRouter);

  // Consistent JSON 404 for unmatched /api/* routes
  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'API endpoint not found.' });
  });

  // Consistent JSON error handler for malformed payloads / uncaught API errors (never leak stack traces)
  app.use((err: unknown, req: express.Request, res: express.Response, next: express.NextFunction) => {
    if (!req.path.startsWith('/api')) {
      return next(err);
    }
    const status = typeof (err as { status?: unknown })?.status === 'number'
      ? Number((err as { status: number }).status)
      : 500;
    if (status >= 500) {
      console.error('Unhandled API error:', err);
      return res.status(500).json({ error: 'Internal server error.' });
    }
    const safeMsg = status === 400
      ? 'Invalid request payload.'
      : status === 401
        ? 'Invalid credentials.'
        : status === 403
          ? 'Account does not have the required permission.'
          : status === 404
            ? 'Resource not found.'
            : 'Request could not be processed.';
    return res.status(status).json({ error: safeMsg });
  });

  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: { server: httpServer },
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(__dirname, 'dist');
    const staticAssetPattern = /\.(?:js|mjs|css|map|png|jpe?g|gif|svg|webp|ico|woff2?|ttf|eot|json|webmanifest|mp4)$/i;

    app.use(
      express.static(distPath, {
        index: false,
        setHeaders(res, filePath) {
          const base = path.basename(filePath);
          if (
            base === 'index.html' ||
            base === 'sw.js' ||
            base === 'registerSW.js' ||
            base === 'manifest.webmanifest'
          ) {
            res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
          } else if (
            filePath.includes(`${path.sep}assets${path.sep}`) &&
            /-[A-Za-z0-9_-]{6,}\.(?:js|css)$/i.test(base)
          ) {
            res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
          }
        },
      })
    );

    // Return real 404 for missing static assets instead of serving index.html (text/html),
    // which causes browsers with X-Content-Type-Options: nosniff to drop stylesheets/scripts.
    app.get('*', (req, res) => {
      if (
        req.path.startsWith('/assets/') ||
        req.path.startsWith('/src/') ||
        staticAssetPattern.test(req.path)
      ) {
        return res.status(404).type('text/plain').send('Asset not found.');
      }
      res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
      return res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  httpServer.listen(PORT, '0.0.0.0', () => {
    console.log(`VVCE SmartCampus server listening on http://0.0.0.0:${PORT}`);
    startEventLifecycleScheduler();
    startExamReminderScheduler();
  });
}

startServer().catch((err) => {
  console.error('Fatal server startup error:', err);
  process.exit(1);
});
