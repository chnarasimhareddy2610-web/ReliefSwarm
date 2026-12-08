import type { InventoryRow, ReliefRequest, RoadNetwork, Supplier, Vehicle, VehicleType } from '../domain/logistics.ts';
import type { Region } from '../domain/types.ts';
import { createRandom, hashString } from '../lib/random.ts';
import { requireProduct } from './catalog.ts';
import { buildRoadNetwork } from './roadNetwork.ts';

/** Vehicle classes. Capacities are typical for Indian relief fleets; all simulated. */
export const VEHICLE_SPECS: Record<
  VehicleType,
  { label: string; capacity_kg: number; capacity_l: number; cold_chain: boolean; flood_capable: boolean; prefix: string }
> = {
  van: { label: 'Cargo van', capacity_kg: 900, capacity_l: 4500, cold_chain: false, flood_capable: false, prefix: 'VAN' },
  truck: { label: 'Light truck', capacity_kg: 4000, capacity_l: 20000, cold_chain: false, flood_capable: false, prefix: 'TRK' },
  reefer_van: { label: 'Refrigerated van', capacity_kg: 600, capacity_l: 2400, cold_chain: true, flood_capable: false, prefix: 'RFR' },
  high_clearance: { label: 'High-clearance truck', capacity_kg: 2500, capacity_l: 10000, cold_chain: false, flood_capable: true, prefix: 'HCT' },
};

interface SupplierSpec {
  site_id: string;
  cold_storage: boolean;
  lead_time_min: number;
  /** item → nominal units on hand (jittered ±10 % by seed unless `exact`). */
  stock: Record<string, number>;
}

interface FleetSpec {
  type: VehicleType;
  home_site_id: string;
  count: number;
  /** Overrides for dataset-defined fleets. */
  capacity_kg?: number;
  capacity_l?: number;
}

interface RequestSpec {
  facility_id: string;
  items: [string, number][];
  deadline_h: number;
  note?: string;
}

export interface ScenarioSpec {
  suppliers: SupplierSpec[];
  fleet: FleetSpec[];
  requests: RequestSpec[];
  exact: boolean;
}

const HYDERABAD: ScenarioSpec = {
  exact: false,
  suppliers: [
    { site_id: 'HYD-DEP-01', cold_storage: false, lead_time_min: 10, stock: { P01: 3300, P07: 120, P08: 1500, P10: 400, P11: 300, P12: 350, P13: 800 } },
    { site_id: 'HYD-WHS-01', cold_storage: false, lead_time_min: 20, stock: { P01: 2500, P08: 2000, P09: 150, P10: 600, P11: 250 } },
    { site_id: 'HYD-WHS-02', cold_storage: false, lead_time_min: 25, stock: { P01: 1800, P02: 600, P08: 900, P12: 500, P13: 1500 } },
    { site_id: 'HYD-MED-01', cold_storage: true, lead_time_min: 15, stock: { P02: 800, P03: 400, P04: 120, P05: 40, P06: 500, P07: 150 } },
    { site_id: 'HYD-MED-02', cold_storage: true, lead_time_min: 12, stock: { P02: 400, P03: 150, P05: 12, P06: 300, P09: 100 } },
  ],
  fleet: [
    { type: 'van', home_site_id: 'HYD-DEP-01', count: 2 },
    { type: 'van', home_site_id: 'HYD-WHS-01', count: 1 },
    { type: 'van', home_site_id: 'HYD-WHS-02', count: 1 },
    { type: 'truck', home_site_id: 'HYD-DEP-01', count: 1 },
    { type: 'truck', home_site_id: 'HYD-WHS-01', count: 1 },
    { type: 'reefer_van', home_site_id: 'HYD-MED-01', count: 2 },
    { type: 'high_clearance', home_site_id: 'HYD-DEP-01', count: 1 },
    { type: 'high_clearance', home_site_id: 'HYD-WHS-02', count: 1 },
  ],
  requests: [
    {
      facility_id: 'HYD-HSP-01',
      items: [
        ['P03', 220],
        ['P05', 60],
        ['P06', 300],
        ['P02', 200],
      ],
      deadline_h: 4,
      note: 'Ward stocks critically low after flooding of the basement store.',
    },
    {
      facility_id: 'HYD-CMP-01',
      items: [
        ['P01', 2400],
        ['P08', 1200],
        ['P12', 150],
        ['P13', 200],
      ],
      deadline_h: 6,
    },
    {
      facility_id: 'HYD-CMP-08',
      items: [
        ['P01', 1960],
        ['P08', 980],
        ['P10', 300],
      ],
      deadline_h: 8,
    },
    {
      facility_id: 'HYD-CMP-02',
      items: [
        ['P01', 1700],
        ['P02', 150],
        ['P09', 60],
      ],
      deadline_h: 6,
    },
    {
      facility_id: 'HYD-CMP-06',
      items: [
        ['P11', 190],
        ['P10', 380],
        ['P12', 120],
      ],
      deadline_h: 12,
    },
    {
      facility_id: 'HYD-CMP-03',
      items: [
        ['P01', 1280],
        ['P08', 640],
        ['P04', 30],
      ],
      deadline_h: 10,
    },
  ],
};

