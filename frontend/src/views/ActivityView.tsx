import { useEffect, useState } from 'react';
import { api } from '../api/client';
import type { AuditEntry } from '../api/audit';
import type { Snapshot } from '../api/types';
import { Panel } from '../components/common/Panel';
import { ViewHeader } from '../components/common/ViewHeader';
import { EventLog } from '../components/EventLog';
import type { OperatorSession } from '../hooks/useOperator';
import { formatTime } from '../lib/format';

const OUTCOME_TONE: Record<AuditEntry['outcome'], string> = { ok: 'normal', rejected: 'warning', failed: 'severe' };
const OUTCOME_LABEL: Record<AuditEntry['outcome'], string> = { ok: 'Done', rejected: 'Refused', failed: 'Error' };

/** Two records: what the agents decided (event bus) and what people did (operator audit trail). */
export function ActivityView({ snapshot, operator }: { snapshot: Snapshot; operator: OperatorSession }) {
  return (
    <div className="view">
      <ViewHeader
        eyebrow="Audit"
        title="Agent activity"
        lede="Agents never call each other directly. Each one publishes facts on the event bus and subscribes to what it needs, so the event log is the complete record of what the swarm decided. The operator audit trail records every action a person took, under their own name."
      />
      <Panel title="Operator audit trail" meta="who did what, and when">
        <AuditTrail operator={operator} version={snapshot.events[0]?.event.event_id ?? ''} />
      </Panel>
      <Panel title="Event bus" meta={`${snapshot.events.length} most recent, newest first`}>
        <EventLog events={snapshot.events} sites={snapshot.region.sites} tall />
      </Panel>
    </div>
  );
}

function AuditTrail({ operator, version }: { operator: OperatorSession; version: string }) {
  const [entries, setEntries] = useState<AuditEntry[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const { token } = operator;

  // Refetch whenever the bus moves on (new actions usually publish events).
  useEffect(() => {
    if (!token) return;
    let live = true;
    api
      .audit(token)
      .then((r) => live && (setEntries(r.entries), setError(null)))
      .catch((e: unknown) => live && setError(e instanceof Error ? e.message : 'Could not load the audit trail.'));
    return () => {
      live = false;
    };
  }, [token, version]);

  if (!token) return <p className="empty-state">Unlock operator controls to see the audit trail. It names people, so it is not public.</p>;
  if (error) return <p className="notice notice--danger">{error}</p>;
  if (!entries) return <p className="empty-state">Loading…</p>;
  if (entries.length === 0) return <p className="empty-state">No operator actions recorded yet.</p>;
  return (
    <div className="table-scroll">
      <table className="data-table data-table--compact">
        <caption className="visually-hidden">Operator actions, newest first, with who performed each one and how it ended.</caption>
        <thead>
          <tr>
            <th scope="col">Time</th>
            <th scope="col">Operator</th>
            <th scope="col">Action</th>
            <th scope="col">Item</th>
            <th scope="col">Result</th>
          </tr>
        </thead>
        <tbody>
          {entries.map((e) => (
            <tr key={e.seq}>
              <td className="nowrap">
                <time dateTime={e.at}>{formatTime(e.at)}</time>
              </td>
              <td>
                <strong>{e.operator}</strong>
              </td>
              <td>{e.action}</td>
              <td className="mono">{e.target ?? '—'}</td>
              <td>
                <span className={`tag tag--${OUTCOME_TONE[e.outcome]}`}>
                  {OUTCOME_LABEL[e.outcome]} · {e.status}
                </span>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
