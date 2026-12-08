import type { AgentLog } from '../../core/agentLog.ts';
import { DomainError } from '../../core/errors.ts';
import type { EventBus } from '../../core/eventBus.ts';
import { createEvent } from '../../core/events.ts';
import type { InventoryRow } from '../../domain/logistics.ts';
import { getProduct } from '../../logistics/catalog.ts';
import { outstanding, type LogisticsStore } from '../../logistics/store.ts';
import type { RankedDemand } from '../demand/demandAgent.ts';
import { planSourcing, type DemandLine, type SourcingResult } from './sourcing.ts';

export const SUPPLIER_AGENT = 'supplier';

export class SupplierError extends DomainError {}

export type TravelTime = (fromNode: string, toNode: string) => number | null;

/**
 * Agent 3 — Supplier Discovery. Knows what every supplier holds and whether
 * it can actually be used (status, power, cold storage), and decides which
 * supplier serves which request line, rationing fairly when stock is short.
 */
export class SupplierAgent {
  readonly #bus: EventBus;
  readonly #log: AgentLog;
  readonly #now: () => Date;

  constructor(options: { bus: EventBus; log: AgentLog; now?: () => Date }) {
    this.#bus = options.bus;
    this.#log = options.log;
    this.#now = options.now ?? (() => new Date());
  }

  /** Sources every outstanding line of the ranked requests. Does not reserve anything. */
  source(store: LogisticsStore, ranked: RankedDemand[], travelTime: TravelTime, trigger = 'plan'): SourcingResult {
    return this.#log.run(SUPPLIER_AGENT, { trigger, state_version: () => store.version, now: this.#now }, () => {
      const lines: DemandLine[] = ranked.flatMap(({ request, priority }) =>
        request.lines
          .map((l) => ({ item_id: l.item_id, quantity: outstanding(l) }))
          .filter((l) => l.quantity > 0)
          .map((l) => ({
            ...l,
            request_id: request.request_id,
            facility_id: request.facility_id,
            node_id: request.facility_id,
            score: priority.score,
            band: priority.band,
          })),
      );
      const result = planSourcing({
        lines,
        suppliers: [...store.suppliers.values()].map((s) => ({ supplier_id: s.supplier_id, node_id: s.node_id, lead_time_min: s.lead_time_min })),
        availability: (s, i) => store.availability(s, i),
        travelTime,
        facilityOperational: (id) => store.siteState(id).operational,
      });
      this.#bus.publish(
        createEvent('sourcing.completed', {
          source: SUPPLIER_AGENT,
          entity_id: store.region_id,
          payload: { assignments: result.allocations.length, split_lines: result.split_lines, unmet_lines: result.unmet.length },
          now: this.#now(),
        }),
      );
      const units = result.allocations.reduce((s, a) => s + a.quantity, 0);
      const unmetUnits = result.unmet.reduce((s, u) => s + u.quantity, 0);
      const facts = [
        ...result.rationed.map(
          (r) =>
            `${getProduct(r.item_id)?.name ?? r.item_id}: ${r.supply.toLocaleString('en-IN')} usable for ${r.demand.toLocaleString('en-IN')} requested — rationed by priority.`,
        ),
        ...summariseUnmet(result),
      ];
      return {
        value: result,
        status: unmetUnits > 0 ? 'partial' : 'ok',
        summary:
          lines.length === 0
            ? 'Nothing to source.'
            : `Sourced ${units.toLocaleString('en-IN')} units from ${new Set(result.allocations.map((a) => a.supplier_id)).size} suppliers` +
              `${result.split_lines ? `, ${result.split_lines} lines split` : ''}${unmetUnits ? `; ${unmetUnits.toLocaleString('en-IN')} units cannot be sourced` : ''}.`,
        facts,
      };
    });
  }

  /** A stock count or delivery into a warehouse. Cannot drop below what is already promised. */
  updateStock(store: LogisticsStore, supplierId: string, itemId: string, onHand: number): InventoryRow {
    const supplier = store.suppliers.get(supplierId);
    if (!supplier) throw new SupplierError(404, 'Supplier not found.');
    const product = getProduct(itemId);
    if (!product) throw new SupplierError(404, `Unknown item ${itemId}.`);
    if (product.cold_chain && !supplier.cold_storage) throw new SupplierError(422, `${supplier.name} has no refrigerated storage for ${product.name}.`);
    const reserved = store.row(supplierId, itemId)?.reserved ?? 0;
    if (onHand < reserved) throw new SupplierError(409, `${reserved} ${product.unit}s are already promised to trips; on-hand cannot go below that.`);
    const row = store.adjustStock(supplierId, itemId, onHand, this.#now());
    this.#bus.publish(
      createEvent('inventory.changed', {
        source: SUPPLIER_AGENT,
        entity_id: supplierId,
        payload: { supplier_id: supplierId, item_id: itemId, on_hand: row.on_hand, reason: 'stock count' },
        now: this.#now(),
      }),
    );
    return row;
  }
}

function summariseUnmet(result: SourcingResult): string[] {
  const byReason = new Map<string, number>();
  for (const u of result.unmet) byReason.set(u.reason, (byReason.get(u.reason) ?? 0) + u.quantity);
  const label: Record<string, string> = {
    no_stock: 'not enough stock',
    cold_chain_unavailable: 'cold chain unavailable',
    facility_unreachable: 'facility damaged',
    no_route: 'no open road from a supplier',
  };
  return [...byReason.entries()].map(([reason, units]) => `${units.toLocaleString('en-IN')} units unmet: ${label[reason] ?? reason}.`);
}
