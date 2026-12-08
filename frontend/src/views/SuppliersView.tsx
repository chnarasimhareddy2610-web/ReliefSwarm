import { useId, useMemo, useState } from 'react';
import { api } from '../api/client';
import type { Product, Supplier, UnmetLine } from '../api/logistics';
import type { Snapshot } from '../api/types';
import { AgentRuns } from '../components/common/AgentRuns';
import { Panel } from '../components/common/Panel';
import { StatStrip } from '../components/common/StatStrip';
import { ViewHeader } from '../components/common/ViewHeader';
import { StockMatrix } from '../components/suppliers/StockMatrix';
import type { OperatorSession } from '../hooks/useOperator';
import { formatTime } from '../lib/format';
import { formatDuration, outstanding, productIndex } from '../lib/logistics';

const UNMET_LABEL: Record<UnmetLine['reason'], string> = {
  no_stock: 'Not enough stock',
  cold_chain_unavailable: 'Cold chain unavailable',
  facility_unreachable: 'Facility damaged',
  no_route: 'No open road',
  no_vehicle: 'No vehicle',
  capacity: 'Over capacity',
  operator_hold: 'Held by operator',
};

/** Agent 3 — Supplier Discovery: usable stock, who supplies what, and what cannot be sourced. */
export function SuppliersView({ snapshot, operator, now }: { snapshot: Snapshot; operator: OperatorSession; now: number }) {
  const logistics = snapshot.logistics;
  const sourcing = logistics.sourcing;
  const products = useMemo(() => productIndex(logistics.catalog), [logistics.catalog]);
  const siteName = useMemo(() => {
    const names = new Map(snapshot.region.sites.map((s) => [s.site_id, s.name]));
    return (id: string) => names.get(id) ?? id;
  }, [snapshot.region.sites]);
  const supplierName = (id: string) => logistics.suppliers.find((s) => s.supplier_id === id)?.name ?? id;

  const demand = useMemo(() => {
    const totals = new Map<string, number>();
    for (const r of logistics.requests) {
      if (r.status !== 'open' && r.status !== 'in_progress') continue;
      for (const l of r.lines) totals.set(l.item_id, (totals.get(l.item_id) ?? 0) + outstanding(l));
    }
    return totals;
  }, [logistics.requests]);

  const blockedSuppliers = logistics.suppliers.filter((s) => s.status !== 'active' || (s.cold_storage && s.power === 'outage')).length;
  const unmetUnits = sourcing?.unmet.reduce((s, u) => s + u.quantity, 0) ?? 0;

  return (
    <div className="view">
      <ViewHeader
        eyebrow="Agent 3 · Supplier Discovery"
        title="Suppliers and stock"
        lede="Only stock that can actually leave the building counts: offline sites, cold stores without power and items with no refrigerated storage are excluded. When stock is short, P1 requests are served first and the rest share what is left at a priority-weighted fill rate."
      />
      <StatStrip
        label="Supply summary"
        tiles={[
          {
            label: 'Suppliers',
            value: logistics.suppliers.length,
            sub: blockedSuppliers ? `${blockedSuppliers} restricted` : 'all usable',
            tone: blockedSuppliers ? 'warning' : undefined,
          },
          {
            label: 'Items rationed',
            value: sourcing?.rationed.length ?? 0,
            sub: 'demand exceeds usable stock',
            tone: sourcing?.rationed.length ? 'warning' : undefined,
          },
          {
            label: 'Units unmet',
            value: unmetUnits.toLocaleString(),
            sub: `${sourcing?.unmet.length ?? 0} request lines`,
            tone: unmetUnits ? 'severe' : undefined,
          },
          { label: 'Split lines', value: sourcing?.split_lines ?? 0, sub: 'served from two or more suppliers' },
        ]}
      />
      <div className="view-grid">
        <div className="view-grid__main">
          <Panel title="Usable stock" meta="units on hand minus promised">
            <StockMatrix suppliers={logistics.suppliers} inventory={logistics.inventory} catalog={logistics.catalog} demand={demand} />
          </Panel>
          <Panel title="Sourcing decision" meta={sourcing ? `as of ${formatTime(sourcing.at)}` : 'not run yet'}>
            {sourcing && sourcing.allocations.length > 0 ? (
              <div className="table-scroll">
                <table className="data-table data-table--compact">
                  <caption className="visually-hidden">Which supplier serves each request line, and the estimated time to arrival.</caption>
                  <thead>
                    <tr>
                      <th scope="col">Request</th>
                      <th scope="col">Facility</th>
                      <th scope="col">Item</th>
                      <th scope="col" className="num">
                        Units
                      </th>
                      <th scope="col">From</th>
                      <th scope="col" className="num">
                        Ready + drive
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {sourcing.allocations.map((a) => (
                      <tr key={`${a.request_id}:${a.item_id}:${a.supplier_id}`}>
                        <td className="mono nowrap">{a.request_id}</td>
                        <td>{siteName(a.facility_id)}</td>
                        <td>
                          {products.get(a.item_id)?.name ?? a.item_id}
                          {a.cold_chain && <span className="tag tag--cold">Cold</span>}
                        </td>
                        <td className="num">{a.quantity.toLocaleString()}</td>
                        <td>{supplierName(a.supplier_id)}</td>
                        <td className="num nowrap">{formatDuration(a.eta_s)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <p className="empty-state">No open demand to source.</p>
            )}
          </Panel>
          <Panel title="Cannot be sourced" meta={`${sourcing?.unmet.length ?? 0} lines`}>
            {sourcing && sourcing.unmet.length > 0 ? (
              <ul className="plain-list unmet-list">
                {sourcing.unmet.map((u) => (
                  <li key={`${u.request_id}:${u.item_id}`}>
                    <span className={`tag tag--${u.reason === 'no_stock' ? 'warning' : 'severe'}`}>{UNMET_LABEL[u.reason]}</span>{' '}
                    <strong>
                      {u.quantity.toLocaleString()} × {products.get(u.item_id)?.name ?? u.item_id}
                    </strong>{' '}
                    for {siteName(u.facility_id)} (<span className="mono">{u.request_id}</span>). <span className="muted">{u.detail}</span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="empty-state">Every outstanding line can be sourced.</p>
            )}
          </Panel>
        </div>
        <aside className="view-grid__side" aria-label="Suppliers">
          <Panel title="Supplier sites">
            <ul className="plain-list supplier-list">
              {logistics.suppliers.map((s) => (
                <SupplierCard key={s.supplier_id} supplier={s} />
              ))}
            </ul>
          </Panel>
          <Panel title="Stock count">
            {operator.token ? (
              <StockForm suppliers={logistics.suppliers} catalog={logistics.catalog} operator={operator} />
            ) : (
              <p className="empty-state">Unlock operator controls to record a stock count.</p>
            )}
          </Panel>
          <Panel title="Agent runs" meta="Supplier">
            <AgentRuns runs={logistics.agent_runs.supplier} now={now} />
          </Panel>
        </aside>
      </div>
    </div>
  );
}

function SupplierCard({ supplier }: { supplier: Supplier }) {
  const restricted = supplier.status !== 'active' || (supplier.cold_storage && supplier.power === 'outage');
  return (
    <li className="supplier-card">
      <p>
        <strong>{supplier.name}</strong> <span className="mono muted">{supplier.supplier_id}</span>
      </p>
      <p className="field-hint">
        {supplier.status === 'active' ? 'Operating' : 'Offline'} · ready in {supplier.lead_time_min} min
        {supplier.cold_storage ? ' · cold store' : ''}
      </p>
      {restricted && (
        <p className="text-danger field-hint">
          {supplier.status !== 'active' ? 'Offline: no stock can be released.' : 'Power outage: refrigerated stock is unusable.'}
        </p>
      )}
    </li>
  );
}

function StockForm({ suppliers, catalog, operator }: { suppliers: Supplier[]; catalog: Product[]; operator: OperatorSession }) {
  const [supplierId, setSupplierId] = useState(suppliers[0]?.supplier_id ?? '');
  const [itemId, setItemId] = useState('');
  const [count, setCount] = useState('');
  const [message, setMessage] = useState<{ tone: 'ok' | 'danger'; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const ids = { supplier: useId(), item: useId(), count: useId() };
  return (
    <form
      className="controls"
      onSubmit={(e) => {
        e.preventDefault();
        setBusy(true);
        void operator
          .attempt((t) => api.updateStock(t, supplierId, itemId, Number(count)))
          .then((outcome) => {
            setBusy(false);
            setMessage(outcome.ok ? { tone: 'ok', text: 'Stock updated; sourcing re-run.' } : { tone: 'danger', text: outcome.error.message });
          });
      }}
    >
      <label htmlFor={ids.supplier} className="field-label">
        Supplier
      </label>
      <select id={ids.supplier} value={supplierId} onChange={(e) => setSupplierId(e.target.value)}>
        {suppliers.map((s) => (
          <option key={s.supplier_id} value={s.supplier_id}>
            {s.name}
          </option>
        ))}
      </select>
      <label htmlFor={ids.item} className="field-label">
        Item
      </label>
      <select id={ids.item} value={itemId} required onChange={(e) => setItemId(e.target.value)}>
        <option value="">Choose an item</option>
        {catalog.map((p) => (
          <option key={p.item_id} value={p.item_id}>
            {p.name}
          </option>
        ))}
      </select>
      <label htmlFor={ids.count} className="field-label">
        Units on hand (counted)
      </label>
      <input
        id={ids.count}
        type="number"
        inputMode="numeric"
        min={0}
        max={1000000}
        step={1}
        required
        value={count}
        onChange={(e) => setCount(e.target.value)}
      />
      <div className="controls__actions">
        <button type="submit" className="button" disabled={busy || !itemId || count === ''}>
          {busy ? 'Saving…' : 'Record count'}
        </button>
      </div>
      <div role="status">{message && <p className={`notice notice--${message.tone}`}>{message.text}</p>}</div>
    </form>
  );
}
