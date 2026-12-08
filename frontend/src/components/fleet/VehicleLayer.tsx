import type { Vehicle } from '../../api/logistics';
import type { Projector } from '../map/TileMap';

const SHORT: Record<Vehicle['type'], string> = { van: 'V', truck: 'T', reefer_van: 'R', high_clearance: 'H' };

/**
 * Vehicles drawn at their simulated GPS position. Decorative for assistive
 * technology: the vehicle table beside the map carries the same facts.
 */
export function VehicleLayer({ project, vehicles, selectedId }: { project: Projector; vehicles: Vehicle[]; selectedId?: string | null }) {
  return (
    <div className="vehicle-layer" aria-hidden="true">
      {vehicles.map((v) => {
        const p = project(v.lat, v.lng);
        return (
          <span
            key={v.vehicle_id}
            className={`vehicle-marker vehicle-marker--${v.status}${v.vehicle_id === selectedId ? ' is-selected' : ''}`}
            style={{ left: p.x, top: p.y }}
            title={`${v.call_sign} · ${v.status.replace('_', ' ')}`}
          >
            <span className="vehicle-marker__glyph">{SHORT[v.type]}</span>
            {(v.status === 'en_route' || v.vehicle_id === selectedId) && <span className="vehicle-marker__label">{v.call_sign}</span>}
          </span>
        );
      })}
    </div>
  );
}
