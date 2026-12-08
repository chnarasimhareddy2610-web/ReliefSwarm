import { useId, useMemo, useState } from 'react';
import type { HourlyPrecip } from '../../api/types';
import { formatNumber, formatTime } from '../../lib/format';

const W = 360;
const H = 150;
const PAD = { top: 22, right: 8, bottom: 22, left: 30 };
const GAP = 2;
/** Typical urban storm-drain design capacity; the risk model's warning threshold. */
const DRAIN_CAPACITY_MM_H = 20;

function niceMax(value: number): number {
  if (value <= 5) return 5;
  const step = value <= 20 ? 5 : value <= 50 ? 10 : 25;
  return Math.ceil(value / step) * step;
}

/**
 * Hourly rainfall: observed hours (past) and forecast hours (future) as thin
 * columns from one baseline, split by a "now" line. Hover a column or use the
 * hour scrubber below it to read exact values; the same values are in the table.
 */
export function PrecipChart({ hourly, observedAt }: { hourly: HourlyPrecip[]; observedAt: string }) {
  const scrubberId = useId();
  const nowMs = Date.parse(observedAt);
  const [active, setActive] = useState<number | null>(null);

  const { bars, max, nowX, plotW, plotH } = useMemo(() => {
    const plotW = W - PAD.left - PAD.right;
    const plotH = H - PAD.top - PAD.bottom;
    const max = niceMax(Math.max(0, ...hourly.map((h) => h.precip_mm)));
    const slot = plotW / Math.max(1, hourly.length);
    const width = Math.max(1, Math.min(24, slot - GAP));
    const bars = hourly.map((h, i) => {
      const height = (h.precip_mm / max) * plotH;
      return {
        ...h,
        observed: Date.parse(h.time) <= nowMs,
        x: PAD.left + i * slot + (slot - width) / 2,
        slotX: PAD.left + i * slot,
        slot,
        width,
        height,
        y: PAD.top + plotH - height,
      };
    });
    const firstForecast = bars.findIndex((b) => !b.observed);
    const nowX = firstForecast <= 0 ? null : PAD.left + firstForecast * slot;
    return { bars, max, nowX, plotW, plotH };
  }, [hourly, nowMs]);

  if (hourly.length === 0) return <p className="empty-state">No hourly series from this provider.</p>;

  const pastTotal = bars.filter((b) => b.observed).reduce((s, b) => s + b.precip_mm, 0);
  const futureTotal = bars.filter((b) => !b.observed).reduce((s, b) => s + b.precip_mm, 0);
  const peak = bars.reduce((p, b) => (b.precip_mm > p.precip_mm ? b : p), bars[0]!);
  const summary = `Hourly rainfall. Past ${formatNumber(pastTotal)} mm observed, next ${formatNumber(futureTotal)} mm forecast; peak ${formatNumber(peak.precip_mm)} mm in the hour to ${formatTime(peak.time)}.`;
  const activeBar = active === null ? null : bars[active];
  const baseline = PAD.top + plotH;
  const capacityY = DRAIN_CAPACITY_MM_H <= max ? baseline - (DRAIN_CAPACITY_MM_H / max) * plotH : null;
  const radius = (w: number) => Math.min(4, w / 2);
  const describe = (b: HourlyPrecip & { observed: boolean }) =>
    `Hour to ${formatTime(b.time)}: ${formatNumber(b.precip_mm)} mm, ${b.observed ? 'observed' : 'forecast'}${b.probability_pct !== null && !b.observed ? `, ${b.probability_pct}% chance` : ''}`;

  return (
    <figure className="chart">
      <figcaption className="chart__legend">
        <span className="legend-key legend-key--observed" aria-hidden="true" /> Observed
        <span className="legend-key legend-key--forecast" aria-hidden="true" /> Forecast
        <span className="chart__unit">mm per hour</span>
      </figcaption>
      <div className="chart__plot" onPointerLeave={() => setActive(null)}>
        <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={summary}>
          {[0, max / 2, max].map((tick) => {
            const y = baseline - (tick / max) * plotH;
            return (
              <g key={tick}>
                <line x1={PAD.left} x2={PAD.left + plotW} y1={y} y2={y} className={tick === 0 ? 'chart__baseline' : 'chart__grid'} />
                <text x={PAD.left - 6} y={y + 3} className="chart__tick" textAnchor="end">
                  {tick}
                </text>
              </g>
            );
          })}
          {capacityY !== null && (
            <g>
              <line x1={PAD.left} x2={PAD.left + plotW} y1={capacityY} y2={capacityY} className="chart__reference" />
              <text x={PAD.left + plotW} y={capacityY - 4} className="chart__note" textAnchor="end">
                ≈ drain capacity {DRAIN_CAPACITY_MM_H} mm/h
              </text>
            </g>
          )}
          {bars.map((b, i) => {
            const r = radius(b.width);
            const h = Math.max(0, b.height);
            // Column with rounded top, square at the baseline.
            const d =
              h <= r
                ? `M${b.x},${baseline} v${-h} h${b.width} v${h} z`
                : `M${b.x},${baseline} v${-(h - r)} q0,${-r} ${r},${-r} h${b.width - 2 * r} q${r},0 ${r},${r} v${h - r} z`;
            return (
              <g key={b.time} onPointerEnter={() => setActive(i)}>
                <rect x={b.slotX} y={PAD.top} width={b.slot} height={plotH} className="chart__hit" />
                {h > 0 && (
                  <path d={d} className={`chart__bar ${b.observed ? 'chart__bar--observed' : 'chart__bar--forecast'}${active === i ? ' is-active' : ''}`} />
                )}
              </g>
            );
          })}
          {nowX !== null && (
            <g>
              <line x1={nowX} x2={nowX} y1={PAD.top - 6} y2={baseline} className="chart__now" />
              <text x={nowX - 4} y={PAD.top - 10} className="chart__note" textAnchor="end">
                Past 24 h
              </text>
              <text x={nowX + 4} y={PAD.top - 10} className="chart__note">
                Next 24 h
              </text>
            </g>
          )}
          <text x={PAD.left} y={H - 6} className="chart__tick">
            {formatTime(bars[0]?.time)}
          </text>
          <text x={PAD.left + plotW} y={H - 6} className="chart__tick" textAnchor="end">
            {formatTime(bars[bars.length - 1]?.time)}
          </text>
        </svg>
        {activeBar && (
          <div className="chart__tooltip" style={{ left: `${((activeBar.slotX + activeBar.slot / 2) / W) * 100}%` }} aria-hidden="true">
            <strong>{formatNumber(activeBar.precip_mm)} mm</strong>
            <span>
              {activeBar.observed ? 'Observed' : 'Forecast'} · to {formatTime(activeBar.time)}
            </span>
            {!activeBar.observed && activeBar.probability_pct !== null && <span>{activeBar.probability_pct}% chance</span>}
          </div>
        )}
      </div>
      <label className="chart__scrubber" htmlFor={scrubberId}>
        <span className="visually-hidden">Inspect hour</span>
        <input
          id={scrubberId}
          type="range"
          min={0}
          max={bars.length - 1}
          value={active ?? 0}
          aria-valuetext={describe(bars[active ?? 0]!)}
          onChange={(e) => setActive(Number(e.target.value))}
          onFocus={() => setActive((a) => a ?? 0)}
          onBlur={() => setActive(null)}
        />
      </label>
      <details className="chart__table">
        <summary>Show hourly values as a table</summary>
        <div className="table-scroll table-scroll--short">
          <table className="data-table data-table--compact">
            <caption className="visually-hidden">Hourly rainfall in millimetres</caption>
            <thead>
              <tr>
                <th scope="col">Hour ending</th>
                <th scope="col">Type</th>
                <th scope="col" className="num">
                  Rain (mm)
                </th>
                <th scope="col" className="num">
                  Chance
                </th>
              </tr>
            </thead>
            <tbody>
              {bars.map((b) => (
                <tr key={b.time}>
                  <td>{formatTime(b.time)}</td>
                  <td>{b.observed ? 'Observed' : 'Forecast'}</td>
                  <td className="num">{formatNumber(b.precip_mm)}</td>
                  <td className="num">{b.probability_pct === null ? '—' : `${b.probability_pct}%`}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
    </figure>
  );
}
