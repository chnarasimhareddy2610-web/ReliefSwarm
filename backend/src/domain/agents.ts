/** The seven cooperating agents from the blueprint, in build order. */
export interface AgentDescriptor {
  agent_id: string;
  name: string;
  step: number;
  summary: string;
  subscribes_to: string[];
}

export const AGENT_ROSTER: readonly AgentDescriptor[] = [
  {
    agent_id: 'weather-hazard',
    name: 'Weather & Hazard',
    step: 1,
    summary: 'Monitors rainfall, river levels and disaster feeds; publishes risk changes and alerts.',
    subscribes_to: [],
  },
  {
    agent_id: 'demand-priority',
    name: 'Demand & Priority',
    step: 2,
    summary: 'Validates relief requests and ranks them by urgency.',
    subscribes_to: ['hazard.risk_changed'],
  },
  { agent_id: 'supplier', name: 'Supplier', step: 3, summary: 'Finds feasible stock across regional suppliers.', subscribes_to: [] },
  { agent_id: 'routing', name: 'Routing', step: 4, summary: 'Plans safe routes and reroutes around affected areas.', subscribes_to: ['hazard.risk_changed'] },
  { agent_id: 'fleet', name: 'Fleet', step: 5, summary: 'Tracks vehicle location, capacity and availability.', subscribes_to: ['hazard.alert_raised'] },
  { agent_id: 'procurement', name: 'Procurement & Delivery', step: 6, summary: 'Reserves stock and dispatches approved orders.', subscribes_to: [] },
  { agent_id: 'coordinator', name: 'Coordinator', step: 7, summary: 'Schedules agents, solves allocation and escalates to operators.', subscribes_to: ['*'] },
];
