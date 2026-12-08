import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { EventBus } from '../src/core/eventBus.ts';
import { createEvent } from '../src/core/events.ts';
import { silentLogger, type Logger } from '../src/core/logger.ts';

const event = () => createEvent('simulation.conditions_cleared', { source: 'test', entity_id: 'region', payload: { region_id: 'region' } });

describe('EventBus', () => {
  it('delivers to typed and wildcard subscribers and records delivery count', () => {
    const bus = new EventBus({ logger: silentLogger });
    const typed: string[] = [];
    const all: string[] = [];
    bus.subscribe('simulation.conditions_cleared', (e) => {
      typed.push(e.event_id);
    });
    bus.subscribe('*', (e) => {
      all.push(e.type);
    });
    bus.publish(event());
    assert.equal(typed.length, 1);
    assert.deepEqual(all, ['simulation.conditions_cleared']);
    assert.equal(bus.recent(1)[0]?.delivered_to, 1);
  });

  it('ignores a duplicate event_id (idempotent publish)', () => {
    const bus = new EventBus({ logger: silentLogger });
    let count = 0;
    bus.subscribe('simulation.conditions_cleared', () => void count++);
    const e = event();
    assert.equal(bus.publish(e), true);
    assert.equal(bus.publish(e), false);
    assert.equal(count, 1);
  });

  it('isolates failing subscribers from the publisher and from each other', async () => {
    const errors: string[] = [];
    const logger: Logger = { ...silentLogger, error: (m) => errors.push(m) };
    const bus = new EventBus({ logger });
    let reached = false;
    bus.subscribe('simulation.conditions_cleared', () => {
      throw new Error('boom');
    });
    bus.subscribe('simulation.conditions_cleared', async () => {
      throw new Error('async boom');
    });
    bus.subscribe('simulation.conditions_cleared', () => {
      reached = true;
    });
    assert.doesNotThrow(() => bus.publish(event()));
    await new Promise((r) => setImmediate(r));
    assert.equal(reached, true);
    assert.equal(errors.length, 2);
  });

  it('keeps a bounded history, newest first', () => {
    const bus = new EventBus({ logger: silentLogger, maxHistory: 3 });
    const ids = Array.from({ length: 5 }, () => {
      const e = event();
      bus.publish(e);
      return e.event_id;
    });
    assert.deepEqual(
      bus.recent(10).map((p) => p.event.event_id),
      ids.slice(-3).reverse(),
    );
  });

  it('unsubscribes cleanly', () => {
    const bus = new EventBus({ logger: silentLogger });
    let count = 0;
    const off = bus.subscribe('simulation.conditions_cleared', () => void count++);
    off();
    bus.publish(event());
    assert.equal(count, 0);
  });
});
