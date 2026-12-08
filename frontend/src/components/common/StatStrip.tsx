import { CountUp } from './CountUp';

export interface StatTile {
  label: string;
  value: string | number;
  sub?: string;
  /** Highlights the tile when it needs attention. */
  tone?: 'severe' | 'warning' | 'watch' | 'normal' | 'info';
}

/** A row of headline numbers for a view. */
export function StatStrip({ label, tiles }: { label: string; tiles: StatTile[] }) {
  return (
    <section className="summary" aria-label={label}>
      <ul className="summary__tiles">
        {tiles.map((t) => (
          <li key={t.label} className={`stat${t.tone ? ` stat--${t.tone} stat--active` : ''}`}>
            <span className="stat__label">{t.label}</span>
            <span className="stat__value">
              <CountUp value={t.value} />
            </span>
            {t.sub && <span className="stat__sub">{t.sub}</span>}
          </li>
        ))}
      </ul>
    </section>
  );
}
