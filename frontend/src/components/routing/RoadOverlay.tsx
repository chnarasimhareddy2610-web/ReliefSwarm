import type { Road, RoadNode } from '../../api/logistics';
import type { Projector } from '../map/TileMap';

export type RoadTone = 'closed' | 'flooded' | 'high' | 'medium' | 'low';

/** Visual class of a road; the same thresholds the routing agent and approval rules use. */
export function roadTone(road: Road, threshold: number): RoadTone {
  if (road.status === 'closed') return 'closed';
  if (road.flooded) return 'flooded';
  if (road.risk > threshold) return 'high';
  if (road.risk >= 3 || road.risk_unverified) return 'medium';
  return 'low';
}

interface Props {
  project: Projector;
  nodes: Map<string, RoadNode>;
  roads: Road[];
  threshold: number;
  /** Node paths to draw as routes; the first is the chosen one. */
  routes?: { key: string; path: string[]; alt: boolean }[];
}

/** Road network coloured by state, with planned routes drawn on top. Decorative: tables carry the same facts. */
export function RoadOverlay({ project, nodes, roads, threshold, routes = [] }: Props) {
  const line = (path: string[]) =>
    path
      .map((id) => nodes.get(id))
      .filter((n): n is RoadNode => n !== undefined)
      .map((n) => {
        const p = project(n.lat, n.lng);
        return `${p.x.toFixed(1)},${p.y.toFixed(1)}`;
      })
      .join(' ');
  // Draw calm roads first so problems sit on top.
  const order: RoadTone[] = ['low', 'medium', 'high', 'flooded', 'closed'];
  const sorted = [...roads].sort((a, b) => order.indexOf(roadTone(a, threshold)) - order.indexOf(roadTone(b, threshold)));
  const alts = routes.filter((r) => r.alt);
  const main = routes.filter((r) => !r.alt);
  return (
    <>
      <g>
        {sorted.map((road) => (
          <polyline
            key={road.edge_id}
            className={`road road--${roadTone(road, threshold)}${road.road_class === 'bridge' ? ' road--bridge' : ''}`}
            points={line([road.from, road.to])}
          />
        ))}
      </g>
      {alts.map((r) => (
        <polyline key={r.key} className="map-overlay__route map-overlay__route--alt" points={line(r.path)} />
      ))}
      {main.map((r) => (
        <g key={r.key}>
          <polyline className="map-overlay__route-casing" points={line(r.path)} />
          <polyline className="map-overlay__route" points={line(r.path)} />
        </g>
      ))}
    </>
  );
}
