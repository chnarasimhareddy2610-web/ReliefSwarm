import { useId, useMemo, useState } from 'react';
import { api, ApiError } from '../api/client';
import type { Route, RouteComparison, RouteProfile } from '../api/logistics';
import type { Snapshot } from '../api/types';
import { AgentRuns } from '../components/common/AgentRuns';
import { Panel } from '../components/common/Panel';
import { StatStrip } from '../components/common/StatStrip';
import { ViewHeader } from '../components/common/ViewHeader';
import { TileMap } from '../components/map/TileMap';
import { MapStage } from '../components/map3d/MapStage';
import { pathCoords, sceneRoads } from '../components/map3d/scene';
import { toMapSites } from '../components/map/mapSites';
import { RoadOverlay, roadTone } from '../components/routing/RoadOverlay';
import { formatDuration, formatKm } from '../lib/logistics';

const PROFILE_LABEL: Record<RouteProfile, string> = { fastest: 'Fastest', balanced: 'Balanced', safest: 'Safest' };
const ORIGIN_KINDS = new Set(['depot', 'warehouse']);
const DESTINATION_KINDS = new Set(['camp', 'shelter', 'hospital']);

/** Agent 4 — Routing: the live road network and a what-if route planner with a speed/safety trade-off. */
export function RoutesView({ snapshot, now }: { snapshot: Snapshot; now: number }) {
  const logistics = snapshot.logistics;
  const threshold = logistics.settings.approval_risk_threshold;
  const sites = snapshot.region.sites;
  const origins = sites.filter((s) => ORIGIN_KINDS.has(s.kind));
  const destinations = sites.filter((s) => DESTINATION_KINDS.has(s.kind));
  const ids = { from: useId(), to: useId(), slider: useId(), sliderHint: useId() };

  const [from, setFrom] = useState(origins[0]?.site_id ?? '');
  const [to, setTo] = useState(logistics.requests[0]?.facility_id ?? destinations[0]?.site_id ?? '');
  const [floodCapable, setFloodCapable] = useState(false);
  const [aversion, setAversion] = useState(40);
  const [result, setResult] = useState<RouteComparison | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const nodes = useMemo(() => new Map(logistics.network.nodes.map((n) => [n.node_id, n])), [logistics.network.nodes]);
  const names = useMemo(() => new Map(sites.map((s) => [s.site_id, s.name])), [sites]);
  const mapSites = useMemo(() => toMapSites(snapshot), [snapshot]);

  const roads = logistics.network.roads;
  const counts = { closed: 0, flooded: 0, high: 0, medium: 0, low: 0 };
  for (const r of roads) counts[roadTone(r, threshold)]++;
  const unverified = roads.filter((r) => r.risk_unverified).length;
  const stale = result !== null && result.graph_version !== logistics.network.graph_version;

  const roads3d = useMemo(() => sceneRoads(nodes, roads, threshold), [nodes, roads, threshold]);
  const pick = (id: string) => (DESTINATION_KINDS.has(sites.find((s) => s.site_id === id)?.kind ?? '') ? setTo(id) : setFrom(id));

  const plan = async () => {
    setBusy(true);
    setError(null);
    try {
      setResult(await api.route(from, to, floodCapable, aversion));
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Route planning failed.');
    } finally {
      setBusy(false);
    }
  };

  const drawn = result?.chosen
    ? [
        ...result.profiles
          .filter((p) => p.route.edge_ids.join() !== result.chosen?.edge_ids.join())
          .map((p) => ({ key: p.profile, path: p.route.node_path, alt: true })),
        { key: 'chosen', path: result.chosen.node_path, alt: false },
      ]
    : [];

  return (
    <div className="view">
      <ViewHeader
        eyebrow="Agent 4 · Routing"
        title="Routes and road risk"
        lede={
          <>
            Each road segment carries a 0–10 risk from nearby hazard levels, plus closures and flooding reported to Agent 1. Routes minimise time + distance +
            risk², so low-risk roads cost little and dangerous ones are avoided unless there is no other way. Trips crossing a road above {threshold}/10 need
            operator approval.
          </>
        }
      />
      <StatStrip
        label="Road network summary"
        tiles={[
          { label: 'Road segments', value: roads.length, sub: `graph version ${logistics.network.graph_version}` },
          { label: 'Closed', value: counts.closed, tone: counts.closed ? 'severe' : undefined, sub: 'incidents reported' },
          { label: 'Flooded', value: counts.flooded, tone: counts.flooded ? 'warning' : undefined, sub: 'high-clearance trucks only' },
          {
            label: `Risk above ${threshold}`,
            value: counts.high,
            tone: counts.high ? 'warning' : undefined,
            sub: unverified ? `${unverified} unverified` : 'all verified',
          },
        ]}
      />
      <div className="view-grid">
        <div className="view-grid__main">
          <Panel title="Road network" meta={stale ? 'Network changed since this route was planned — plan again' : 'Live'}>
            <MapStage
              height={480}
              sites={mapSites}
              selectedId={to}
              onSelect={pick}
              roads={roads3d}
              routes={drawn.map((r) => ({ id: r.key, coords: pathCoords(nodes, r.path), alt: r.alt }))}
              flat={
                <TileMap
                  sites={mapSites}
                  selectedId={to}
                  onSelect={pick}
                  height={460}
                  overlay={(project) => <RoadOverlay project={project} nodes={nodes} roads={roads} threshold={threshold} routes={drawn} />}
                />
              }
            />
            <ul className="plain-list map-legend--row" aria-label="Map key">
              <li>
                <span className="legend-line legend-line--low" aria-hidden="true" /> Low risk
              </li>
              <li>
                <span className="legend-line legend-line--medium" aria-hidden="true" /> Risk 3–{threshold} or unverified
              </li>
              <li>
                <span className="legend-line legend-line--high" aria-hidden="true" /> Risk above {threshold}
              </li>
              <li>
                <span className="legend-line legend-line--flooded" aria-hidden="true" /> Flooded
              </li>
              <li>
                <span className="legend-line legend-line--closed" aria-hidden="true" /> Closed
              </li>
              <li>
                <span className="legend-line" aria-hidden="true" /> Chosen route
              </li>
              <li>
                <span className="legend-line legend-line--alt" aria-hidden="true" /> Alternative
              </li>
            </ul>
          </Panel>
          <Panel title="Route options" meta={result?.chosen ? `${names.get(result.from) ?? result.from} → ${names.get(result.to) ?? result.to}` : undefined}>
            {result ? (
              result.chosen ? (
                <RouteTable result={result} threshold={threshold} />
              ) : (
                <p className="notice notice--danger">
                  No open route{result.flood_capable ? '' : ' for a standard vehicle'}.{' '}
                  {result.flood_capable ? 'The destination is cut off.' : 'Try a high-clearance truck.'}
                </p>
              )
            ) : (
              <p className="empty-state">Choose a start and destination, then plan a route to compare the fastest, balanced and safest options.</p>
            )}
          </Panel>
        </div>
        <aside className="view-grid__side" aria-label="Route planner">
          <Panel title="Plan a route">
            <form
              className="controls"
              onSubmit={(e) => {
                e.preventDefault();
                void plan();
              }}
            >
              <div className="field">
                <label htmlFor={ids.from} className="field-label">
                  From
                </label>
                <select id={ids.from} value={from} onChange={(e) => setFrom(e.target.value)}>
                  {origins.map((s) => (
                    <option key={s.site_id} value={s.site_id}>
                      {s.name}
                    </option>
                  ))}
                </select>
              </div>
              <div className="field">
                <label htmlFor={ids.to} className="field-label">
                  To
                </label>
                <select id={ids.to} value={to} onChange={(e) => setTo(e.target.value)}>
                  {destinations.map((s) => (
                    <option key={s.site_id} value={s.site_id}>
                      {s.name}
                    </option>
                  ))}
                </select>
              </div>
              <fieldset className="segmented segmented--block">
                <legend className="field-label">Vehicle</legend>
                <label>
                  <input type="radio" name="vehicle-class" checked={!floodCapable} onChange={() => setFloodCapable(false)} />
                  Standard
                </label>
                <label>
                  <input type="radio" name="vehicle-class" checked={floodCapable} onChange={() => setFloodCapable(true)} />
                  High-clearance
                </label>
              </fieldset>
              <div className="field">
                <label htmlFor={ids.slider} className="field-label">
                  Speed vs safety: {aversion}
                </label>
                <input
                  id={ids.slider}
                  className="range"
                  type="range"
                  min={0}
                  max={100}
                  step={5}
                  value={aversion}
                  aria-describedby={ids.sliderHint}
                  aria-valuetext={`${aversion}: ${aversion < 25 ? 'favour speed' : aversion > 70 ? 'favour safety' : 'balanced'}`}
                  onChange={(e) => setAversion(Number(e.target.value))}
                />
                <div className="range-labels" aria-hidden="true">
                  <span>Fastest</span>
                  <span>Safest</span>
                </div>
                <p className="field-hint" id={ids.sliderHint}>
                  Higher values accept longer drives to stay off risky roads.
                </p>
              </div>
              <div className="controls__actions">
                <button type="submit" className="button button--primary" disabled={busy || !from || !to}>
                  {busy ? 'Planning…' : 'Plan route'}
                </button>
              </div>
              <div role="status">{error && <p className="notice notice--danger">{error}</p>}</div>
            </form>
          </Panel>
          <Panel title="Roads needing attention" meta={`${counts.closed + counts.flooded + counts.high}`}>
            <AttentionList snapshot={snapshot} threshold={threshold} />
          </Panel>
          <Panel title="Agent runs" meta="Routing">
            <AgentRuns runs={logistics.agent_runs.routing} now={now} />
          </Panel>
        </aside>
      </div>
    </div>
  );
}

