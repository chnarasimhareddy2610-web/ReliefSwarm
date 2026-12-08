import type { Road, RoadNode, Vehicle } from '../../api/logistics';
import type { AssessmentLevel } from '../../api/types';
import { roadTone, type RoadTone } from '../routing/RoadOverlay';
import type { MapSite } from '../map/types';

/** [lng, lat], the GeoJSON order. */
export type LngLat = [number, number];

export interface SceneRoad {
  id: string;
  coords: LngLat[];
  tone: RoadTone;
}
export interface SceneRoute {
  id: string;
  coords: LngLat[];
  alt: boolean;
}

/** An active allocation: goods flowing from a supplier to a facility. */
export interface SceneArc {
  id: string;
  from: LngLat;
  to: LngLat;
  cold: boolean;
}
/** Where a simulated crisis just hit. */
export interface SceneStrike {
  id: number;
  where: LngLat;
}

export interface SceneInput {
  sites: MapSite[];
  selectedId?: string | null;
  roads?: SceneRoad[];
  routes?: SceneRoute[];
  vehicles?: Vehicle[];
  selectedVehicleId?: string | null;
  arcs?: SceneArc[];
  strikes?: SceneStrike[];
}

/** Neon-on-dark versions of the status palette; the 2D map and tables keep the WCAG text colours. */
export const LEVEL_GLOW: Record<AssessmentLevel, string> = {
  severe: '#ff3b4e',
  warning: '#ff8a1f',
  watch: '#ffd23f',
  normal: '#2ee59d',
  unknown: '#8b96a8',
};
export const ROAD_GLOW: Record<RoadTone, string> = { closed: '#ff3b4e', flooded: '#3aa0ff', high: '#ff8a1f', medium: '#ffd23f', low: '#3b4a63' };
export const VEHICLE_GLOW: Record<Vehicle['status'], string> = {
  available: '#e8edf5',
  assigned: '#b583ff',
  en_route: '#38d7ff',
  broken_down: '#ff3b4e',
  offline: '#6b7480',
};

const M_PER_DEG = 111_320;

export interface Bounds {
  west: number;
  south: number;
  east: number;
  north: number;
}

/** Bounding box of every point in the scene (sites, roads, vehicles). */
export function sceneBounds(input: SceneInput): Bounds | null {
  const pts: LngLat[] = [
    ...input.sites.map((s): LngLat => [s.lng, s.lat]),
    ...(input.roads ?? []).flatMap((r) => r.coords),
    ...(input.vehicles ?? []).map((v): LngLat => [v.lng, v.lat]),
  ];
  if (pts.length === 0) return null;
  const lngs = pts.map((p) => p[0]);
  const lats = pts.map((p) => p[1]);
  return { west: Math.min(...lngs), south: Math.min(...lats), east: Math.max(...lngs), north: Math.max(...lats) };
}

/** Size of the area in metres (longest side), used to scale pillars so every region looks alike. */
export function extentMetres(b: Bounds): number {
  const midLat = ((b.north + b.south) / 2) * (Math.PI / 180);
  return Math.max((b.east - b.west) * M_PER_DEG * Math.cos(midLat), (b.north - b.south) * M_PER_DEG, 500);
}

/** A hexagon of `radius` metres around a point (closed ring). */
export function hexagon(lng: number, lat: number, radius: number): LngLat[] {
  const dLat = radius / M_PER_DEG;
  const dLng = radius / (M_PER_DEG * Math.cos((lat * Math.PI) / 180));
  const ring: LngLat[] = [];
  for (let i = 0; i <= 6; i++) {
    const a = (Math.PI / 3) * (i % 6) + Math.PI / 6;
    ring.push([lng + dLng * Math.cos(a), lat + dLat * Math.sin(a)]);
  }
  return ring;
}

/**
 * Each site becomes a glowing hexagonal column: colour = risk level,
 * height = risk score (0–100), so the riskiest places stand out at a glance.
 */
