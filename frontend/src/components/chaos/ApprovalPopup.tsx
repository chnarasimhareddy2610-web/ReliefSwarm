import { useEffect, useId, useRef, useState } from 'react';
import { api } from '../../api/client';
import type { Snapshot } from '../../api/types';
import type { OperatorSession } from '../../hooks/useOperator';
import { useChaos } from '../../lib/chaos';
import { APPROVAL_RULE_LABEL, formatKm } from '../../lib/logistics';
import { viewHref } from '../../lib/router';

/**
 * After a crisis is injected, the first trip the coordinator will not send on
 * its own pops up for a decision, so the cascade ends with a human in the loop.
 */
export function ApprovalPopup({ snapshot, operator }: { snapshot: Snapshot; operator: OperatorSession }) {
  const { armedAt } = useChaos();
  const [dismissed, setDismissed] = useState<ReadonlySet<string>>(() => new Set());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const ids = { title: useId(), body: useId() };
  const approveRef = useRef<HTMLButtonElement>(null);

  const logistics = snapshot.logistics;
  const trip = armedAt && operator.token ? logistics.trips.find((t) => t.status === 'awaiting_approval' && !dismissed.has(t.trip_id)) : undefined;
  const tripId = trip?.trip_id ?? null;

  useEffect(() => {
    if (!tripId) return;
    approveRef.current?.focus();
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setDismissed((d) => new Set(d).add(tripId));
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [tripId]);

  if (!trip) return null;
  const names = new Map(snapshot.region.sites.map((s) => [s.site_id, s.name]));
  const name = (id: string) => names.get(id) ?? id;
  const vehicle = logistics.vehicles.find((v) => v.vehicle_id === trip.vehicle_id);
  const pickup = trip.stops.find((s) => s.kind === 'pickup');
  const drops = trip.stops.filter((s) => s.kind === 'drop');
  const dismiss = () => setDismissed((d) => new Set(d).add(trip.trip_id));

  const approve = async () => {
    setBusy(true);
    setError(null);
    const outcome = await operator.attempt((t) => api.approveTrip(t, trip.trip_id));
    setBusy(false);
    if (outcome.ok) dismiss();
    else setError(outcome.error.message);
  };

  return (
    <div className="approval-pop" role="alertdialog" aria-labelledby={ids.title} aria-describedby={ids.body}>
      <p className="approval-pop__eyebrow">Agent 7 · Coordinator needs a decision</p>
      <h2 id={ids.title} className="approval-pop__title">
        {pickup ? name(pickup.site_id) : 'Pickup'} → {drops.map((d) => name(d.site_id)).join(', ')}
      </h2>
      <div id={ids.body}>
        <p className="approval-pop__meta">
          <span className="mono">{trip.trip_id}</span> · {vehicle?.call_sign ?? trip.vehicle_id} · {formatKm(trip.distance_m)} · road risk{' '}
          {trip.max_risk.toFixed(1)}/10
        </p>
        <ul className="plain-list approval-pop__reasons">
          {trip.approval.reasons.map((r) => (
            <li key={r.rule}>
              <strong>{APPROVAL_RULE_LABEL[r.rule]}:</strong> {r.detail}
            </li>
          ))}
        </ul>
      </div>
      {error && <p className="notice notice--danger">{error}</p>}
      <div className="approval-pop__actions">
        <button ref={approveRef} type="button" className="button button--primary" disabled={busy} onClick={() => void approve()}>
          Approve and dispatch
        </button>
        <a className="button" href={viewHref('coordinator')} onClick={dismiss}>
          Review in Coordinator
        </a>
        <button type="button" className="button button--quiet" onClick={dismiss}>
          Later
        </button>
      </div>
    </div>
  );
}
