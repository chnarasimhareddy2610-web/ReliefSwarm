import { useState } from 'react';
import type { Alert, Site } from '../../api/types';
import { formatRelative, formatTime } from '../../lib/format';
import { RiskBadge } from '../common/RiskBadge';

interface AlertsPanelProps {
  alerts: Alert[];
  sites: Site[];
  canAct: boolean;
  now: number;
  onAcknowledge: (alertId: string, note: string) => Promise<void>;
  onSelectSite: (siteId: string) => void;
}

export function AlertsPanel({ alerts, sites, canAct, now, onAcknowledge, onSelectSite }: AlertsPanelProps) {
  const names = new Map(sites.map((s) => [s.site_id, s.name]));
  const open = alerts.filter((a) => a.status !== 'cleared');
  const cleared = alerts.filter((a) => a.status === 'cleared').slice(0, 5);

  return (
    <div className="alerts">
      {open.length === 0 ? (
        <p className="empty-state">No open alerts. Alerts open automatically when a site reaches Warning or Severe.</p>
      ) : (
        <ul className="alert-list">
          {open.map((alert) => (
            <AlertItem
              key={alert.alert_id}
              alert={alert}
              siteName={names.get(alert.site_id) ?? alert.site_id}
              canAct={canAct}
              now={now}
              onAcknowledge={onAcknowledge}
              onSelectSite={onSelectSite}
            />
          ))}
        </ul>
      )}
      {cleared.length > 0 && (
        <details className="alerts__cleared">
          <summary>Recently cleared ({cleared.length})</summary>
          <ul className="plain-list">
            {cleared.map((a) => (
              <li key={a.alert_id}>
                {names.get(a.site_id) ?? a.site_id}: {a.level} alert cleared at {formatTime(a.cleared_at)}
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}

function AlertItem({
  alert,
  siteName,
  canAct,
  now,
  onAcknowledge,
  onSelectSite,
}: {
  alert: Alert;
  siteName: string;
  canAct: boolean;
  now: number;
  onAcknowledge: AlertsPanelProps['onAcknowledge'];
  onSelectSite: AlertsPanelProps['onSelectSite'];
}) {
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const noteId = `ack-note-${alert.alert_id}`;
  const acknowledged = alert.status === 'acknowledged';

  return (
    <li className={`alert alert--${alert.level}${acknowledged ? ' alert--acknowledged' : ''}`}>
      <div className="alert__head">
        <RiskBadge level={alert.level} compact />
        <button type="button" className="link-button alert__site" onClick={() => onSelectSite(alert.site_id)}>
          {siteName}
        </button>
        <time className="alert__time" dateTime={alert.updated_at} title={new Date(alert.updated_at).toLocaleString()}>
          {formatRelative(alert.updated_at, now)}
        </time>
      </div>
      <ul className="alert__reasons">
        {alert.reasons.map((reason) => (
          <li key={reason}>{reason}</li>
        ))}
      </ul>
      {acknowledged ? (
        <p className="alert__ack">
          Acknowledged {formatTime(alert.acknowledged_at)}
          {alert.acknowledgement_note ? `: “${alert.acknowledgement_note}”` : ''}
        </p>
      ) : canAct ? (
        <form
          className="alert__form"
          onSubmit={async (e) => {
            e.preventDefault();
            setBusy(true);
            try {
              await onAcknowledge(alert.alert_id, note);
            } finally {
              setBusy(false);
            }
          }}
        >
          <label htmlFor={noteId} className="visually-hidden">
            Note for {siteName} alert (optional)
          </label>
          <input id={noteId} type="text" maxLength={280} placeholder="Note (optional)" value={note} onChange={(e) => setNote(e.target.value)} />
          <button type="submit" className="button button--small" disabled={busy}>
            {busy ? 'Saving…' : 'Acknowledge'}
          </button>
        </form>
      ) : (
        <p className="alert__ack alert__ack--locked">Awaiting acknowledgement. Unlock operator controls to acknowledge.</p>
      )}
    </li>
  );
}
