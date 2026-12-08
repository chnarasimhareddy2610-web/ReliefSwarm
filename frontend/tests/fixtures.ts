import type { LogisticsSnapshot, Trip } from '../src/api/logistics';
import type { Snapshot } from '../src/api/types';

const T = '2026-12-08T10:00:00.000Z';

/** A small, realistic snapshot: one severe site with an open alert, one normal site. */
export function makeSnapshot(overrides: Partial<Snapshot> = {}): Snapshot {
  return {
    generated_at: T,
    settings: { region_id: 'hyderabad', mode: 'simulation' },
    region: {
      region_id: 'hyderabad',
      name: 'Hyderabad (synthetic sites)',
      description: 'Test region',
      synthetic: true,
      georeference: 'exact',
      source: { label: 'Synthetic' },
      center: { lat: 17.39, lng: 78.48 },
      sites: [
        { site_id: 'HYD-DEP-01', name: 'Central Relief Depot', kind: 'depot', lat: 17.44, lng: 78.5 },
        { site_id: 'HYD-CMP-01', name: 'Relief Camp 01', kind: 'camp', lat: 17.37, lng: 78.5, demand: 1200, area: 'Malakpet' },
      ],
    },
    regions: [{ region_id: 'hyderabad', name: 'Hyderabad (synthetic sites)', synthetic: true }],
    weather: {
      region_id: 'hyderabad',
      mode: 'simulation',
      assessments: [
        {
          site_id: 'HYD-CMP-01',
          level: 'severe',
          score: 88,
          factors: [{ code: 'rain_intensity', level: 'severe', value: 74, unit: 'mm/h', detail: '74 mm in one hour expected' }],
          data_quality: 'simulated',
          assessed_at: T,
          previous_level: 'normal',
          trend: 'rising',
          hold: null,
        },
        {
          site_id: 'HYD-DEP-01',
          level: 'normal',
          score: 4,
          factors: [],
          data_quality: 'simulated',
          assessed_at: T,
          previous_level: null,
          trend: 'new',
          hold: null,
        },
      ],
      observations: [],
      river: [],
      nearby_hazards: [],
      alerts: [
        {
          alert_id: '6f1c3a52-6a43-4d55-9d0b-1f2f6a8c1e01',
          site_id: 'HYD-CMP-01',
          level: 'severe',
          status: 'active',
          message: 'Relief Camp 01 is severe',
          reasons: ['74 mm in one hour expected'],
          raised_at: T,
          updated_at: T,
          acknowledged_at: null,
          acknowledgement_note: null,
          cleared_at: null,
        },
      ],
      briefing: {
        headline: 'One site severe',
        summary: 'Cloudburst over Malakpet.',
        actions: ['Pre-position water'],
        generated_by: 'template',
        model: null,
        generated_at: T,
        note: null,
      },
      last_run: {
        run_id: 'r1',
        trigger: 'manual',
        status: 'ok',
        started_at: T,
        duration_ms: 12,
        weather_source: 'simulation',
        sites_assessed: 2,
        changes: 1,
        events_published: 3,
        notes: [],
      },
      recent_runs: [],
    },
    agents: [
      { agent_id: 'weather-hazard', name: 'Weather & Hazard', step: 1, summary: 'Monitors weather', status: 'online', last_run_at: T },
      { agent_id: 'demand-priority', name: 'Demand & Priority', step: 2, summary: 'Ranks requests', status: 'planned', last_run_at: null },
    ],
    sources: [
      {
        id: 'simulation',
        label: 'Seeded simulation',
        kind: 'simulation',
        configured: true,
        note: null,
        state: 'ok',
        calls: 1,
        failures: 0,
        last_success_at: T,
        last_error: null,
        last_latency_ms: 3,
      },
    ],
    events: [
      {
        event: {
          event_id: 'e1',
          type: 'hazard.risk_changed',
          occurred_at: T,
          source: 'weather-hazard',
          entity_id: 'HYD-CMP-01',
          payload: { from: 'normal', to: 'severe', score: 88 },
          correlation_id: 'r1',
        },
        delivered_to: 0,
      },
    ],
    simulation: { seed: 42, conditions: [], presets: [{ kind: 'cloudburst', label: 'Cloudburst', description: 'Short violent rain' }] },
    schedule: { interval_s: 600, next_scan_at: null, scanning: false },
    logistics: makeLogistics(),
    ...overrides,
  };
}

