import { useId, useState } from 'react';
import { api } from '../../api/client';
import type { Product, Trip, Vehicle } from '../../api/logistics';
import type { OperatorSession } from '../../hooks/useOperator';
import { APPROVAL_RULE_LABEL, VEHICLE_TYPE_LABEL, formatDuration, formatKm, summariseLines, tripItems } from '../../lib/logistics';

interface Props {
  trip: Trip;
  vehicle: Vehicle | undefined;
  siteName: (id: string) => string;
  products: Map<string, Product>;
  operator: OperatorSession;
  /** Route risk above which approval is required. */
  threshold: number;
}

/** One trip the swarm will not send on its own: why, what it carries, and the decision. */
export function ApprovalCard({ trip, vehicle, siteName, products, operator, threshold }: Props) {
  const ids = { heading: useId(), reason: useId() };
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const pickup = trip.stops.find((s) => s.kind === 'pickup');
  const drops = trip.stops.filter((s) => s.kind === 'drop');

  const decide = async (action: 'approve' | 'reject') => {
    if (action === 'reject' && reason.trim().length < 3) {
      setError('Give a short reason so the field team knows why.');
      document.getElementById(ids.reason)?.focus();
      return;
    }
    setBusy(true);
    setError(null);
    const outcome = await operator.attempt((t) => (action === 'approve' ? api.approveTrip(t, trip.trip_id) : api.rejectTrip(t, trip.trip_id, reason.trim())));
    setBusy(false);
    if (!outcome.ok) setError(outcome.error.message);
  };

  return (
    <li className="approval-card" aria-labelledby={ids.heading}>
      <div className="approval-card__head">
        <h3 id={ids.heading} className="panel__title">
          {pickup ? siteName(pickup.site_id) : 'Pickup'} → {drops.map((d) => siteName(d.site_id)).join(', ')}
        </h3>
        <span className="mono muted">{trip.trip_id}</span>
      </div>
      <p className="field-hint">
        {vehicle ? `${vehicle.call_sign} (${VEHICLE_TYPE_LABEL[vehicle.type]})` : trip.vehicle_id} · {formatKm(trip.distance_m)} · about{' '}
        {formatDuration(trip.duration_s)} · highest road risk{' '}
        <span className={trip.max_risk > threshold ? 'text-danger' : undefined}>{trip.max_risk.toFixed(1)}/10</span>
      </p>
      <p className="field-hint">Carries {summariseLines(tripItems(trip), products, 4)}</p>
      <ul className="plain-list approval-card__reasons" aria-label="Why approval is needed">
        {trip.approval.reasons.map((r) => (
          <li key={r.rule}>
            <span className="tag tag--warning">{APPROVAL_RULE_LABEL[r.rule]}</span> {r.detail}
          </li>
        ))}
      </ul>
      {operator.token ? (
        <div className="approval-card__actions">
          <button type="button" className="button button--primary button--small" disabled={busy} onClick={() => void decide('approve')}>
            Approve and dispatch
          </button>
          <div className="field">
            <label htmlFor={ids.reason} className="visually-hidden">
              Reason for rejecting {trip.trip_id}
            </label>
            <input
              id={ids.reason}
              type="text"
              value={reason}
              maxLength={200}
              placeholder="Reason, e.g. convoy escort not available"
              onChange={(e) => setReason(e.target.value)}
            />
          </div>
          <button type="button" className="button button--danger button--small" disabled={busy} onClick={() => void decide('reject')}>
            Reject
          </button>
        </div>
      ) : (
        <p className="field-hint">Unlock operator controls to approve or reject.</p>
      )}
      <div role="status">{error && <p className="notice notice--danger">{error}</p>}</div>
    </li>
  );
}
