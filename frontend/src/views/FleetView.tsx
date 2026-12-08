import { useMemo, useState } from 'react';
import { api } from '../api/client';
import type { Plan, Trip, Vehicle } from '../api/logistics';
import type { Snapshot } from '../api/types';
import { AgentRuns } from '../components/common/AgentRuns';
import { Panel } from '../components/common/Panel';
import { StatStrip } from '../components/common/StatStrip';
import { ViewHeader } from '../components/common/ViewHeader';
import { VehicleLayer } from '../components/fleet/VehicleLayer';
import { toMapSites } from '../components/map/mapSites';
import { TileMap } from '../components/map/TileMap';
import { MapStage } from '../components/map3d/MapStage';
import { pathCoords, sceneRoads, type LngLat, type SceneArc } from '../components/map3d/scene';
import { RoadOverlay } from '../components/routing/RoadOverlay';
import type { OperatorSession } from '../hooks/useOperator';
import { formatTime } from '../lib/format';
import {
  ACTIVE_TRIP,
  TRIP_STATUS_LABEL,
  TRIP_TONE,
  VEHICLE_STATUS_LABEL,
  VEHICLE_TYPE_LABEL,
  formatKm,
  nextStop,
  productIndex,
  summariseLines,
  tripItems,
  tripPath,
} from '../lib/logistics';

const VEHICLE_TONE: Record<Vehicle['status'], string> = { available: 'normal', assigned: 'watch', en_route: 'info', broken_down: 'severe', offline: 'watch' };

