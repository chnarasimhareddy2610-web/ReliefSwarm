import type { Snapshot } from '../../api/types';
import type { MapSite } from './types';

/** Region sites joined with their latest hazard assessment, for any map. */
export function toMapSites(snapshot: Pick<Snapshot, 'region' | 'weather'>): MapSite[] {
  const byId = new Map(snapshot.weather?.assessments.map((a) => [a.site_id, a]));
  return snapshot.region.sites.map((s) => ({ ...s, level: byId.get(s.site_id)?.level ?? 'unknown', score: byId.get(s.site_id)?.score ?? 0 }));
}
