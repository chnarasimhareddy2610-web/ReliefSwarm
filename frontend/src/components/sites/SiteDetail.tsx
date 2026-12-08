import type { RiverObservation, Site, SiteAssessment, WeatherObservation } from '../../api/types';
import { formatDateTime, formatNumber } from '../../lib/format';
import { FACTOR_LABEL, LEVEL_LABEL, levelRank, QUALITY_LABEL, TREND_LABEL } from '../../lib/risk';
import { RiskBadge } from '../common/RiskBadge';
import { RiskIcon } from '../common/RiskIcon';
import { PrecipChart } from './PrecipChart';

interface SiteDetailProps {
  site: Site;
  assessment: SiteAssessment | undefined;
  observation: WeatherObservation | undefined;
  river: RiverObservation | undefined;
}

/** Why a site has its level: every factor, its threshold and the raw readings behind it. */
export function SiteDetail({ site, assessment, observation, river }: SiteDetailProps) {
  const factors = [...(assessment?.factors ?? [])].sort((a, b) => levelRank(b.level) - levelRank(a.level));

  return (
    <article className="site-detail" aria-label={`Details for ${site.name}`}>
      <header className="site-detail__header">
        <div>
          <h3 className="site-detail__name">{site.name}</h3>
          <p className="site-detail__meta">
            <span className="mono">{site.site_id}</span> · {site.kind}
            {site.area ? ` · ${site.area}` : ''}
            {site.demand !== undefined ? ` · demand ${site.demand.toLocaleString()} units` : ''}
          </p>
        </div>
        {assessment && (
          <div className="site-detail__level">
            <RiskBadge level={assessment.level} />
            <span className="site-detail__score">
              Score <strong>{assessment.score}</strong>/100
            </span>
          </div>
        )}
      </header>

      {assessment?.hold && (
        <p className="notice notice--info">
          Latest data suggests <strong>{LEVEL_LABEL[assessment.hold.suggested_level]}</strong>. Holding at {LEVEL_LABEL[assessment.level]} until it is confirmed
          on {assessment.hold.required - assessment.hold.confirmations} more scan
          {assessment.hold.required - assessment.hold.confirmations === 1 ? '' : 's'}, so alerts do not flap.
        </p>
      )}
      {assessment?.data_quality === 'stale' && (
        <p className="notice notice--warn">Weather data is unavailable right now. Showing the last known assessment; it is not assumed safe.</p>
      )}

      <h4 className="subheading">Contributing factors</h4>
      {factors.length === 0 ? (
        <p className="empty-state">No readings available for this site.</p>
      ) : (
        <ul className="factor-list">
          {factors.map((f) => (
            <li key={f.code} className={`factor factor--${f.level}`}>
              <RiskIcon level={f.level} />
              <div>
                <p className="factor__title">
                  {FACTOR_LABEL[f.code] ?? f.code} <span className="factor__level">{LEVEL_LABEL[f.level]}</span>
                </p>
                <p className="factor__detail">{f.detail}</p>
              </div>
            </li>
          ))}
        </ul>
      )}

      {observation && (
        <>
          <h4 className="subheading">Rainfall, 48 hours</h4>
          <PrecipChart hourly={observation.hourly} observedAt={observation.observed_at} />
        </>
      )}

      <dl className="readings">
        <div>
          <dt>Conditions</dt>
          <dd>{observation?.condition ?? '—'}</dd>
        </div>
        <div>
          <dt>Max rain chance, 24 h</dt>
          <dd>{observation?.precip_probability_max_24h == null ? '—' : `${observation.precip_probability_max_24h}%`}</dd>
        </div>
        <div>
          <dt>River today / forecast peak</dt>
          <dd>
            {river?.discharge_today_m3s == null ? '—' : `${formatNumber(river.discharge_today_m3s)} / ${formatNumber(river.discharge_forecast_max_m3s)} m³/s`}
          </dd>
        </div>
        <div>
          <dt>Elevation</dt>
          <dd>{formatNumber(observation?.elevation_m, 'm', 0)}</dd>
        </div>
        <div>
          <dt>Trend</dt>
          <dd>{assessment ? TREND_LABEL[assessment.trend] : '—'}</dd>
        </div>
        <div>
          <dt>Source</dt>
          <dd>
            {observation?.provider ?? '—'}
            {assessment ? ` · ${QUALITY_LABEL[assessment.data_quality]}` : ''}
          </dd>
        </div>
        <div>
          <dt>Observed</dt>
          <dd>{formatDateTime(observation?.observed_at)}</dd>
        </div>
        <div>
          <dt>Coordinates</dt>
          <dd className="mono">
            {site.lat.toFixed(4)}, {site.lng.toFixed(4)}
          </dd>
        </div>
      </dl>
    </article>
  );
}
