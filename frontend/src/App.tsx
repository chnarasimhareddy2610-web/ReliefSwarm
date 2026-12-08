import { useEffect, useMemo, useRef } from 'react';
import type { Snapshot } from './api/types';
import { ApprovalPopup } from './components/chaos/ApprovalPopup';
import { ChaosBar } from './components/chaos/ChaosBar';
import { Panel } from './components/common/Panel';
import { ReasoningTicker } from './components/layout/ReasoningTicker';
import { TopBar } from './components/layout/TopBar';
import { SwarmPulse } from './components/layout/SwarmPulse';
import { WorkspaceNav, type NavItem } from './components/layout/WorkspaceNav';
import { OperationsPanel } from './components/OperationsPanel';
import { SourcesPanel } from './components/SourcesPanel';
import { useNow } from './hooks/useNow';
import { useOperator, type OperatorSession } from './hooks/useOperator';
import { useRadioAlerts } from './hooks/useRadioAlerts';
import { useRiskAnnouncements } from './hooks/useRiskAnnouncements';
import { useSnapshot } from './hooks/useSnapshot';
import { useWarRoom } from './hooks/useWarRoom';
import { formatRelative } from './lib/format';
import { useHashView, type ViewId } from './lib/router';
import { buildTraces, latestByStep } from './lib/traces';
import { ActivityView } from './views/ActivityView';
import { CoordinatorView } from './views/CoordinatorView';
import { DeliveriesView } from './views/DeliveriesView';
import { FleetView } from './views/FleetView';
import { HazardsView } from './views/HazardsView';
import { RequestsView } from './views/RequestsView';
import { RoutesView } from './views/RoutesView';
import { SuppliersView } from './views/SuppliersView';

const DEFAULT_VIEW: ViewId = 'hazards';

export function App() {
  const { snapshot, connection, error, refresh } = useSnapshot();
  const operator = useOperator();
  const announcements = useRiskAnnouncements(snapshot);
  const now = useNow();
  const [warRoom, setWarRoom] = useWarRoom();
  useRadioAlerts(snapshot);

  return (
    <>
      <a className="skip-link" href="#main">
        Skip to content
      </a>
      <TopBar snapshot={snapshot} connection={connection} now={now} warRoom={warRoom} onWarRoom={setWarRoom} />
      {error && (
        <div className="banner banner--error" role="alert">
          <span>{error}</span>
          <button type="button" className="button button--small" onClick={() => void refresh()}>
            Retry
          </button>
        </div>
      )}
      {snapshot ? (
        <Shell snapshot={snapshot} operator={operator} now={now} />
      ) : (
        !error && (
          <p className="loading" role="status">
            Loading the situation picture…
          </p>
        )
      )}
      <div className="visually-hidden" aria-live="polite">
        {announcements.polite}
      </div>
      <div className="visually-hidden" aria-live="assertive">
        {announcements.assertive}
      </div>
    </>
  );
}

function Shell({ snapshot, operator, now }: { snapshot: Snapshot; operator: OperatorSession; now: number }) {
  const [view] = useHashView(DEFAULT_VIEW);
  const items = buildNav(snapshot, now);
  const reachable = items.some((i) => i.view === view && i.status !== 'planned');
  const current: ViewId = reachable ? view : DEFAULT_VIEW;
  const mainRef = useRef<HTMLElement>(null);
  const firstRender = useRef(true);
  const traces = useMemo(() => buildTraces(snapshot, 200), [snapshot]);
  const latest = useMemo(() => latestByStep(traces), [traces]);

  // Move focus to the new view's heading so keyboard and screen-reader users land on it.
  useEffect(() => {
    if (firstRender.current) {
      firstRender.current = false;
      return;
    }
    document.getElementById('view-title')?.focus();
  }, [current]);

  return (
    <>
      <ChaosBar snapshot={snapshot} operator={operator} />
      <div className="shell">
        <div className="shell__rail">
          <SwarmPulse items={items} current={current} burstKey={snapshot.logistics.plans[0]?.plan_id ?? null} latest={latest} />
          <WorkspaceNav items={items} current={current} />
          <Panel title="Operations" meta={operator.token ? `Unlocked · ${operator.name ?? 'operator'}` : 'Locked'}>
            <OperationsPanel snapshot={snapshot} operator={operator} />
          </Panel>
          <Panel title="Data sources">
            <SourcesPanel sources={snapshot.sources} hazards={snapshot.weather?.nearby_hazards ?? []} now={now} />
          </Panel>
        </div>
        <main className="shell__main" id="main" ref={mainRef} tabIndex={-1}>
          {snapshot.settings.mode === 'simulation' && (
            <p className="banner banner--simulation" style={{ marginBottom: 'var(--space-4)' }}>
              <strong>Simulation.</strong> Weather on this screen is generated from seed {snapshot.simulation.seed} and injected scenarios. It is not a real
              forecast.
            </p>
          )}
          <CurrentView view={current} snapshot={snapshot} operator={operator} now={now} />
        </main>
      </div>
      <ApprovalPopup snapshot={snapshot} operator={operator} />
      <ReasoningTicker traces={traces.slice(0, 12)} />
    </>
  );
}

