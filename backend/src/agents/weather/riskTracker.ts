import { randomUUID } from 'node:crypto';
import type { Alert, AssessmentLevel, DataQuality, RiskFactor, RiskLevel, Site, SiteAssessment } from '../../domain/types.ts';
import { levelRank, type AssessmentOutput } from './riskModel.ts';

/** A downgrade must be seen on this many consecutive scans before it applies. */
export const DOWNGRADE_CONFIRMATIONS = 2;
/** Levels at or above this open an operator alert. */
export const ALERT_MIN_LEVEL: RiskLevel = 'warning';
const MAX_ALERTS = 100;

export interface RawAssessment extends AssessmentOutput {
  data_quality: DataQuality;
}

export interface RiskChange {
  site: Site;
  from: AssessmentLevel | null;
  to: AssessmentLevel;
  direction: 'escalated' | 'deescalated' | 'initial';
  assessment: SiteAssessment;
}

export interface TrackerOutcome {
  assessments: SiteAssessment[];
  changes: RiskChange[];
  raised: Alert[];
  escalated: Alert[];
  cleared: Alert[];
}

const isOpen = (alert: Alert) => alert.status !== 'cleared';

/** The reasons worth telling a human: non-normal factors, worst first. */
export function topReasons(factors: RiskFactor[], limit = 3): string[] {
  return factors
    .filter((f) => f.level !== 'normal')
    .sort((a, b) => levelRank(b.level) - levelRank(a.level))
    .slice(0, limit)
    .map((f) => f.detail);
}

/**
 * Turns raw per-scan assessments into confirmed levels and alerts.
 *
 * - Escalations apply immediately: never delay bad news.
 * - De-escalations need DOWNGRADE_CONFIRMATIONS consecutive scans (hysteresis),
 *   which stops alerts flapping when a reading hovers around a threshold.
 * - Missing data never lowers a level: the last known assessment is held and
 *   marked stale.
 */
export class RiskTracker {
  readonly #current = new Map<string, SiteAssessment>();
  readonly #pendingDowngrades = new Map<string, number>();
  readonly #alerts = new Map<string, Alert>();

  update(sites: Site[], raw: Map<string, RawAssessment>, now: Date): TrackerOutcome {
    const outcome: TrackerOutcome = { assessments: [], changes: [], raised: [], escalated: [], cleared: [] };
    const nowIso = now.toISOString();

    for (const site of sites) {
      const next = raw.get(site.site_id);
      const prev = this.#current.get(site.site_id) ?? null;
      if (!next) continue;

      const assessment = this.#resolve(site, prev, next, nowIso);
      this.#current.set(site.site_id, assessment);
      outcome.assessments.push(assessment);

      const from = prev?.level ?? null;
      if (from === null && levelRank(assessment.level) >= levelRank('watch')) {
        outcome.changes.push({ site, from, to: assessment.level, direction: 'initial', assessment });
      } else if (from !== null && from !== assessment.level && assessment.level !== 'unknown') {
        const direction = levelRank(assessment.level) > levelRank(from) ? 'escalated' : 'deescalated';
        outcome.changes.push({ site, from, to: assessment.level, direction, assessment });
      }

      this.#updateAlerts(site, assessment, nowIso, outcome);
    }
    return outcome;
  }

  #resolve(site: Site, prev: SiteAssessment | null, next: RawAssessment, nowIso: string): SiteAssessment {
    const base = {
      site_id: site.site_id,
      assessed_at: nowIso,
      previous_level: prev?.level ?? null,
    };

    // Data outage: keep the last known level rather than reporting "unknown".
    if (next.level === 'unknown' && prev && prev.level !== 'unknown') {
      return { ...prev, ...base, data_quality: 'stale', trend: 'steady', hold: null };
    }

    const fresh: SiteAssessment = {
      ...base,
      level: next.level,
      score: next.score,
      factors: next.factors,
      data_quality: next.data_quality,
      trend: 'new',
      hold: null,
    };
    if (!prev || prev.level === 'unknown') {
      this.#pendingDowngrades.delete(site.site_id);
      return fresh;
    }

