import { useSyncExternalStore } from 'react';
import type { Road } from '../api/logistics';
import type { Snapshot } from '../api/types';
import type { LngLat } from '../components/map3d/scene';
import { ACTIVE_TRIP } from './logistics';

export const CHAOS_KINDS = ['flood', 'bridge', 'power', 'breakdown'] as const;
export type ChaosKind = (typeof CHAOS_KINDS)[number];

export const CHAOS_LABEL: Record<ChaosKind, string> = {
  flood: 'Trigger flash flood',
  bridge: 'Collapse main bridge',
  power: 'Kill cold-store power',
  breakdown: 'Break down active truck',
};

export const CHAOS_HEADLINE: Record<ChaosKind, string> = {
  flood: 'Flash flood',
  bridge: 'Bridge collapse',
  power: 'Cold-store power cut',
  breakdown: 'Truck breakdown',
};

export interface ChaosTarget {
  kind: ChaosKind;
  /** What is hit, in words, e.g. "Relief Camp 03" or "VAN-02". */
  label: string;
  where: LngLat;
  siteId?: string;
  edgeId?: string;
  /** Only real bridges can collapse; any other road on the route is closed instead. */
  incident?: 'bridge_collapse' | 'road_closure';
  vehicleId?: string;
}

const distance2 = (a: LngLat, b: LngLat) => (a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2;

/**
 * Picks what a crisis hits so it matters to the current plan: the camp with the
 * most urgent request, the bridge an active trip crosses, a powered cold store,
 * the vehicle that is moving. `nearSiteId` steers it to a named place (voice commands).
 */
export function chaosTarget(snapshot: Snapshot, kind: ChaosKind, nearSiteId: string | null = null): ChaosTarget | null {
  const logistics = snapshot.logistics;
  const sites = new Map(snapshot.region.sites.map((s) => [s.site_id, s]));
  const nodes = new Map(logistics.network.nodes.map((n) => [n.node_id, n]));
  const near = nearSiteId ? sites.get(nearSiteId) : undefined;

  if (kind === 'flood') {
    const urgent = [...logistics.requests]
      .filter((r) => r.status === 'open' || r.status === 'in_progress')
      .sort((a, b) => (b.priority?.score ?? 0) - (a.priority?.score ?? 0))[0];
    const site = near ?? sites.get(urgent?.facility_id ?? '') ?? snapshot.region.sites.find((s) => s.kind === 'camp') ?? snapshot.region.sites[0];
    return site ? { kind, label: site.name, where: [site.lng, site.lat], siteId: site.site_id } : null;
  }

  if (kind === 'bridge') {
    const midpoint = (r: Road): LngLat | null => {
      const a = nodes.get(r.from);
      const b = nodes.get(r.to);
      return a && b ? [(a.lng + b.lng) / 2, (a.lat + b.lat) / 2] : null;
    };
    const used = new Set(logistics.trips.filter((t) => ACTIVE_TRIP.has(t.status)).flatMap((t) => t.legs.flatMap((l) => l.edge_ids)));
    const open = logistics.network.roads.filter((r) => r.status === 'open' && midpoint(r));
    let road: Road | undefined;
    if (near) {
      const at: LngLat = [near.lng, near.lat];
      const bridges = open.filter((r) => r.road_class === 'bridge');
      road = [...(bridges.length ? bridges : open)].sort((a, b) => distance2(midpoint(a)!, at) - distance2(midpoint(b)!, at))[0];
    } else {
      const rank = (r: Road) => (used.has(r.edge_id) ? 0 : 2) + (r.road_class === 'bridge' ? 0 : 1);
      road = [...open].sort((a, b) => rank(a) - rank(b) || b.distance_m - a.distance_m)[0];
    }
    if (!road) return null;
    const name = (id: string) => nodes.get(id)?.label ?? id;
    const bridge = road.road_class === 'bridge';
    return {
      kind,
      label: `${bridge ? 'Bridge' : 'Road'} ${name(road.from)} – ${name(road.to)}`,
      where: midpoint(road)!,
      edgeId: road.edge_id,
      incident: bridge ? 'bridge_collapse' : 'road_closure',
    };
  }

  if (kind === 'power') {
    const candidates = logistics.suppliers.filter((s) => s.power === 'on' && s.status === 'active');
    const supplier = (near && candidates.find((s) => s.site_id === near.site_id)) ?? candidates.find((s) => s.cold_storage) ?? candidates[0];
    return supplier ? { kind, label: supplier.name, where: [supplier.lng, supplier.lat], siteId: supplier.site_id } : null;
  }

  const order = ['en_route', 'assigned', 'available'] as const;
  const vehicle = order.map((status) => logistics.vehicles.find((v) => v.status === status)).find(Boolean);
  return vehicle ? { kind, label: vehicle.call_sign, where: [vehicle.lng, vehicle.lat], vehicleId: vehicle.vehicle_id } : null;
}

/* ───── Shared crisis state: the 3D map draws strikes, the coordinator popup arms on the first one. ───── */

export interface Strike {
  id: number;
  kind: ChaosKind;
  label: string;
  where: LngLat;
  at: number;
}

interface ChaosState {
  strikes: Strike[];
  /** When the last crisis was injected; the approval popup only appears after one. */
  armedAt: number | null;
}

/** How long a strike stays on the map. */
export const STRIKE_TTL_MS = 90_000;

let state: ChaosState = { strikes: [], armedAt: null };
let nextId = 1;
const listeners = new Set<() => void>();

const emit = () => listeners.forEach((l) => l());

export const chaosStore = {
  strike(target: ChaosTarget, now = Date.now()) {
    const id = nextId++;
    state = { strikes: [...state.strikes, { id, kind: target.kind, label: target.label, where: target.where, at: now }].slice(-4), armedAt: now };
    emit();
    setTimeout(() => {
      if (!state.strikes.some((s) => s.id === id)) return;
      state = { ...state, strikes: state.strikes.filter((s) => s.id !== id) };
      emit();
    }, STRIKE_TTL_MS);
  },
  reset() {
    state = { strikes: [], armedAt: null };
    emit();
  },
  get: () => state,
  subscribe(listener: () => void) {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },
};

export function useChaos(): ChaosState {
  return useSyncExternalStore(chaosStore.subscribe, chaosStore.get, chaosStore.get);
}
