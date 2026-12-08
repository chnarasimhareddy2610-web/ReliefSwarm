import { Coordinator, type Escalation } from '../agents/coordinator/coordinator.ts';
import { DemandAgent, type HazardLookup } from '../agents/demand/demandAgent.ts';
import type { ReportDraft } from '../agents/demand/reportParser.ts';
import type { ValidationIssue } from '../agents/demand/validation.ts';
import { FleetAgent } from '../agents/fleet/fleetAgent.ts';
import type { CvrpSolver } from '../agents/fleet/solvers.ts';
import { ProcurementAgent } from '../agents/procurement/procurementAgent.ts';
import { RoutingAgent, type RouteComparison } from '../agents/routing/routingAgent.ts';
import type { SourcingResult } from '../agents/supplier/sourcing.ts';
import { SupplierAgent, type TravelTime } from '../agents/supplier/supplierAgent.ts';
import { InfrastructureMonitor, type IncidentInput } from '../agents/weather/infrastructure.ts';
import { AgentLog, type AgentId, type AgentRunRecord } from '../core/agentLog.ts';
import type { EventBus } from '../core/eventBus.ts';
import type { Logger } from '../core/logger.ts';
import type {
  DeliveryRecord,
  Incident,
  InventoryRow,
  Plan,
  PriorityAssessment,
  Product,
  ReliefRequest,
  RoadEdge,
  RoadNode,
  Supplier,
  SupplyOrder,
  Trip,
  Vehicle,
} from '../domain/logistics.ts';
import type { Region, SiteAssessment } from '../domain/types.ts';
import { PRODUCTS } from '../logistics/catalog.ts';
import { buildScenario } from '../logistics/scenario.ts';
import { LogisticsStore } from '../logistics/store.ts';
import type { LlmRouter } from '../providers/llm.ts';

export interface LogisticsSettings {
  seed: number;
  simSpeedup: number;
  autoDispatch: boolean;
  approvalRiskThreshold: number;
}

/** One road per physical segment (the "A" carriageway), with the state routing uses. */
export type RoadView = Pick<
  RoadEdge,
  'edge_id' | 'from' | 'to' | 'road_class' | 'status' | 'risk' | 'risk_unverified' | 'flooded' | 'closure_reason' | 'distance_m'
>;

export interface RankedRequest extends ReliefRequest {
  priority: PriorityAssessment | null;
}

export interface LogisticsSnapshot {
  region_id: string;
  version: number;
  settings: { sim_speedup: number; auto_dispatch: boolean; approval_risk_threshold: number; solver: string };
  catalog: readonly Product[];
  network: { graph_version: number; nodes: RoadNode[]; roads: RoadView[] };
  suppliers: Supplier[];
  inventory: InventoryRow[];
  vehicles: Vehicle[];
  requests: RankedRequest[];
  incidents: Incident[];
  trips: Trip[];
  plans: Plan[];
  orders: SupplyOrder[];
  deliveries: DeliveryRecord[];
  /** Latest sourcing decision (Agent 3): who supplies what, and what cannot be met. */
  sourcing: (SourcingResult & { at: string }) | null;
  coordinator: {
    escalations: readonly Escalation[];
    holds: { facility_id: string; until: string; reason: string }[];
    planning: boolean;
    next_plan_at: string | null;
  };
  agent_runs: Partial<Record<AgentId, AgentRunRecord[]>>;
}

const RUNS_IN_SNAPSHOT = 6;
const DELIVERIES_IN_SNAPSHOT = 80;
const TRIPS_IN_SNAPSHOT = 60;
const TICK_MS = 2000;
const REPLAN_DEBOUNCE_MS = 1200;

interface RegionRuntime {
  store: LogisticsStore;
  coordinator: Coordinator;
  sourcing: (SourcingResult & { at: string }) | null;
}

/**
 * Runtime for agents 2–7: one logistics store and coordinator per region
 * (built lazily from the seeded scenario). Operator commands go to the right
 * agent; whenever the world changes, the coordinator re-plans (debounced),
 * and a clock moves dispatched vehicles.
 */
