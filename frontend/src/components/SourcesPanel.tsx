import type { NearbyHazard, SourceStatus } from '../api/types';
import { formatRelative } from '../lib/format';

const STATE_TEXT: Record<SourceStatus['state'], string> = {
  ok: 'OK',
  error: 'Failing',
  idle: 'Standby',
  'not-configured': 'No key',
};

/** Feed URLs are third-party data: only plain https links are rendered as links. */
const SAFE_URL = /^https:\/\/[^\s"'<>]+$/;

/** Where every number on screen comes from, and whether that source is healthy. */
export function SourcesPanel({ sources, hazards, now }: { sources: SourceStatus[]; hazards: NearbyHazard[]; now: number }) {
  return (
    <div className="sources">
      <ul className="source-list">
        {sources.map((s) => (
          <li key={s.id} className={`source source--${s.state}`}>
            <span className="source__state">{STATE_TEXT[s.state]}</span>
            <div>
              <p className="source__name">{s.label}</p>
              <p className="source__note">
                {s.state === 'error' && s.last_error ? s.last_error : s.note}
                {s.last_success_at && ` · ${formatRelative(s.last_success_at, now)}`}
                {s.last_latency_ms !== null && s.state === 'ok' && ` · ${s.last_latency_ms} ms`}
              </p>
            </div>
          </li>
        ))}
      </ul>
      <h3 className="subheading">Disaster feeds near this region</h3>
      {hazards.length === 0 ? (
        <p className="empty-state">No current GDACS or USGS events within 300 km.</p>
      ) : (
        <ul className="plain-list">
          {hazards.slice(0, 5).map((h) => (
            <li key={h.hazard_id}>
              {h.url && SAFE_URL.test(h.url) ? (
                <a href={h.url} target="_blank" rel="noreferrer noopener">
                  {h.title}
                </a>
              ) : (
                h.title
              )}{' '}
              · {h.distance_km} km{h.alert_level ? ` · ${h.alert_level}` : ''}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