function RouteTable({ result, threshold }: { result: RouteComparison; threshold: number }) {
  const chosen = result.chosen as Route;
  const rows: { label: string; route: Route; chosen: boolean }[] = [
    { label: 'Your setting', route: chosen, chosen: true },
    ...result.profiles.map((p) => ({ label: PROFILE_LABEL[p.profile], route: p.route, chosen: false })),
  ];
  return (
    <>
      <div className="table-scroll">
        <table className="data-table data-table--compact">
          <caption className="visually-hidden">Route options compared by time, distance and risk.</caption>
          <thead>
            <tr>
              <th scope="col">Option</th>
              <th scope="col" className="num">
                Drive time
              </th>
              <th scope="col" className="num">
                Distance
              </th>
              <th scope="col" className="num">
                Highest risk
              </th>
              <th scope="col" className="num">
                Risk exposure
              </th>
              <th scope="col">Notes</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.label} className={r.chosen ? 'is-selected' : undefined}>
                <th scope="row">{r.label}</th>
                <td className="num">{formatDuration(r.route.duration_s)}</td>
                <td className="num">{formatKm(r.route.distance_m)}</td>
                <td className={`num${r.route.max_risk > threshold ? ' text-danger' : ''}`}>{r.route.max_risk.toFixed(1)} / 10</td>
                <td className="num">{r.route.risk_exposure.toFixed(1)}</td>
                <td>
                  {r.route.max_risk > threshold && <span className="tag tag--severe">Needs approval</span>}
                  {r.route.uses_flooded && <span className="tag tag--info">Through flood water</span>}
                  {r.route.uses_unverified && <span className="tag tag--warning">Unverified roads</span>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="field-hint">
        Risk exposure is the sum of risk × km along the route. A* settled {chosen.expanded} junctions to find this route; Dijkstra needs{' '}
        {result.dijkstra_expanded ?? '—'} for the same answer.
      </p>
    </>
  );
}

