import { useMemo, useState } from 'react';
import { api } from '../api/client';
import type { IncidentKind } from '../api/logistics';
import type { Snapshot } from '../api/types';
import { AlertsPanel } from '../components/alerts/AlertsPanel';
import { BriefingPanel } from '../components/BriefingPanel';
import { Panel } from '../components/common/Panel';
import { IncidentsPanel } from '../components/infrastructure/IncidentsPanel';
import { ViewHeader } from '../components/common/ViewHeader';
import { SiteMap } from '../components/map/SiteMap';
import type { MapSite } from '../components/map/types';
import { SiteDetail } from '../components/sites/SiteDetail';
import { SiteTable } from '../components/sites/SiteTable';
import { SummaryStrip } from '../components/SummaryStrip';
import type { OperatorSession } from '../hooks/useOperator';
import { formatTime } from '../lib/format';
import { compareAssessments } from '../lib/risk';

/** Agent 1 — Weather & Hazard: risk per site, alerts, briefing and the evidence behind each level. */
export function HazardsView({ snapshot, operator, now }: { snapshot: Snapshot; operator: OperatorSession; now: number }) {
  const [chosenId, setChosenId] = useState<string | null>(null);
  const weather = snapshot.weather;
  const sites = snapshot.region.sites;
  const names = useMemo(() => new Map(sites.map((s) => [s.site_id, s.name])), [sites]);

  // Show the chosen site, or the riskiest one when nothing (valid) is chosen.
  const ranked = useMemo(() => [...(weather?.assessments ?? [])].sort((a, b) => compareAssessments(a, b, (id) => names.get(id) ?? id)), [weather, names]);
  const selectedId = chosenId && names.has(chosenId) ? chosenId : (ranked[0]?.site_id ?? null);
  const selectedSite = sites.find((s) => s.site_id === selectedId);

  const mapSites: MapSite[] = useMemo(() => {
    const byId = new Map(weather?.assessments.map((a) => [a.site_id, a]));
    return sites.map((s) => ({ ...s, level: byId.get(s.site_id)?.level ?? 'unknown', score: byId.get(s.site_id)?.score ?? 0 }));
  }, [sites, weather]);

  const selectSite = (id: string) => {
    setChosenId(id);
    document.getElementById('site-detail')?.focus({ preventScroll: false });
  };

  const reportIncident = async (input: { kind: IncidentKind; edge_id?: string; site_id?: string; note?: string }) => {
    const outcome = await operator.attempt((t) => api.reportIncident(t, input));
    return outcome.ok ? null : outcome.error.message;
  };

  const resolveIncident = async (incidentId: string) => {
    await operator.run((t) => api.resolveIncident(t, incidentId));
  };

  const acknowledge = async (alertId: string, note: string) => {
    await operator.run((token) => api.acknowledgeAlert(token, alertId, note));
  };

  const regionNote = snapshot.region.synthetic
    ? 'Synthetic sites'
    : `${snapshot.region.source.label}${snapshot.region.source.license ? ` · ${snapshot.region.source.license}` : ''}`;

  return (
    <div className="view">
      <ViewHeader
        eyebrow="Agent 1 · Weather & Hazard"
        title="Hazard picture"
        lede="Rainfall, river discharge and disaster feeds scored against published thresholds for every site. Escalations apply at once; downgrades wait for a second scan."
      />
      <SummaryStrip weather={weather} />
      <div className="view-grid">
        <div className="view-grid__main">
          <Panel title="Site map" meta={regionNote}>
            <SiteMap sites={mapSites} selectedId={selectedId} onSelect={selectSite} approximate={snapshot.region.georeference === 'approximate'} />
          </Panel>
          <Panel title="Sites" id="sites" meta={weather?.last_run ? `assessed ${formatTime(weather.last_run.started_at)}` : 'awaiting first scan'}>
            {weather ? (
              <SiteTable sites={sites} assessments={weather.assessments} observations={weather.observations} selectedId={selectedId} onSelect={selectSite} />
            ) : (
              <p className="empty-state">The Weather &amp; Hazard agent is running its first scan for this region.</p>
            )}
          </Panel>
        </div>
        <aside className="view-grid__side" aria-label="Situation">
          <Panel title="Situation briefing">
            <BriefingPanel briefing={weather?.briefing ?? null} />
          </Panel>
          <Panel title="Alerts" meta={`${weather?.alerts.filter((a) => a.status !== 'cleared').length ?? 0} open`}>
            <AlertsPanel
              alerts={weather?.alerts ?? []}
              sites={sites}
              canAct={Boolean(operator.token)}
              now={now}
              onAcknowledge={acknowledge}
              onSelectSite={selectSite}
            />
          </Panel>
          <Panel title="Infrastructure incidents" meta={`${snapshot.logistics.incidents.filter((i) => i.status === 'active').length} active`}>
            <IncidentsPanel
              logistics={snapshot.logistics}
              sites={sites}
              canAct={Boolean(operator.token)}
              now={now}
              onReport={reportIncident}
              onResolve={resolveIncident}
            />
          </Panel>
          <Panel title="Site detail" id="site-detail">
            {selectedSite ? (
              <SiteDetail
                site={selectedSite}
                assessment={weather?.assessments.find((a) => a.site_id === selectedSite.site_id)}
                observation={weather?.observations.find((o) => o.site_id === selectedSite.site_id)}
                river={weather?.river.find((r) => r.site_id === selectedSite.site_id)}
              />
            ) : (
              <p className="empty-state">Select a site on the map or in the table.</p>
            )}
          </Panel>
        </aside>
      </div>
    </div>
  );
}
