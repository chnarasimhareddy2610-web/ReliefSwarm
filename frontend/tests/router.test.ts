import { describe, expect, it } from 'vitest';
import { parseHash, viewHref } from '../src/lib/router';

describe('parseHash', () => {
  it('reads known views with or without the leading slash', () => {
    expect(parseHash('#/activity', 'hazards')).toBe('activity');
    expect(parseHash('#requests', 'hazards')).toBe('requests');
    expect(parseHash('#/routes/R-1?x=1', 'hazards')).toBe('routes');
  });

  it('falls back for empty or unknown hashes', () => {
    expect(parseHash('', 'hazards')).toBe('hazards');
    expect(parseHash('#/<script>', 'hazards')).toBe('hazards');
    expect(parseHash('#/constructor', 'hazards')).toBe('hazards');
  });

  it('builds hrefs that round-trip', () => {
    expect(parseHash(viewHref('fleet'), 'hazards')).toBe('fleet');
  });
});
