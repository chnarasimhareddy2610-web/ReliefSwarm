/**
 * Logistics domain shared by agents 2–7: catalogue, suppliers and stock,
 * fleet, road network, relief requests, plans, orders and incidents.
 * Plain serialisable data only; behaviour lives in the agents and services.
 */

/* ───────────── Catalogue ───────────── */

export type ItemCategory = 'water' | 'food' | 'medical' | 'shelter' | 'hygiene' | 'general';
/** How directly an item keeps someone alive. Drives priority and escalation rules. */
export type Criticality = 'life_saving' | 'essential' | 'support';

export interface Product {
  item_id: string;
  name: string;
  category: ItemCategory;
  unit: string;
  unit_weight_kg: number;
  unit_volume_l: number;
  /** Must travel in a refrigerated vehicle and be stored with power (gap #3). */
  cold_chain: boolean;
  criticality: Criticality;
}

/* ───────────── Suppliers and inventory ───────────── */

export type SupplierStatus = 'active' | 'offline';

export interface Supplier {
  supplier_id: string;
  /** The monitored site this supplier operates from. */
  site_id: string;
  name: string;
  node_id: string;
  lat: number;
  lng: number;
  status: SupplierStatus;
  /** Whether the site has refrigerated storage at all. */
  cold_storage: boolean;
  /** Mains power. Without it, refrigerated stock is unusable (gap #1 + #3). */
  power: 'on' | 'outage';
  /** Minutes from order to loading-bay readiness. */
  lead_time_min: number;
}

export interface InventoryRow {
  supplier_id: string;
  item_id: string;
  on_hand: number;
  /** Units promised to active orders but not yet picked up. */
  reserved: number;
  unit_cost: number;
  updated_at: string;
}

/* ───────────── Fleet ───────────── */

export type VehicleType = 'van' | 'truck' | 'reefer_van' | 'high_clearance';
export type VehicleStatus = 'available' | 'assigned' | 'en_route' | 'broken_down' | 'offline';

export interface Vehicle {
  vehicle_id: string;
  call_sign: string;
  type: VehicleType;
  capacity_kg: number;
  capacity_l: number;
  cold_chain: boolean;
  /** Can drive through shallow flood water (high ground clearance). */
  flood_capable: boolean;
  status: VehicleStatus;
  /** Last graph node reached (or the node it is parked at). */
  node_id: string;
  lat: number;
  lng: number;
  home_node_id: string;
  trip_id: string | null;
  odometer_km: number;
  updated_at: string;
}

/* ───────────── Road network ───────────── */

export type RoadClass = 'arterial' | 'local' | 'bridge';
export type EdgeStatus = 'open' | 'closed';

export interface RoadNode {
  node_id: string;
  lat: number;
  lng: number;
  /** Set when the node is a monitored site (depot, camp, warehouse…). */
  site_id: string | null;
  label: string | null;
}

export interface RoadEdge {
  edge_id: string;
  from: string;
  to: string;
  distance_m: number;
  /** Free-flow travel time in seconds. */
  travel_time_s: number;
  road_class: RoadClass;
  status: EdgeStatus;
  /** 0–10 disaster risk, derived from Agent 1 assessments near the edge. */
  risk: number;
  /** True when the nearest hazard data is missing: unknown is never assumed safe. */
  risk_unverified: boolean;
  /** Standing water likely: only flood-capable vehicles may use it. */
  flooded: boolean;
  closure_reason: string | null;
  /** Edge id of the opposite direction, so closures apply to both carriageways. */
  twin_id: string | null;
}

export interface RoadNetwork {
  graph_version: number;
  nodes: RoadNode[];
  edges: RoadEdge[];
}

/* ───────────── Infrastructure incidents (gap #1) ───────────── */

export const INCIDENT_KINDS = ['road_closure', 'bridge_collapse', 'debris', 'power_outage', 'facility_damage'] as const;
export type IncidentKind = (typeof INCIDENT_KINDS)[number];

export interface Incident {
  incident_id: string;
  kind: IncidentKind;
  target: { type: 'edge'; edge_id: string } | { type: 'site'; site_id: string };
  label: string;
  note: string | null;
  severity: 'moderate' | 'major';
  source: 'operator' | 'simulation';
  status: 'active' | 'resolved';
  reported_at: string;
  resolved_at: string | null;
}

/* ───────────── Demand ───────────── */

export type RequestStatus = 'open' | 'in_progress' | 'fulfilled' | 'partially_fulfilled' | 'cancelled';
export type RequestSource = 'seed' | 'operator' | 'report' | 'deficit';
export type PriorityBand = 'P1' | 'P2' | 'P3' | 'P4';

export interface RequestLine {
  item_id: string;
  requested: number;
  /** Units on active (not yet delivered) orders. */
  allocated: number;
  delivered: number;
  /** Units moved to a child deficit request after a partial delivery (gap #2). */
  requeued: number;
}

