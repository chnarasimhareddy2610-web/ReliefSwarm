import type { Site } from '../api/types';
import type { ChaosKind } from './chaos';

export type RadioCommand =
  | { type: 'approve'; tripId: string }
  | { type: 'reject'; tripId: string }
  | { type: 'chaos'; kind: ChaosKind; siteId: string | null }
  | { type: 'plan' }
  | { type: 'unknown'; heard: string };

const NUMBER_WORDS: Record<string, string> = {
  zero: '0',
  oh: '0',
  one: '1',
  two: '2',
  three: '3',
  four: '4',
  five: '5',
  six: '6',
  seven: '7',
  eight: '8',
  nine: '9',
  ten: '10',
};

/** Lower-case, spoken numbers as digits, punctuation as spaces. */
export function normalise(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, ' ')
    .split(/\s+/)
    .map((w) => NUMBER_WORDS[w] ?? w)
    .join(' ')
    .trim();
}

/** "trp 0001", "trip 1", "t r p 1" → TRP-0001. */
function tripId(text: string): string | null {
  const m = /\b(?:t\s*r\s*p|trip)[\s-]*((?:\d\s*){1,6})\b/.exec(text);
  return m ? `TRP-${m[1]!.replace(/\s/g, '').padStart(4, '0')}` : null;
}

/** The named site with the longest match ("relief camp 3" matches "Relief Camp 03"). */
function findSite(text: string, sites: Site[]): string | null {
  const squash = (s: string) => normalise(s).replace(/\b0+(\d)/g, '$1');
  const heard = squash(text);
  let best: { id: string; len: number } | null = null;
  for (const site of sites) {
    const key = squash(site.name);
    if (key && new RegExp(`\\b${key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`).test(heard) && (!best || key.length > best.len))
      best = { id: site.site_id, len: key.length };
  }
  return best?.id ?? null;
}

/** Turns a spoken (or typed) radio call into one operator action. */
export function parseCommand(raw: string, sites: Site[]): RadioCommand {
  const text = normalise(raw);
  const trip = tripId(text);
  if (/\b(approve|approved|authorise|authorize|green ?light)\b/.test(text) && trip) return { type: 'approve', tripId: trip };
  if (/\b(reject|rejected|deny|cancel)\b/.test(text) && trip) return { type: 'reject', tripId: trip };
  const site = findSite(text, sites);
  if (/\bbridge\b|\bcollapse/.test(text)) return { type: 'chaos', kind: 'bridge', siteId: site };
  if (/\bflood|cloudburst|inundat/.test(text)) return { type: 'chaos', kind: 'flood', siteId: site };
  if (/\bpower\b|outage|blackout|cold ?store/.test(text)) return { type: 'chaos', kind: 'power', siteId: site };
  if (/break ?down|broke|broken|engine/.test(text)) return { type: 'chaos', kind: 'breakdown', siteId: site };
  if (/\b(re ?plan|plan|optimi[sz]e)\b/.test(text)) return { type: 'plan' };
  return { type: 'unknown', heard: raw.trim() };
}