/** Kartal follows the ReliefAid instance exactly: one depot, its supply and its fleet. */
function kartalSpec(region: Region): ScenarioSpec {
  const hint = region.logistics_hint;
  const depot = region.sites.find((s) => s.kind === 'depot');
  if (!hint || !depot) throw new Error('Kartal region is missing its dataset fleet and supply');
  return {
    exact: true,
    suppliers: [{ site_id: depot.site_id, cold_storage: false, lead_time_min: 15, stock: { P14: hint.total_supply } }],
    fleet: [{ type: 'truck', home_site_id: depot.site_id, count: hint.vehicles, capacity_kg: hint.vehicle_capacity, capacity_l: hint.vehicle_capacity }],
    requests: region.sites
      .filter((s) => s.kind !== 'depot' && (s.demand ?? 0) > 0)
      .map((s) => ({ facility_id: s.site_id, items: [['P14', s.demand ?? 0]] as [string, number][], deadline_h: 12 })),
  };
}

export function scenarioSpecFor(region: Region): ScenarioSpec {
  if (region.region_id === 'hyderabad') return HYDERABAD;
  if (region.logistics_hint) return kartalSpec(region);
  // Any other region: first depot supplies generic relief to every other site.
  const depot = region.sites.find((s) => s.kind === 'depot' || s.kind === 'warehouse');
  if (!depot) return { exact: true, suppliers: [], fleet: [], requests: [] };
  return {
    exact: false,
    suppliers: [{ site_id: depot.site_id, cold_storage: false, lead_time_min: 15, stock: { P01: 4000, P08: 2000, P12: 400 } }],
    fleet: [
      { type: 'truck', home_site_id: depot.site_id, count: 2 },
      { type: 'van', home_site_id: depot.site_id, count: 2 },
    ],
    requests: [],
  };
}

export interface Scenario {
  network: RoadNetwork;
  suppliers: Supplier[];
  inventory: InventoryRow[];
  vehicles: Vehicle[];
  requests: ReliefRequest[];
}

/**
 * Builds the complete, internally consistent starting state for a region.
 * Same region + seed + start time → identical scenario.
 */