export class LogisticsService {
  readonly log = new AgentLog();
  /** Agents that are implemented and running (the roster shows the rest as planned). */
  readonly liveAgents: ReadonlySet<AgentId> = new Set<AgentId>(['demand-priority', 'supplier', 'routing', 'fleet', 'procurement', 'coordinator']);
  readonly demand: DemandAgent;
  readonly infrastructure: InfrastructureMonitor;
  readonly supplier: SupplierAgent;
  readonly routing: RoutingAgent;
  readonly fleet: FleetAgent;
  readonly procurement: ProcurementAgent;
  readonly settings: LogisticsSettings;
  readonly #bus: EventBus;
  readonly #llm: LlmRouter | null;
  readonly #logger: Logger | null;
  readonly #runtimes = new Map<string, RegionRuntime>();
  readonly #region: () => Region;
  readonly #assessments: () => SiteAssessment[] | null;
  readonly #now: () => Date;
  readonly #autoPlan: boolean;
  #onChange: () => void = () => {};
  #timer: NodeJS.Timeout | null = null;
  #replanTimer: NodeJS.Timeout | null = null;
  #replanAt: Date | null = null;

  constructor(options: {
    bus: EventBus;
    llm: LlmRouter | null;
    solver: CvrpSolver;
    settings: LogisticsSettings;
    /** Current operating region (owned by OperationsService). */
    region: () => Region;
    /** Latest hazard assessments for the current region, or null if none yet. */
    assessments: () => SiteAssessment[] | null;
    logger?: Logger;
    /** Re-plan automatically after changes (off in unit tests that drive planning by hand). */
    autoPlan?: boolean;
    now?: () => Date;
  }) {
    this.settings = options.settings;
    this.#bus = options.bus;
    this.#llm = options.llm;
    this.#logger = options.logger ?? null;
    this.#region = options.region;
    this.#assessments = options.assessments;
    this.#now = options.now ?? (() => new Date());
    this.#autoPlan = options.autoPlan ?? true;
    this.demand = new DemandAgent({ bus: options.bus, log: this.log, llm: options.llm, now: this.#now });
    this.routing = new RoutingAgent({ log: this.log, now: this.#now });
    this.supplier = new SupplierAgent({ bus: options.bus, log: this.log, now: this.#now });
    this.fleet = new FleetAgent({ bus: options.bus, log: this.log, solver: options.solver, now: this.#now });
    this.procurement = new ProcurementAgent({ bus: options.bus, log: this.log, demand: this.demand, now: this.#now });
    this.infrastructure = new InfrastructureMonitor({ bus: options.bus, store: () => this.store(), now: this.#now });
  }

  /** Called when state changed without a bus event (vehicle movement), so live views refresh. */
  onChange(listener: () => void): void {
    this.#onChange = listener;
  }

  /** Starts the simulation clock (long-running server only). */
  start(): void {
    this.#timer ??= setInterval(() => this.tick(), TICK_MS);
    this.#timer.unref();
    this.store();
  }

  stop(): void {
    if (this.#timer) clearInterval(this.#timer);
    if (this.#replanTimer) clearTimeout(this.#replanTimer);
    this.#timer = null;
    this.#replanTimer = null;
  }

  /** The store for the current region, created on first use. */
  store(): LogisticsStore {
    return this.#runtime().store;
  }

  /** Called after every weather scan: road risk first, then urgency (hazard is a priority factor). */
  onHazardScan(region: Region, assessments: SiteAssessment[]): void {
    if (region.region_id !== this.#region().region_id) return;
    this.store();
    const changed = this.infrastructure.applyHazard(assessments, region);
    this.rank('hazard');
    if (changed.length > 0) this.requestPlan('hazard');
  }

  /** Re-ranks demand and previews sourcing, so the operator sees the effect of a change at once. */
  rank(trigger: string) {
    const runtime = this.#runtime();
    const ranked = this.demand.assess(runtime.store, this.#region(), this.#hazardLookup(), trigger);
    const open = ranked.filter((r) => r.priority.outstanding_units > 0);
    const sourcing = this.supplier.source(runtime.store, open, this.travelTime(), trigger);
    runtime.sourcing = { ...sourcing, at: this.#now().toISOString() };
    return { ranked: open, sourcing };
  }

  /** Drive times on the live road network (Agent 4), for sourcing and fleet decisions. */
  travelTime(floodCapable = true): TravelTime {
    return this.routing.travelTime(this.store(), floodCapable);
  }

  /* ───────── Coordinator ───────── */

  async plan(trigger: string): Promise<Plan> {
    this.tick();
    const runtime = this.#runtime();
    const plan = await runtime.coordinator.plan(runtime.store, this.#region(), this.#hazardLookup(), trigger);
    this.rank('plan');
    return plan;
  }

  /** Debounced re-plan after a change; bursts of changes produce one plan. */
  requestPlan(reason: string): void {
    if (!this.#autoPlan) return;
    if (this.#replanTimer) clearTimeout(this.#replanTimer);
    this.#replanAt = new Date(this.#now().getTime() + REPLAN_DEBOUNCE_MS);
    this.#replanTimer = setTimeout(() => {
      this.#replanTimer = null;
      this.#replanAt = null;
      this.plan(reason).catch((error: unknown) =>
        this.#logger?.warn('automatic re-plan failed', { reason, error: error instanceof Error ? error.message : String(error) }),
      );
    }, REPLAN_DEBOUNCE_MS);
    this.#replanTimer.unref();
  }

  approveTrip(tripId: string, by: string): Trip {
    this.tick();
    const runtime = this.#runtime();
    return runtime.coordinator.approve(runtime.store, tripId, by);
  }

  dispatchTrip(tripId: string): Trip {
    this.tick();
    const runtime = this.#runtime();
    return runtime.coordinator.dispatch(runtime.store, tripId);
  }

  rejectTrip(tripId: string, by: string, reason: string): Trip {
    const runtime = this.#runtime();
    const trip = runtime.coordinator.reject(runtime.store, tripId, by, reason);
    this.rank('rejection');
    this.requestPlan('rejection');
    return trip;
  }

  breakdown(vehicleId: string) {
    this.tick();
    const runtime = this.#runtime();
    const result = runtime.coordinator.breakdown(runtime.store, vehicleId);
    this.rank('breakdown');
    this.requestPlan('breakdown');
    return result;
  }

  repair(vehicleId: string): Vehicle {
    const vehicle = this.fleet.repair(this.store(), vehicleId);
    this.requestPlan('repair');
    return vehicle;
  }

  reportShortDelivery(deliveryId: string, received: number, note: string) {
    const result = this.procurement.reportShortDelivery(this.store(), deliveryId, received, note);
    this.rank('short delivery');
    this.requestPlan('short delivery');
    return result;
  }

  /** Advances vehicles by the real time elapsed × SIM_SPEEDUP. Safe to call often (lazy clock). */
  tick(): void {
    const runtime = this.#runtime();
    const version = runtime.store.version;
    const { moved, freedVehicle } = runtime.coordinator.tick(runtime.store);
    if (runtime.store.version !== version) this.rank('delivery');
    // A vehicle coming free only matters if the last plan left goods behind for want of one.
    if (freedVehicle && runtime.store.plans[0]?.unmet.some((u) => u.reason === 'no_vehicle' || u.reason === 'capacity')) this.requestPlan('vehicle free');
    if (moved) this.#onChange();
  }

  /* ───────── Demand, supply, routing, incidents ───────── */

  createRequest(raw: unknown, source: 'operator' | 'report'): { request: ReliefRequest; warnings: ValidationIssue[] } {
    const result = this.demand.createRequest(this.store(), this.#region(), raw, source);
    this.rank('request');
    this.requestPlan('new request');
    return result;
  }

  cancelRequest(requestId: string, reason: string): ReliefRequest {
    const request = this.demand.cancelRequest(this.store(), requestId, reason);
    this.rank('request');
    return request;
  }

  parseReport(text: string): Promise<ReportDraft> {
    return this.demand.parseReport(this.store(), this.#region(), text);
  }

  updateStock(supplierId: string, itemId: string, onHand: number) {
    const row = this.supplier.updateStock(this.store(), supplierId, itemId, onHand);
    this.rank('inventory');
    this.requestPlan('stock count');
    return row;
  }

  compareRoute(from: string, to: string, options: { floodCapable: boolean; aversion: number }): RouteComparison {
    return this.routing.compare(this.store(), from, to, options);
  }

  reportIncident(input: IncidentInput): Incident {
    this.tick();
    const incident = this.infrastructure.report(input);
    this.rank('incident');
    // Re-route moving vehicles straight away, then re-plan what is waiting.
    this.tick();
    this.requestPlan('incident');
    return incident;
  }

  resolveIncident(incidentId: string): Incident {
    const incident = this.infrastructure.resolve(incidentId);
    this.rank('incident');
    this.requestPlan('incident resolved');
    return incident;
  }

  snapshot(): LogisticsSnapshot {
    const runtime = this.#runtime();
    const store = runtime.store;
    const requests: RankedRequest[] = [...store.requests.values()].map((r) => ({ ...r, priority: store.priorities.get(r.request_id) ?? null }));
    requests.sort((a, b) => (b.priority?.score ?? -1) - (a.priority?.score ?? -1) || a.request_id.localeCompare(b.request_id));
    const agentIds: AgentId[] = ['demand-priority', 'supplier', 'routing', 'fleet', 'procurement', 'coordinator'];
    return {
      region_id: store.region_id,
      version: store.version,
      settings: {
        sim_speedup: this.settings.simSpeedup,
        auto_dispatch: this.settings.autoDispatch,
        approval_risk_threshold: this.settings.approvalRiskThreshold,
        solver: this.fleet.solverName,
      },
      catalog: PRODUCTS,
      network: {
        graph_version: store.network.graph_version,
        nodes: store.network.nodes,
        roads: store.network.edges
          .filter((e) => !e.edge_id.endsWith('B'))
          .map(({ edge_id, from, to, road_class, status, risk, risk_unverified, flooded, closure_reason, distance_m }) => ({
            edge_id,
            from,
            to,
            road_class,
            status,
            risk,
            risk_unverified,
            flooded,
            closure_reason,
            distance_m,
          })),
      },
      suppliers: [...store.suppliers.values()],
      inventory: store.inventory(),
      vehicles: [...store.vehicles.values()],
      requests,
      incidents: [...store.incidents.values()].sort((a, b) => b.reported_at.localeCompare(a.reported_at)),
      trips: [...store.trips.values()].sort((a, b) => b.trip_id.localeCompare(a.trip_id)).slice(0, TRIPS_IN_SNAPSHOT),
      plans: store.plans,
      orders: [...store.orders.values()].sort((a, b) => b.order_id.localeCompare(a.order_id)),
      deliveries: store.deliveries.slice(0, DELIVERIES_IN_SNAPSHOT),
      sourcing: runtime.sourcing,
      coordinator: {
        escalations: runtime.coordinator.escalations,
        holds: runtime.coordinator.holds,
        planning: false,
        next_plan_at: this.#replanAt?.toISOString() ?? null,
      },
      agent_runs: Object.fromEntries(agentIds.map((id) => [id, this.log.recent(id).slice(0, RUNS_IN_SNAPSHOT)])),
    };
  }

  #runtime(): RegionRuntime {
    const region = this.#region();
    let runtime = this.#runtimes.get(region.region_id);
    if (!runtime) {
      const store = new LogisticsStore(region.region_id, buildScenario(region, this.settings.seed, this.#now()));
      const coordinator = new Coordinator({
        bus: this.#bus,
        log: this.log,
        agents: { demand: this.demand, supplier: this.supplier, routing: this.routing, fleet: this.fleet, procurement: this.procurement },
        settings: this.settings,
        llm: this.#llm,
        now: this.#now,
      });
      runtime = { store, coordinator, sourcing: null };
      this.#runtimes.set(region.region_id, runtime);
      const assessments = this.#assessments();
      if (assessments) this.infrastructure.applyHazard(assessments, region);
      this.rank('startup');
      this.requestPlan('startup');
    }
    return runtime;
  }

  #hazardLookup(): HazardLookup {
    const bySite = new Map((this.#assessments() ?? []).map((a) => [a.site_id, { level: a.level, score: a.score }]));
    return (siteId) => bySite.get(siteId) ?? null;
  }
}
