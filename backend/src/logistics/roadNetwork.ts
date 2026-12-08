import type { EdgeStatus, RoadClass, RoadEdge, RoadNetwork, RoadNode } from '../domain/logistics.ts';
import type { Region, SiteAssessment } from '../domain/types.ts';
import { haversineKm, round, type LatLng } from '../lib/geo.ts';
import { createRandom, hashString } from '../lib/random.ts';

/**
 * Schematic road network for a region: a seeded, connected graph of
 * junctions and monitored sites. It is synthetic (labelled as such in the
 * UI) and is the single graph used for routing, risk and vehicle movement.
 */

/** Real roads are longer than the straight line between junctions. */
export const TORTUOSITY = 1.3;
export const SPEED_KMH: Record<RoadClass, number> = { arterial: 38, local: 24, bridge: 30 };
/** Distance at which a site's hazard influence on a road falls to 1/e. */
export const HAZARD_RADIUS_KM = 1.5;
/** A road this close to a severe site is assumed to have standing water. */
export const FLOOD_RADIUS_KM = 1.2;
const NEIGHBOURS = 3;

interface Point extends LatLng {
  id: string;
  site_id: string | null;
  label: string | null;
}

export function buildRoadNetwork(region: Region, seed: number): RoadNetwork {
  const rand = createRandom(seed ^ hashString(region.region_id));
  const sites: Point[] = region.sites.map((s) => ({ id: s.site_id, lat: s.lat, lng: s.lng, site_id: s.site_id, label: s.name }));

  // Bounding box with a margin, then a jittered junction grid sized to ~1.2–2.2 km spacing.
  const lats = sites.map((s) => s.lat);
  const lngs = sites.map((s) => s.lng);
  const pad = 0.08;
  const [minLat, maxLat] = [Math.min(...lats), Math.max(...lats)];
  const [minLng, maxLng] = [Math.min(...lngs), Math.max(...lngs)];
  const dLat = (maxLat - minLat) * pad;
  const dLng = (maxLng - minLng) * pad;
  const box = { s: minLat - dLat, n: maxLat + dLat, w: minLng - dLng, e: maxLng + dLng };
  const widthKm = haversineKm({ lat: box.s, lng: box.w }, { lat: box.s, lng: box.e });
  const heightKm = haversineKm({ lat: box.s, lng: box.w }, { lat: box.n, lng: box.w });
  const spacingKm = Math.min(2.2, Math.max(0.6, Math.sqrt(widthKm * heightKm) / 8));
  const cols = Math.max(3, Math.min(10, Math.round(widthKm / spacingKm)));
  const rows = Math.max(3, Math.min(10, Math.round(heightKm / spacingKm)));

  const junctions: Point[] = [];
  for (let r = 0; r <= rows; r++) {
    for (let c = 0; c <= cols; c++) {
      const jitter = () => (rand() - 0.5) * 0.45;
      const lat = box.s + ((r + jitter()) / rows) * (box.n - box.s);
      const lng = box.w + ((c + jitter()) / cols) * (box.e - box.w);
      const p = { lat: round(lat, 5), lng: round(lng, 5) };
      // Keep junctions off the sites themselves so the map stays readable.
      if (sites.some((s) => haversineKm(s, p) < spacingKm * 0.35)) continue;
      junctions.push({ id: '', ...p, site_id: null, label: null });
    }
  }
  junctions.forEach((j, i) => (j.id = `J-${String(i + 1).padStart(3, '0')}`));
  const points = [...sites, ...junctions];

  // Candidate undirected links: k nearest neighbours plus a minimum spanning tree.
  const key = (a: string, b: string) => (a < b ? `${a}|${b}` : `${b}|${a}`);
  const links = new Map<string, [Point, Point]>();
  const maxLinkKm = spacingKm * 2.6;
  for (const p of points) {
    const nearest = points
      .filter((q) => q !== p)
      .map((q) => ({ q, d: haversineKm(p, q) }))
      .sort((a, b) => a.d - b.d || a.q.id.localeCompare(b.q.id))
      .slice(0, NEIGHBOURS);
    for (const { q, d } of nearest) if (d <= maxLinkKm) links.set(key(p.id, q.id), p.id < q.id ? [p, q] : [q, p]);
  }
  for (const [a, b] of minimumSpanningTree(points)) links.set(key(a.id, b.id), a.id < b.id ? [a, b] : [b, a]);

  const nodes: RoadNode[] = points.map((p) => ({ node_id: p.id, lat: p.lat, lng: p.lng, site_id: p.site_id, label: p.label }));
  const edges: RoadEdge[] = [];
  const sorted = [...links.values()].sort((x, y) => key(x[0].id, x[1].id).localeCompare(key(y[0].id, y[1].id)));
  sorted.forEach(([a, b], i) => {
    const straightKm = haversineKm(a, b);
    const crossesRiver = region.river ? crossesPolyline(a, b, region.river) : false;
    const roadClass: RoadClass = crossesRiver ? 'bridge' : !a.site_id && !b.site_id && straightKm > spacingKm * 0.9 ? 'arterial' : 'local';
    const distanceM = Math.round(straightKm * TORTUOSITY * 1000);
    const travelS = Math.round((distanceM / 1000 / SPEED_KMH[roadClass]) * 3600);
    const base = `E-${String(i + 1).padStart(3, '0')}`;
    const make = (id: string, from: Point, to: Point, twin: string): RoadEdge => ({
      edge_id: id,
      from: from.id,
      to: to.id,
      distance_m: distanceM,
      travel_time_s: travelS,
      road_class: roadClass,
      status: 'open' as EdgeStatus,
      risk: 0,
      risk_unverified: false,
      flooded: false,
      closure_reason: null,
      twin_id: twin,
    });
    edges.push(make(`${base}A`, a, b, `${base}B`), make(`${base}B`, b, a, `${base}A`));
  });

  return { graph_version: 1, nodes, edges };
}