/** Agent 5 — Fleet: where every vehicle is, what it carries, and how the routes were optimised. */
export function FleetView({ snapshot, operator, now }: { snapshot: Snapshot; operator: OperatorSession; now: number }) {
  const logistics = snapshot.logistics;
  const threshold = logistics.settings.approval_risk_threshold;
  const [selected, setSelected] = useState<string | null>(null);
  const [message, setMessage] = useState<{ tone: 'ok' | 'danger'; text: string } | null>(null);

  const mapSites = useMemo(() => toMapSites(snapshot), [snapshot]);
  const nodes = useMemo(() => new Map(logistics.network.nodes.map((n) => [n.node_id, n])), [logistics.network.nodes]);
  const siteName = useMemo(() => {
    const names = new Map(snapshot.region.sites.map((s) => [s.site_id, s.name]));
    return (id: string) => names.get(id) ?? id;
  }, [snapshot.region.sites]);
  const trips = useMemo(() => new Map(logistics.trips.map((t) => [t.trip_id, t])), [logistics.trips]);

  const vehicles = logistics.vehicles;
  const count = (status: Vehicle['status']) => vehicles.filter((v) => v.status === status).length;
  const active = logistics.trips.filter((t) => ACTIVE_TRIP.has(t.status));
  const selectedTrip = selected ? trips.get(vehicles.find((v) => v.vehicle_id === selected)?.trip_id ?? '') : undefined;
  const routes = active.map((t) => ({ key: t.trip_id, path: tripPath(t), alt: selectedTrip ? t.trip_id !== selectedTrip.trip_id : false }));
  const roads3d = useMemo(() => sceneRoads(nodes, logistics.network.roads, threshold), [nodes, logistics.network.roads, threshold]);
  const routes3d = routes.map((r) => ({ id: r.key, coords: pathCoords(nodes, r.path), alt: r.alt }));
  const lastPlan = logistics.plans.find((p) => p.trip_ids.length > 0) ?? null;
  const arcs = useMemo(() => {
    const from = new Map(logistics.suppliers.map((s) => [s.supplier_id, [s.lng, s.lat] as LngLat]));
    const to = new Map(snapshot.region.sites.map((s) => [s.site_id, [s.lng, s.lat] as LngLat]));
    const pairs = new Map<string, SceneArc>();
    for (const a of logistics.sourcing?.allocations ?? []) {
      const id = `${a.supplier_id}>${a.facility_id}`;
      const start = from.get(a.supplier_id);
      const end = to.get(a.facility_id);
      if (start && end) pairs.set(id, { id, from: start, to: end, cold: (pairs.get(id)?.cold ?? false) || a.cold_chain });
    }
    return [...pairs.values()];
  }, [logistics.suppliers, logistics.sourcing, snapshot.region.sites]);
  const products = useMemo(() => productIndex(logistics.catalog), [logistics.catalog]);
  const chased = vehicles.find((v) => v.vehicle_id === selected);
  const chaseHud = chased ? (
    <ChaseCard vehicle={chased} trip={selectedTrip} siteName={siteName} cargo={selectedTrip ? summariseLines(tripItems(selectedTrip), products, 3) : null} />
  ) : null;

  const act = async (vehicle: Vehicle, kind: 'breakdown' | 'repair') => {
    setMessage(null);
    if (kind === 'repair') {
      const repaired = await operator.attempt((t) => api.repair(t, vehicle.vehicle_id));
      return setMessage(
        repaired.ok
          ? { tone: 'ok', text: `${vehicle.call_sign} is back in service; the coordinator will use it in the next plan.` }
          : { tone: 'danger', text: repaired.error.message },
      );
    }
    const outcome = await operator.attempt((t) => api.breakdown(t, vehicle.vehicle_id));
    if (!outcome.ok) return setMessage({ tone: 'danger', text: outcome.error.message });
    const { trip, requeued } = outcome.value;
    setMessage({
      tone: 'ok',
      text: trip
        ? `${vehicle.call_sign} stopped. ${requeued.length ? `${requeued.length} follow-up request(s) raised for goods on board.` : 'Goods were still at the supplier and go back into planning.'}`
        : `${vehicle.call_sign} marked as broken down.`,
    });
  };

  return (
    <div className="view">
      <ViewHeader
        eyebrow="Agent 5 · Fleet Optimisation"
        title="Fleet and trips"
        lede={
          <>
            Shipments are grouped per supplier and vehicle class (refrigerated, high-clearance, standard), then routed as a capacitated vehicle-routing problem
            with {logistics.settings.solver.includes('or-tools') ? 'Google OR-Tools, checked against' : ''} a Clarke–Wright savings + 2-opt heuristic. Vehicles
            move on a simulated clock at {logistics.settings.sim_speedup}× real time.
          </>
        }
      />
      <StatStrip
        label="Fleet summary"
        tiles={[
          { label: 'Vehicles', value: vehicles.length, sub: `${count('available')} available` },
          { label: 'En route', value: count('en_route'), sub: `${active.length} active trips`, tone: count('en_route') ? 'info' : undefined },
          { label: 'Assigned', value: count('assigned'), sub: 'waiting to dispatch' },
          {
            label: 'Broken down',
            value: count('broken_down'),
            sub: count('broken_down') ? 'needs repair' : 'none',
            tone: count('broken_down') ? 'severe' : undefined,
          },
        ]}
      />
      <div className="view-grid">
        <div className="view-grid__main">
          <Panel title="Live positions" meta={`${active.length} on the road`}>
            <MapStage
              height={460}
              sites={mapSites}
              roads={roads3d}
              routes={routes3d}
              vehicles={vehicles}
              selectedVehicleId={selected}
              arcs={arcs}
              onSelectVehicle={setSelected}
              followVehicleId={selected}
              hud={chaseHud}
              flat={
                <TileMap
                  sites={mapSites}
                  selectedId={null}
                  onSelect={() => undefined}
                  height={440}
                  overlay={(project) => <RoadOverlay project={project} nodes={nodes} roads={logistics.network.roads} threshold={threshold} routes={routes} />}
                  extras={(project) => <VehicleLayer project={project} vehicles={vehicles} selectedId={selected} />}
                />
              }
            />
            <ul className="plain-list map-legend--row" aria-label="Map key">
              <li>
                <span className="vehicle-swatch vehicle-swatch--en_route" aria-hidden="true" /> Moving
              </li>
              <li>
                <span className="vehicle-swatch vehicle-swatch--assigned" aria-hidden="true" /> Assigned
              </li>
              <li>
                <span className="vehicle-swatch vehicle-swatch--available" aria-hidden="true" /> Available
              </li>
              <li>
                <span className="vehicle-swatch vehicle-swatch--broken_down" aria-hidden="true" /> Broken down
              </li>
              <li className="muted">V van · T truck · R refrigerated · H high-clearance</li>
              <li className="muted">Select a call sign (or a vehicle on the 3D map) to follow it with the chase cam.</li>
            </ul>
          </Panel>
          <Panel title="Vehicles" meta={`${vehicles.length}`}>
            <div role="status">{message && <p className={`notice notice--${message.tone}`}>{message.text}</p>}</div>
            <div className="table-scroll">
              <table className="data-table data-table--compact">
                <caption className="visually-hidden">
                  Every vehicle with its capability, status and current trip. Select a call sign to highlight it on the map.
                </caption>
                <thead>
                  <tr>
                    <th scope="col">Vehicle</th>
                    <th scope="col">Type</th>
                    <th scope="col" className="num">
                      Capacity
                    </th>
                    <th scope="col">Status</th>
                    <th scope="col">Current trip</th>
                    <th scope="col" className="num">
                      Odometer
                    </th>
                    {operator.token && <th scope="col">Action</th>}
                  </tr>
                </thead>
                <tbody>
                  {vehicles.map((v) => {
                    const trip = v.trip_id ? trips.get(v.trip_id) : undefined;
                    const next = trip ? nextStop(trip) : null;
                    return (
                      <tr key={v.vehicle_id} className={v.vehicle_id === selected ? 'is-selected' : undefined}>
                        <th scope="row">
                          <button
                            type="button"
                            className="link-button mono"
                            aria-pressed={v.vehicle_id === selected}
                            onClick={() => setSelected(v.vehicle_id === selected ? null : v.vehicle_id)}
                          >
                            {v.call_sign}
                          </button>
                        </th>
                        <td>
                          {VEHICLE_TYPE_LABEL[v.type]}
                          {v.cold_chain && <span className="tag tag--cold">Cold</span>}
                          {v.flood_capable && <span className="tag tag--info">Flood</span>}
                        </td>
                        <td className="num nowrap">{v.capacity_kg.toLocaleString()} kg</td>
                        <td>
                          <span className={`tag tag--${VEHICLE_TONE[v.status]}`}>{VEHICLE_STATUS_LABEL[v.status]}</span>
                        </td>
                        <td>
                          {trip ? (
                            <>
                              <span className="mono">{trip.trip_id}</span>
                              {next && (
                                <span className="cell-sub">
                                  {next.kind === 'pickup' ? 'Loading at' : 'Next'} {siteName(next.site_id)}
                                  {next.eta ? ` · ETA ${formatTime(next.eta)}` : ''}
                                </span>
                              )}
                            </>
                          ) : (
                            <span className="muted">—</span>
                          )}
                        </td>
                        <td className="num nowrap">{v.odometer_km.toFixed(1)} km</td>
                        {operator.token && (
                          <td>
                            {v.status === 'broken_down' ? (
                              <button type="button" className="button button--small" onClick={() => void act(v, 'repair')}>
                                Mark repaired
                              </button>
                            ) : (
                              <button
                                type="button"
                                className="button button--small button--quiet"
                                onClick={() => void act(v, 'breakdown')}
                                aria-label={`Report ${v.call_sign} broken down`}
                              >
                                Report breakdown
                              </button>
                            )}
                          </td>
                        )}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </Panel>
          <Panel title="Trips" meta={`latest ${Math.min(logistics.trips.length, 20)}`}>
            <TripTable trips={logistics.trips.slice(0, 20)} vehicles={vehicles} siteName={siteName} />
          </Panel>
        </div>
        <aside className="view-grid__side" aria-label="Optimisation">
          <Panel title="Route optimisation" meta={lastPlan ? lastPlan.plan_id : undefined}>
            <SolverSummary plan={lastPlan} solver={logistics.settings.solver} />
          </Panel>
          <Panel title="Agent runs" meta="Fleet">
            <AgentRuns runs={logistics.agent_runs.fleet} now={now} />
          </Panel>
        </aside>
      </div>
    </div>
  );
}

/** Floating chase-cam card: what the followed vehicle carries and where it goes next. */
function ChaseCard({ vehicle, trip, siteName, cargo }: { vehicle: Vehicle; trip: Trip | undefined; siteName: (id: string) => string; cargo: string | null }) {
  const next = trip ? nextStop(trip) : null;
  const drops = trip?.stops.filter((s) => s.kind === 'drop') ?? [];
  return (
    <div className="chase-card">
      <p className="chase-card__eyebrow">Chase cam · {VEHICLE_STATUS_LABEL[vehicle.status]}</p>
      <p className="chase-card__title">
        {vehicle.call_sign} <span>{VEHICLE_TYPE_LABEL[vehicle.type]}</span>
      </p>
      <dl className="chase-card__facts">
        <div>
          <dt>Cargo</dt>
          <dd>{cargo ?? 'Empty'}</dd>
        </div>
        <div>
          <dt>Cold chain</dt>
          <dd>{vehicle.cold_chain ? 'Refrigerated hold' : 'Ambient'}</dd>
        </div>
        <div>
          <dt>{next?.kind === 'pickup' ? 'Loading at' : 'Next stop'}</dt>
          <dd>{next ? `${siteName(next.site_id)}${next.eta ? ` · ETA ${formatTime(next.eta)}` : ''}` : '—'}</dd>
        </div>
        {trip && (
          <div>
            <dt>Progress</dt>
            <dd>
              {drops.filter((d) => d.status === 'done').length} of {drops.length} drops · {formatKm(trip.distance_m)}
            </dd>
          </div>
        )}
      </dl>
    </div>
  );
}

function TripTable({ trips, vehicles, siteName }: { trips: Trip[]; vehicles: Vehicle[]; siteName: (id: string) => string }) {
  if (trips.length === 0) return <p className="empty-state">No trips planned yet.</p>;
  const callSign = (id: string) => vehicles.find((v) => v.vehicle_id === id)?.call_sign ?? id;
  return (
    <div className="table-scroll">
      <table className="data-table data-table--compact">
        <caption className="visually-hidden">Recent trips with their route, load and progress.</caption>
        <thead>
          <tr>
            <th scope="col">Trip</th>
            <th scope="col">Vehicle</th>
            <th scope="col">Route</th>
            <th scope="col" className="num">
              Load
            </th>
            <th scope="col" className="num">
              Distance
            </th>
            <th scope="col">Status</th>
            <th scope="col">Drops</th>
          </tr>
        </thead>
        <tbody>
          {trips.map((t) => {
            const drops = t.stops.filter((s) => s.kind === 'drop');
            const pickup = t.stops.find((s) => s.kind === 'pickup');
            return (
              <tr key={t.trip_id}>
                <td className="mono nowrap">{t.trip_id}</td>
                <td className="mono">{callSign(t.vehicle_id)}</td>
                <td>
                  {pickup ? siteName(pickup.site_id) : '—'} → {drops.map((d) => siteName(d.site_id)).join(', ')}
                  {t.reroutes > 0 && <span className="tag tag--warning">Re-routed</span>}
                  {t.cold_chain && <span className="tag tag--cold">Cold</span>}
                </td>
                <td className="num nowrap">{Math.round(t.load_kg).toLocaleString()} kg</td>
                <td className="num nowrap">{formatKm(t.distance_m)}</td>
                <td>
                  <span className={`tag tag--${TRIP_TONE[t.status]}`}>{TRIP_STATUS_LABEL[t.status]}</span>
                </td>
                <td className="nowrap">
                  {drops.filter((d) => d.status === 'done').length} of {drops.length}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function SolverSummary({ plan, solver }: { plan: Plan | null; solver: string }) {
  if (!plan) return <p className="empty-state">The optimiser has not produced a plan yet.</p>;
  const minutes = plan.solver.objective !== null ? Math.round(plan.solver.objective / 60) : null;
  return (
    <dl className="facts">
      <div>
        <dt>Configured</dt>
        <dd>{solver.includes('or-tools') ? 'Google OR-Tools, with savings + 2-opt fallback' : 'Savings + 2-opt heuristic'}</dd>
      </div>
      <div>
        <dt>Used for this plan</dt>
        <dd>
          {plan.solver.name === 'or-tools' ? 'Google OR-Tools' : 'Savings + 2-opt'}
          {plan.solver.status === 'fallback' && <span className="tag tag--warning">Fallback</span>}
        </dd>
      </div>
      {minutes !== null && (
        <div>
          <dt>Total driving</dt>
          <dd>{minutes.toLocaleString()} min</dd>
        </div>
      )}
      <div>
        <dt>Solve time</dt>
        <dd>{plan.solver.runtime_ms < 1 ? '< 1 ms' : `${Math.round(plan.solver.runtime_ms).toLocaleString()} ms`}</dd>
      </div>
      {plan.solver.note && (
        <div>
          <dt>Benchmark</dt>
          <dd>{plan.solver.note}</dd>
        </div>
      )}
    </dl>
  );
}
