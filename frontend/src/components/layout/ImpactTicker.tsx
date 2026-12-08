import type { LogisticsSnapshot } from '../../api/logistics';
import { computeImpact } from '../../lib/impact';
import { CountUp } from '../common/CountUp';

const waitText = (s: number) => (s < 90 ? `${s} s` : `${Math.round(s / 60)} min`);

/** Live outcome counters for the header: what the swarm has achieved so far. */
export function ImpactTicker({ logistics }: { logistics: LogisticsSnapshot }) {
  const impact = computeImpact(logistics);
  return (
    <dl className="impact" aria-label="Live impact">
      <div className="impact__item">
        <dt>People supplied</dt>
        <dd>
          <CountUp value={impact.peopleSupplied} />
        </dd>
      </div>
      <div className="impact__item">
        <dt>Driving saved vs greedy</dt>
        <dd>
          <CountUp value={impact.minutesSaved} /> min
        </dd>
      </div>
      <div className="impact__item">
        <dt>Cold-chain integrity</dt>
        <dd>{impact.coldChainPct === null ? '—' : `${impact.coldChainPct}%`}</dd>
      </div>
      <div className="impact__item">
        <dt>Avg. dispatch time</dt>
        <dd>{impact.avgDispatchS === null ? '—' : waitText(impact.avgDispatchS)}</dd>
      </div>
    </dl>
  );
}
