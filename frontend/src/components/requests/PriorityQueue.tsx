import type { Product, ReliefRequest } from '../../api/logistics';
import { BAND_LABEL, BAND_TONE, formatDue, hoursUntil, outstanding, REQUEST_STATUS_LABEL, summariseLines } from '../../lib/logistics';

interface Props {
  requests: ReliefRequest[];
  siteName: (id: string) => string;
  products: Map<string, Product>;
  selectedId: string | null;
  onSelect: (id: string) => void;
  now: number;
}

/** The ranked queue the planner works through, highest score first. */
export function PriorityQueue({ requests, siteName, products, selectedId, onSelect, now }: Props) {
  if (requests.length === 0) return <p className="empty-state">No requests in this view.</p>;
  return (
    <div className="table-scroll table-scroll--tall">
      <table className="data-table">
        <caption className="visually-hidden">Relief requests ranked by priority score. Choose a request to see why it ranks where it does.</caption>
        <thead>
          <tr>
            <th scope="col">Rank</th>
            <th scope="col">Request</th>
            <th scope="col">Facility</th>
            <th scope="col">Outstanding</th>
            <th scope="col">Priority</th>
            <th scope="col" className="num">
              Score
            </th>
            <th scope="col">Due</th>
            <th scope="col">Status</th>
          </tr>
        </thead>
        <tbody>
          {requests.map((r, index) => {
            const left = r.lines.filter((l) => outstanding(l) > 0).map((l) => ({ item_id: l.item_id, quantity: outstanding(l) }));
            const overdue = hoursUntil(r.deadline, now) < 0 && r.status !== 'fulfilled' && r.status !== 'cancelled';
            const selected = r.request_id === selectedId;
            return (
              <tr key={r.request_id} className={selected ? 'is-selected' : undefined}>
                <td className="num">{r.priority ? index + 1 : '—'}</td>
                <td>
                  <button
                    type="button"
                    className="link-button mono nowrap"
                    aria-current={selected ? 'true' : undefined}
                    onClick={() => onSelect(r.request_id)}
                    aria-label={`${r.request_id}, ${siteName(r.facility_id)}. Show details`}
                  >
                    {r.request_id}
                  </button>
                  {r.source === 'deficit' && <span className="tag tag--info">Re-queue</span>}
                </td>
                <td>{siteName(r.facility_id)}</td>
                <td>{left.length ? summariseLines(left, products) : <span className="muted">Nothing left to plan</span>}</td>
                <td>
                  {r.priority ? (
                    <span className={`tag tag--${BAND_TONE[r.priority.band]}`}>{BAND_LABEL[r.priority.band]}</span>
                  ) : (
                    <span className="muted">Not ranked</span>
                  )}
                  {r.priority?.requirement.cold_chain && <span className="tag tag--cold">Cold chain</span>}
                </td>
                <td className="num">{r.priority?.score ?? '—'}</td>
                <td className={overdue ? 'text-danger nowrap' : 'nowrap'}>{formatDue(r.deadline, now)}</td>
                <td>{REQUEST_STATUS_LABEL[r.status]}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
