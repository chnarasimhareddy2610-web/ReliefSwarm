import { useId, useState, type FormEvent } from 'react';
import { api } from '../api/client';
import type { SimConditionKind, Snapshot } from '../api/types';
import type { OperatorSession } from '../hooks/useOperator';

/**
 * Operator controls. Viewing is open to everyone; anything that changes state
 * (switching data source, scanning, injecting scenarios) needs the access code.
 */
export function OperationsPanel({ snapshot, operator }: { snapshot: Snapshot; operator: OperatorSession }) {
  if (!operator.token) return <UnlockForm operator={operator} />;
  return <Controls snapshot={snapshot} operator={operator} />;
}

function UnlockForm({ operator }: { operator: OperatorSession }) {
  const [code, setCode] = useState('');
  const inputId = useId();
  const errorId = useId();
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (await operator.unlock(code)) setCode('');
  };
  return (
    <form className="unlock" onSubmit={submit} noValidate>
      <p className="unlock__text">Controls are locked. Viewing does not need a code.</p>
      <label htmlFor={inputId} className="field-label">
        Operator access code
      </label>
      <div className="inline-field">
        <input
          id={inputId}
          type="password"
          autoComplete="off"
          value={code}
          onChange={(e) => setCode(e.target.value)}
          aria-invalid={operator.error ? 'true' : undefined}
          aria-describedby={operator.error ? errorId : undefined}
        />
        <button type="submit" className="button" disabled={operator.unlocking}>
          {operator.unlocking ? 'Checking…' : 'Unlock'}
        </button>
      </div>
      {operator.error && (
        <p id={errorId} className="field-error" role="alert">
          {operator.error}
        </p>
      )}
    </form>
  );
}

function Controls({ snapshot, operator }: { snapshot: Snapshot; operator: OperatorSession }) {
  const [busy, setBusy] = useState<string | null>(null);
  const [kind, setKind] = useState<SimConditionKind>('cloudburst');
  const [target, setTarget] = useState<string>(snapshot.region.sites.find((s) => s.kind !== 'depot')?.site_id ?? '');
  const ids = { region: useId(), kind: useId(), target: useId(), mode: useId() };
  const simulation = snapshot.settings.mode === 'simulation';
  const preset = snapshot.simulation.presets.find((p) => p.kind === kind);
  const names = new Map(snapshot.region.sites.map((s) => [s.site_id, s.name]));
  const targetValid = target === '' || names.has(target);

  const act = async (label: string, action: (token: string) => Promise<unknown>) => {
    setBusy(label);
    try {
      await operator.run(action);
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="controls">
      <p className="operator-badge">
        <span className="operator-badge__dot" aria-hidden="true" />
        Signed in as <strong>{operator.name ?? 'operator'}</strong>
      </p>
      <div className="controls__row">
        <label htmlFor={ids.region} className="field-label">
          Region
        </label>
        <select
          id={ids.region}
          value={snapshot.settings.region_id}
          disabled={busy !== null}
          onChange={(e) => {
            const regionId = e.target.value;
            setTarget('');
            void act('region', (t) => api.updateSettings(t, { region_id: regionId }));
          }}
        >
          {snapshot.regions.map((r) => (
            <option key={r.region_id} value={r.region_id}>
              {r.name}
            </option>
          ))}
        </select>
      </div>

      <fieldset className="controls__row segmented segmented--block" disabled={busy !== null}>
        <legend className="field-label">Data source</legend>
        <label>
          <input type="radio" name={ids.mode} checked={!simulation} onChange={() => void act('mode', (t) => api.updateSettings(t, { mode: 'live' }))} />
          Live feeds
        </label>
        <label>
          <input type="radio" name={ids.mode} checked={simulation} onChange={() => void act('mode', (t) => api.updateSettings(t, { mode: 'simulation' }))} />
          Simulation
        </label>
      </fieldset>

      <div className="controls__actions">
        <button type="button" className="button" disabled={busy !== null} onClick={() => void act('scan', (t) => api.scan(t))}>
          {busy === 'scan' ? 'Scanning…' : 'Run scan now'}
        </button>
        <button type="button" className="button button--quiet" onClick={operator.lock}>
          Lock controls
        </button>
      </div>

      {simulation ? (
        <form
          className="scenario"
          onSubmit={(e) => {
            e.preventDefault();
            if (!targetValid) return;
            void act('inject', (t) => api.injectCondition(t, kind, target === '' ? null : target));
          }}
        >
          <h3 className="subheading">Inject a scenario</h3>
          <label htmlFor={ids.kind} className="field-label">
            Condition
          </label>
          <select id={ids.kind} value={kind} onChange={(e) => setKind(e.target.value as SimConditionKind)}>
            {snapshot.simulation.presets.map((p) => (
              <option key={p.kind} value={p.kind}>
                {p.label}
              </option>
            ))}
          </select>
          {preset && <p className="field-hint">{preset.description}</p>}
          <label htmlFor={ids.target} className="field-label">
            Centred on
          </label>
          <select id={ids.target} value={target} onChange={(e) => setTarget(e.target.value)}>
            <option value="">Whole region</option>
            {snapshot.region.sites.map((s) => (
              <option key={s.site_id} value={s.site_id}>
                {s.name}
                {s.area ? ` (${s.area})` : ''}
              </option>
            ))}
          </select>
          <div className="controls__actions">
            <button type="submit" className="button button--primary" disabled={busy !== null}>
              {busy === 'inject' ? 'Injecting…' : 'Inject'}
            </button>
            <button
              type="button"
              className="button"
              disabled={busy !== null || snapshot.simulation.conditions.length === 0}
              onClick={() => void act('clear', (t) => api.clearConditions(t))}
            >
              Clear all
            </button>
          </div>
          {snapshot.simulation.conditions.length > 0 && (
            <ul className="plain-list scenario__active" aria-label="Active simulated conditions">
              {snapshot.simulation.conditions.map((c) => (
                <li key={c.condition_id}>
                  {snapshot.simulation.presets.find((p) => p.kind === c.kind)?.label ?? c.kind} ·{' '}
                  {c.target_site_id ? (names.get(c.target_site_id) ?? c.target_site_id) : 'whole region'}
                </li>
              ))}
            </ul>
          )}
        </form>
      ) : (
        <p className="field-hint">Switch to Simulation to inject floods, cloudbursts or storms. Live mode never mixes simulated data with real feeds.</p>
      )}

      {operator.actionError && (
        <p className="field-error" role="alert">
          {operator.actionError}
        </p>
      )}
    </div>
  );
}
