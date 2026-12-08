import type { Snapshot } from '../../api/types';
import type { Connection } from '../../hooks/useSnapshot';
import { formatRelative, formatTime } from '../../lib/format';
import { ImpactTicker } from './ImpactTicker';

const CONNECTION_TEXT: Record<Connection, string> = {
  connecting: 'Connecting…',
  live: 'Live updates',
  reconnecting: 'Reconnecting…',
  polling: 'Refreshing every 30 s',
  offline: 'Disconnected',
};

interface TopBarProps {
  snapshot: Snapshot | null;
  connection: Connection;
  now: number;
  warRoom: boolean;
  onWarRoom: (on: boolean) => void;
}

export function TopBar({ snapshot, connection, now, warRoom, onWarRoom }: TopBarProps) {
  const run = snapshot?.weather?.last_run ?? null;
  const mode = snapshot?.settings.mode;
  return (
    <header className="topbar">
      <div className="topbar__brand">
        <svg width="22" height="22" viewBox="0 0 32 32" aria-hidden="true" focusable="false">
          <path d="M6 22 L16 6 L26 22 Z" fill="none" stroke="#fbb315" strokeWidth="3" strokeLinejoin="round" />
          <circle cx="16" cy="26" r="2.5" fill="#fff" />
        </svg>
        <h1 className="topbar__title">
          ReliefSwarm <span className="topbar__subtitle">Command Centre</span>
        </h1>
      </div>

      {snapshot && (
        <dl className="topbar__facts">
          <div>
            <dt>Region</dt>
            <dd>{snapshot.region.name}</dd>
          </div>
          <div>
            <dt>Data</dt>
            <dd>
              <span className={`mode-pill mode-pill--${mode}`}>{mode === 'simulation' ? `Simulation · seed ${snapshot.simulation.seed}` : 'Live feeds'}</span>
            </dd>
          </div>
          <div>
            <dt>Last scan</dt>
            <dd>
              {run ? (
                <>
                  <time dateTime={run.started_at}>{formatTime(run.started_at)}</time>
                  <span className="topbar__muted">
                    {' '}
                    · {run.duration_ms} ms{run.status !== 'ok' ? ` · ${run.status}` : ''}
                  </span>
                </>
              ) : (
                'Pending'
              )}
            </dd>
          </div>
          <div>
            <dt>Next scan</dt>
            <dd>{snapshot.schedule.scanning ? 'Scanning…' : formatRelative(snapshot.schedule.next_scan_at, now)}</dd>
          </div>
        </dl>
      )}

      <div className="topbar__end">
        <button type="button" className="war-toggle" aria-pressed={warRoom} onClick={() => onWarRoom(!warRoom)}>
          War room
        </button>
        <p className={`topbar__connection topbar__connection--${connection}`}>
          <span className="topbar__dot" aria-hidden="true" />
          {CONNECTION_TEXT[connection]}
        </p>
      </div>
      {snapshot && <ImpactTicker logistics={snapshot.logistics} />}
    </header>
  );
}
