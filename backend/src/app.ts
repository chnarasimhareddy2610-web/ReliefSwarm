import { existsSync } from 'node:fs';
import path from 'node:path';
import cors from 'cors';
import express, { type Express } from 'express';
import rateLimit from 'express-rate-limit';
import helmet from 'helmet';
import type { Logger } from './core/logger.ts';
import { errorHandler, notFound } from './http/errors.ts';
import { createApiRouter } from './http/routes.ts';
import type { SnapshotStream } from './http/stream.ts';
import type { OperationsService } from './services/operations.ts';
import type { AuditLog } from './http/audit.ts';
import { CSP_DIRECTIVES } from './http/csp.ts';

export interface AppDeps {
  operations: OperationsService;
  stream: SnapshotStream;
  logger: Logger;
  corsOrigins: string[];
  operatorToken: string | undefined;
  operatorTokens?: Record<string, string>;
  audit?: AuditLog;
  /** Built frontend to serve from the same origin (production). */
  staticDir?: string;
  /** Number of trusted reverse proxies (e.g. 1 on Vercel), so rate limits key on the real client address. */
  trustProxy?: number;
}

export function createApp(deps: AppDeps): Express {
  const app = express();
  app.disable('x-powered-by');
  if (deps.trustProxy) app.set('trust proxy', deps.trustProxy);
  app.use(helmet({ contentSecurityPolicy: { directives: CSP_DIRECTIVES } }));
  app.use(
    cors({
      origin: (origin, callback) => callback(null, !origin || deps.corsOrigins.includes(origin)),
      methods: ['GET', 'POST', 'PUT', 'DELETE'],
      allowedHeaders: ['content-type', 'authorization'],
      maxAge: 600,
    }),
  );
  app.use(express.json({ limit: '10kb' }));

  app.get('/health', (_req, res) => {
    res.json({ status: 'ok', uptime_s: Math.round(process.uptime()), stream_clients: deps.stream.clientCount() });
  });

  app.use('/api', rateLimit({ windowMs: 60_000, limit: 300, standardHeaders: 'draft-8', legacyHeaders: false }));
  app.use('/api', createApiRouter(deps));
  app.use('/api', notFound);

  if (deps.staticDir && existsSync(path.join(deps.staticDir, 'index.html'))) {
    const staticDir = deps.staticDir;
    app.use(express.static(staticDir, { index: false, maxAge: '1h' }));
    app.get(/^(?!\/api\/).*/, (_req, res) => res.sendFile(path.join(staticDir, 'index.html')));
  }

  app.use(notFound);
  app.use(errorHandler(deps.logger));
  return app;
}
