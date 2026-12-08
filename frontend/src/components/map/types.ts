import type { AssessmentLevel } from '../../api/types';

/** What a map needs per site: position plus its current assessment. */
export interface MapSite {
  site_id: string;
  name: string;
  lat: number;
  lng: number;
  level: AssessmentLevel;
  score: number;
}