/** Logistics state: one supplier, one van, one ranked P1 request at the severe camp. */
export function makeLogistics(overrides: Partial<LogisticsSnapshot> = {}): LogisticsSnapshot {
  return {
    region_id: 'hyderabad',
    version: 3,
    settings: { sim_speedup: 30, auto_dispatch: true, approval_risk_threshold: 7, solver: 'or-tools+savings-2opt' },
    catalog: [
      {
        item_id: 'P01',
        name: 'Drinking water (1 L)',
        category: 'water',
        unit: 'bottle',
        unit_weight_kg: 1.05,
        unit_volume_l: 1.2,
        cold_chain: false,
        criticality: 'life_saving',
      },
      {
        item_id: 'P03',
        name: 'Insulin vial',
        category: 'medical',
        unit: 'vial',
        unit_weight_kg: 0.05,
        unit_volume_l: 0.1,
        cold_chain: true,
        criticality: 'life_saving',
      },
    ],
    network: {
      graph_version: 1,
      nodes: [
        { node_id: 'HYD-DEP-01', lat: 17.44, lng: 78.5, site_id: 'HYD-DEP-01', label: 'Central Relief Depot' },
        { node_id: 'HYD-CMP-01', lat: 17.37, lng: 78.5, site_id: 'HYD-CMP-01', label: 'Relief Camp 01' },
      ],
      roads: [
        {
          edge_id: 'E-001A',
          from: 'HYD-DEP-01',
          to: 'HYD-CMP-01',
          road_class: 'arterial',
          status: 'open',
          risk: 8.2,
          risk_unverified: false,
          flooded: false,
          closure_reason: null,
          distance_m: 7800,
        },
      ],
    },
    suppliers: [
      {
        supplier_id: 'SUP-01',
        site_id: 'HYD-DEP-01',
        name: 'Central Relief Depot',
        node_id: 'HYD-DEP-01',
        lat: 17.44,
        lng: 78.5,
        status: 'active',
        cold_storage: false,
        power: 'on',
        lead_time_min: 10,
      },
    ],
    inventory: [{ supplier_id: 'SUP-01', item_id: 'P01', on_hand: 3000, reserved: 0, unit_cost: 20, updated_at: T }],
    vehicles: [
      {
        vehicle_id: 'V-VAN-01',
        call_sign: 'VAN-01',
        type: 'van',
        capacity_kg: 900,
        capacity_l: 4500,
        cold_chain: false,
        flood_capable: false,
        status: 'available',
        node_id: 'HYD-DEP-01',
        lat: 17.44,
        lng: 78.5,
        home_node_id: 'HYD-DEP-01',
        trip_id: null,
        odometer_km: 0,
        updated_at: T,
      },
    ],
    requests: [
      {
        request_id: 'REQ-0001',
        facility_id: 'HYD-CMP-01',
        lines: [{ item_id: 'P01', requested: 800, allocated: 0, delivered: 0, requeued: 0 }],
        created_at: T,
        deadline: '2026-12-08T14:00:00.000Z',
        status: 'open',
        source: 'seed',
        parent_request_id: null,
        boost: 0,
        note: null,
        population: 1200,
        priority: {
          request_id: 'REQ-0001',
          score: 78,
          band: 'P1',
          contributions: [
            { code: 'criticality', label: 'Item criticality', points: 30, detail: 'Water is life-saving' },
            { code: 'hazard', label: 'Hazard at facility', points: 18, detail: 'Severe risk (88)' },
          ],
          requirement: { weight_kg: 840, volume_l: 960, cold_chain: false, life_saving: true, vehicle_loads: 1 },
          outstanding_units: 800,
          assessed_at: T,
        },
      },
    ],
    incidents: [],
    trips: [],
    plans: [],
    orders: [],
    deliveries: [],
    sourcing: {
      at: T,
      allocations: [
        { request_id: 'REQ-0001', facility_id: 'HYD-CMP-01', item_id: 'P01', supplier_id: 'SUP-01', quantity: 800, cold_chain: false, eta_s: 1500 },
      ],
      unmet: [],
      rationed: [],
      split_lines: 0,
    },
    coordinator: { escalations: [], holds: [], planning: false, next_plan_at: null },
    agent_runs: {
      'demand-priority': [
        {
          run_id: 'd1',
          agent: 'demand-priority',
          trigger: 'hazard',
          correlation_id: null,
          started_at: T,
          duration_ms: 1.2,
          status: 'ok',
          summary: 'Ranked 1 open requests: 1 P1, 0 P2.',
          facts: [],
          state_version: 3,
        },
      ],
    },
    ...overrides,
  };
}