export function pillarFeatures(sites: MapSite[], extent: number, selectedId: string | null = null) {
  const radius = Math.min(Math.max(extent * 0.018, 60), 1200);
  const base = extent * 0.1;
  return {
    type: 'FeatureCollection' as const,
    features: sites.map((s) => ({
      type: 'Feature' as const,
      id: s.site_id,
      properties: {
        site_id: s.site_id,
        name: s.name,
        level: s.level,
        color: LEVEL_GLOW[s.level],
        height: Math.round(base * (0.25 + (Math.max(0, Math.min(100, s.score)) / 100) * 1.4)),
        selected: s.site_id === selectedId,
        // Labels only where they matter, so the scene stays readable.
        label: s.site_id === selectedId || s.level === 'severe' || s.level === 'warning' ? s.name : '',
      },
      geometry: { type: 'Polygon' as const, coordinates: [hexagon(s.lng, s.lat, s.site_id === selectedId ? radius * 1.35 : radius)] },
    })),
  };
}

export function sitePointFeatures(sites: MapSite[]) {
  return {
    type: 'FeatureCollection' as const,
    features: sites.map((s) => ({
      type: 'Feature' as const,
      properties: { site_id: s.site_id, level: s.level, color: LEVEL_GLOW[s.level], alarming: s.level === 'severe' || s.level === 'warning' },
      geometry: { type: 'Point' as const, coordinates: [s.lng, s.lat] as LngLat },
    })),
  };
}

export function lineFeatures(lines: { id: string; coords: LngLat[]; color: string; kind: string }[]) {
  return {
    type: 'FeatureCollection' as const,
    features: lines
      .filter((l) => l.coords.length >= 2)
      .map((l) => ({
        type: 'Feature' as const,
        properties: { id: l.id, color: l.color, kind: l.kind },
        geometry: { type: 'LineString' as const, coordinates: l.coords },
      })),
  };
}

export function vehicleFeatures(vehicles: Vehicle[], selectedId: string | null = null) {
  return {
    type: 'FeatureCollection' as const,
    features: vehicles.map((v) => ({
      type: 'Feature' as const,
      properties: {
        id: v.vehicle_id,
        color: VEHICLE_GLOW[v.status],
        label: v.status === 'en_route' || v.vehicle_id === selectedId ? v.call_sign : '',
        selected: v.vehicle_id === selectedId,
      },
      geometry: { type: 'Point' as const, coordinates: [v.lng, v.lat] as LngLat },
    })),
  };
}

/** A circle of `radius` metres around a point (closed ring). */
export function circle(lng: number, lat: number, radius: number, segments = 40): LngLat[] {
  const dLat = radius / M_PER_DEG;
  const dLng = radius / (M_PER_DEG * Math.cos((lat * Math.PI) / 180));
  const ring: LngLat[] = [];
  for (let i = 0; i <= segments; i++) {
    const a = ((i % segments) / segments) * Math.PI * 2;
    ring.push([lng + dLng * Math.cos(a), lat + dLat * Math.sin(a)]);
  }
  return ring;
}

const DOME_STEPS = 7;
export const STRIKE_GLOW = '#ff2d55';

/**
 * Translucent hazard domes over severe/warning sites and fresh crisis strikes:
 * stacked discs whose radius follows a hemisphere, so together they read as a dome.
 */
export function domeFeatures(sites: MapSite[], strikes: SceneStrike[], extent: number) {
  const radius = Math.min(Math.max(extent * 0.05, 250), 3000);
  const domes = [
    ...sites
      .filter((s) => s.level === 'severe' || s.level === 'warning')
      .map((s) => ({ id: s.site_id, at: [s.lng, s.lat] as LngLat, r: s.level === 'severe' ? radius : radius * 0.75, color: LEVEL_GLOW[s.level] })),
    ...strikes.map((s) => ({ id: `strike-${s.id}`, at: s.where, r: radius * 1.3, color: STRIKE_GLOW })),
  ];
  return {
    type: 'FeatureCollection' as const,
    features: domes.flatMap((d) =>
      Array.from({ length: DOME_STEPS }, (_, k) => {
        const height = d.r * 0.8;
        return {
          type: 'Feature' as const,
          properties: { id: d.id, color: d.color, base: Math.round((height * k) / DOME_STEPS), top: Math.round((height * (k + 1)) / DOME_STEPS) },
          geometry: { type: 'Polygon' as const, coordinates: [circle(d.at[0], d.at[1], d.r * Math.sqrt(1 - (k / DOME_STEPS) ** 2))] },
        };
      }),
    ),
  };
}

