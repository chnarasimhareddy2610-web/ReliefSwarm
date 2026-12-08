import { useId, useState } from 'react';
import type { Product, RequestInput, ValidationIssue } from '../../api/logistics';
import type { Site } from '../../api/types';

export interface RequestFormValues {
  facility_id: string;
  items: { item_id: string; quantity: string }[];
  deadline_hours: string;
  note: string;
}

export const EMPTY_FORM: RequestFormValues = { facility_id: '', items: [{ item_id: '', quantity: '' }], deadline_hours: '6', note: '' };

interface Props {
  facilities: Site[];
  catalog: Product[];
  /** Starting values (e.g. a parsed field report). Give the form a new `key` to load a new draft. */
  initial: RequestFormValues;
  onSubmit: (input: RequestInput) => Promise<{ ok: true; warnings: ValidationIssue[] } | { ok: false; message: string; issues: ValidationIssue[] }>;
}

/** Operator form for a new relief request. The server re-validates everything. */
export function RequestForm({ facilities, catalog, initial, onSubmit }: Props) {
  const [values, setValues] = useState<RequestFormValues>(initial);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ tone: 'ok' | 'danger'; message: string; issues: ValidationIssue[] } | null>(null);
  const ids = { facility: useId(), deadline: useId(), note: useId(), items: useId() };

  const setItem = (index: number, patch: Partial<RequestFormValues['items'][number]>) =>
    setValues((v) => ({ ...v, items: v.items.map((item, i) => (i === index ? { ...item, ...patch } : item)) }));

  const submit = async () => {
    const items = values.items.filter((i) => i.item_id && i.quantity).map((i) => ({ item_id: i.item_id, quantity: Number(i.quantity) }));
    const input: RequestInput = {
      facility_id: values.facility_id,
      items,
      deadline_hours: Number(values.deadline_hours),
      ...(values.note.trim() ? { note: values.note.trim() } : {}),
    };
    setBusy(true);
    const outcome = await onSubmit(input);
    setBusy(false);
    if (outcome.ok) {
      setValues(EMPTY_FORM);
      setResult({ tone: 'ok', message: 'Request created and ranked.', issues: outcome.warnings });
    } else {
      setResult({ tone: 'danger', message: outcome.message, issues: outcome.issues });
    }
  };

  return (
    <form
      className="controls"
      aria-describedby={result ? `${ids.items}-result` : undefined}
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <div className="field">
        <label htmlFor={ids.facility} className="field-label">
          Facility
        </label>
        <select id={ids.facility} value={values.facility_id} required onChange={(e) => setValues((v) => ({ ...v, facility_id: e.target.value }))}>
          <option value="">Choose a camp, shelter or hospital</option>
          {facilities.map((s) => (
            <option key={s.site_id} value={s.site_id}>
              {s.name}
              {s.area ? ` (${s.area})` : ''}
            </option>
          ))}
        </select>
      </div>

      <fieldset className="item-rows">
        <legend className="field-label">Items</legend>
        {values.items.map((item, index) => (
          <div className="item-row" key={index}>
            <label className="visually-hidden" htmlFor={`${ids.items}-item-${index}`}>
              Item {index + 1}
            </label>
            <select id={`${ids.items}-item-${index}`} value={item.item_id} onChange={(e) => setItem(index, { item_id: e.target.value })}>
              <option value="">Item…</option>
              {catalog.map((p) => (
                <option key={p.item_id} value={p.item_id}>
                  {p.name} ({p.unit})
                </option>
              ))}
            </select>
            <label className="visually-hidden" htmlFor={`${ids.items}-qty-${index}`}>
              Quantity for item {index + 1}
            </label>
            <input
              id={`${ids.items}-qty-${index}`}
              type="number"
              inputMode="numeric"
              min={1}
              max={100000}
              step={1}
              placeholder="Qty"
              value={item.quantity}
              onChange={(e) => setItem(index, { quantity: e.target.value })}
            />
            <button
              type="button"
              className="button button--quiet button--small"
              aria-label={`Remove item ${index + 1}`}
              disabled={values.items.length === 1}
              onClick={() => setValues((v) => ({ ...v, items: v.items.filter((_, i) => i !== index) }))}
            >
              Remove
            </button>
          </div>
        ))}
        <button
          type="button"
          className="button button--small"
          disabled={values.items.length >= 15}
          onClick={() => setValues((v) => ({ ...v, items: [...v.items, { item_id: '', quantity: '' }] }))}
        >
          Add item
        </button>
      </fieldset>

      <div className="form-grid">
        <div className="field">
          <label htmlFor={ids.deadline} className="field-label">
            Needed within (hours)
          </label>
          <input
            id={ids.deadline}
            type="number"
            inputMode="decimal"
            min={0.5}
            max={168}
            step={0.5}
            required
            value={values.deadline_hours}
            onChange={(e) => setValues((v) => ({ ...v, deadline_hours: e.target.value }))}
          />
        </div>
      </div>
      <div className="field">
        <label htmlFor={ids.note} className="field-label">
          Note (optional)
        </label>
        <input id={ids.note} type="text" maxLength={500} value={values.note} onChange={(e) => setValues((v) => ({ ...v, note: e.target.value }))} />
      </div>

      <div className="controls__actions">
        <button type="submit" className="button button--primary" disabled={busy}>
          {busy ? 'Creating…' : 'Create request'}
        </button>
        <button type="button" className="button button--quiet" onClick={() => setValues(EMPTY_FORM)}>
          Clear
        </button>
      </div>

      <div id={`${ids.items}-result`} role="status">
        {result && (
          <div className={`notice notice--${result.tone}`}>
            <p>{result.message}</p>
            {result.issues.length > 0 && (
              <ul className="plain-list">
                {result.issues.map((issue, i) => (
                  <li key={i}>
                    {issue.severity === 'warning' ? 'Check: ' : ''}
                    {issue.message}
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
      </div>
    </form>
  );
}