export function buildScenario(region: Region, seed: number, now: Date, spec: ScenarioSpec = scenarioSpecFor(region)): Scenario {
  const rand = createRandom((seed * 31) ^ hashString(`${region.region_id}:scenario`));
  const iso = now.toISOString();
  const network = buildRoadNetwork(region, seed);
  const siteById = new Map(region.sites.map((s) => [s.site_id, s]));
  const requireSite = (id: string) => {
    const site = siteById.get(id);
    if (!site) throw new Error(`Scenario references unknown site "${id}" in ${region.region_id}`);
    return site;
  };

  const suppliers: Supplier[] = [];
  const inventory: InventoryRow[] = [];
  spec.suppliers.forEach((s, i) => {
    const site = requireSite(s.site_id);
    const supplierId = `SUP-${String(i + 1).padStart(2, '0')}`;
    suppliers.push({
      supplier_id: supplierId,
      site_id: site.site_id,
      name: site.name,
      node_id: site.site_id,
      lat: site.lat,
      lng: site.lng,
      status: 'active',
      cold_storage: s.cold_storage,
      power: 'on',
      lead_time_min: s.lead_time_min,
    });
    for (const [itemId, nominal] of Object.entries(s.stock).sort(([a], [b]) => a.localeCompare(b))) {
      const product = requireProduct(itemId);
      if (product.cold_chain && !s.cold_storage) throw new Error(`${site.name} stocks cold-chain ${itemId} without cold storage`);
      const onHand = spec.exact ? Math.round(nominal) : Math.round(nominal * (0.9 + rand() * 0.2));
      const unitCost = unitCostFor(product.category, product.cold_chain) * (0.9 + rand() * 0.25);
      inventory.push({ supplier_id: supplierId, item_id: itemId, on_hand: onHand, reserved: 0, unit_cost: Math.round(unitCost * 100) / 100, updated_at: iso });
    }
  });

  const vehicles: Vehicle[] = [];
  const typeCounts = new Map<VehicleType, number>();
  for (const f of spec.fleet) {
    const site = requireSite(f.home_site_id);
    const vehicleSpec = VEHICLE_SPECS[f.type];
    for (let n = 0; n < f.count; n++) {
      const index = (typeCounts.get(f.type) ?? 0) + 1;
      typeCounts.set(f.type, index);
      const callSign = `${vehicleSpec.prefix}-${String(index).padStart(2, '0')}`;
      vehicles.push({
        vehicle_id: `V-${callSign}`,
        call_sign: callSign,
        type: f.type,
        capacity_kg: f.capacity_kg ?? vehicleSpec.capacity_kg,
        capacity_l: f.capacity_l ?? vehicleSpec.capacity_l,
        cold_chain: vehicleSpec.cold_chain,
        flood_capable: vehicleSpec.flood_capable,
        status: 'available',
        node_id: site.site_id,
        lat: site.lat,
        lng: site.lng,
        home_node_id: site.site_id,
        trip_id: null,
        odometer_km: 0,
        updated_at: iso,
      });
    }
  }

  const requests: ReliefRequest[] = spec.requests.map((r, i) => {
    const site = requireSite(r.facility_id);
    // Stagger creation slightly so "waiting time" differs between seed requests.
    const created = new Date(now.getTime() - (spec.requests.length - i) * 4 * 60_000);
    return {
      request_id: `REQ-${String(i + 1).padStart(4, '0')}`,
      facility_id: site.site_id,
      lines: r.items.map(([itemId, quantity]) => {
        requireProduct(itemId);
        return { item_id: itemId, requested: Math.round(quantity), allocated: 0, delivered: 0, requeued: 0 };
      }),
      created_at: created.toISOString(),
      deadline: new Date(created.getTime() + r.deadline_h * 3_600_000).toISOString(),
      status: 'open',
      source: 'seed',
      parent_request_id: null,
      boost: 0,
      note: r.note ?? null,
      population: site.demand ?? 0,
    };
  });

  return { network, suppliers, inventory, vehicles, requests };
}

function unitCostFor(category: string, cold: boolean): number {
  const base: Record<string, number> = { water: 20, food: 95, medical: 160, shelter: 420, hygiene: 380, general: 50 };
  return (base[category] ?? 100) * (cold ? 2.2 : 1);
}
