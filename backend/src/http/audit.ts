import type { RequestHandler } from 'express';
import { operatorOf } from './auth.ts';

export interface AuditEntry {
  seq: number;
  at: string;
  operator: string;
  action: string;
  target: string | null;
  status: number;
  outcome: 'ok' | 'rejected' | 'failed';
}

/** Human-readable action names, keyed by method and path with ids replaced by `:id`. */
const ACTIONS: Record<string, string> = {
  'GET /api/auth/check': 'Unlocked controls',
  'POST /api/weather/scan': 'Ran weather scan',
  'PUT /api/operations/settings': 'Changed settings',
  'POST /api/simulation/conditions': 'Injected simulated condition',
  'DELETE /api/simulation/conditions': 'Cleared simulated conditions',
  'POST /api/alerts/:id/acknowledge': 'Acknowledged alert',
  'POST /api/requests': 'Created request',
  'POST /api/requests/parse': 'Parsed field report',
  'POST /api/requests/:id/cancel': 'Cancelled request',
  'PUT /api/suppliers/:id/stock': 'Updated stock',
  'POST /api/incidents': 'Reported incident',
  'POST /api/incidents/:id/resolve': 'Resolved incident',
  'POST /api/plan': 'Requested re-plan',
  'POST /api/trips/:id/approve': 'Approved trip',
  'POST /api/trips/:id/reject': 'Rejected trip',
  'POST /api/trips/:id/dispatch': 'Dispatched trip',
  'POST /api/vehicles/:id/breakdown': 'Reported breakdown',
  'POST /api/vehicles/:id/repair': 'Marked vehicle repaired',
  'POST /api/deliveries/:id/short': 'Recorded short delivery',
};

export const UNAUTHENTICATED = '(invalid code)';

// Ids in this API are upper-case prefixes (TRP-0001, V-VAN-01, SUP-03) or UUIDs (alerts).
const ID_SEGMENT = /^(?:[A-Z]{1,5}-[A-Z0-9-]+|[0-9a-f]{8}-[0-9a-f-]{27})$/;

/**
 * Append-only, bounded record of every authenticated operator action: who,
 * what, which item, when and how it ended. Bodies and codes are never stored.
 */
export class AuditLog {
  private readonly entries: AuditEntry[] = [];
  private seq = 0;

  private readonly capacity: number;
  private readonly now: () => Date;

  constructor(capacity = 500, now: () => Date = () => new Date()) {
    this.capacity = capacity;
    this.now = now;
  }

  record(entry: Omit<AuditEntry, 'seq' | 'at'>): AuditEntry {
    const full = { ...entry, seq: ++this.seq, at: this.now().toISOString() };
    this.entries.push(full);
    if (this.entries.length > this.capacity) this.entries.shift();
    return full;
  }

  /** Newest first. */
  list(limit = 100): AuditEntry[] {
    return this.entries.slice(-limit).reverse();
  }

  /** Middleware: place before `requireOperator`; records the action once the response is sent. */
  middleware(): RequestHandler {
    return (req, res, next) => {
      res.on('finish', () => {
        const segments = (req.originalUrl.split('?')[0] ?? '').split('/');
        const target = segments.find((s) => ID_SEGMENT.test(s)) ?? null;
        const pattern = `${req.method} ${segments.map((s) => (ID_SEGMENT.test(s) ? ':id' : s)).join('/')}`;
        this.record({
          // Failed sign-ins are recorded too (place this before `requireOperator`).
          operator: res.locals.operator === undefined ? UNAUTHENTICATED : operatorOf(res),
          action: ACTIONS[pattern] ?? pattern,
          target,
          status: res.statusCode,
          outcome: res.statusCode < 400 ? 'ok' : res.statusCode < 500 ? 'rejected' : 'failed',
        });
      });
      next();
    };
  }
}
