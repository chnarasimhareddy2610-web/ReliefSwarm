import { useId, useMemo, useState } from 'react';
import type { Incident, IncidentKind, LogisticsSnapshot } from '../../api/logistics';
import type { Site } from '../../api/types';
import { formatRelative } from '../../lib/format';
import { formatKm } from '../../lib/logistics';

const KIND_LABEL: Record<IncidentKind, string> = {
  road_closure: 'Road closed',
  bridge_collapse: 'Bridge collapsed',
  debris: 'Debris on road',
  power_outage: 'Power outage',
  facility_damage: 'Facility damaged',
};

const ROAD_KINDS: ReadonlySet<IncidentKind> = new Set(['road_closure', 'bridge_collapse', 'debris']);

interface Props {
  logistics: LogisticsSnapshot;
  sites: Site[];
  canAct: boolean;
  now: number;
  onReport: (input: { kind: IncidentKind; edge_id?: string; site_id?: string; note?: string }) => Promise<string | null>;
  onResolve: (incidentId: string) => Promise<void>;
}

/**
 * Gap #1: what weather feeds cannot see. Closures, collapsed bridges, debris,
 * power cuts and damaged facilities, reported by operators; routing and
 * sourcing react to each one.
 */
export function IncidentsPanel({ logistics, sites, canAct, now, onReport, onResolve }: Props) {
  const active = logistics.incidents.filter((i) => i.status === 'active');
  const resolved = logistics.incidents.length - active.length;
  return (
    <div className="controls">
      {active.length === 0 ? (
        <p className="empty-state">No active incidents. All roads and sites are reported usable.</p>
      ) : (
        <ul className="plain-list incident-list">
          {active.map((incident) => (
            <IncidentItem key={incident.incident_id} incident={incident} now={now} canAct={canAct} onResolve={onResolve} />
          ))}
        </ul>
      )}
      {resolved > 0 && (
        <p className="field-hint">
          {resolved} resolved incident{resolved === 1 ? '' : 's'} kept in the activity log.
        </p>
      )}
      {canAct ? (
        <ReportForm logistics={logistics} sites={sites} onReport={onReport} />
      ) : (
        <p className="field-hint">Unlock operator controls to report an incident.</p>
      )}
    </div>
  );
}

function IncidentItem({ incident, now, canAct, onResolve }: { incident: Incident; now: number; canAct: boolean; onResolve: (id: string) => Promise<void> }) {
  const [busy, setBusy] = useState(false);
  return (
    <li className="incident">
      <div>
        <p>
          <span className={`tag tag--${incident.severity === 'major' ? 'severe' : 'warning'}`}>{incident.severity === 'major' ? 'Major' : 'Moderate'}</span>{' '}
          {incident.label}
        </p>
        <p className="field-hint">
          <span className="mono">{incident.incident_id}</span> · reported {formatRelative(incident.reported_at, now)}
          {incident.note ? ` · ${incident.note}` : ''}
        </p>
      </div>
      {canAct && (
        <button
          type="button"
          className="button button--small"
          disabled={busy}
          aria-label={`Mark ${incident.label} as resolved`}
          onClick={() => {
            setBusy(true);
            void onResolve(incident.incident_id).finally(() => setBusy(false));
          }}
        >
          {busy ? 'Resolving…' : 'Resolve'}
        </button>
      )}
    </li>
  );
}

function ReportForm({ logistics, sites, onReport }: { logistics: LogisticsSnapshot; sites: Site[]; onReport: Props['onReport'] }) {
  const [kind, setKind] = useState<IncidentKind>('road_closure');
  const [target, setTarget] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ tone: 'ok' | 'danger'; text: string } | null>(null);
  const ids = { kind: useId(), target: useId(), note: useId() };
  const onRoad = ROAD_KINDS.has(kind);

  const roads = useMemo(() => roadOptions(logistics), [logistics]);
  const choices = onRoad ? (kind === 'bridge_collapse' ? roads.filter((r) => r.bridge) : roads) : [];
  const siteChoices = sites.filter((s) => s.kind !== 'depot' || logistics.suppliers.some((sup) => sup.site_id === s.site_id));

  return (
    <form
      className="scenario"
      onSubmit={(e) => {
        e.preventDefault();
        if (!target) return;
        setBusy(true);
        void onReport({ kind, ...(onRoad ? { edge_id: target } : { site_id: target }), ...(note.trim() ? { note: note.trim() } : {}) }).then((error) => {
          setBusy(false);
          setMessage(error ? { tone: 'danger', text: error } : { tone: 'ok', text: 'Incident recorded. Routes and sourcing now avoid it.' });
          if (!error) {
            setTarget('');
            setNote('');
          }
        });
      }}
    >
      <h3 className="subheading">Report an incident</h3>
      <label htmlFor={ids.kind} className="field-label">
        What happened
      </label>
      <select
        id={ids.kind}
        value={kind}
        onChange={(e) => {
          setKind(e.target.value as IncidentKind);
          setTarget('');
        }}
      >
        {(Object.keys(KIND_LABEL) as IncidentKind[]).map((k) => (
          <option key={k} value={k}>
            {KIND_LABEL[k]}
          </option>
        ))}
      </select>
      <label htmlFor={ids.target} className="field-label">
        {onRoad ? 'Road segment' : 'Site'}
      </label>
      <select id={ids.target} value={target} required onChange={(e) => setTarget(e.target.value)}>
        <option value="">{onRoad ? 'Choose a road' : 'Choose a site'}</option>
        {onRoad
          ? choices.map((r) => (
              <option key={r.edge_id} value={r.edge_id}>
                {r.label}
              </option>
            ))
          : siteChoices.map((s) => (
              <option key={s.site_id} value={s.site_id}>
                {s.name}
              </option>
            ))}
      </select>
      <label htmlFor={ids.note} className="field-label">
        Note (optional)
      </label>
      <input id={ids.note} type="text" maxLength={280} value={note} onChange={(e) => setNote(e.target.value)} />
      <div className="controls__actions">
        <button type="submit" className="button" disabled={busy || !target}>
          {busy ? 'Recording…' : 'Record incident'}
        </button>
      </div>
      <div role="status">{message && <p className={`notice notice--${message.tone}`}>{message.text}</p>}</div>
    </form>
  );
}

/** Bridges first, then roads that touch a named site; junction-to-junction roads are left to the map. */
function roadOptions(logistics: LogisticsSnapshot) {
  const nodes = new Map(logistics.network.nodes.map((n) => [n.node_id, n]));
  const name = (id: string) => nodes.get(id)?.label ?? `junction ${id.replace(/^J-0*/, '')}`;
  return logistics.network.roads
    .filter((r) => r.road_class === 'bridge' || nodes.get(r.from)?.site_id || nodes.get(r.to)?.site_id)
    .map((r) => ({
      edge_id: r.edge_id,
      bridge: r.road_class === 'bridge',
      label: `${r.road_class === 'bridge' ? 'Bridge: ' : ''}${name(r.from)} – ${name(r.to)} (${formatKm(r.distance_m)})${r.status === 'closed' ? ' · closed' : ''}`,
    }))
    .sort((a, b) => Number(b.bridge) - Number(a.bridge) || a.label.localeCompare(b.label));
}
