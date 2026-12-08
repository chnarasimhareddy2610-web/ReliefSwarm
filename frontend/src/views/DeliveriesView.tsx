import { useMemo, useState } from 'react';
import type { DeliveryRecord, SupplyOrder } from '../api/logistics';
import type { Snapshot } from '../api/types';
import { AgentRuns } from '../components/common/AgentRuns';
import { Panel } from '../components/common/Panel';
import { StatStrip } from '../components/common/StatStrip';
import { ViewHeader } from '../components/common/ViewHeader';
import { ShortDeliveryForm } from '../components/deliveries/ShortDeliveryForm';
import type { OperatorSession } from '../hooks/useOperator';
import { formatTime } from '../lib/format';
import { ORDER_STATUS_LABEL, formatInr, productIndex, summariseLines } from '../lib/logistics';

const ORDER_TONE: Record<SupplyOrder['status'], string> = {
  reserved: 'watch',
  picked_up: 'info',
  delivered: 'normal',
  partially_delivered: 'warning',
  cancelled: 'watch',
};
const OUTCOME_TONE: Record<DeliveryRecord['outcome'], string> = { delivered: 'normal', partial: 'warning', failed: 'severe' };
const OUTCOME_LABEL: Record<DeliveryRecord['outcome'], string> = { delivered: 'Delivered', partial: 'Short', failed: 'Not delivered' };