/** Kruskal over all point pairs (n is small: under ~150 nodes). */
function minimumSpanningTree(points: Point[]): [Point, Point][] {
  const parent = new Map(points.map((p) => [p.id, p.id]));
  const find = (id: string): string => {
    let root = id;
    while (parent.get(root) !== root) root = parent.get(root) as string;
    parent.set(id, root);
    return root;
  };
  const pairs: { a: Point; b: Point; d: number }[] = [];
  for (let i = 0; i < points.length; i++) {
    for (let j = i + 1; j < points.length; j++)
      pairs.push({ a: points[i] as Point, b: points[j] as Point, d: haversineKm(points[i] as Point, points[j] as Point) });
  }
  pairs.sort((x, y) => x.d - y.d || x.a.id.localeCompare(y.a.id) || x.b.id.localeCompare(y.b.id));
  const tree: [Point, Point][] = [];
  for (const { a, b } of pairs) {
    const ra = find(a.id);
    const rb = find(b.id);
    if (ra === rb) continue;
    parent.set(ra, rb);
    tree.push([a, b]);
    if (tree.length === points.length - 1) break;
  }
  return tree;
}

/** Planar segment intersection test, adequate at city scale. */
export function segmentsIntersect(p1: LatLng, p2: LatLng, q1: LatLng, q2: LatLng): boolean {
  const cross = (a: LatLng, b: LatLng, c: LatLng) => (b.lng - a.lng) * (c.lat - a.lat) - (b.lat - a.lat) * (c.lng - a.lng);
  const d1 = cross(q1, q2, p1);
  const d2 = cross(q1, q2, p2);
  const d3 = cross(p1, p2, q1);
  const d4 = cross(p1, p2, q2);
  return d1 * d2 < 0 && d3 * d4 < 0;
}

function crossesPolyline(a: LatLng, b: LatLng, line: LatLng[]): boolean {
  for (let i = 0; i < line.length - 1; i++) if (segmentsIntersect(a, b, line[i] as LatLng, line[i + 1] as LatLng)) return true;
  return false;
}

/**
 * Re-derives every edge's 0–10 risk from Agent 1's site assessments:
 * risk = max over sites of (site score ÷ 10) × e^(−distance / 1.5 km).
 * Bridges near a site whose river factor is at warning or above take +1.5.
 * Edges whose nearest site has no data are flagged unverified, never safe.
 * Returns the ids of edges whose risk or flood state changed materially.
 */
export function applyHazardRisk(network: RoadNetwork, assessments: SiteAssessment[], region: Region): string[] {
  const siteById = new Map(region.sites.map((s) => [s.site_id, s]));
  const assessed = assessments.flatMap((a) => {
    const site = siteById.get(a.site_id);
    return site ? [{ a, site }] : [];
  });
  const nodeById = new Map(network.nodes.map((n) => [n.node_id, n]));
  const changed: string[] = [];

  for (const edge of network.edges) {
    const from = nodeById.get(edge.from);
    const to = nodeById.get(edge.to);
    if (!from || !to) continue;
    const mid = { lat: (from.lat + to.lat) / 2, lng: (from.lng + to.lng) / 2 };
    let risk = 0;
    let flooded = false;
    let nearest: { d: number; unknown: boolean } | null = null;
    for (const { a, site } of assessed) {
      const d = Math.min(haversineKm(mid, site), haversineKm(from, site), haversineKm(to, site));
      if (!nearest || d < nearest.d) nearest = { d, unknown: a.level === 'unknown' };
      if (a.level === 'unknown') continue;
      let siteRisk = (a.score / 10) * Math.exp(-d / HAZARD_RADIUS_KM);
      if (edge.road_class === 'bridge' && d < 3 && a.factors.some((f) => f.code === 'river_rise' && (f.level === 'warning' || f.level === 'severe')))
        siteRisk += 1.5;
      risk = Math.max(risk, siteRisk);
      if (a.level === 'severe' && d <= FLOOD_RADIUS_KM) flooded = true;
    }
    const next = Math.min(10, round(risk, 1));
    const unverified = nearest !== null && nearest.unknown;
    if (Math.abs(next - edge.risk) >= 0.5 || flooded !== edge.flooded || unverified !== edge.risk_unverified) changed.push(edge.edge_id);
    edge.risk = next;
    edge.flooded = flooded;
    edge.risk_unverified = unverified;
  }
  if (changed.length > 0) network.graph_version++;
  return changed;
}
