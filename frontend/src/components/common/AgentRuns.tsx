import type { AgentRunRecord } from '../../api/logistics';
import { formatRelative } from '../../lib/format';

const STATUS_LABEL: Record<AgentRunRecord['status'], string> = { ok: 'Completed', partial: 'Partial', failed: 'Failed' };

/** The agent's recent runs: what triggered each, what it concluded, and how long it took. */
export function AgentRuns({ runs, now }: { runs: AgentRunRecord[] | undefined; now: number }) {
  if (!runs?.length) return <p className="empty-state">No runs yet.</p>;
  return (
    <ol className="run-list">
      {runs.map((run) => (
        <li key={run.run_id} className="run-list__item">
          <p className="run-list__meta">
            <time dateTime={run.started_at}>{formatRelative(run.started_at, now)}</time> · {run.trigger} · {run.duration_ms} ms
            {run.status !== 'ok' && <span className={`tag tag--${run.status === 'failed' ? 'severe' : 'warning'}`}>{STATUS_LABEL[run.status]}</span>}
          </p>
          <p>{run.summary}</p>
          {run.facts.length > 0 && (
            <ul className="plain-list field-hint">
              {run.facts.map((f, i) => (
                <li key={i}>{f}</li>
              ))}
            </ul>
          )}
        </li>
      ))}
    </ol>
  );
}