function CurrentView({ view, snapshot, operator, now }: { view: ViewId; snapshot: Snapshot; operator: OperatorSession; now: number }) {
  switch (view) {
    case 'requests':
      return <RequestsView snapshot={snapshot} operator={operator} now={now} />;
    case 'suppliers':
      return <SuppliersView snapshot={snapshot} operator={operator} now={now} />;
    case 'routes':
      return <RoutesView snapshot={snapshot} now={now} />;
    case 'fleet':
      return <FleetView snapshot={snapshot} operator={operator} now={now} />;
    case 'deliveries':
      return <DeliveriesView snapshot={snapshot} operator={operator} now={now} />;
    case 'coordinator':
      return <CoordinatorView snapshot={snapshot} operator={operator} now={now} />;
    case 'activity':
      return <ActivityView snapshot={snapshot} operator={operator} />;
    default:
      return <HazardsView snapshot={snapshot} operator={operator} now={now} />;
  }
}

const AGENT_VIEW: Record<string, ViewId> = {
  'weather-hazard': 'hazards',
  'demand-priority': 'requests',
  supplier: 'suppliers',
  routing: 'routes',
  fleet: 'fleet',
  procurement: 'deliveries',
  coordinator: 'coordinator',
};

/** Navigation entries derived from the live agent roster. */
export function buildNav(snapshot: Snapshot, now: number): NavItem[] {
  const openAlerts = snapshot.weather?.alerts.filter((a) => a.status === 'active').length ?? 0;
  const awaiting = snapshot.logistics.trips.filter((t) => t.status === 'awaiting_approval').length;
  const broken = snapshot.logistics.vehicles.filter((v) => v.status === 'broken_down').length;
  const p1 = snapshot.logistics.requests.filter((r) => (r.status === 'open' || r.status === 'in_progress') && r.priority?.band === 'P1').length;
  const agents: NavItem[] = snapshot.agents.map((agent) => ({
    view: AGENT_VIEW[agent.agent_id] ?? 'activity',
    label: agent.name,
    step: agent.step,
    status: agent.status,
    statusText:
      agent.status === 'planned'
        ? 'Not deployed yet'
        : `${agent.status === 'degraded' ? 'Degraded' : 'Online'}${agent.last_run_at ? ` · ${formatRelative(agent.last_run_at, now)}` : ''}`,
    ...(agent.agent_id === 'weather-hazard' ? { count: openAlerts, countTone: 'alert' as const, countLabel: 'alerts awaiting acknowledgement' } : {}),
    ...(agent.agent_id === 'demand-priority' && p1 > 0 ? { count: p1, countTone: 'alert' as const, countLabel: 'immediate-priority requests' } : {}),
    ...(agent.agent_id === 'fleet' && broken > 0 ? { count: broken, countTone: 'alert' as const, countLabel: 'vehicles broken down' } : {}),
    ...(agent.agent_id === 'coordinator' && awaiting > 0 ? { count: awaiting, countTone: 'alert' as const, countLabel: 'trips awaiting approval' } : {}),
  }));
  return [...agents, { view: 'activity', label: 'Activity log', status: 'none', statusText: `${snapshot.events.length} recent events` }];
}
