import type { AssessmentLevel } from '../../api/types';
import { LEVEL_SHAPE } from '../../lib/risk';

const PATHS: Record<(typeof LEVEL_SHAPE)[AssessmentLevel], string> = {
  octagon: 'M5.3 1h5.4L15 5.3v5.4L10.7 15H5.3L1 10.7V5.3z',
  diamond: 'M8 1l7 7-7 7-7-7z',
  triangle: 'M8 1.5l7 12.5H1z',
  circle: 'M8 2a6 6 0 1 0 0 12A6 6 0 0 0 8 2z',
  ring: 'M8 2.5a5.5 5.5 0 1 0 0 11 5.5 5.5 0 0 0 0-11z',
};

/**
 * Decorative status glyph: a distinct shape per level in the status colour.
 * Always paired with a text label, so it is hidden from assistive tech.
 */
export function RiskIcon({ level, size = 14 }: { level: AssessmentLevel; size?: number }) {
  const shape = LEVEL_SHAPE[level];
  return (
    <svg className={`risk-icon risk-icon--${level}`} width={size} height={size} viewBox="0 0 16 16" aria-hidden="true" focusable="false">
      <path d={PATHS[shape]} />
      {level === 'severe' && <path className="risk-icon__mark" d="M7 4.5h2v4.5H7zM7 10.5h2v2H7z" />}
      {level === 'unknown' && <path className="risk-icon__mark" d="M7.25 10.25h1.5v1.5h-1.5zM6.2 6.4a1.8 1.8 0 1 1 2.6 1.6c-.5.3-.8.6-.8 1.2v.3" />}
    </svg>
  );
}
