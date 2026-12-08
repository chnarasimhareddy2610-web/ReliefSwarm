import type { RequestHandler } from 'express';
import type { EventBus } from '../core/eventBus.ts';
import type { OperationsService } from '../services/operations.ts';
import { sendError } from './errors.ts';

export interface SnapshotStream {
  handler: RequestHandler;
  clientCount(): number;
  /** Schedules a push without a bus event (e.g. vehicles moved). */
  notify(): void;
  close(): void;
}

/**
 * Server-Sent Events: pushes a fresh snapshot whenever something is published
 * on the bus. Bursts (one scan publishes several events) are coalesced into a
 * single push, and a heartbeat keeps proxies from closing idle connections.
 */
export function createSnapshotStream(options: {
  bus: EventBus;
  operations: OperationsService;
  maxClients?: number;
  debounceMs?: number;
  heartbeatMs?: number;
}): SnapshotStream {
  const clients = new Set<(chunk: string) => void>();
  const maxClients = options.maxClients ?? 100;
  let pending: NodeJS.Timeout | null = null;

  const frame = () => `event: snapshot\ndata: ${JSON.stringify(options.operations.snapshot())}\n\n`;
  const broadcast = () => {
    pending = null;
    if (clients.size === 0) return;
    const chunk = frame();
    for (const send of clients) send(chunk);
  };

  const schedule = () => {
    if (pending || clients.size === 0) return;
    pending = setTimeout(broadcast, options.debounceMs ?? 150);
  };
  const unsubscribe = options.bus.subscribe('*', schedule);

  const heartbeat = setInterval(() => {
    for (const send of clients) send(': keep-alive\n\n');
  }, options.heartbeatMs ?? 25_000);
  heartbeat.unref();

  const handler: RequestHandler = (req, res) => {
    if (clients.size >= maxClients) {
      sendError(res, 503, 'stream_full', 'Too many live connections. Try again shortly.');
      return;
    }
    res.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-cache, no-transform',
      connection: 'keep-alive',
      'x-accel-buffering': 'no',
    });
    res.write('retry: 5000\n\n');
    res.write(frame());
    const send = (chunk: string) => res.write(chunk);
    clients.add(send);
    req.on('close', () => clients.delete(send));
  };

  return {
    handler,
    clientCount: () => clients.size,
    notify: schedule,
    close: () => {
      unsubscribe();
      clearInterval(heartbeat);
      if (pending) clearTimeout(pending);
      clients.clear();
    },
  };
}
