import { Router, type Request, type Response } from 'express';
import rateLimit from 'express-rate-limit';
import { z } from 'zod';
import { MAX_REPORT_CHARS } from '../agents/demand/reportParser.ts';
import { INCIDENT_KINDS } from '../domain/logistics.ts';
import { SIM_CONDITION_KINDS } from '../providers/weather/simulation.ts';
import type { OperationsService } from '../services/operations.ts';
import { AuditLog } from './audit.ts';
import { operatorDirectory, operatorOf, requireOperator } from './auth.ts';
import { sendError, validationDetails } from './errors.ts';
import type { SnapshotStream } from './stream.ts';

const SiteId = z.string().regex(/^[A-Z]{3}-[A-Z]{3}-\d{2}$/, 'Invalid site id');
const RegionId = z.string().regex(/^[a-z0-9-]{2,40}$/, 'Invalid region id');

const SettingsBody = z
  .object({ region_id: RegionId.optional(), mode: z.enum(['live', 'simulation']).optional() })
  .strict()
  .refine((b) => b.region_id !== undefined || b.mode !== undefined, 'Provide region_id and/or mode');

const ConditionBody = z.object({ kind: z.enum(SIM_CONDITION_KINDS), target_site_id: SiteId.nullable() }).strict();

const AcknowledgeBody = z.object({ note: z.string().trim().max(280).optional() }).strict();
const AlertParams = z.object({ alertId: z.uuid() });

const RequestParams = z.object({ requestId: z.string().regex(/^REQ-\d{4,6}$/, 'Invalid request id') });
const IncidentParams = z.object({ incidentId: z.string().regex(/^INC-\d{4,6}$/, 'Invalid incident id') });
const SupplierParams = z.object({ supplierId: z.string().regex(/^SUP-\d{2}$/, 'Invalid supplier id') });
const StockBody = z.object({ item_id: z.string().regex(/^P\d{2}$/, 'Invalid item id'), on_hand: z.number().int().min(0).max(1_000_000) }).strict();
const RouteQuery = z
  .object({
    from: z.string().regex(/^[A-Z]{3}-[A-Z]{3}-\d{2}$|^J-\d{3}$/, 'Invalid start'),
    to: z.string().regex(/^[A-Z]{3}-[A-Z]{3}-\d{2}$|^J-\d{3}$/, 'Invalid destination'),
    flood_capable: z.enum(['true', 'false']).default('false'),
    aversion: z.coerce.number().min(0).max(100).default(40),
  })
  .strict();
const TripParams = z.object({ tripId: z.string().regex(/^TRP-\d{4,6}$/, 'Invalid trip id') });
const VehicleParams = z.object({ vehicleId: z.string().regex(/^V-[A-Z]{2,5}-\d{2}$/, 'Invalid vehicle id') });
const DeliveryParams = z.object({ deliveryId: z.string().regex(/^DLV-\d{4,6}$/, 'Invalid delivery id') });
const RejectBody = z.object({ reason: z.string().trim().min(3, 'Give a short reason').max(200) }).strict();
const ShortBody = z.object({ received: z.number().int().min(0).max(1_000_000), note: z.string().trim().max(280).default('') }).strict();
const CancelBody = z.object({ reason: z.string().trim().min(3).max(200) }).strict();
const ReportBody = z.object({ text: z.string().trim().min(10, 'Report is too short').max(MAX_REPORT_CHARS) }).strict();
const IncidentBody = z
  .object({
    kind: z.enum(INCIDENT_KINDS),
    edge_id: z
      .string()
      .regex(/^E-\d{3,5}[AB]$/, 'Invalid road segment id')
      .nullable()
      .optional(),
    site_id: SiteId.nullable().optional(),
    note: z.string().trim().max(280).nullable().optional(),
    severity: z.enum(['moderate', 'major']).optional(),
  })
  .strict()
  .refine((b) => Boolean(b.edge_id) !== Boolean(b.site_id), 'Give exactly one of edge_id (roads, bridges) or site_id (power, facility damage)');

function parse<T>(schema: z.ZodType<T>, value: unknown, res: Response): T | undefined {
  const result = schema.safeParse(value ?? {});
  if (result.success) return result.data;
  sendError(res, 400, 'validation_failed', 'Request failed validation.', validationDetails(result.error));
  return undefined;
}

export interface ApiDeps {
  operations: OperationsService;
  stream: SnapshotStream;
  /** Shared operator code (recorded as "operator"). */
  operatorToken: string | undefined;
  /** Named operator codes, name → code. */
  operatorTokens?: Record<string, string>;
  audit?: AuditLog;
}

