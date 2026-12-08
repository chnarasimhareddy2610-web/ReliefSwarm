import { useId, useMemo, useState } from 'react';
import type { Site, SiteAssessment, WeatherObservation } from '../../api/types';
import { formatNumber } from '../../lib/format';
import { compareAssessments, levelRank, QUALITY_LABEL, TREND_LABEL } from '../../lib/risk';
import { RiskBadge } from '../common/RiskBadge';

interface SiteTableProps {
  sites: Site[];
  assessments: SiteAssessment[];
  observations: WeatherObservation[];
  selectedId: string | null;
  onSelect: (siteId: string) => void;
}

const TREND_ARROW: Record<SiteAssessment['trend'], string> = { rising: '↑', falling: '↓', steady: '→', new: '•' };

/**
 * Every monitored site, worst first. This table is the complete, accessible
 * equivalent of the map: everything on the map can be reached here by keyboard.
 */
export function SiteTable({ sites, assessments, observations, selectedId, onSelect }: SiteTableProps) {
  const [atRiskOnly, setAtRiskOnly] = useState(false);
  const filterName = useId();
  const byId = useMemo(() => new Map(sites.map((s) => [s.site_id, s])), [sites]);
  const obsById = useMemo(() => new Map(observations.map((o) => [o.site_id, o])), [observations]);

  const rows = useMemo(() => {
    const nameOf = (id: string) => byId.get(id)?.name ?? id;
    return [...assessments]
      .filter((a) => !atRiskOnly || levelRank(a.level) >= levelRank('watch') || a.level === 'unknown')
      .sort((a, b) => compareAssessments(a, b, nameOf));
  }, [assessments, atRiskOnly, byId]);

  return (
    <div className="site-table">
      <fieldset className="segmented" aria-label="Rows to show">
        <legend className="visually-hidden">Rows to show</legend>
        <label>
          <input type="radio" name={filterName} checked={!atRiskOnly} onChange={() => setAtRiskOnly(false)} />
          All sites ({assessments.length})
        </label>
        <label>
          <input type="radio" name={filterName} checked={atRiskOnly} onChange={() => setAtRiskOnly(true)} />
          At risk only
        </label>
      </fieldset>

      <div className="table-scroll">
        <table className="data-table">
          <caption className="visually-hidden">Monitored sites ordered by risk, worst first. Select a site name for full details.</caption>
          <thead>
            <tr>
              <th scope="col">Site</th>
              <th scope="col">Risk</th>
              <th scope="col" className="num">
                Score
              </th>
              <th scope="col" className="num">
                Rain next 24 h
              </th>
              <th scope="col" className="num">
                Peak mm/h
              </th>
              <th scope="col" className="num">
                Past 24 h
              </th>
              <th scope="col" className="num">
                Gusts
              </th>
              <th scope="col">Trend</th>
              <th scope="col">Data</th>
            </tr>
          </thead>
          <tbody>
            {rows.length === 0 && (
              <tr>
                <td colSpan={9} className="empty-row">
                  No site is at watch level or above.
                </td>
              </tr>
            )}
            {rows.map((a) => {
              const site = byId.get(a.site_id);
              const obs = obsById.get(a.site_id);
              const selected = a.site_id === selectedId;
              return (
                <tr key={a.site_id} className={selected ? 'is-selected' : undefined}>
                  <th scope="row">
                    <button type="button" className="link-button" aria-current={selected ? 'true' : undefined} onClick={() => onSelect(a.site_id)}>
                      {site?.name ?? a.site_id}
                    </button>
                    <span className="site-meta">
                      <span className="mono">{a.site_id}</span>
                      {site?.area ? ` · ${site.area}` : ''}
                      {site ? ` · ${site.kind}` : ''}
                    </span>
                  </th>
                  <td>
                    <RiskBadge level={a.level} compact />
                    {a.hold && (
                      <span className="hold-note">
                        holding, {a.hold.confirmations}/{a.hold.required} to ease
                      </span>
                    )}
                  </td>
                  <td className="num">{a.score}</td>
                  <td className="num">{formatNumber(obs?.rain_next_24h_mm, 'mm')}</td>
                  <td className="num">{formatNumber(obs?.max_hourly_next_6h_mm)}</td>
                  <td className="num">{formatNumber(obs?.rain_past_24h_mm, 'mm')}</td>
                  <td className="num">{formatNumber(obs?.wind_gust_kmh, 'km/h', 0)}</td>
                  <td>
                    <span aria-hidden="true" className="trend-arrow">
                      {TREND_ARROW[a.trend]}
                    </span>{' '}
                    {TREND_LABEL[a.trend]}
                  </td>
                  <td className={`quality quality--${a.data_quality}`}>{QUALITY_LABEL[a.data_quality]}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}
