import type { AssessmentLevel, WeatherState } from '../api/types';
import { LEVEL_LABEL } from '../lib/risk';
import { RiskIcon } from './common/RiskIcon';

const SHOWN: AssessmentLevel[] = ['severe', 'warning', 'watch', 'normal', 'unknown'];

/** One stat tile per risk level plus open alerts: the at-a-glance line of the console. */
export function SummaryStrip({ weather }: { weather: WeatherState | null }) {
  const counts = new Map<AssessmentLevel, number>();
  for (const a of weather?.assessments ?? []) counts.set(a.level, (counts.get(a.level) ?? 0) + 1);
  const openAlerts = weather?.alerts.filter((a) => a.status !== 'cleared').length ?? 0;
  const unacknowledged = weather?.alerts.filter((a) => a.status === 'active').length ?? 0;

  return (
    <section className="summary" aria-label="Site risk summary">
      <ul className="summary__tiles">
        {SHOWN.map((level) => {
          const count = counts.get(level) ?? 0;
          if (level === 'unknown' && count === 0) return null;
          return (
            <li key={level} className={`stat stat--${level}${count > 0 && level !== 'normal' ? ' stat--active' : ''}`}>
              <span className="stat__label">
                <RiskIcon level={level} />
                {LEVEL_LABEL[level]}
              </span>
              <span className="stat__value">{count}</span>
              <span className="visually-hidden">{count === 1 ? 'site' : 'sites'}</span>
            </li>
          );
        })}
        <li className="stat stat--alerts">
          <span className="stat__label">Open alerts</span>
          <span className="stat__value">{openAlerts}</span>
          <span className="stat__sub">{unacknowledged > 0 ? `${unacknowledged} need acknowledging` : 'none waiting'}</span>
        </li>
      </ul>
    </section>
  );
}