export function createApiRouter(deps: ApiDeps): Router {
  const { operations } = deps;
  const router = Router();
  const audit = deps.audit ?? new AuditLog();
  const recorded = audit.middleware();
  const auth = requireOperator(operatorDirectory(deps.operatorToken, deps.operatorTokens));
  // Every authenticated route is audited, including rejected codes.
  const operator = [recorded, auth];
  const mutationLimit = rateLimit({ windowMs: 60_000, limit: 30, standardHeaders: 'draft-8', legacyHeaders: false });
  const guarded = [mutationLimit, ...operator];
  // Report parsing may call a paid language model, so it gets a tighter budget.
  const modelLimit = rateLimit({ windowMs: 60_000, limit: 6, standardHeaders: 'draft-8', legacyHeaders: false });
  const logistics = () => operations.logistics;
  const readLimit = rateLimit({ windowMs: 60_000, limit: 120, standardHeaders: 'draft-8', legacyHeaders: false });

  router.get('/snapshot', (_req, res) => {
    res.json(operations.snapshot());
  });

  router.get('/regions', (_req, res) => {
    res.json(operations.snapshot().regions);
  });

  router.get('/stream', deps.stream.handler);

  /** Lets the UI verify an access code before unlocking operator controls. */
  router.get('/auth/check', ...guarded, (_req, res) => {
    res.json({ operator: operatorOf(res) });
  });

  /** Who did what and when; operators only, since it names people. */
  router.get('/audit', readLimit, auth, (_req, res) => {
    res.json({ entries: audit.list(200) });
  });

  router.post('/weather/scan', ...guarded, async (_req, res) => {
    res.json({ run: await operations.scan('manual') });
  });

  router.put('/operations/settings', ...guarded, async (req: Request, res) => {
    const body = parse(SettingsBody, req.body, res);
    if (!body) return;
    const run = await operations.updateSettings(body);
    res.json({ settings: operations.settings, run });
  });

  router.post('/simulation/conditions', ...guarded, async (req, res) => {
    const body = parse(ConditionBody, req.body, res);
    if (!body) return;
    res.status(201).json(await operations.injectCondition(body.kind, body.target_site_id));
  });

  router.delete('/simulation/conditions', ...guarded, async (_req, res) => {
    res.json({ run: await operations.clearConditions() });
  });

  router.post('/alerts/:alertId/acknowledge', ...guarded, (req, res) => {
    const params = parse(AlertParams, req.params, res);
    if (!params) return;
    const body = parse(AcknowledgeBody, req.body, res);
    if (!body) return;
    res.json({ alert: operations.acknowledgeAlert(params.alertId, body.note || null) });
  });

  /* ───── Agent 2: Demand & Priority ───── */

  router.post('/requests', ...guarded, (req, res) => {
    // Body validation lives in the agent so field issues come back in one place.
    res.status(201).json(logistics().createRequest(req.body ?? {}, 'operator'));
  });

  router.post('/requests/parse', modelLimit, ...operator, async (req, res) => {
    const body = parse(ReportBody, req.body, res);
    if (!body) return;
    res.json({ draft: await logistics().parseReport(body.text) });
  });

  router.post('/requests/:requestId/cancel', ...guarded, (req, res) => {
    const params = parse(RequestParams, req.params, res);
    if (!params) return;
    const body = parse(CancelBody, req.body, res);
    if (!body) return;
    res.json({ request: logistics().cancelRequest(params.requestId, body.reason) });
  });

  /* ───── Agent 3: Supplier Discovery ───── */

  router.put('/suppliers/:supplierId/stock', ...guarded, (req, res) => {
    const params = parse(SupplierParams, req.params, res);
    if (!params) return;
    const body = parse(StockBody, req.body, res);
    if (!body) return;
    res.json({ row: logistics().updateStock(params.supplierId, body.item_id, body.on_hand) });
  });

  /* ───── Agent 4: Routing ───── */

  router.get('/routes', readLimit, (req, res) => {
    const query = parse(RouteQuery, req.query, res);
    if (!query) return;
    res.json(logistics().compareRoute(query.from, query.to, { floodCapable: query.flood_capable === 'true', aversion: query.aversion }));
  });

  /* ───── Agent 1: infrastructure incidents (gap #1) ───── */

  router.post('/incidents', ...guarded, (req, res) => {
    const body = parse(IncidentBody, req.body, res);
    if (!body) return;
    res.status(201).json({ incident: logistics().reportIncident({ ...body, source: 'operator' }) });
  });

  router.post('/incidents/:incidentId/resolve', ...guarded, (req, res) => {
    const params = parse(IncidentParams, req.params, res);
    if (!params) return;
    res.json({ incident: logistics().resolveIncident(params.incidentId) });
  });

  /* ───── Agent 7: Coordinator (plans, approvals, exceptions) ───── */

  router.post('/plan', modelLimit, ...operator, async (_req, res) => {
    res.json({ plan: await logistics().plan('operator') });
  });

  router.post('/trips/:tripId/approve', ...guarded, (req, res) => {
    const params = parse(TripParams, req.params, res);
    if (!params) return;
    res.json({ trip: logistics().approveTrip(params.tripId, operatorOf(res)) });
  });

  router.post('/trips/:tripId/reject', ...guarded, (req, res) => {
    const params = parse(TripParams, req.params, res);
    if (!params) return;
    const body = parse(RejectBody, req.body, res);
    if (!body) return;
    res.json({ trip: logistics().rejectTrip(params.tripId, operatorOf(res), body.reason) });
  });

  router.post('/trips/:tripId/dispatch', ...guarded, (req, res) => {
    const params = parse(TripParams, req.params, res);
    if (!params) return;
    res.json({ trip: logistics().dispatchTrip(params.tripId) });
  });

  /* ───── Agent 5: Fleet exceptions ───── */

  router.post('/vehicles/:vehicleId/breakdown', ...guarded, (req, res) => {
    const params = parse(VehicleParams, req.params, res);
    if (!params) return;
    res.json(logistics().breakdown(params.vehicleId));
  });

  router.post('/vehicles/:vehicleId/repair', ...guarded, (req, res) => {
    const params = parse(VehicleParams, req.params, res);
    if (!params) return;
    res.json({ vehicle: logistics().repair(params.vehicleId) });
  });

  /* ───── Agent 6: Delivery confirmation (gap #2: short deliveries are re-queued) ───── */

  router.post('/deliveries/:deliveryId/short', ...guarded, (req, res) => {
    const params = parse(DeliveryParams, req.params, res);
    if (!params) return;
    const body = parse(ShortBody, req.body, res);
    if (!body) return;
    res.json(logistics().reportShortDelivery(params.deliveryId, body.received, body.note));
  });

  return router;
}
