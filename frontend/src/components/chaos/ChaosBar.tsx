import { useId, useRef, useState, type FormEvent } from 'react';
import { api } from '../../api/client';
import type { Snapshot } from '../../api/types';
import type { OperatorSession } from '../../hooks/useOperator';
import { CHAOS_HEADLINE, CHAOS_KINDS, CHAOS_LABEL, chaosStore, chaosTarget, type ChaosKind } from '../../lib/chaos';
import { radio, radioSupported, say, useRadioEnabled } from '../../lib/radio';
import { parseCommand } from '../../lib/voiceCommands';

interface Banner {
  tone: 'alert' | 'ok' | 'danger';
  title: string;
  text: string;
}

interface Recognition {
  lang: string;
  interimResults: boolean;
  maxAlternatives: number;
  start(): void;
  stop(): void;
  onresult: ((e: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
  onerror: ((e: { error: string }) => void) | null;
  onend: (() => void) | null;
}
type RecognitionCtor = new () => Recognition;

function recognitionCtor(): RecognitionCtor | null {
  if (typeof window === 'undefined') return null;
  const w = window as unknown as { SpeechRecognition?: RecognitionCtor; webkitSpeechRecognition?: RecognitionCtor };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}

const EXAMPLES = '"approve trip 1", "report bridge collapse at Relief Camp 03", "re-plan"';

/**
 * Chaos injector: one click breaks something real (a flood at the most urgent
 * camp, the bridge an active trip crosses, a cold store's power, a moving
 * truck), then forces a re-plan so the whole swarm visibly reacts. Also the
 * field radio: spoken alerts and push-to-talk operator commands.
 */
export function ChaosBar({ snapshot, operator }: { snapshot: Snapshot; operator: OperatorSession }) {
  const [busy, setBusy] = useState(false);
  const [banner, setBanner] = useState<Banner | null>(null);
  const [listening, setListening] = useState(false);
  const [command, setCommand] = useState('');
  const recognition = useRef<Recognition | null>(null);
  const radioOn = useRadioEnabled();
  const ids = { command: useId(), hint: useId() };
  const locked = !operator.token;
  const Speech = recognitionCtor();

  const inject = async (kind: ChaosKind, nearSiteId: string | null = null) => {
    const target = chaosTarget(snapshot, kind, nearSiteId);
    const title = target ? `${CHAOS_HEADLINE[kind]} · ${target.label}` : CHAOS_HEADLINE[kind];
    if (!target) return setBanner({ tone: 'danger', title, text: 'Nothing in the current scenario to hit.' });
    setBusy(true);
    setBanner({ tone: 'alert', title, text: 'Injected. Agents are re-assessing risk, sourcing, routes and fleet…' });
    chaosStore.strike(target);
    say(`${CHAOS_HEADLINE[kind]} at ${target.label}. All units stand by, swarm re-planning.`, true);
    const outcome = await operator.attempt(async (t) => {
      if (kind === 'flood') {
        if (snapshot.settings.mode !== 'simulation') await api.updateSettings(t, { mode: 'simulation' });
        await api.injectCondition(t, 'cloudburst', target.siteId ?? null);
      } else if (kind === 'bridge') {
        await api.reportIncident(t, { kind: target.incident ?? 'road_closure', edge_id: target.edgeId!, note: 'Chaos injector drill' });
      } else if (kind === 'power') {
        await api.reportIncident(t, { kind: 'power_outage', site_id: target.siteId!, note: 'Chaos injector drill' });
      } else {
        await api.breakdown(t, target.vehicleId!);
      }
      return (await api.plan(t)).plan;
    });
    setBusy(false);
    if (!outcome.ok) return setBanner({ tone: 'danger', title, text: outcome.error.message });
    const plan = outcome.value;
    setBanner({ tone: 'alert', title, text: `Re-planned (${plan.plan_id}): ${plan.summary}` });
  };

  const execute = async (raw: string) => {
    const cmd = parseCommand(raw, snapshot.region.sites);
    if (cmd.type === 'chaos') return inject(cmd.kind, cmd.siteId);
    if (cmd.type === 'unknown') {
      return setBanner({ tone: 'danger', title: 'Radio', text: `Did not catch a command in "${cmd.heard}". Try ${EXAMPLES}.` });
    }
    setBusy(true);
    const outcome = await operator.attempt(async (t) => {
      if (cmd.type === 'approve') return `${(await api.approveTrip(t, cmd.tripId)).trip.trip_id} approved and dispatched.`;
      if (cmd.type === 'reject') return `${(await api.rejectTrip(t, cmd.tripId, 'Rejected over field radio')).trip.trip_id} rejected.`;
      return `Re-planned: ${(await api.plan(t)).plan.summary}`;
    });
    setBusy(false);
    if (!outcome.ok) return setBanner({ tone: 'danger', title: 'Radio', text: outcome.error.message });
    setBanner({ tone: 'ok', title: 'Radio', text: outcome.value });
    say(outcome.value);
  };

  const talk = () => {
    if (!Speech) return;
    if (listening) return recognition.current?.stop();
    const rec = new Speech();
    rec.lang = 'en-IN';
    rec.interimResults = false;
    rec.maxAlternatives = 1;
    rec.onresult = (e) => {
      const heard = e.results[0]?.[0]?.transcript ?? '';
      setCommand(heard);
      if (heard) void execute(heard);
    };
    rec.onerror = (e) =>
      setBanner({ tone: 'danger', title: 'Radio', text: e.error === 'not-allowed' ? 'Microphone access was blocked.' : `Microphone error: ${e.error}.` });
    rec.onend = () => setListening(false);
    recognition.current = rec;
    setListening(true);
    rec.start();
  };

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (command.trim()) void execute(command);
  };

  return (
    <section className="chaos" aria-label="Simulate crisis">
      <div className="chaos__bar">
        <h2 className="chaos__title">
          <span className="chaos__siren" aria-hidden="true" />
          Simulate crisis
        </h2>
        <div className="chaos__buttons" role="group" aria-label="Crisis to inject" aria-describedby={locked ? ids.hint : undefined}>
          {CHAOS_KINDS.map((kind) => (
            <button key={kind} type="button" className={`chaos__btn chaos__btn--${kind}`} disabled={locked || busy} onClick={() => void inject(kind)}>
              {CHAOS_LABEL[kind]}
            </button>
          ))}
        </div>
        <div className="chaos__radio">
          {radioSupported() && (
            <button type="button" className="chaos__chip" aria-pressed={radioOn} onClick={() => radio.set(!radioOn)}>
              Field radio {radioOn ? 'on' : 'off'}
            </button>
          )}
          {!locked && Speech && (
            <button type="button" className={`chaos__chip chaos__ptt${listening ? ' is-live' : ''}`} aria-pressed={listening} onClick={talk} disabled={busy}>
              {listening ? 'Listening… tap to stop' : 'Push to talk'}
            </button>
          )}
          {!locked && (
            <form className="chaos__command" onSubmit={submit}>
              <label htmlFor={ids.command} className="visually-hidden">
                Radio command, for example {EXAMPLES}
              </label>
              <input
                id={ids.command}
                type="text"
                value={command}
                maxLength={160}
                placeholder="Radio: approve trip 1"
                onChange={(e) => setCommand(e.target.value)}
              />
              <button type="submit" className="chaos__chip" disabled={busy || !command.trim()}>
                Send
              </button>
            </form>
          )}
        </div>
      </div>
      {locked && (
        <p id={ids.hint} className="chaos__hint">
          Unlock operator controls in the left rail to inject a crisis or use the radio.
        </p>
      )}
      <div role="status" className="chaos__status">
        {banner && (
          <p key={`${banner.title}${banner.text}`} className={`chaos__banner chaos__banner--${banner.tone}`}>
            <strong>{banner.title}</strong> {banner.text}
            <button type="button" className="chaos__dismiss" aria-label="Dismiss message" onClick={() => setBanner(null)}>
              ×
            </button>
          </p>
        )}
      </div>
    </section>
  );
}
