import { useMemo, useState } from 'react';
import { api } from '../api/client';
import type { Plan } from '../api/logistics';
import type { Snapshot } from '../api/types';
import { AgentRuns } from '../components/common/AgentRuns';
import { Panel } from '../components/common/Panel';
import { StatStrip } from '../components/common/StatStrip';
import { ViewHeader } from '../components/common/ViewHeader';
import { ApprovalCard } from '../components/coordinator/ApprovalCard';
import type { OperatorSession } from '../hooks/useOperator';
import { formatRelative, formatTime } from '../lib/format';
import { ACTIVE_TRIP, ESCALATION_LABEL, productIndex, summariseLines, tripItems } from '../lib/logistics';

const EXPLAINED_BY: Record<NonNullable<Plan['explained_by']>, string> = { gemini: 'Gemini', huggingface: 'Hugging Face model', template: 'Rule template' };

/** Agent 7 — Coordinator: the approval queue (gap #4), escalations and the plan history. */
export function CoordinatorView({ snapshot, operator, now }: { snapshot: Snapshot; operator: OperatorSession; now: number }) {
  const logistics = snapshot.logistics;
  const { coordinator, settings } = logistics;
  const products = useMemo(() => productIndex(logistics.catalog), [logistics.catalog]);
  const siteName = useMemo(() => {
    const names = new Map(snapshot.region.sites.map((s) => [s.site_id, s.name]));
    return (id: string) => names.get(id) ?? id;
  }, [snapshot.region.sites]);
  const vehicle = (id: string) => logistics.vehicles.find((v) => v.vehicle_id === id);
  const [planning, setPlanning] = useState(false);
  const [message, setMessage] = useState<{ tone: 'ok' | 'danger'; text: string } | null>(null);

  const awaiting = logistics.trips.filter((t) => t.status === 'awaiting_approval');
  const proposed = logistics.trips.filter((t) => t.status === 'proposed');
  const active = logistics.trips.filter((t) => ACTIVE_TRIP.has(t.status));
  const escalations = [...coordinator.escalations].sort((a, b) => b.at.localeCompare(a.at));
  const latest = logistics.plans[0] ?? null;

  const planNow = async () => {
    setPlanning(true);
    setMessage(null);
    const outcome = await operator.attempt((t) => api.plan(t));
    setPlanning(false);
    setMessage(
      outcome.ok ? { tone: 'ok', text: `${outcome.value.plan.plan_id}: ${outcome.value.plan.summary}` } : { tone: 'danger', text: outcome.error.message },
    );
  };

  const dispatch = async (tripId: string) => {
    const outcome = await operator.attempt((t) => api.dispatchTrip(t, tripId));
    setMessage(outcome.ok ? { tone: 'ok', text: `${tripId} dispatched.` } : { tone: 'danger', text: outcome.error.message });
  };

  return (
    <div className="view">
      <ViewHeader
        eyebrow="Agent 7 · Coordinator"
        title="Plans and approvals"
        lede={
          <>
            The coordinator runs demand → supply → routing → fleet → procurement as one plan and re-plans automatically when requests, stock, roads or vehicles
            change. Trips go out on their own unless a rule needs a person: a road above {settings.approval_risk_threshold}/10 or with no hazard data, a
            hospital that can only get part of its life-saving supplies, or two urgent sites competing for the last suitable vehicle.
          </>
        }
        actions={
          operator.token ? (
            <button type="button" className="button button--primary" disabled={planning} onClick={() => void planNow()}>
              {planning ? 'Planning…' : 'Re-plan now'}
            </button>
          ) : undefined
        }
      />
      <div role="status">{message && <p className={`notice notice--${message.tone}`}>{message.text}</p>}</div>
      <StatStrip
        label="Coordination summary"
        tiles={[
          {
            label: 'Needs approval',
            value: awaiting.length,
            sub: awaiting.length ? 'trips held for a decision' : 'nothing waiting',
            tone: awaiting.length ? 'warning' : undefined,
          },
          { label: 'On the road', value: active.length, sub: `${proposed.length} ready to dispatch` },
          {
            label: 'Escalations',
            value: escalations.length,
            sub: escalations[0] ? `latest ${formatRelative(escalations[0].at, now)}` : 'none',
            tone: escalations.length ? 'watch' : undefined,
          },
          {
            label: 'Last plan',
            value: latest ? formatTime(latest.created_at) : '—',
            sub: coordinator.next_plan_at ? 're-plan queued' : latest ? `trigger: ${latest.trigger}` : 'waiting for first plan',
          },
        ]}
      />
      <div className="view-grid">
        <div className="view-grid__main">
          <Panel title="Approval queue" meta={`${awaiting.length}`}>
            {awaiting.length > 0 ? (
              <ul className="plain-list approval-list">
                {awaiting.map((t) => (
                  <ApprovalCard
                    key={t.trip_id}
                    trip={t}
                    vehicle={vehicle(t.vehicle_id)}
                    siteName={siteName}
                    products={products}
                    operator={operator}
                    threshold={settings.approval_risk_threshold}
                  />
                ))}
              </ul>
            ) : (
              <p className="empty-state">No trips are waiting for a decision.</p>
            )}
          </Panel>
          {(proposed.length > 0 || !settings.auto_dispatch) && (
            <Panel title="Ready to dispatch" meta={settings.auto_dispatch ? undefined : 'automatic dispatch is off'}>
              {proposed.length > 0 ? (
                <ul className="plain-list item-rows">
                  {proposed.map((t) => (
                    <li key={t.trip_id} className="item-row">
                      <span>
                        <span className="mono">{t.trip_id}</span> {vehicle(t.vehicle_id)?.call_sign} →{' '}
                        {t.stops
                          .filter((s) => s.kind === 'drop')
                          .map((s) => siteName(s.site_id))
                          .join(', ')}
                        <span className="cell-sub">{summariseLines(tripItems(t), products)}</span>
                      </span>
                      {operator.token && (
                        <button type="button" className="button button--small" onClick={() => void dispatch(t.trip_id)}>
                          Dispatch
                        </button>
                      )}
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="empty-state">No trips waiting to be dispatched.</p>
              )}
            </Panel>
          )}
          <Panel title="Plan history" meta={`${logistics.plans.length}`}>
            {logistics.plans.length > 0 ? (
              <ol className="plain-list plan-list">
                {logistics.plans.slice(0, 6).map((p) => (
                  <li key={p.plan_id} className="plan-item">
                    <p>
                      <strong className="mono">{p.plan_id}</strong>{' '}
                      <span className="muted">
                        · {formatTime(p.created_at)} · after {p.trigger}
                      </span>
                    </p>
                    <p>{p.summary}</p>
                    {p.explanation && p.trip_ids.length > 0 && (
                      <p className="plan-item__explanation">
                        {p.explanation}
                        {p.explained_by && <span className="cell-sub">Explained by: {EXPLAINED_BY[p.explained_by]}</span>}
                      </p>
                    )}
                  </li>
                ))}
              </ol>
            ) : (
              <p className="empty-state">The first plan runs shortly after start-up.</p>
            )}
          </Panel>
        </div>
        <aside className="view-grid__side" aria-label="Exceptions">
          <Panel title="Escalations" meta={`${escalations.length}`}>
            {escalations.length > 0 ? (
              <ul className="plain-list escalation-list">
                {escalations.slice(0, 15).map((e) => (
                  <li key={e.escalation_id}>
                    <span className={`tag tag--${e.rule === 'approval_required' ? 'warning' : 'severe'}`}>{ESCALATION_LABEL[e.rule]}</span>{' '}
                    <time dateTime={e.at}>{formatTime(e.at)}</time> {e.detail}
                  </li>
                ))}
              </ul>
            ) : (
              <p className="empty-state">Nothing has needed escalation.</p>
            )}
          </Panel>
          <Panel title="Facilities on hold" meta={`${coordinator.holds.length}`}>
            {coordinator.holds.length > 0 ? (
              <ul className="plain-list escalation-list">
                {coordinator.holds.map((h) => (
                  <li key={h.facility_id}>
                    <strong>{siteName(h.facility_id)}</strong> until {formatTime(h.until)}. <span className="muted">{h.reason}</span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="empty-state">A rejected trip keeps its facility out of planning for 10 minutes.</p>
            )}
          </Panel>
          <Panel title="Agent runs" meta="Coordinator">
            <AgentRuns runs={logistics.agent_runs.coordinator} now={now} />
          </Panel>
        </aside>
      </div>
    </div>
  );
}
