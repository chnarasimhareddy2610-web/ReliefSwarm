import type { InventoryRow, Product, Supplier } from '../../api/logistics';

type Blocked = 'offline' | 'no_power' | 'no_cold_store' | null;

const BLOCK_LABEL: Record<Exclude<Blocked, null>, string> = { offline: 'offline', no_power: 'no power', no_cold_store: 'no cold store' };

/** Whether a supplier can release an item right now (mirrors the backend availability rules). */
export function blockedFor(supplier: Supplier, product: Product): Blocked {
  if (supplier.status !== 'active') return 'offline';
  if (product.cold_chain && !supplier.cold_storage) return 'no_cold_store';
  if (product.cold_chain && supplier.power === 'outage') return 'no_power';
  return null;
}

interface Props {
  suppliers: Supplier[];
  inventory: InventoryRow[];
  catalog: Product[];
  /** Outstanding units per item across open requests. */
  demand: Map<string, number>;
}

/** Usable stock per item and supplier, with total demand alongside, so shortages stand out. */
export function StockMatrix({ suppliers, inventory, catalog, demand }: Props) {
  const rows = new Map(inventory.map((r) => [`${r.supplier_id}:${r.item_id}`, r]));
  const items = catalog.filter((p) => inventory.some((r) => r.item_id === p.item_id) || (demand.get(p.item_id) ?? 0) > 0);
  return (
    <div className="table-scroll">
      <table className="data-table data-table--compact stock-matrix">
        <caption className="visually-hidden">
          Usable stock by item and supplier. Usable means on hand, minus units already promised, at a supplier that can release it.
        </caption>
        <thead>
          <tr>
            <th scope="col">Item</th>
            {suppliers.map((s) => (
              <th scope="col" key={s.supplier_id} className="num">
                <abbr title={s.name}>{s.supplier_id}</abbr>
              </th>
            ))}
            <th scope="col" className="num">
              Usable
            </th>
            <th scope="col" className="num">
              Needed
            </th>
          </tr>
        </thead>
        <tbody>
          {items.map((p) => {
            let usableTotal = 0;
            const cells = suppliers.map((s) => {
              const row = rows.get(`${s.supplier_id}:${p.item_id}`);
              if (!row)
                return (
                  <td key={s.supplier_id} className="num muted">
                    —<span className="visually-hidden">not stocked</span>
                  </td>
                );
              const blocked = blockedFor(s, p);
              const free = Math.max(0, row.on_hand - row.reserved);
              if (!blocked) usableTotal += free;
              return (
                <td key={s.supplier_id} className={`num${blocked ? ' cell-blocked' : ''}`}>
                  {free.toLocaleString()}
                  {row.reserved > 0 && <span className="cell-sub">+{row.reserved.toLocaleString()} promised</span>}
                  {blocked && <span className="cell-sub">blocked: {BLOCK_LABEL[blocked]}</span>}
                </td>
              );
            });
            const needed = demand.get(p.item_id) ?? 0;
            const short = needed > usableTotal;
            return (
              <tr key={p.item_id}>
                <th scope="row">
                  {p.name}
                  {p.cold_chain && <span className="tag tag--cold">Cold</span>}
                </th>
                {cells}
                <td className="num">
                  <strong>{usableTotal.toLocaleString()}</strong>
                </td>
                <td className={`num${short ? ' text-danger' : ''}`}>
                  {needed.toLocaleString()}
                  {short && <span className="cell-sub">short {(needed - usableTotal).toLocaleString()}</span>}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
