import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import axe from 'axe-core';
import { describe, expect, it, vi } from 'vitest';
import { App } from '../src/App';
import type { Snapshot } from '../src/api/types';
import { makePlannedSnapshot } from './fixtures';

const TOKEN = 'operator-code-1234567890';

type Handler = (body: unknown) => Response;

function mockServer(snapshot: Snapshot, handlers: Record<string, Handler> = {}) {
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.endsWith('/api/snapshot')) return Response.json(snapshot);
    if (url.endsWith('/api/auth/check')) return new Response(null, { status: 204 });
    for (const [path, handler] of Object.entries(handlers)) if (url.endsWith(path)) return handler(init?.body ? JSON.parse(String(init.body)) : undefined);
    return Response.json({ error: { code: 'not_found', message: 'nope' } }, { status: 404 });
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

async function open(view: string, heading: string, unlock = true) {
  const user = userEvent.setup();
  window.location.hash = `#/${view}`;
  render(<App />);
  await screen.findByRole('heading', { name: heading, level: 2 });
  if (unlock) {
    await user.type(screen.getByLabelText('Operator access code'), TOKEN);
    await user.click(screen.getByRole('button', { name: 'Unlock' }));
    await screen.findByRole('button', { name: 'Lock controls' });
  }
  return user;
}

async function expectAccessible() {
  const results = await axe.run(document.body, { rules: { 'color-contrast': { enabled: false } } });
  expect(results.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`)).toEqual([]);
}

const calledWith = (fetchMock: ReturnType<typeof mockServer>, path: string) => fetchMock.mock.calls.find(([url]) => String(url).endsWith(path));

describe('Coordinator view (Agent 7)', () => {
  it('lists trips held for approval with the rule that fired, and badges the navigation', async () => {
    mockServer(makePlannedSnapshot());
    await open('coordinator', 'Plans and approvals', false);
    const queue = screen.getByRole('region', { name: 'Approval queue' });
    expect(within(queue).getByText('Risky route')).toBeTruthy();
    expect(within(queue).getByText(/8\.2\/10, above the 7\/10/)).toBeTruthy();
    expect(within(queue).getByText(/Unlock operator controls to approve or reject/)).toBeTruthy();
    expect(within(screen.getByRole('navigation', { name: 'Workspace' })).getByText(/trips awaiting approval/)).toBeTruthy();
    expect(screen.getByText(/VAN-01 takes water to Relief Camp 01 first/)).toBeTruthy();
  });

  it('approves a trip, and will not reject one without a reason', async () => {
    const fetchMock = mockServer(makePlannedSnapshot(), {
      '/api/trips/TRP-0001/approve': () => Response.json({ trip: {} }),
      '/api/trips/TRP-0001/reject': () => Response.json({ trip: {} }),
    });
    const user = await open('coordinator', 'Plans and approvals');
    const queue = screen.getByRole('region', { name: 'Approval queue' });

    await user.click(within(queue).getByRole('button', { name: 'Reject' }));
    expect(await within(queue).findByText(/Give a short reason/)).toBeTruthy();
    expect(calledWith(fetchMock, '/reject')).toBeUndefined();

    await user.type(within(queue).getByLabelText('Reason for rejecting TRP-0001'), 'No escort available');
    await user.click(within(queue).getByRole('button', { name: 'Reject' }));
    const reject = calledWith(fetchMock, '/api/trips/TRP-0001/reject');
    expect(JSON.parse(String(reject?.[1]?.body))).toEqual({ reason: 'No escort available' });

    await user.click(within(queue).getByRole('button', { name: 'Approve and dispatch' }));
    expect(calledWith(fetchMock, '/api/trips/TRP-0001/approve')?.[1]?.headers).toMatchObject({ authorization: `Bearer ${TOKEN}` });
  });

  it('has no detectable accessibility violations (axe)', async () => {
    mockServer(makePlannedSnapshot());
    await open('coordinator', 'Plans and approvals');
    await expectAccessible();
  });
});

describe('Fleet view (Agent 5)', () => {
  it('shows vehicles, trips and the optimiser benchmark', async () => {
    mockServer(makePlannedSnapshot());
    await open('fleet', 'Fleet and trips', false);
    const vehicles = screen.getByRole('table', { name: /Every vehicle/ });
    expect(within(vehicles).getByRole('button', { name: 'VAN-01' })).toBeTruthy();
    expect(within(vehicles).getByText('Assigned')).toBeTruthy();
    expect(screen.getByText('Google OR-Tools')).toBeTruthy();
    expect(screen.getByText(/Greedy baseline 60 min/)).toBeTruthy();
  });

  it('reports a breakdown and tells the operator what happened to the load', async () => {
    const fetchMock = mockServer(makePlannedSnapshot(), {
      '/api/vehicles/V-VAN-01/breakdown': () => Response.json({ trip: { trip_id: 'TRP-0001' }, requeued: ['REQ-0009'] }),
    });
    const user = await open('fleet', 'Fleet and trips');
    await user.click(screen.getByRole('button', { name: 'Report VAN-01 broken down' }));
    expect(await screen.findByText(/VAN-01 stopped\. 1 follow-up request\(s\) raised/)).toBeTruthy();
    expect(calledWith(fetchMock, '/api/vehicles/V-VAN-01/breakdown')).toBeTruthy();
  });

  it('has no detectable accessibility violations (axe)', async () => {
    mockServer(makePlannedSnapshot());
    await open('fleet', 'Fleet and trips');
    await expectAccessible();
  });
});

describe('Deliveries view (Agent 6)', () => {
  it('shows dry-run orders and proof-of-delivery tokens', async () => {
    mockServer(makePlannedSnapshot());
    const user = await open('deliveries', 'Orders and deliveries', false);
    expect(screen.getByText('a1b2c3d4e5f6')).toBeTruthy();
    expect(within(screen.getByRole('region', { name: 'Supply orders' })).getByText('1 · all dry runs')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'ORD-0002' }));
    expect(screen.getByText(/Collect 800 × Drinking water/)).toBeTruthy();
  });

  it('records a short delivery and re-queues the gap (gap #2)', async () => {
    const fetchMock = mockServer(makePlannedSnapshot(), {
      '/api/deliveries/DLV-0001/short': () => Response.json({ record: {}, requeued: { request_id: 'REQ-0010' } }),
    });
    const user = await open('deliveries', 'Orders and deliveries');
    await user.click(screen.getByRole('button', { name: 'Report short delivery for DLV-0001' }));
    const form = screen.getByRole('form', { name: 'Report a short delivery for DLV-0001' });
    const received = within(form).getByLabelText('Units actually received');
    await user.clear(received);
    await user.type(received, '800');
    await user.click(within(form).getByRole('button', { name: 'Record shortfall' }));
    expect(await within(form).findByText(/Enter a whole number from 0 to 799/)).toBeTruthy();

    await user.clear(received);
    await user.type(received, '780');
    await user.type(within(form).getByLabelText(/Note/), 'Cartons crushed');
    await user.click(within(form).getByRole('button', { name: 'Record shortfall' }));
    expect(await screen.findByText(/20 × Drinking water \(1 L\) re-queued as REQ-0010/)).toBeTruthy();
    expect(JSON.parse(String(calledWith(fetchMock, '/api/deliveries/DLV-0001/short')?.[1]?.body))).toEqual({ received: 780, note: 'Cartons crushed' });
  });

  it('has no detectable accessibility violations (axe)', async () => {
    mockServer(makePlannedSnapshot());
    await open('deliveries', 'Orders and deliveries');
    await expectAccessible();
  });
});