export interface ReliefRequest {
  request_id: string;
  facility_id: string;
  lines: RequestLine[];
  created_at: string;
  deadline: string;
  status: RequestStatus;
  source: RequestSource;
  /** For deficit re-queues: the request whose shortfall this carries (gap #2). */
  parent_request_id: string | null;
  /** Extra priority points carried by re-queued deficits. */
  boost: number;
  note: string | null;
  /** People served, from the facility; used for per-capita urgency. */
  population: number;
}

export interface PriorityContribution {
  code: 'criticality' | 'facility' | 'hazard' | 'deadline' | 'population' | 'waiting' | 'requeue';
  label: string;
  points: number;
  detail: string;
}

export interface PriorityAssessment {
  request_id: string;
  score: number;
  band: PriorityBand;
  contributions: PriorityContribution[];
  /** Load the outstanding quantities represent. */
  requirement: { weight_kg: number; volume_l: number; cold_chain: boolean; life_saving: boolean; vehicle_loads: number };
  outstanding_units: number;
  assessed_at: string;
}

/* ───────────── Planning ───────────── */

export interface RouteLeg {
  from_node: string;
  to_node: string;
  node_path: string[];
  edge_ids: string[];
  distance_m: number;
  duration_s: number;
  /** Highest edge risk on the leg (0–10). */
  max_risk: number;
  uses_flooded: boolean;
  uses_unverified: boolean;
}

export interface Stop {
  stop_id: string;
  kind: 'pickup' | 'drop';
  node_id: string;
  site_id: string;
  /** Supplier for pickups, request for drops. */
  ref_id: string;
  items: { item_id: string; quantity: number; request_id: string; supplier_id: string }[];
  status: 'pending' | 'done' | 'skipped';
  eta: string | null;
  completed_at: string | null;
}

export type TripStatus = 'proposed' | 'awaiting_approval' | 'dispatched' | 'in_transit' | 'completed' | 'held' | 'cancelled' | 'failed';

export interface ApprovalReason {
  rule: 'route_risk' | 'partial_life_critical' | 'vehicle_contention' | 'unverified_route' | 'no_route';
  detail: string;
}

export interface Trip {
  trip_id: string;
  plan_id: string;
  vehicle_id: string;
  stops: Stop[];
  legs: RouteLeg[];
  status: TripStatus;
  load_kg: number;
  load_l: number;
  cold_chain: boolean;
  distance_m: number;
  duration_s: number;
  max_risk: number;
  approval: { required: boolean; reasons: ApprovalReason[]; decided_by: string | null; decided_at: string | null; decision: 'approved' | 'rejected' | null };
  created_at: string;
  dispatched_at: string | null;
  completed_at: string | null;
  /** Monotonic progress along all legs, in real-world seconds of driving. */
  progress_s: number;
  reroutes: number;
  notes: string[];
}

export interface UnmetLine {
  request_id: string;
  facility_id: string;
  item_id: string;
  quantity: number;
  reason: 'no_stock' | 'no_route' | 'no_vehicle' | 'cold_chain_unavailable' | 'facility_unreachable' | 'capacity' | 'operator_hold';
  detail: string;
}

export interface Plan {
  plan_id: string;
  created_at: string;
  trigger: string;
  trip_ids: string[];
  unmet: UnmetLine[];
  solver: {
    name: 'or-tools' | 'savings-2opt' | 'baseline-greedy';
    status: 'optimal' | 'feasible' | 'fallback' | 'empty';
    runtime_ms: number;
    objective: number | null;
    /** Driving seconds a greedy nearest-stop dispatcher would need for the same trips. */
    baseline: number | null;
    note: string | null;
  };
  summary: string;
  explanation: string | null;
  explained_by: 'gemini' | 'huggingface' | 'template' | null;
}

export type OrderStatus = 'reserved' | 'picked_up' | 'delivered' | 'partially_delivered' | 'cancelled';

/** A purchase/reservation against one supplier for one trip (Agent 6). */
export interface SupplyOrder {
  order_id: string;
  /** Deterministic key (trip + supplier), so a retried dispatch reserves exactly once. */
  idempotency_key: string;
  trip_id: string;
  supplier_id: string;
  lines: { item_id: string; quantity: number; request_id: string; unit_cost: number }[];
  status: OrderStatus;
  total_cost: number;
  created_at: string;
  updated_at: string;
  /** Plain-language instruction sent to the (simulated) driver. */
  driver_instruction: string;
  dry_run: true;
}

export interface DeliveryRecord {
  delivery_id: string;
  trip_id: string;
  request_id: string;
  facility_id: string;
  item_id: string;
  expected: number;
  delivered: number;
  outcome: 'delivered' | 'partial' | 'failed';
  proof_token: string;
  at: string;
  note: string | null;
}
