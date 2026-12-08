/** One authenticated operator action, as recorded by the server (mirrors backend/src/http/audit.ts). */
export interface AuditEntry {
  seq: number;
  at: string;
  operator: string;
  action: string;
  target: string | null;
  status: number;
  outcome: 'ok' | 'rejected' | 'failed';
}
