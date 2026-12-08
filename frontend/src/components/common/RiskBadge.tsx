import type { AssessmentLevel } from '../../api/types';
import { LEVEL_HINT, LEVEL_LABEL } from '../../lib/risk';
import { RiskIcon } from './RiskIcon';

/** Level shown as shape + word; colour is a third, redundant cue. */
export function RiskBadge({ level, compact = false }: { level: AssessmentLevel; compact?: boolean }) {
  return (
    <span className={`risk-badge risk-badge--${level}${compact ? ' risk-badge--compact' : ''}`} title={LEVEL_HINT[level]}>
      <RiskIcon level={level} />
      <span>{LEVEL_LABEL[level]}</span>
    </span>
  );
}
