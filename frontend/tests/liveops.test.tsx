import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { App } from '../src/App';
import type { Snapshot } from '../src/api/types';
import { chaosStore, chaosTarget } from '../src/lib/chaos';
import { computeImpact } from '../src/lib/impact';
import { parseCommand } from '../src/lib/voiceCommands';
import { makePlannedSnapshot } from './fixtures';

afterEach(() => {
  chaosStore.reset();
  document.documentElement.removeAttribute('data-theme');
  localStorage.clear();
});

/** Planned snapshot plus a bridge on the active trip's route, a cold store and a moving truck. */
function crisisSnapshot(): Snapshot {
  const snapshot = makePlannedSnapshot();
  const l = snapshot.logistics;
  l.network.nodes.push({ node_id: 'J-001', lat: 17.4, lng: 78.45, site_id: null, label: 'Musi crossing' });
  l.network.roads.push(
    { ...l.network.roads[0]!, edge_id: 'E-002A', from: 'HYD-DEP-01', to: 'J-001', road_class: 'bridge', distance_m: 3000 },
    { ...l.network.roads[0]!, edge_id: 'E-003A', from: 'J-001', to: 'HYD-CMP-01', road_class: 'bridge', distance_m: 2000 },
  );
  l.trips.push({ ...l.trips[0]!, trip_id: 'TRP-0003', status: 'in_transit', legs: [{ ...l.trips[0]!.legs[0]!, edge_ids: ['E-003A'] }] });
  l.suppliers.push({ ...l.suppliers[0]!, supplier_id: 'SUP-02', site_id: 'HYD-CMP-01', name: 'Cold Store', cold_storage: true });
  l.vehicles[1] = { ...l.vehicles[1]!, status: 'en_route', lat: 17.41, lng: 78.49 };
  return snapshot;
}

describe('Chaos targeting', () => {
  it('hits what matters to the live plan', () => {
    const s = crisisSnapshot();
    const bridge = chaosTarget(s, 'bridge')!;
    expect(bridge).toMatchObject({ edgeId: 'E-003A', incident: 'bridge_collapse' });
    expect(bridge.label).toBe('Bridge Musi crossing – Relief Camp 01');
    expect(chaosTarget(s, 'power')).toMatchObject({ siteId: 'HYD-CMP-01', label: 'Cold Store' });
    expect(chaosTarget(s, 'breakdown')).toMatchObject({ vehicleId: 'V-TRK-01', where: [78.49, 17.41] });
    expect(chaosTarget(s, 'flood')).toMatchObject({ siteId: 'HYD-CMP-01' });
  });

  it('closes an ordinary road when no bridge is on hand', () => {
    expect(chaosTarget(makePlannedSnapshot(), 'bridge')).toMatchObject({ edgeId: 'E-001A', incident: 'road_closure' });
  });
});

describe('Field radio commands', () => {
  const sites = makePlannedSnapshot().region.sites;
  it.each([
    ['Approve trip one', { type: 'approve', tripId: 'TRP-0001' }],
    ['approve TRP 0012', { type: 'approve', tripId: 'TRP-0012' }],
    ['reject trip 3', { type: 'reject', tripId: 'TRP-0003' }],
    ['Report bridge collapse at Relief Camp 1', { type: 'chaos', kind: 'bridge', siteId: 'HYD-CMP-01' }],
    ['flash flood!', { type: 'chaos', kind: 'flood', siteId: null }],
    ['power outage at the central relief depot', { type: 'chaos', kind: 'power', siteId: 'HYD-DEP-01' }],
    ['re-plan now', { type: 'plan' }],
    ['hello there', { type: 'unknown', heard: 'hello there' }],
  ])('%s', (said, expected) => {
    expect(parseCommand(said, sites)).toEqual(expected);
  });
});

describe('Impact ticker', () => {
  it('counts people served, driving saved and dispatch time from real records', () => {
    const l = crisisSnapshot().logistics;
    l.requests[0] = { ...l.requests[0]!, lines: [{ ...l.requests[0]!.lines[0]!, delivered: 800 }], status: 'fulfilled' };
    l.trips[0] = { ...l.trips[0]!, created_at: '2026-12-08T10:00:00.000Z', dispatched_at: '2026-12-08T10:02:00.000Z' };
    expect(computeImpact(l)).toEqual({ peopleSupplied: 1200, minutesSaved: 10, coldChainPct: null, avgDispatchS: 120 });
  });
});

function serve(snapshot: Snapshot) {
  const calls: string[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      calls.push(`${init?.method ?? 'GET'} ${url}`);
      if (url.endsWith('/api/snapshot')) return Response.json(snapshot);
      if (url.endsWith('/api/auth/check')) return Response.json({ operator: 'asha' });
      if (url.includes('/breakdown')) return Response.json({ trip: null, requeued: [] });
      if (url.endsWith('/api/plan')) return Response.json({ plan: snapshot.logistics.plans[0] });
      return Response.json({ error: { code: 'not_found', message: 'nope' } }, { status: 404 });
    }),
  );
  return calls;
}

describe('Live ops shell', () => {
  it('injects a crisis, re-plans, and ends on a coordinator approval', async () => {
    const calls = serve(crisisSnapshot());
    window.location.hash = '#/hazards';
    render(<App />);
    const user = userEvent.setup();
    const chaos = await screen.findByRole('region', { name: 'Simulate crisis' });
    expect(within(chaos).getByRole('button', { name: 'Break down active truck' })).toHaveProperty('disabled', true);

    await user.type(screen.getByLabelText('Operator access code'), 'asha-personal-code-0123456789');
    await user.click(screen.getByRole('button', { name: 'Unlock' }));
    await user.click(await within(chaos).findByRole('button', { name: 'Break down active truck' }));

    expect(await within(chaos).findByText(/Re-planned \(PLN-0001\)/)).toBeTruthy();
    expect(calls).toContain('POST /api/vehicles/V-TRK-01/breakdown');
    expect(calls).toContain('POST /api/plan');
    const popup = await screen.findByRole('alertdialog');
    expect(within(popup).getByText('TRP-0001')).toBeTruthy();
    expect(document.activeElement).toBe(within(popup).getByRole('button', { name: 'Approve and dispatch' }));
  }, 20_000);

  it('switches to War Room and shows agent reasoning', async () => {
    serve(crisisSnapshot());
    render(<App />);
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'War room' }));
    expect(document.documentElement.dataset.theme).toBe('war-room');
    const ticker = screen.getByRole('region', { name: 'Agent reasoning' });
    expect(within(ticker).getByText(/Ranked 1 open requests/)).toBeTruthy();
    expect(screen.getByLabelText('Live impact')).toBeTruthy();
  });
});