function AttentionList({ snapshot, threshold }: { snapshot: Snapshot; threshold: number }) {
  const { roads, nodes } = snapshot.logistics.network;
  const label = useMemo(() => {
    const byId = new Map(nodes.map((n) => [n.node_id, n.label ?? `junction ${n.node_id.replace(/^J-0*/, '')}`]));
    return (id: string) => byId.get(id) ?? id;
  }, [nodes]);
  const flagged = roads
    .map((r) => ({ road: r, tone: roadTone(r, threshold) }))
    .filter((r) => r.tone === 'closed' || r.tone === 'flooded' || r.tone === 'high')
    .sort((a, b) => b.road.risk - a.road.risk)
    .slice(0, 12);
  if (flagged.length === 0) return <p className="empty-state">No closed, flooded or high-risk roads.</p>;
  const text = { closed: 'Closed', flooded: 'Flooded', high: 'High risk' } as const;
  return (
    <ul className="plain-list unmet-list">
      {flagged.map(({ road, tone }) => (
        <li key={road.edge_id}>
          <span className={`tag tag--${tone === 'flooded' ? 'info' : 'severe'}`}>{text[tone as keyof typeof text]}</span> {label(road.from)} – {label(road.to)}{' '}
          <span className="muted">
            ({road.road_class === 'bridge' ? 'bridge, ' : ''}risk {road.risk.toFixed(1)}
            {road.closure_reason ? `, ${road.closure_reason.toLowerCase()}` : ''})
          </span>
        </li>
      ))}
    </ul>
  );
}