/** A curved arc between two points (quadratic Bézier bowed to one side). */
export function arcCoords(from: LngLat, to: LngLat, bow = 0.22, segments = 32): LngLat[] {
  const mid: LngLat = [(from[0] + to[0]) / 2, (from[1] + to[1]) / 2];
  const ctrl: LngLat = [mid[0] - (to[1] - from[1]) * bow, mid[1] + (to[0] - from[0]) * bow];
  return Array.from({ length: segments + 1 }, (_, i) => {
    const t = i / segments;
    const u = 1 - t;
    return [u * u * from[0] + 2 * u * t * ctrl[0] + t * t * to[0], u * u * from[1] + 2 * u * t * ctrl[1] + t * t * to[1]] as LngLat;
  });
}

export function strikeFeatures(strikes: SceneStrike[]) {
  return {
    type: 'FeatureCollection' as const,
    features: strikes.map((s) => ({ type: 'Feature' as const, properties: { id: s.id }, geometry: { type: 'Point' as const, coordinates: s.where } })),
  };
}

/** Node ids → coordinates, skipping unknown nodes. */
export function pathCoords(nodes: Map<string, RoadNode>, path: string[]): LngLat[] {
  return path.flatMap((id) => {
    const n = nodes.get(id);
    return n ? [[n.lng, n.lat] as LngLat] : [];
  });
}

/** The road network as coloured segments, with the same thresholds the routing agent uses. */
export function sceneRoads(nodes: Map<string, RoadNode>, roads: Road[], threshold: number): SceneRoad[] {
  return roads.map((r) => ({ id: r.edge_id, coords: pathCoords(nodes, [r.from, r.to]), tone: roadTone(r, threshold) }));
}

/** Everything the 3D map draws, as GeoJSON per source. */
export function buildScene(input: SceneInput) {
  const bounds = sceneBounds(input);
  const extent = bounds ? extentMetres(bounds) : 5000;
  return {
    bounds,
    pillars: pillarFeatures(input.sites, extent, input.selectedId ?? null),
    points: sitePointFeatures(input.sites),
    roads: lineFeatures((input.roads ?? []).map((r) => ({ id: r.id, coords: r.coords, color: ROAD_GLOW[r.tone], kind: r.tone }))),
    routes: lineFeatures((input.routes ?? []).map((r) => ({ id: r.id, coords: r.coords, color: r.alt ? '#7d8aa3' : '#38d7ff', kind: r.alt ? 'alt' : 'main' }))),
    vehicles: vehicleFeatures(input.vehicles ?? [], input.selectedVehicleId ?? null),
    domes: domeFeatures(input.sites, input.strikes ?? [], extent),
    arcs: lineFeatures(
      (input.arcs ?? []).map((a) => ({ id: a.id, coords: arcCoords(a.from, a.to), color: a.cold ? '#38d7ff' : '#ffb347', kind: a.cold ? 'cold' : 'dry' })),
    ),
    strikes: strikeFeatures(input.strikes ?? []),
  };
}

export type Scene = ReturnType<typeof buildScene>;

/** True when the browser can draw WebGL (false in tests and very old devices, which get the flat map). */
export function supportsWebGL(): boolean {
  if (typeof navigator !== 'undefined' && /jsdom/i.test(navigator.userAgent)) return false;
  if (typeof window === 'undefined' || (typeof WebGL2RenderingContext === 'undefined' && typeof WebGLRenderingContext === 'undefined')) return false;
  try {
    const canvas = document.createElement('canvas');
    return Boolean(canvas.getContext('webgl2') ?? canvas.getContext('webgl'));
  } catch {
    return false;
  }
}

export const prefersReducedMotion = () => typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true;
