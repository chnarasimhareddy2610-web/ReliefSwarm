import { useMemo, useState } from 'react';
import { api } from '../api/client';
import type { ReportDraft, RequestInput } from '../api/logistics';
import type { Snapshot } from '../api/types';
import { AgentRuns } from '../components/common/AgentRuns';
import { Panel } from '../components/common/Panel';
import { StatStrip } from '../components/common/StatStrip';
import { ViewHeader } from '../components/common/ViewHeader';
import { PriorityQueue } from '../components/requests/PriorityQueue';
import { ReportParser } from '../components/requests/ReportParser';
import { RequestDetail } from '../components/requests/RequestDetail';
import { EMPTY_FORM, RequestForm, type RequestFormValues } from '../components/requests/RequestForm';
import type { OperatorSession } from '../hooks/useOperator';
import { outstanding, productIndex } from '../lib/logistics';

type Filter = 'active' | 'all';
const RECEIVING = new Set(['camp', 'shelter', 'hospital']);

/** Agent 2 — Demand & Priority: the ranked request queue, the reasons behind each rank, and intake. */
export function RequestsView({ snapshot, operator, now }: { snapshot: Snapshot; operator: OperatorSession; now: number }) {
  const logistics = snapshot.logistics;
  const [filter, setFilter] = useState<Filter>('active');
  const [chosenId, setChosenId] = useState<string | null>(null);
  const [draft, setDraft] = useState<{ key: number; values: RequestFormValues }>({ key: 0, values: EMPTY_FORM });

  const products = useMemo(() => productIndex(logistics.catalog), [logistics.catalog]);
  const names = useMemo(() => new Map(snapshot.region.sites.map((s) => [s.site_id, s.name])), [snapshot.region.sites]);
  const siteName = (id: string) => names.get(id) ?? id;
  const facilities = useMemo(() => snapshot.region.sites.filter((s) => RECEIVING.has(s.kind)), [snapshot.region.sites]);

  const active = logistics.requests.filter((r) => r.status === 'open' || r.status === 'in_progress');
  const shown = filter === 'active' ? active : logistics.requests;
  const selected = logistics.requests.find((r) => r.request_id === chosenId) ?? shown[0] ?? null;

  const unitsLeft = active.reduce((sum, r) => sum + r.lines.reduce((s, l) => s + outstanding(l), 0), 0);
  const p1 = active.filter((r) => r.priority?.band === 'P1').length;
  const requeued = active.filter((r) => r.source === 'deficit').length;
  const overdue = active.filter((r) => Date.parse(r.deadline) < now).length;

  const select = (id: string) => {
    setChosenId(id);
    if (!logistics.requests.some((r) => r.request_id === id && (filter === 'all' || r.status === 'open' || r.status === 'in_progress'))) setFilter('all');
    document.getElementById('request-detail')?.focus();
  };

  const createRequest = async (input: RequestInput) => {
    const outcome = await operator.attempt((t) => api.createRequest(t, input));
    if (outcome.ok) {
      setChosenId(outcome.value.request.request_id);
      return { ok: true as const, warnings: outcome.value.warnings };
    }
    return { ok: false as const, message: outcome.error.message, issues: outcome.error.issues };
  };

  const parseReport = async (text: string) => {
    const outcome = await operator.attempt((t) => api.parseReport(t, text));
    return outcome.ok ? { ok: true as const, draft: outcome.value.draft } : { ok: false as const, message: outcome.error.message };
  };

  const loadDraft = (d: ReportDraft) => {
    setDraft((prev) => ({
      key: prev.key + 1,
      values: {
        facility_id: d.facility_id ?? '',
        items: d.items.length ? d.items.map((i) => ({ item_id: i.item_id, quantity: String(i.quantity) })) : EMPTY_FORM.items,
        deadline_hours: String(d.deadline_hours ?? 12),
        note: d.notes,
      },
    }));
    document.getElementById('new-request')?.focus();
  };

  const cancel = async (reason: string) => {
    if (!selected) return false;
    const outcome = await operator.attempt((t) => api.cancelRequest(t, selected.request_id, reason));
    return outcome.ok;
  };

  return (
    <div className="view">
      <ViewHeader
        eyebrow="Agent 2 · Demand & Priority"
        title="Relief requests"
        lede="Every request is validated against per-person limits, then scored on what is needed, who needs it, local hazard, deadline, people served and waiting time. Shortfalls from partial deliveries come back here with a priority boost."
      />
      <StatStrip
        label="Demand summary"
        tiles={[
          { label: 'Open requests', value: active.length, sub: `${unitsLeft.toLocaleString()} units still to plan` },
          { label: 'P1 · Immediate', value: p1, tone: p1 > 0 ? 'severe' : undefined, sub: p1 ? 'served first' : 'none' },
          { label: 'Overdue', value: overdue, tone: overdue > 0 ? 'warning' : undefined, sub: overdue ? 'past the requested time' : 'none' },
          { label: 'Shortfall re-queues', value: requeued, tone: requeued > 0 ? 'info' : undefined, sub: 'from partial deliveries' },
        ]}
      />
      <div className="view-grid">
        <div className="view-grid__main">
          <Panel
            title="Priority queue"
            meta={`${shown.length} shown`}
            actions={
              <fieldset className="segmented">
                <legend className="visually-hidden">Show</legend>
                <label>
                  <input type="radio" name="request-filter" checked={filter === 'active'} onChange={() => setFilter('active')} />
                  Active
                </label>
                <label>
                  <input type="radio" name="request-filter" checked={filter === 'all'} onChange={() => setFilter('all')} />
                  All
                </label>
              </fieldset>
            }
          >
            <PriorityQueue requests={shown} siteName={siteName} products={products} selectedId={selected?.request_id ?? null} onSelect={select} now={now} />
          </Panel>
          <Panel title="Request detail" id="request-detail">
            {selected ? (
              <RequestDetail
                request={selected}
                siteName={siteName}
                products={products}
                now={now}
                canAct={Boolean(operator.token)}
                onCancel={cancel}
                onSelect={select}
              />
            ) : (
              <p className="empty-state">Choose a request to see its score breakdown.</p>
            )}
          </Panel>
        </div>
        <aside className="view-grid__side" aria-label="Request intake">
          <Panel title="New request" id="new-request">
            {operator.token ? (
              <RequestForm key={draft.key} facilities={facilities} catalog={logistics.catalog} initial={draft.values} onSubmit={createRequest} />
            ) : (
              <p className="empty-state">Unlock operator controls in the left rail to log requests.</p>
            )}
          </Panel>
          <Panel title="Draft from a field report">
            {operator.token ? (
              <ReportParser siteName={siteName} products={products} onParse={parseReport} onUseDraft={loadDraft} />
            ) : (
              <p className="empty-state">Unlock operator controls to parse field reports.</p>
            )}
          </Panel>
          <Panel title="Agent runs" meta="Demand & Priority">
            <AgentRuns runs={logistics.agent_runs['demand-priority']} now={now} />
          </Panel>
        </aside>
      </div>
    </div>
  );
}
