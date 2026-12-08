import path from 'node:path';
import { createApp } from './app.ts';
import { loadConfig } from './config.ts';
import { buildContainer } from './container.ts';
import { createLogger } from './core/logger.ts';

const logger = createLogger(process.env.LOG_LEVEL === 'debug' ? 'debug' : 'info');
const config = loadConfig();
const container = buildContainer(config, logger);

if (!config.operatorToken && Object.keys(config.operatorTokens).length === 0) {
  logger.warn('OPERATOR_TOKEN is not set: operator actions (scan, simulation, acknowledge) are disabled');
}

const app = createApp({
  operations: container.operations,
  stream: container.stream,
  logger,
  corsOrigins: config.corsOrigins,
  operatorToken: config.operatorToken,
  operatorTokens: config.operatorTokens,
  staticDir: config.env === 'production' ? path.resolve(import.meta.dirname, '../../frontend/dist') : undefined,
});

const server = app.listen(config.port, config.host, () => {
  logger.info('ReliefSwarm API listening', {
    url: `http://${config.host}:${config.port}`,
    region: container.operations.settings.region_id,
    mode: container.operations.settings.mode,
    poll_interval_s: config.pollIntervalMs / 1000,
  });
  container.operations.start();
  container.logistics.start();
});

function shutdown(signal: string) {
  logger.info('shutting down', { signal });
  container.operations.stop();
  container.logistics.stop();
  container.stream.close();
  server.close(() => process.exit(0));
  server.closeAllConnections();
}
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
