import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import axe from 'axe-core';
import { describe, expect, it, vi } from 'vitest';
import { App } from '../src/App';
import type { Snapshot } from '../src/api/types';
import { makeSnapshot } from './fixtures';

const TOKEN = 'operator-code-1234567890';

function liveDemand(): Snapshot {
  const snapshot = makeSnapshot();
  snapshot.agents = snapshot.agents.map((a) => (a.agent_id === 'demand-priority' ? { ...a, status: 'online', last_run_at: snapshot.generated_at } : a));
  return snapshot;
}

function mockServer(snapshot: Snapshot, handlers: Record<string, (body: unknown) => Response> = {}) {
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

async function openRequests(unlock = false) {
  const user = userEvent.setup();
  window.location.hash = '#/requests';
  render(<App />);
  await screen.findByRole('heading', { name: 'Relief requests' });
  if (unlock) {
    await user.type(screen.getByLabelText('Operator access code'), TOKEN);
    await user.click(screen.getByRole('button', { name: 'Unlock' }));
    await screen.findByRole('button', { name: 'Create request' });
  }
  return user;
}

describe('Requests view (Agent 2)', () => {
  it('shows the ranked queue and explains the score', async () => {
    mockServer(liveDemand());
    await openRequests();
    const queue = screen.getByRole('table', { name: /ranked by priority score/ });
    expect(within(queue).getByText('P1 · Immediate')).toBeTruthy();
    const breakdown = screen.getByRole('list', { name: 'Priority score contributions' });
    expect(within(breakdown).getByText('Severe risk (88)')).toBeTruthy();
    expect(screen.getByText(/Unlock operator controls in the left rail to log requests/)).toBeTruthy();
  });

  it('shows the server’s field-level reasons when a request is rejected', async () => {
    mockServer(liveDemand(), {
      '/api/requests': () =>
        Response.json(
          {
            error: {
              code: 'unprocessable',
              message: 'Request failed validation.',
              details: [{ field: 'items.0', message: 'Blankets 99,999 is far beyond plausible need.', severity: 'error' }],
            },
          },
          { status: 422 },
        ),
    });
    const user = await openRequests(true);
    const form = screen.getByRole('region', { name: 'New request' });
    await user.selectOptions(within(form).getByLabelText('Facility'), 'HYD-CMP-01');
    await user.selectOptions(within(form).getByLabelText('Item 1'), 'P01');
    await user.type(within(form).getByLabelText('Quantity for item 1'), '99999');
    await user.click(within(form).getByRole('button', { name: 'Create request' }));
    expect(await within(form).findByText('Blankets 99,999 is far beyond plausible need.')).toBeTruthy();
  });

  it('loads a parsed field report into the form for review instead of ordering it', async () => {
    const fetchMock = mockServer(liveDemand(), {
      '/api/requests/parse': () =>
        Response.json({
          draft: {
            facility_id: 'HYD-CMP-01',
            items: [{ item_id: 'P01', quantity: 900 }],
            deadline_hours: 6,
            urgency: 'high',
            notes: 'Water nearly gone',
            parsed_by: 'rules',
            model: null,
            issues: [],
            dropped: [],
          },
        }),
    });
    const user = await openRequests(true);
    const parser = screen.getByRole('region', { name: 'Draft from a field report' });
    await user.click(within(parser).getByRole('button', { name: 'Use an example' }));
    await user.click(within(parser).getByRole('button', { name: 'Draft a request' }));
    await user.click(await within(parser).findByRole('button', { name: 'Review in form' }));
    const form = screen.getByRole('region', { name: 'New request' });
    expect((within(form).getByLabelText('Quantity for item 1') as HTMLInputElement).value).toBe('900');
    expect(fetchMock.mock.calls.some(([url]) => String(url).endsWith('/api/requests'))).toBe(false);
  });

  it('has no detectable accessibility violations (axe)', async () => {
    mockServer(liveDemand());
    await openRequests(true);
    const results = await axe.run(document.body, { rules: { 'color-contrast': { enabled: false } } });
    expect(results.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`)).toEqual([]);
  });
});
