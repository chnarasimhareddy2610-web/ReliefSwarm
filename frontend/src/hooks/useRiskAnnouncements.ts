import { useState } from 'react';
import type { AssessmentLevel, Snapshot } from '../api/types';
import { LEVEL_LABEL, levelRank } from '../lib/risk';

export interface Announcements {
  polite: string;
  assertive: string;
}

const EMPTY: Announcements = { polite: '', assertive: '' };

/**
 * Describes what changed between two snapshots in short sentences for screen
 * readers. Escalations to severe are assertive; everything else is polite so
 * it never interrupts the operator mid-task.
 */
export function describeChanges(previous: Snapshot | null, next: Snapshot | null): Announcements {
  const before = previous?.weather;
  const after = next?.weather;
  if (!next || !after) return EMPTY;

  if (!before || before.region_id !== after.region_id || before.mode !== after.mode) {
    const atRisk = after.assessments.filter((a) => levelRank(a.level) >= levelRank('watch')).length;
    return {
      polite: `Monitoring ${next.region.name}, ${after.mode} data. ${atRisk} of ${after.assessments.length} sites at watch or above.`,
      assertive: '',
    };
  }

  const names = new Map(next.region.sites.map((s) => [s.site_id, s.name]));
  const old = new Map<string, AssessmentLevel>(before.assessments.map((a) => [a.site_id, a.level]));
  const polite: string[] = [];
  const assertive: string[] = [];
  for (const { site_id, level } of after.assessments) {
    const was = old.get(site_id);
    if (!was || was === level) continue;
    const rising = levelRank(level) > levelRank(was);
    const line = `${names.get(site_id) ?? site_id} ${rising ? 'raised' : 'lowered'} to ${LEVEL_LABEL[level]}.`;
    (rising && level === 'severe' ? assertive : polite).push(line);
  }
  return { polite: polite.join(' '), assertive: assertive.join(' ') };
}

/** Keeps the last non-empty announcement for each live region. */
export function useRiskAnnouncements(snapshot: Snapshot | null): Announcements {
  const [previous, setPrevious] = useState<Snapshot | null>(null);
  const [messages, setMessages] = useState<Announcements>(EMPTY);
  if (snapshot !== previous) {
    // Adjusting state while rendering, from the previous render's value (React's documented pattern).
    const changes = describeChanges(previous, snapshot);
    setPrevious(snapshot);
    if (changes.polite || changes.assertive) {
      setMessages({ polite: changes.polite || messages.polite, assertive: changes.assertive || messages.assertive });
    }
  }
  return messages;
}
