import { z } from 'zod';
import type { FeedAlertLevel, HazardFeedEvent } from '../../domain/types.ts';
import { fetchJson, type FetchLike } from '../../lib/http.ts';
import type { HazardFeed } from '../types.ts';

/** USGS real-time earthquake feed, M4.5+ over the past week. Public, keyless. */
const FEED_URL = 'https://earthquake.usgs.gov/earthquakes/feed/v1.0/summary/4.5_week.geojson';

const FeatureSchema = z.object({
  id: z.string(),
  geometry: z.object({ coordinates: z.tuple([z.number(), z.number()]).rest(z.number()) }),
  properties: z.object({
    mag: z.number().nullable(),
    place: z.string().nullable().optional(),
    title: z.string().optional(),
    time: z.number(),
    url: z.string().optional(),
    alert: z.string().nullable().optional(),
  }),
});

const CollectionSchema = z.object({ features: z.array(z.unknown()).default([]) });

/** USGS PAGER uses green/yellow/orange/red; we fold yellow into orange. */
function toAlertLevel(alert: string | null | undefined): FeedAlertLevel | null {
  if (alert === 'green') return 'green';
  if (alert === 'yellow' || alert === 'orange') return 'orange';
  if (alert === 'red') return 'red';
  return null;
}

export function parseUsgs(raw: unknown): HazardFeedEvent[] {
  const events: HazardFeedEvent[] = [];
  for (const candidate of CollectionSchema.parse(raw).features) {
    const parsed = FeatureSchema.safeParse(candidate);
    if (!parsed.success) continue;
    const { id, properties: p, geometry } = parsed.data;
    events.push({
      hazard_id: `usgs:${id}`,
      source: 'usgs',
      type: 'earthquake',
      title: p.title ?? `M${p.mag ?? '?'} ${p.place ?? ''}`.trim(),
      alert_level: toAlertLevel(p.alert),
      magnitude: p.mag,
      lng: geometry.coordinates[0],
      lat: geometry.coordinates[1],
      occurred_at: new Date(p.time).toISOString(),
      url: p.url ?? null,
    });
  }
  return events;
}

export class UsgsEarthquakeFeed implements HazardFeed {
  readonly id = 'usgs' as const;
  readonly label = 'USGS earthquakes (M4.5+, 7 days)';
  readonly #fetchImpl: FetchLike | undefined;

  constructor(options: { fetchImpl?: FetchLike } = {}) {
    this.#fetchImpl = options.fetchImpl;
  }

  async fetchEvents(): Promise<HazardFeedEvent[]> {
    return parseUsgs(await fetchJson(FEED_URL, { upstream: 'usgs', fetchImpl: this.#fetchImpl, timeoutMs: 10_000 }));
  }
}