    const delta = levelRank(next.level) - levelRank(prev.level);
    if (delta < 0) {
      const confirmations = (this.#pendingDowngrades.get(site.site_id) ?? 0) + 1;
      if (confirmations < DOWNGRADE_CONFIRMATIONS) {
        this.#pendingDowngrades.set(site.site_id, confirmations);
        return {
          ...fresh,
          level: prev.level,
          score: prev.score,
          trend: 'falling',
          hold: { suggested_level: next.level, confirmations, required: DOWNGRADE_CONFIRMATIONS },
        };
      }
      this.#pendingDowngrades.delete(site.site_id);
      return { ...fresh, trend: 'falling' };
    }

    this.#pendingDowngrades.delete(site.site_id);
    if (delta > 0) return { ...fresh, trend: 'rising' };
    const scoreDelta = next.score - prev.score;
    return { ...fresh, trend: scoreDelta >= 5 ? 'rising' : scoreDelta <= -5 ? 'falling' : 'steady' };
  }

  #updateAlerts(site: Site, assessment: SiteAssessment, nowIso: string, outcome: TrackerOutcome): void {
    if (assessment.level === 'unknown' || assessment.data_quality === 'stale') return;
    const open = [...this.#alerts.values()].find((a) => a.site_id === site.site_id && isOpen(a));
    const alarming = levelRank(assessment.level) >= levelRank(ALERT_MIN_LEVEL);
    const level = assessment.level;
    const reasons = topReasons(assessment.factors);
    const message = `${site.name}: ${level.toUpperCase()}${reasons[0] ? ` — ${reasons[0]}` : ''}`;

    if (alarming && !open) {
      const alert: Alert = {
        alert_id: randomUUID(),
        site_id: site.site_id,
        level,
        status: 'active',
        message,
        reasons,
        raised_at: nowIso,
        updated_at: nowIso,
        acknowledged_at: null,
        acknowledgement_note: null,
        cleared_at: null,
      };
      this.#alerts.set(alert.alert_id, alert);
      outcome.raised.push(alert);
    } else if (alarming && open && levelRank(level) > levelRank(open.level)) {
      // Escalation re-opens an acknowledged alert: the operator must see it again.
      Object.assign(open, { level, message, reasons, status: 'active', updated_at: nowIso, acknowledged_at: null, acknowledgement_note: null });
      outcome.escalated.push(open);
    } else if (!alarming && open && !assessment.hold) {
      Object.assign(open, { status: 'cleared', updated_at: nowIso, cleared_at: nowIso });
      outcome.cleared.push(open);
    }
    this.#prune();
  }

  acknowledge(alertId: string, note: string | null, now: Date): Alert | undefined {
    const alert = this.#alerts.get(alertId);
    if (!alert || alert.status !== 'active') return undefined;
    Object.assign(alert, { status: 'acknowledged', acknowledged_at: now.toISOString(), acknowledgement_note: note, updated_at: now.toISOString() });
    return alert;
  }

  getAlert(alertId: string): Alert | undefined {
    return this.#alerts.get(alertId);
  }

  /** Open alerts first (worst level, then newest), followed by recent cleared ones. */
  alerts(): Alert[] {
    return [...this.#alerts.values()].sort((a, b) => {
      if (isOpen(a) !== isOpen(b)) return isOpen(a) ? -1 : 1;
      const byLevel = levelRank(b.level) - levelRank(a.level);
      return byLevel !== 0 ? byLevel : b.updated_at.localeCompare(a.updated_at);
    });
  }

  assessments(): SiteAssessment[] {
    return [...this.#current.values()];
  }

  #prune(): void {
    if (this.#alerts.size <= MAX_ALERTS) return;
    const cleared = [...this.#alerts.values()].filter((a) => !isOpen(a)).sort((a, b) => a.updated_at.localeCompare(b.updated_at));
    for (const alert of cleared.slice(0, this.#alerts.size - MAX_ALERTS)) this.#alerts.delete(alert.alert_id);
  }
}
