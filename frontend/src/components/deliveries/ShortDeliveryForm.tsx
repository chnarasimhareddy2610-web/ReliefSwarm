import { useId, useState } from 'react';
import { api } from '../../api/client';
import type { DeliveryRecord } from '../../api/logistics';
import type { OperatorSession } from '../../hooks/useOperator';

/**
 * Receiver's count is lower than the manifest (damage, theft, miscount).
 * The missing units go back into planning as a boosted follow-up request (gap #2).
 */
export function ShortDeliveryForm({
  record,
  itemName,
  operator,
  onDone,
}: {
  record: DeliveryRecord;
  itemName: string;
  operator: OperatorSession;
  onDone: (text: string) => void;
}) {
  const ids = { received: useId(), note: useId(), hint: useId() };
  const [received, setReceived] = useState(String(Math.max(0, record.delivered - 1)));
  const [note, setNote] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  return (
    <form
      className="controls"
      noValidate
      aria-label={`Report a short delivery for ${record.delivery_id}`}
      onSubmit={(e) => {
        e.preventDefault();
        const value = Number(received);
        if (!Number.isInteger(value) || value < 0 || value >= record.delivered) {
          setError(`Enter a whole number from 0 to ${record.delivered - 1}.`);
          return;
        }
        setBusy(true);
        setError(null);
        void operator
          .attempt((t) => api.reportShortDelivery(t, record.delivery_id, value, note.trim()))
          .then((outcome) => {
            setBusy(false);
            if (!outcome.ok) return setError(outcome.error.message);
            const missing = record.delivered - value;
            onDone(`${missing} × ${itemName} re-queued${outcome.value.requeued ? ` as ${outcome.value.requeued.request_id} with boosted priority` : ''}.`);
          });
      }}
    >
      <p className="field-hint" id={ids.hint}>
        {record.delivery_id}: manifest says {record.delivered} × {itemName}.
      </p>
      <div className="field">
        <label htmlFor={ids.received} className="field-label">
          Units actually received
        </label>
        <input
          id={ids.received}
          type="number"
          inputMode="numeric"
          min={0}
          max={record.delivered - 1}
          step={1}
          required
          value={received}
          aria-describedby={ids.hint}
          aria-invalid={error ? true : undefined}
          onChange={(e) => setReceived(e.target.value)}
        />
      </div>
      <div className="field">
        <label htmlFor={ids.note} className="field-label">
          Note <span className="muted">(optional)</span>
        </label>
        <input id={ids.note} type="text" maxLength={280} value={note} placeholder="e.g. two cartons water-damaged" onChange={(e) => setNote(e.target.value)} />
      </div>
      <div className="controls__actions">
        <button type="submit" className="button button--primary button--small" disabled={busy}>
          {busy ? 'Saving…' : 'Record shortfall'}
        </button>
      </div>
      <div role="status">{error && <p className="notice notice--danger">{error}</p>}</div>
    </form>
  );
}