/** Agent 6 — Procurement & Delivery: reservations, driver orders and proof of delivery. */
export function DeliveriesView({ snapshot, operator, now }: { snapshot: Snapshot; operator: OperatorSession; now: number }) {
  const logistics = snapshot.logistics;
  const products = useMemo(() => productIndex(logistics.catalog), [logistics.catalog]);
  const siteName = useMemo(() => {
    const names = new Map(snapshot.region.sites.map((s) => [s.site_id, s.name]));
    return (id: string) => names.get(id) ?? id;
  }, [snapshot.region.sites]);
  const supplierName = (id: string) => logistics.suppliers.find((s) => s.supplier_id === id)?.name ?? id;
  const itemName = (id: string) => products.get(id)?.name ?? id;
  const [correcting, setCorrecting] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [openOrder, setOpenOrder] = useState<string | null>(null);

  const orders = logistics.orders;
  const records = logistics.deliveries;
  const live = orders.filter((o) => o.status === 'reserved' || o.status === 'picked_up');
  const unitsDelivered = records.reduce((s, d) => s + d.delivered, 0);
  const shortfalls = records.filter((d) => d.outcome !== 'delivered').length;
  const committed = orders.filter((o) => o.status !== 'cancelled').reduce((s, o) => s + o.total_cost, 0);
  const correctingRecord = records.find((d) => d.delivery_id === correcting) ?? null;

  return (
    <div className="view">
      <ViewHeader
        eyebrow="Agent 6 · Procurement & Delivery"
        title="Orders and deliveries"
        lede="Each trip reserves its goods with an idempotent order (one per trip and supplier, so a retry never reserves twice), then records every drop with a proof-of-delivery token. If a vehicle fails or a receiver counts less than the manifest, the missing units return to the queue as a follow-up request with boosted priority. All orders are dry runs: nothing is sent to real suppliers."
      />
      <StatStrip
        label="Delivery summary"
        tiles={[
          { label: 'Open orders', value: live.length, sub: `${orders.length} in total` },
          { label: 'Units delivered', value: unitsDelivered.toLocaleString(), sub: `${records.length} delivery records` },
          { label: 'Shortfalls', value: shortfalls, sub: shortfalls ? 're-queued for delivery' : 'none recorded', tone: shortfalls ? 'warning' : undefined },
          { label: 'Committed value', value: formatInr(committed), sub: 'dry run · indicative unit costs' },
        ]}
      />
      <div className="view-grid">
        <div className="view-grid__main">
          <Panel title="Supply orders" meta={orders.length ? `${orders.length} · ${orders.every((o) => o.dry_run) ? 'all dry runs' : 'live'}` : undefined}>
            {orders.length > 0 ? (
              <div className="table-scroll">
                <table className="data-table data-table--compact">
                  <caption className="visually-hidden">Supply orders, one per trip and supplier. Select an order to read its driver instruction.</caption>
                  <thead>
                    <tr>
                      <th scope="col">Order</th>
                      <th scope="col">Supplier</th>
                      <th scope="col">Trip</th>
                      <th scope="col">Items</th>
                      <th scope="col" className="num">
                        Value
                      </th>
                      <th scope="col">Status</th>
                    </tr>
                  </thead>
                  <tbody>
                    {orders.slice(0, 30).map((o) => (
                      <OrderRow
                        key={o.order_id}
                        order={o}
                        open={openOrder === o.order_id}
                        onToggle={() => setOpenOrder(openOrder === o.order_id ? null : o.order_id)}
                        supplierName={supplierName}
                        products={products}
                      />
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <p className="empty-state">No orders yet; they are raised when the coordinator commits a trip.</p>
            )}
          </Panel>
          <Panel title="Proof of delivery" meta={`latest ${Math.min(records.length, 40)}`}>
            <div role="status">{message && <p className="notice notice--ok">{message}</p>}</div>
            {records.length > 0 ? (
              <div className="table-scroll">
                <table className="data-table data-table--compact">
                  <caption className="visually-hidden">Every drop with the quantity received and its proof-of-delivery token.</caption>
                  <thead>
                    <tr>
                      <th scope="col">Time</th>
                      <th scope="col">Facility</th>
                      <th scope="col">Item</th>
                      <th scope="col" className="num">
                        Received
                      </th>
                      <th scope="col">Outcome</th>
                      <th scope="col">Proof token</th>
                      {operator.token && <th scope="col">Action</th>}
                    </tr>
                  </thead>
                  <tbody>
                    {records.slice(0, 40).map((d) => (
                      <tr key={d.delivery_id} className={d.delivery_id === correcting ? 'is-selected' : undefined}>
                        <td className="nowrap">
                          <time dateTime={d.at}>{formatTime(d.at)}</time>
                        </td>
                        <td>
                          {siteName(d.facility_id)}
                          <span className="cell-sub mono">
                            {d.request_id} · {d.trip_id}
                          </span>
                        </td>
                        <td>{itemName(d.item_id)}</td>
                        <td className="num nowrap">
                          {d.delivered.toLocaleString()}
                          {d.delivered !== d.expected && <span className="cell-sub">of {d.expected.toLocaleString()}</span>}
                        </td>
                        <td>
                          <span className={`tag tag--${OUTCOME_TONE[d.outcome]}`}>{OUTCOME_LABEL[d.outcome]}</span>
                          {d.note && <span className="cell-sub">{d.note}</span>}
                        </td>
                        <td>
                          <span className="proof">{d.proof_token}</span>
                        </td>
                        {operator.token && (
                          <td>
                            {d.outcome === 'delivered' && d.delivered > 0 && (
                              <button
                                type="button"
                                className="button button--small button--quiet"
                                aria-expanded={correcting === d.delivery_id}
                                aria-label={`Report short delivery for ${d.delivery_id}`}
                                onClick={() => {
                                  setMessage(null);
                                  setCorrecting(correcting === d.delivery_id ? null : d.delivery_id);
                                }}
                              >
                                Report short
                              </button>
                            )}
                          </td>
                        )}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <p className="empty-state">No drops yet. Vehicles record each delivery here as they arrive.</p>
            )}
          </Panel>
        </div>
        <aside className="view-grid__side" aria-label="Delivery corrections">
          <Panel title="Short delivery">
            {correctingRecord && operator.token ? (
              <ShortDeliveryForm
                key={correctingRecord.delivery_id}
                record={correctingRecord}
                itemName={itemName(correctingRecord.item_id)}
                operator={operator}
                onDone={(text) => {
                  setCorrecting(null);
                  setMessage(text);
                }}
              />
            ) : (
              <p className="empty-state">
                {operator.token
                  ? 'Choose “Report short” on a delivery when the receiver counted fewer units than the manifest.'
                  : 'Unlock operator controls to correct a delivery.'}
              </p>
            )}
          </Panel>
          <Panel title="Agent runs" meta="Procurement">
            <AgentRuns runs={logistics.agent_runs.procurement} now={now} />
          </Panel>
        </aside>
      </div>
    </div>
  );
}

function OrderRow({
  order,
  open,
  onToggle,
  supplierName,
  products,
}: {
  order: SupplyOrder;
  open: boolean;
  onToggle: () => void;
  supplierName: (id: string) => string;
  products: ReturnType<typeof productIndex>;
}) {
  return (
    <>
      <tr className={open ? 'is-selected' : undefined}>
        <th scope="row">
          <button type="button" className="link-button mono nowrap" aria-expanded={open} onClick={onToggle}>
            {order.order_id}
          </button>
        </th>
        <td>{supplierName(order.supplier_id)}</td>
        <td className="mono nowrap">{order.trip_id}</td>
        <td>{summariseLines(order.lines, products)}</td>
        <td className="num nowrap">{formatInr(order.total_cost)}</td>
        <td>
          <span className={`tag tag--${ORDER_TONE[order.status]}`}>{ORDER_STATUS_LABEL[order.status]}</span>
        </td>
      </tr>
      {open && (
        <tr>
          <td colSpan={6}>
            <p className="field-hint">
              <strong>Driver instruction:</strong> {order.driver_instruction}
            </p>
          </td>
        </tr>
      )}
    </>
  );
}
