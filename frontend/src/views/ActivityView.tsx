import type { Snapshot } from '../api/types';
import { Panel } from '../components/common/Panel';
import { ViewHeader } from '../components/common/ViewHeader';
import { EventLog } from '../components/EventLog';

/** Audit trail: every event the agents published on the bus, newest first. */
export function ActivityView({ snapshot }: { snapshot: Snapshot }) {
  return (
    <div className="view">
      <ViewHeader
        eyebrow="Audit"
        title="Agent activity"
        lede="Agents never call each other directly. Each one publishes facts on the event bus and subscribes to what it needs, so this log is the complete record of who decided what."
      />
      <Panel title="Event bus" meta={`${snapshot.events.length} most recent, newest first`}>
        <EventLog events={snapshot.events} sites={snapshot.region.sites} tall />
      </Panel>
    </div>
  );
}
