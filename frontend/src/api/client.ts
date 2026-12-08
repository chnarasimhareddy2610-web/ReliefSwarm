import type {
  DeliveryRecord,
  Incident,
  IncidentKind,
  Plan,
  ReliefRequest,
  ReportDraft,
  RequestInput,
  RouteComparison,
  Trip,
  ValidationIssue,
  Vehicle,
} from './logistics';
import type { AuditEntry } from './audit';
import type { Alert, OperatingMode, SimConditionKind, Snapshot } from './types';

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  /** Field-level problems the server reported, when there are any. */
  readonly issues: ValidationIssue[];

  constructor(status: number, code: string, message: string, issues: ValidationIssue[] = []) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.issues = issues;
  }
}

interface RequestOptions {
  method?: 'GET' | 'POST' | 'PUT' | 'DELETE';
  body?: unknown;
  token?: string;
}

async function request<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const headers: Record<string, string> = { accept: 'application/json' };
  if (options.body !== undefined) headers['content-type'] = 'application/json';
  if (options.token) headers.authorization = `Bearer ${options.token}`;

  let response: Response;
  try {
    response = await fetch(path, {
      method: options.method ?? 'GET',
      headers,
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
    });
  } catch {
    throw new ApiError(0, 'network_error', 'Cannot reach the command-centre server. Check that the backend is running.');
  }
  if (response.status === 204) return undefined as T;
  const payload: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    const error = (payload as { error?: { code?: string; message?: string; details?: unknown } } | null)?.error;
    throw new ApiError(response.status, error?.code ?? 'http_error', error?.message ?? `Request failed (${response.status}).`, toIssues(error?.details));
  }
  return payload as T;
}

/** Normalises the two detail shapes the API uses (agent issues, schema paths). */
function toIssues(details: unknown): ValidationIssue[] {
  if (!Array.isArray(details)) return [];
  return details.flatMap((d: unknown) => {
    if (typeof d !== 'object' || d === null || !('message' in d)) return [];
    const item = d as { field?: string; path?: string; message: string; severity?: 'error' | 'warning' };
    return [{ field: item.field ?? item.path ?? '', message: item.message, severity: item.severity ?? 'error' }];
  });
}

const id = (value: string) => encodeURIComponent(value);

export const api = {
  snapshot: () => request<Snapshot>('/api/snapshot'),
  checkAccess: (token: string) => request<{ operator: string } | undefined>('/api/auth/check', { token }),
  audit: (token: string) => request<{ entries: AuditEntry[] }>('/api/audit', { token }),
  scan: (token: string) => request<unknown>('/api/weather/scan', { method: 'POST', token }),
  updateSettings: (token: string, patch: { region_id?: string; mode?: OperatingMode }) =>
    request<unknown>('/api/operations/settings', { method: 'PUT', token, body: patch }),
  injectCondition: (token: string, kind: SimConditionKind, targetSiteId: string | null) =>
    request<unknown>('/api/simulation/conditions', { method: 'POST', token, body: { kind, target_site_id: targetSiteId } }),
  clearConditions: (token: string) => request<unknown>('/api/simulation/conditions', { method: 'DELETE', token }),
  acknowledgeAlert: (token: string, alertId: string, note: string) =>
    request<{ alert: Alert }>(`/api/alerts/${encodeURIComponent(alertId)}/acknowledge`, {
      method: 'POST',
      token,
      body: note.trim() ? { note: note.trim() } : {},
    }),

  createRequest: (token: string, input: RequestInput) =>
    request<{ request: ReliefRequest; warnings: ValidationIssue[] }>('/api/requests', { method: 'POST', token, body: input }),
  parseReport: (token: string, text: string) => request<{ draft: ReportDraft }>('/api/requests/parse', { method: 'POST', token, body: { text } }),
  cancelRequest: (token: string, requestId: string, reason: string) =>
    request<{ request: ReliefRequest }>(`/api/requests/${id(requestId)}/cancel`, { method: 'POST', token, body: { reason } }),

  updateStock: (token: string, supplierId: string, itemId: string, onHand: number) =>
    request<{ row: unknown }>(`/api/suppliers/${id(supplierId)}/stock`, { method: 'PUT', token, body: { item_id: itemId, on_hand: onHand } }),

  route: (from: string, to: string, floodCapable: boolean, aversion: number) =>
    request<RouteComparison>(`/api/routes?${new URLSearchParams({ from, to, flood_capable: String(floodCapable), aversion: String(aversion) })}`),

  reportIncident: (token: string, input: { kind: IncidentKind; edge_id?: string; site_id?: string; note?: string }) =>
    request<{ incident: Incident }>('/api/incidents', { method: 'POST', token, body: input }),
  resolveIncident: (token: string, incidentId: string) =>
    request<{ incident: Incident }>(`/api/incidents/${id(incidentId)}/resolve`, { method: 'POST', token }),

  plan: (token: string) => request<{ plan: Plan }>('/api/plan', { method: 'POST', token }),
  approveTrip: (token: string, tripId: string) => request<{ trip: Trip }>(`/api/trips/${id(tripId)}/approve`, { method: 'POST', token }),
  rejectTrip: (token: string, tripId: string, reason: string) =>
    request<{ trip: Trip }>(`/api/trips/${id(tripId)}/reject`, { method: 'POST', token, body: { reason } }),
  dispatchTrip: (token: string, tripId: string) => request<{ trip: Trip }>(`/api/trips/${id(tripId)}/dispatch`, { method: 'POST', token }),
  breakdown: (token: string, vehicleId: string) =>
    request<{ trip: Trip | null; requeued: string[] }>(`/api/vehicles/${id(vehicleId)}/breakdown`, { method: 'POST', token }),
  repair: (token: string, vehicleId: string) => request<{ vehicle: Vehicle }>(`/api/vehicles/${id(vehicleId)}/repair`, { method: 'POST', token }),
  reportShortDelivery: (token: string, deliveryId: string, received: number, note: string) =>
    request<{ record: DeliveryRecord; requeued: ReliefRequest | null }>(`/api/deliveries/${id(deliveryId)}/short`, {
      method: 'POST',
      token,
      body: { received, note },
    }),
};
