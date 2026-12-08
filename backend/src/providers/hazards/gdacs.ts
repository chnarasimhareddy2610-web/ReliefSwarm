import { z } from 'zod';
import type { FeedAlertLevel, HazardFeedEvent, HazardType } from '../../domain/types.ts';
import { fetchJson, type FetchLike } from '../../lib/http.ts';
import type { HazardFeed } from '../types.ts';

/**
 * GDACS — Global Disaster Alert and Coordination System (UN / European Commission).
 * Public, keyless. https://www.gdacs.org/
 */
const TYPE_MAP: Record<string, HazardType> = { FL: 'flood', TC: 'cyclone', EQ: 'earthquake', VO: 'volcano', WF: 'wildfire' };

const FeatureSchema = z.object({
  geometry: z.object({ coordinates: z.tuple([z.number(), z.number()]).rest(z.number()) }),
  properties: z.object({
    eventtype: z.string(),
    eventid: z.union([z.number(), z.string()]),
    episodeid: z.union([z.number(), z.string()]).optional(),
    name: z.string().optional(),
    eventname: z.string().optional(),
    alertlevel: z.string().optional(),
    fromdate: z.string(),
    todate: z.string().optional(),
    severitydata: z.object({ severity: z.number().optional() }).optional(),
    url: z.object({ report: z.string().optional() }).optional(),
  }),
});

const CollectionSchema = z.object({ features: z.array(z.unknown()).default([]) });

const toIso = (t: string) => new Date(t.endsWith('Z') ? t : `${t}Z`).toISOString();

function toAlertLevel(value: string | undefined): FeedAlertLevel | null {
  const v = value?.toLowerCase();
  return v === 'green' || v === 'orange' || v === 'red' ? v : null;
}

/** Keeps events that are still current: last updated within `activeWithinDays`. */
export function parseGdacs(raw: unknown, now: Date, activeWithinDays = 3): HazardFeedEvent[] {
  const cutoff = now.getTime() - activeWithinDays * 86_400_000;
  const events: HazardFeedEvent[] = [];
  for (const candidate of CollectionSchema.parse(raw).features) {
    const parsed = FeatureSchema.safeParse(candidate);
    if (!parsed.success) continue;
    const { properties: p, geometry } = parsed.data;
    const type = TYPE_MAP[p.eventtype];
    if (!type) continue;
    const lastActive = Date.parse(toIso(p.todate ?? p.fromdate));
    if (Number.isNaN(lastActive) || lastActive < cutoff) continue;
    events.push({
      hazard_id: `gdacs:${p.eventtype}:${p.eventid}`,
      source: 'gdacs',
      type,
      title: p.name ?? p.eventname ?? `${type} event`,
      alert_level: toAlertLevel(p.alertlevel),
      magnitude: type === 'earthquake' ? (p.severitydata?.severity ?? null) : null,
      lng: geometry.coordinates[0],
      lat: geometry.coordinates[1],
      occurred_at: toIso(p.fromdate),
      url: p.url?.report ?? null,
    });
  }
  return events;
}

export class GdacsFeed implements HazardFeed {
  readonly id = 'gdacs' as const;
  readonly label = 'GDACS disaster alerts';
  readonly #fetchImpl: FetchLike | undefined;
  readonly #now: () => Date;

  constructor(options: { fetchImpl?: FetchLike; now?: () => Date } = {}) {
    this.#fetchImpl = options.fetchImpl;
    this.#now = options.now ?? (() => new Date());
  }

  async fetchEvents(): Promise<HazardFeedEvent[]> {
    const now = this.#now();
    const day = (d: Date) => d.toISOString().slice(0, 10);
    const url = new URL('https://www.gdacs.org/gdacsapi/api/events/geteventlist/SEARCH');
    url.searchParams.set('eventlist', 'FL;TC;EQ;VO;WF');
    url.searchParams.set('fromdate', day(new Date(now.getTime() - 14 * 86_400_000)));
    url.searchParams.set('todate', day(now));
    const raw = await fetchJson(url, { upstream: 'gdacs', fetchImpl: this.#fetchImpl, timeoutMs: 12_000, emptyAs: { features: [] } });
    return parseGdacs(raw, now);
  }
}