function trip(overrides: Partial<Trip>): Trip {
  return {
    trip_id: 'TRP-0001',
    plan_id: 'PLN-0001',
    vehicle_id: 'V-VAN-01',
    stops: [
      {
        stop_id: 'TRP-0001-S1',
        kind: 'pickup',
        node_id: 'HYD-DEP-01',
        site_id: 'HYD-DEP-01',
        ref_id: 'SUP-01',
        items: [{ item_id: 'P01', quantity: 800, request_id: 'REQ-0001', supplier_id: 'SUP-01' }],
        status: 'pending',
        eta: null,
        completed_at: null,
      },
      {
        stop_id: 'TRP-0001-S2',
        kind: 'drop',
        node_id: 'HYD-CMP-01',
        site_id: 'HYD-CMP-01',
        ref_id: 'REQ-0001',
        items: [{ item_id: 'P01', quantity: 800, request_id: 'REQ-0001', supplier_id: 'SUP-01' }],
        status: 'pending',
        eta: null,
        completed_at: null,
      },
    ],
    legs: [
      {
        from_node: 'HYD-DEP-01',
        to_node: 'HYD-CMP-01',
        node_path: ['HYD-DEP-01', 'HYD-CMP-01'],
        edge_ids: ['E-001A'],
        distance_m: 7800,
        duration_s: 900,
        max_risk: 8.2,
        uses_flooded: false,
        uses_unverified: false,
      },
    ],
    status: 'awaiting_approval',
    load_kg: 840,
    load_l: 960,
    cold_chain: false,
    distance_m: 7800,
    duration_s: 1500,
    max_risk: 8.2,
    approval: {
      required: true,
      reasons: [{ rule: 'route_risk', detail: 'Route crosses a road rated 8.2/10, above the 7/10 approval threshold.' }],
      decided_by: null,
      decided_at: null,
      decision: null,
    },
    created_at: T,
    dispatched_at: null,
    completed_at: null,
    progress_s: 0,
    reroutes: 0,
    notes: [],
    ...overrides,
  };
}

/** Snapshot after a planning round: one trip held for approval, one delivered, all seven agents live. */
export function makePlannedSnapshot(): Snapshot {
  const snapshot = makeSnapshot();
  snapshot.agents = [
    ['weather-hazard', 'Weather & Hazard'],
    ['demand-priority', 'Demand & Priority'],
    ['supplier', 'Supplier Discovery'],
    ['routing', 'Routing'],
    ['fleet', 'Fleet Optimisation'],
    ['procurement', 'Procurement & Delivery'],
    ['coordinator', 'Coordinator'],
  ].map(([agent_id, name], i) => ({ agent_id: agent_id as string, name: name as string, step: i + 1, summary: '', status: 'online', last_run_at: T }));
  const logistics = snapshot.logistics;
  const delivered = trip({
    trip_id: 'TRP-0002',
    status: 'completed',
    approval: { required: false, reasons: [], decided_by: null, decided_at: null, decision: null },
    max_risk: 2,
  });
  delivered.stops = delivered.stops.map((s) => ({ ...s, status: 'done', completed_at: T }));
  logistics.trips = [trip({}), delivered];
  logistics.vehicles = [
    ...logistics.vehicles.map((v) => ({ ...v, status: 'assigned' as const, trip_id: 'TRP-0001' })),
    { ...logistics.vehicles[0]!, vehicle_id: 'V-TRK-01', call_sign: 'TRK-01', type: 'truck' as const, capacity_kg: 4000 },
  ];
  logistics.orders = [
    {
      order_id: 'ORD-0002',
      idempotency_key: 'TRP-0002:SUP-01',
      trip_id: 'TRP-0002',
      supplier_id: 'SUP-01',
      lines: [{ item_id: 'P01', quantity: 800, request_id: 'REQ-0001', unit_cost: 20 }],
      status: 'delivered',
      total_cost: 16000,
      created_at: T,
      updated_at: T,
      driver_instruction: 'Collect 800 × Drinking water (1 L) at Central Relief Depot and deliver to Relief Camp 01.',
      dry_run: true,
    },
  ];
  logistics.deliveries = [
    {
      delivery_id: 'DLV-0001',
      trip_id: 'TRP-0002',
      request_id: 'REQ-0001',
      facility_id: 'HYD-CMP-01',
      item_id: 'P01',
      expected: 800,
      delivered: 800,
      outcome: 'delivered',
      proof_token: 'a1b2c3d4e5f6',
      at: T,
      note: null,
    },
  ];
  logistics.plans = [
    {
      plan_id: 'PLN-0001',
      created_at: T,
      trigger: 'hazard',
      trip_ids: ['TRP-0001', 'TRP-0002'],
      unmet: [],
      solver: { name: 'or-tools', status: 'feasible', runtime_ms: 812, objective: 3000, baseline: 3600, note: 'Greedy baseline 60 min of driving; this plan 50 min.' },
      summary: '2 trips carrying 1,600 units; 1 needs approval.',
      explanation: 'VAN-01 takes water to Relief Camp 01 first: it is the highest-priority request.',
      explained_by: 'template',
    },
  ];
  logistics.coordinator = {
    escalations: [
      { escalation_id: 'ESC-1', rule: 'approval_required', detail: 'TRP-0001 (Relief Camp 01): route crosses a road rated 8.2/10.', ref_id: 'TRP-0001', at: T },
    ],
    holds: [],
    planning: false,
    next_plan_at: null,
  };
  return snapshot;
}
