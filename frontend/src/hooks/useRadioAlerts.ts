import { useEffect, useRef } from 'react';
import type { Snapshot } from '../api/types';
import { say } from '../lib/radio';

/** Reads new P1 emergencies and coordinator approval requests over the field radio (when it is on). */
export function useRadioAlerts(snapshot: Snapshot | null) {
  const seen = useRef<Set<string> | null>(null);

  useEffect(() => {
    if (!snapshot) return;
    const names = new Map(snapshot.region.sites.map((s) => [s.site_id, s.name]));
    const logistics = snapshot.logistics;
    const current = new Map<string, () => void>();
    for (const r of logistics.requests) {
      if ((r.status === 'open' || r.status === 'in_progress') && r.priority?.band === 'P1') {
        current.set(r.request_id, () => say(`Priority one. ${names.get(r.facility_id) ?? r.facility_id} needs immediate supplies.`, true));
      }
    }
    for (const t of logistics.trips) {
      if (t.status === 'awaiting_approval') {
        const drop = t.stops.find((s) => s.kind === 'drop');
        const number = Number(t.trip_id.replace(/\D/g, ''));
        current.set(t.trip_id, () => say(`Coordinator requests approval for trip ${number} to ${names.get(drop?.site_id ?? '') ?? 'the field'}.`));
      }
    }
    // The first snapshot only sets the baseline, so opening the app is silent.
    if (seen.current) for (const [id, announce] of current) if (!seen.current.has(id)) announce();
    seen.current = new Set([...(seen.current ?? []), ...current.keys()]);
  }, [snapshot]);
}
