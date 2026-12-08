import type { Snapshot } from '../api/types';

export interface TraceLine {
  id: string;
  at: string;
  step: number | null;
  agent: string;
  text: string;
  status: 'ok' | 'warn' | 'fail';
}

/** Every agent's recent decisions as one-line traces, newest first. */
export function buildTraces(snapshot: Snapshot, limit = 14): TraceLine[] {
  const roster = new Map(snapshot.agents.map((a) => [a.agent_id, a]));
  const lines: TraceLine[] = [];
  const weather = roster.get('weather-hazard');
  for (const run of snapshot.weather?.recent_runs ?? []) {
    lines.push({
      id: run.run_id,
      at: run.started_at,
      step: weather?.step ?? 1,
      agent: weather?.name ?? 'Weather & Hazard',
      text: run.notes[0] ?? `Assessed ${run.sites_assessed} sites; ${run.changes} risk level change${run.changes === 1 ? '' : 's'} (${run.trigger}).`,
      status: run.status === 'ok' ? 'ok' : run.status === 'degraded' ? 'warn' : 'fail',
    });
  }
  for (const [agentId, runs] of Object.entries(snapshot.logistics.agent_runs)) {
    const agent = roster.get(agentId);
    for (const run of runs ?? []) {
      lines.push({
        id: run.run_id,
        at: run.started_at,
        step: agent?.step ?? null,
        agent: agent?.name ?? agentId,
        text: run.summary,
        status: run.status === 'ok' ? 'ok' : run.status === 'partial' ? 'warn' : 'fail',
      });
    }
  }
  return lines.sort((a, b) => b.at.localeCompare(a.at) || (b.step ?? 0) - (a.step ?? 0)).slice(0, limit);
}

/** The newest trace per agent step. */
export function latestByStep(traces: TraceLine[]): Map<number, TraceLine> {
  const out = new Map<number, TraceLine>();
  for (const t of traces) if (t.step !== null && !out.has(t.step)) out.set(t.step, t);
  return out;
}
