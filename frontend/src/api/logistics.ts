/** Logistics contract served in `snapshot.logistics` (mirrors backend/src/domain/logistics.ts). */

export type Criticality = 'life_saving' | 'essential' | 'support';

export interface Product {
  item_id: string;
  name: string;
  category: 'water' | 'food' | 'medical' | 'shelter' | 'hygiene' | 'general';
  unit: string;
  unit_weight_kg: number;
  unit_volume_l: number;
  cold_chain: boolean;
  criticality: Criticality;
}

export interface Supplier {
  supplier_id: string;
  site_id: string;
  name: string;
  node_id: string;
  lat: number;
  lng: number;
  status: 'active' | 'offline';
  cold_storage: boolean;
  power: 'on' | 'outage';
  lead_time_min: number;
}

export interface InventoryRow {
  supplier_id: string;
  item_id: string;
  on_hand: number;
  reserved: number;
  unit_cost: number;
  updated_at: string;
}

export type VehicleType = 'van' | 'truck' | 'reefer_van' | 'high_clearance';
export type VehicleStatus = 'available' | 'assigned' | 'en_route' | 'broken_down' | 'offline';

export interface Vehicle {
  vehicle_id: string;
  call_sign: string;
  type: VehicleType;
  capacity_kg: number;
  capacity_l: number;
  cold_chain: boolean;
  flood_capable: boolean;
  status: VehicleStatus;
  node_id: string;
  lat: number;
  lng: number;
  home_node_id: string;
  trip_id: string | null;
  odometer_km: number;
  updated_at: string;
}

export interface RoadNode {
  node_id: string;
  lat: number;
  lng: number;
  site_id: string | null;
  label: string | null;
}

export interface Road {
  edge_id: string;
  from: string;
  to: string;
  road_class: 'arterial' | 'local' | 'bridge';
  status: 'open' | 'closed';
  risk: number;
  risk_unverified: boolean;
  flooded: boolean;
  closure_reason: string | null;
  distance_m: number;
}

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

export type RequestStatus = 'open' | 'in_progress' | 'fulfilled' | 'partially_fulfilled' | 'cancelled';
export type PriorityBand = 'P1' | 'P2' | 'P3' | 'P4';

export interface RequestLine {
  item_id: string;
  requested: number;
  allocated: number;
  delivered: number;
  requeued: number;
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
  requirement: { weight_kg: number; volume_l: number; cold_chain: boolean; life_saving: boolean; vehicle_loads: number };
  outstanding_units: number;
  assessed_at: string;
}

export interface ReliefRequest {
  request_id: string;
  facility_id: string;
  lines: RequestLine[];
  created_at: string;
  deadline: string;
  status: RequestStatus;
  source: 'seed' | 'operator' | 'report' | 'deficit';
  parent_request_id: string | null;
  boost: number;
  note: string | null;
  population: number;
  priority: PriorityAssessment | null;
}

export interface RouteLeg {
  from_node: string;
  to_node: string;
  node_path: string[];
  edge_ids: string[];
  distance_m: number;
  duration_s: number;
  max_risk: number;
  uses_flooded: boolean;
  uses_unverified: boolean;
}

export interface Stop {
  stop_id: string;
  kind: 'pickup' | 'drop';
  node_id: string;
  site_id: string;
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
  progress_s: number;
  reroutes: number;
  notes: string[];
}

export interface Route {
  node_path: string[];
  edge_ids: string[];
  distance_m: number;
  duration_s: number;
  max_risk: number;
  risk_exposure: number;
  uses_flooded: boolean;
  uses_unverified: boolean;
  cost: number;
  expanded: number;
}

export type RouteProfile = 'fastest' | 'balanced' | 'safest';

export interface RouteComparison {
  from: string;
  to: string;
  flood_capable: boolean;
  chosen: (Route & { weights: { time: number; distance: number; risk: number } }) | null;
  profiles: { profile: RouteProfile; route: Route }[];
  dijkstra_expanded: number | null;
  graph_version: number;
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
    /** Driving seconds a greedy dispatcher would need for the same trips. */
    baseline: number | null;
    note: string | null;
  };
  summary: string;
  explanation: string | null;
  explained_by: 'gemini' | 'huggingface' | 'template' | null;
}

export interface SupplyOrder {
  order_id: string;
  idempotency_key: string;
  trip_id: string;
  supplier_id: string;
  lines: { item_id: string; quantity: number; request_id: string; unit_cost: number }[];
  status: 'reserved' | 'picked_up' | 'delivered' | 'partially_delivered' | 'cancelled';
  total_cost: number;
  created_at: string;
  updated_at: string;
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

export type LogisticsAgentId = 'demand-priority' | 'supplier' | 'routing' | 'fleet' | 'procurement' | 'coordinator';

export interface AgentRunRecord {
  run_id: string;
  agent: LogisticsAgentId | 'weather-hazard';
  trigger: string;
  correlation_id: string | null;
  started_at: string;
  duration_ms: number;
  status: 'ok' | 'partial' | 'failed';
  summary: string;
  facts: string[];
  state_version: number;
}

export interface Allocation {
  request_id: string;
  facility_id: string;
  item_id: string;
  supplier_id: string;
  quantity: number;
  cold_chain: boolean;
  eta_s: number;
}

export interface Sourcing {
  at: string;
  allocations: Allocation[];
  unmet: UnmetLine[];
  rationed: { item_id: string; demand: number; supply: number; fill_rate: number }[];
  split_lines: number;
}

export interface Escalation {
  escalation_id: string;
  rule: 'approval_required' | 'unmet_p1' | 'route_blocked' | 'breakdown' | 'stale_plan';
  detail: string;
  ref_id: string | null;
  at: string;
}

export interface CoordinatorState {
  escalations: Escalation[];
  holds: { facility_id: string; until: string; reason: string }[];
  planning: boolean;
  next_plan_at: string | null;
}

export interface LogisticsSnapshot {
  region_id: string;
  version: number;
  settings: { sim_speedup: number; auto_dispatch: boolean; approval_risk_threshold: number; solver: string };
  catalog: Product[];
  network: { graph_version: number; nodes: RoadNode[]; roads: Road[] };
  suppliers: Supplier[];
  inventory: InventoryRow[];
  vehicles: Vehicle[];
  requests: ReliefRequest[];
  incidents: Incident[];
  trips: Trip[];
  plans: Plan[];
  orders: SupplyOrder[];
  deliveries: DeliveryRecord[];
  sourcing: Sourcing | null;
  coordinator: CoordinatorState;
  agent_runs: Partial<Record<LogisticsAgentId, AgentRunRecord[]>>;
}

export interface ValidationIssue {
  field: string;
  message: string;
  severity: 'error' | 'warning';
}

export interface ReportDraft {
  facility_id: string | null;
  items: { item_id: string; quantity: number }[];
  deadline_hours: number | null;
  urgency: 'critical' | 'high' | 'medium' | 'low';
  notes: string;
  parsed_by: 'gemini' | 'huggingface' | 'rules';
  model: string | null;
  issues: ValidationIssue[];
  dropped: string[];
}

export interface RequestInput {
  facility_id: string;
  items: { item_id: string; quantity: number }[];
  deadline_hours: number;
  note?: string;
}
