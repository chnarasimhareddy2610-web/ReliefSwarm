import { useId, useState } from 'react';
import type { PriorityContribution, Product, ReliefRequest } from '../../api/logistics';
import { formatDateTime } from '../../lib/format';
import { BAND_LABEL, BAND_TONE, formatDue, outstanding, REQUEST_STATUS_LABEL, SOURCE_LABEL } from '../../lib/logistics';

/** Maximum points per factor (backend PRIORITY_POLICY). */
const MAX_POINTS: Record<PriorityContribution['code'], number> = {
  criticality: 30,
  facility: 15,
  hazard: 20,
  deadline: 20,
  population: 10,
  waiting: 5,
  requeue: 15,
};

interface Props {
  request: ReliefRequest;
  siteName: (id: string) => string;
  products: Map<string, Product>;
  now: number;
  canAct: boolean;
  onCancel: (reason: string) => Promise<boolean>;
  onSelect: (id: string) => void;
}

/** Why a request ranks where it does, and what is left to deliver. */
export function RequestDetail({ request, siteName, products, now, canAct, onCancel, onSelect }: Props) {
  const priority = request.priority;
  const cancellable = canAct && request.status !== 'cancelled' && request.status !== 'fulfilled' && request.lines.every((l) => l.allocated === 0);
  return (
    <div className="request-detail">
      <div className="site-detail__header">
        <div>
          <p className="site-detail__name">
            <span className="mono">{request.request_id}</span> · {siteName(request.facility_id)}
          </p>
          <p className="site-detail__meta">
            {SOURCE_LABEL[request.source]} · {REQUEST_STATUS_LABEL[request.status]} · due {formatDue(request.deadline, now)} ({formatDateTime(request.deadline)}
            )
          </p>
        </div>
        {priority && (
          <div className="site-detail__level">
            <span className={`tag tag--${BAND_TONE[priority.band]}`}>{BAND_LABEL[priority.band]}</span>
            <span className="site-detail__score">
              {priority.score}
              <span className="muted"> / 100</span>
            </span>
          </div>
        )}
      </div>

      {request.parent_request_id && (
        <p className="notice notice--info">
          Carries the undelivered remainder of{' '}
          <button type="button" className="link-button mono" onClick={() => onSelect(request.parent_request_id as string)}>
            {request.parent_request_id}
          </button>
          , with +{request.boost} priority points and the original deadline.
        </p>
      )}
      {request.note && <p className="field-hint">“{request.note}”</p>}

      {priority && (
        <>
          <h3 className="subheading">Score breakdown</h3>
          <ul className="factor-list" aria-label="Priority score contributions">
            {priority.contributions.map((c) => (
              <li key={c.code} className="factor">
                <span className="factor__title">{c.label}</span>
                <span className="num">
                  {c.points} / {MAX_POINTS[c.code]}
                </span>
                <span className="meter" aria-hidden="true">
                  <span className="meter__track">
                    <span className="meter__fill" style={{ width: `${Math.min(100, (c.points / MAX_POINTS[c.code]) * 100)}%` }} />
                  </span>
                </span>
                <span className="factor__detail">{c.detail}</span>
              </li>
            ))}
          </ul>
          <p className="field-hint">
            Load still to move: {Math.round(priority.requirement.weight_kg).toLocaleString()} kg, {Math.round(priority.requirement.volume_l).toLocaleString()} L
            {priority.requirement.cold_chain ? ' · needs a refrigerated vehicle' : ''}
            {priority.requirement.vehicle_loads > 1 ? ` · about ${priority.requirement.vehicle_loads} truck loads` : ''}.
          </p>
        </>
      )}

      <h3 className="subheading">Items</h3>
      <div className="table-scroll">
        <table className="data-table data-table--compact">
          <thead>
            <tr>
              <th scope="col">Item</th>
              <th scope="col" className="num">
                Requested
              </th>
              <th scope="col" className="num">
                On a trip
              </th>
              <th scope="col" className="num">
                Delivered
              </th>
              <th scope="col" className="num">
                Re-queued
              </th>
              <th scope="col" className="num">
                Left
              </th>
            </tr>
          </thead>
          <tbody>
            {request.lines.map((l) => {
              const product = products.get(l.item_id);
              return (
                <tr key={l.item_id}>
                  <th scope="row">
                    {product?.name ?? l.item_id}
                    {product?.cold_chain && <span className="tag tag--cold">Cold</span>}
                    {product?.criticality === 'life_saving' && <span className="visually-hidden"> (life-saving)</span>}
                  </th>
                  <td className="num">{l.requested.toLocaleString()}</td>
                  <td className="num">{l.allocated.toLocaleString()}</td>
                  <td className="num">{l.delivered.toLocaleString()}</td>
                  <td className="num">{l.requeued.toLocaleString()}</td>
                  <td className="num">{outstanding(l).toLocaleString()}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {cancellable && <CancelForm onCancel={onCancel} />}
    </div>
  );
}

function CancelForm({ onCancel }: { onCancel: (reason: string) => Promise<boolean> }) {
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const inputId = useId();
  if (!open) {
    return (
      <div className="controls__actions">
        <button type="button" className="button button--quiet" onClick={() => setOpen(true)}>
          Cancel request…
        </button>
      </div>
    );
  }
  return (
    <form
      className="alert__form"
      onSubmit={(e) => {
        e.preventDefault();
        if (reason.trim().length < 3) return;
        setBusy(true);
        void onCancel(reason.trim()).then((ok) => {
          setBusy(false);
          if (ok) setOpen(false);
        });
      }}
    >
      <label htmlFor={inputId} className="field-label">
        Reason for cancelling
      </label>
      <input id={inputId} type="text" value={reason} onChange={(e) => setReason(e.target.value)} minLength={3} maxLength={200} required />
      <div className="controls__actions">
        <button type="submit" className="button button--danger" disabled={busy || reason.trim().length < 3}>
          {busy ? 'Cancelling…' : 'Cancel request'}
        </button>
        <button type="button" className="button button--quiet" onClick={() => setOpen(false)}>
          Keep it
        </button>
      </div>
    </form>
  );
}
