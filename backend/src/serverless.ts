import type { IncomingMessage, ServerResponse } from 'node:http';
import { createApp } from './app.ts';
import { loadConfig } from './config.ts';
import { buildContainer } from './container.ts';
import { createLogger } from './core/logger.ts';

/**
 * Entry point for a serverless deployment (Vercel Functions, Fluid compute).
 * One container per warm instance: the first request waits for the initial
 * hazard scan; the logistics clock runs while the instance is alive and also
 * advances lazily from wall-clock time, so pauses between requests are
 * caught up on the next one.
 */
const logger = createLogger(process.env.LOG_LEVEL === 'debug' ? 'debug' : 'info');
// No Python in the Node runtime: OR-Tools is reachable only through SOLVER_URL; otherwise savings + 2-opt.
const config = loadConfig({ ORTOOLS_MODE: process.env.SOLVER_URL ? 'auto' : 'off', ...process.env });
const container = buildContainer(config, logger);
const app = createApp({
  operations: container.operations,
  stream: container.stream,
  logger,
  corsOrigins: config.corsOrigins,
  operatorToken: config.operatorToken,
  operatorTokens: config.operatorTokens,
  trustProxy: 1,
});
container.logistics.start();
const ready = container.operations.scan('startup').then(
  () => undefined,
  (error: unknown) => logger.warn('initial scan failed', { error: error instanceof Error ? error.message : String(error) }),
);

export default async function handler(req: IncomingMessage, res: ServerResponse): Promise<void> {
  await ready;
  container.logistics.tick();
  app(req, res);
}
