import type { BusEvent, Site } from '../api/types';
import { formatTime } from '../lib/format';

/** One-line, human-readable description of a bus event. Payload values are rendered as text only. */
export function describeEvent(entry: BusEvent, names: Map<string, string>): string {
  const { type, payload, entity_id } = entry.event;
  const site = names.get(entity_id) ?? entity_id;
  const text = (v: unknown) => (typeof v === 'string' || typeof v === 'number' ? String(v) : '');
  switch (type) {
    case 'hazard.risk_changed':
      return `${site}: ${text(payload.from) || 'new'} → ${text(payload.to)} (score ${text(payload.score)})`;
    case 'hazard.alert_raised':
      return `Alert raised for ${site} at ${text(payload.level)}`;
    case 'hazard.alert_cleared':
      return `Alert cleared for ${site}`;
    case 'hazard.alert_acknowledged':
      return `Alert acknowledged for ${site}${payload.note ? `: “${text(payload.note)}”` : ''}`;
    case 'hazard.feed_event':
      return `Disaster feed: ${text((payload.hazard as { title?: string } | undefined)?.title)} (${text(payload.distance_km)} km)`;
    case 'hazard.briefing_updated':
      return `Briefing updated (${text(payload.generated_by)}): ${text(payload.headline)}`;
    case 'weather.updated':
      return `Weather refreshed for ${text(payload.site_count)} sites from ${text(payload.provider)}`;
    case 'agent.run_completed':
      return `Scan ${text(payload.status)} in ${text(payload.duration_ms)} ms`;
    case 'agent.run_failed':
      return `Scan failed: ${text(payload.error)}`;
    case 'simulation.condition_injected':
      return `Injected ${text(payload.kind).replace('_', ' ')} at ${names.get(text(payload.target)) ?? text(payload.target)}`;
    case 'simulation.conditions_cleared':
      return 'Simulated conditions cleared';
    case 'operations.settings_changed':
      return `Switched to ${text(payload.region_id)}, ${text(payload.mode)} data`;
    default:
      return type;
  }
}

/** The event bus as an audit timeline: what each agent published and who received it. */
export function EventLog({ events, sites, tall = false }: { events: BusEvent[]; sites: Site[]; tall?: boolean }) {
  const names = new Map(sites.map((s) => [s.site_id, s.name]));
  if (events.length === 0) return <p className="empty-state">No events yet.</p>;
  return (
    <div className={`table-scroll ${tall ? 'table-scroll--tall' : 'table-scroll--short'}`}>
      <table className="data-table data-table--compact event-log">
        <caption className="visually-hidden">Events published on the agent bus, newest first</caption>
        <thead>
          <tr>
            <th scope="col">Time</th>
            <th scope="col">Event</th>
            <th scope="col">From</th>
            <th scope="col">What happened</th>
            <th scope="col" className="num">
              Subscribers
            </th>
          </tr>
        </thead>
        <tbody>
          {events.map((entry) => (
            <tr key={entry.event.event_id}>
              <td className="mono">{formatTime(entry.event.occurred_at)}</td>
              <td className="mono event-log__type">{entry.event.type}</td>
              <td>{entry.event.source}</td>
              <td>{describeEvent(entry, names)}</td>
              <td className="num">{entry.delivered_to}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
