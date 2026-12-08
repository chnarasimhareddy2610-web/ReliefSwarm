import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { RiskTracker, type RawAssessment } from '../src/agents/weather/riskTracker.ts';
import type { AssessmentLevel } from '../src/domain/types.ts';
import { NOW, SITE_A } from './helpers.ts';

const raw = (level: AssessmentLevel, score = 0): Map<string, RawAssessment> =>
  new Map([
    [
      SITE_A.site_id,
      {
        level,
        score,
        data_quality: 'live',
        factors: level === 'normal' || level === 'unknown' ? [] : [{ code: 'rain_forecast_24h', level, value: 80, unit: 'mm', detail: 'Heavy rain forecast.' }],
      },
    ],
  ]);

const at = (minutes: number) => new Date(NOW.getTime() + minutes * 60_000);

describe('RiskTracker', () => {
  it('emits an initial change only for sites that start at watch or above', () => {
    assert.equal(new RiskTracker().update([SITE_A], raw('normal'), NOW).changes.length, 0);
    const outcome = new RiskTracker().update([SITE_A], raw('watch', 30), NOW);
    assert.equal(outcome.changes[0]?.direction, 'initial');
  });

  it('escalates immediately and opens one alert at warning', () => {
    const tracker = new RiskTracker();
    tracker.update([SITE_A], raw('normal'), at(0));
    const outcome = tracker.update([SITE_A], raw('warning', 60), at(10));
    assert.equal(outcome.changes[0]?.direction, 'escalated');
    assert.equal(outcome.raised.length, 1);
    assert.equal(outcome.assessments[0]?.trend, 'rising');

    const repeat = tracker.update([SITE_A], raw('warning', 61), at(20));
    assert.equal(repeat.raised.length, 0, 'no duplicate alert while still at warning');
  });

  it('holds a downgrade until it is confirmed on a second scan (hysteresis)', () => {
    const tracker = new RiskTracker();
    tracker.update([SITE_A], raw('severe', 80), at(0));

    const first = tracker.update([SITE_A], raw('normal'), at(10));
    assert.equal(first.assessments[0]?.level, 'severe');
    assert.deepEqual(first.assessments[0]?.hold, { suggested_level: 'normal', confirmations: 1, required: 2 });
    assert.equal(first.changes.length, 0);
    assert.equal(first.cleared.length, 0);

    const second = tracker.update([SITE_A], raw('normal'), at(20));
    assert.equal(second.assessments[0]?.level, 'normal');
    assert.equal(second.changes[0]?.direction, 'deescalated');
    assert.equal(second.cleared.length, 1);
  });

  it('resets the downgrade counter if risk bounces back', () => {
    const tracker = new RiskTracker();
    tracker.update([SITE_A], raw('warning', 60), at(0));
    tracker.update([SITE_A], raw('normal'), at(10));
    tracker.update([SITE_A], raw('warning', 60), at(20));
    const after = tracker.update([SITE_A], raw('normal'), at(30));
    assert.equal(after.assessments[0]?.level, 'warning', 'needs two fresh confirmations again');
  });

  it('keeps the last known level as stale when data disappears', () => {
    const tracker = new RiskTracker();
    tracker.update([SITE_A], raw('warning', 60), at(0));
    const outcome = tracker.update([SITE_A], raw('unknown'), at(10));
    assert.equal(outcome.assessments[0]?.level, 'warning');
    assert.equal(outcome.assessments[0]?.data_quality, 'stale');
    assert.equal(outcome.cleared.length, 0, 'a data outage must not clear an alert');
  });

  it('re-opens an acknowledged alert when the level escalates further', () => {
    const tracker = new RiskTracker();
    const { raised } = tracker.update([SITE_A], raw('warning', 60), at(0));
    const alertId = raised[0]!.alert_id;
    assert.equal(tracker.acknowledge(alertId, 'Crew informed', at(1))?.status, 'acknowledged');
    assert.equal(tracker.acknowledge(alertId, null, at(2)), undefined, 'cannot acknowledge twice');

    const outcome = tracker.update([SITE_A], raw('severe', 85), at(10));
    assert.equal(outcome.escalated.length, 1);
    assert.equal(tracker.getAlert(alertId)?.status, 'active');
    assert.equal(tracker.getAlert(alertId)?.level, 'severe');
  });
});
