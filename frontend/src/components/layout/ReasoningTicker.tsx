import { useState } from 'react';
import { formatTime } from '../../lib/format';
import type { TraceLine } from '../../lib/traces';

/**
 * Terminal-style strip of what each agent just decided and why. Collapsed it
 * shows the newest line; expanded, the recent history. Not a live region:
 * the screen-reader announcements elsewhere already cover urgent changes.
 */
export function ReasoningTicker({ traces }: { traces: TraceLine[] }) {
  const [open, setOpen] = useState(false);
  const shown = open ? traces : traces.slice(0, 1);
  return (
    <section className={`ticker${open ? ' ticker--open' : ''}`} aria-label="Agent reasoning">
      <button type="button" className="ticker__toggle" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        <span className="ticker__led" aria-hidden="true" />
        {open ? 'Hide reasoning' : 'Agent reasoning'}
      </button>
      {shown.length === 0 ? (
        <p className="ticker__line ticker__line--idle">Waiting for the first agent decision…</p>
      ) : (
        <ol className="ticker__lines">
          {shown.map((t) => (
            <li key={t.id} className={`ticker__line ticker__line--${t.status}`}>
              <time dateTime={t.at}>{formatTime(t.at)}</time>
              <span className="ticker__agent">
                [{t.step !== null ? `Agent ${t.step}` : 'Agent'} · {t.agent}]
              </span>{' '}
              {t.text}
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}
