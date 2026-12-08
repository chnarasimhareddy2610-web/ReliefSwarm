import type { DomainEvent, EventType } from './events.ts';
import type { Logger } from './logger.ts';

type Handler<T extends EventType> = (event: DomainEvent<T>) => void | Promise<void>;
type AnyHandler = (event: DomainEvent) => void | Promise<void>;

export interface PublishedEvent {
  event: DomainEvent;
  /** How many subscribers received the event (wildcard listeners excluded). */
  delivered_to: number;
}

/**
 * In-process publish/subscribe bus.
 *
 * - Deduplicates by `event_id`, so a retried publish has exactly one effect.
 * - Isolates subscribers: a throwing handler is logged and never breaks the publisher.
 * - Keeps a bounded history for the activity timeline.
 *
 * The interface is deliberately small so it can be backed by Firestore or
 * Pub/Sub later without touching the agents.
 */
export class EventBus {
  readonly #handlers = new Map<string, Set<AnyHandler>>();
  readonly #seenIds = new Set<string>();
  readonly #seenOrder: string[] = [];
  readonly #history: PublishedEvent[] = [];
  readonly #maxHistory: number;
  readonly #maxSeen: number;
  readonly #logger: Logger;

  constructor(options: { logger: Logger; maxHistory?: number; maxSeen?: number }) {
    this.#logger = options.logger;
    this.#maxHistory = options.maxHistory ?? 200;
    this.#maxSeen = options.maxSeen ?? 5000;
  }

  subscribe<T extends EventType>(type: T, handler: Handler<T>): () => void;
  subscribe(type: '*', handler: AnyHandler): () => void;
  subscribe(type: string, handler: AnyHandler): () => void {
    const set = this.#handlers.get(type) ?? new Set<AnyHandler>();
    set.add(handler);
    this.#handlers.set(type, set);
    return () => set.delete(handler);
  }

  /** Returns false when the event was a duplicate and therefore ignored. */
  publish(event: DomainEvent): boolean {
    if (this.#seenIds.has(event.event_id)) return false;
    this.#remember(event.event_id);

    const typed = this.#handlers.get(event.type) ?? new Set<AnyHandler>();
    const wildcard = this.#handlers.get('*') ?? new Set<AnyHandler>();

    this.#history.push({ event, delivered_to: typed.size });
    if (this.#history.length > this.#maxHistory) this.#history.shift();

    for (const handler of [...typed, ...wildcard]) this.#dispatch(handler, event);
    return true;
  }

  recent(limit = 50): PublishedEvent[] {
    return this.#history.slice(-limit).reverse();
  }

  subscriberCount(type: EventType): number {
    return this.#handlers.get(type)?.size ?? 0;
  }

  #dispatch(handler: AnyHandler, event: DomainEvent): void {
    try {
      const result = handler(event);
      if (result instanceof Promise) {
        result.catch((error: unknown) => this.#logHandlerError(event, error));
      }
    } catch (error) {
      this.#logHandlerError(event, error);
    }
  }

  #logHandlerError(event: DomainEvent, error: unknown): void {
    this.#logger.error('event handler failed', {
      event_type: event.type,
      event_id: event.event_id,
      error: error instanceof Error ? error.message : String(error),
    });
  }

  #remember(id: string): void {
    this.#seenIds.add(id);
    this.#seenOrder.push(id);
    if (this.#seenOrder.length > this.#maxSeen) {
      const oldest = this.#seenOrder.shift();
      if (oldest) this.#seenIds.delete(oldest);
    }
  }
}
