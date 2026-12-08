import type { Briefing } from '../api/types';
import { formatTime } from '../lib/format';

/** Situation briefing. The levels come from the deterministic model; Gemini only words them. */
export function BriefingPanel({ briefing }: { briefing: Briefing | null }) {
  if (!briefing) return <p className="empty-state">The first briefing is written after the first scan completes.</p>;
  return (
    <div className="briefing">
      <p className="briefing__headline">{briefing.headline}</p>
      <p className="briefing__summary">{briefing.summary}</p>
      <h3 className="subheading">Recommended next steps</h3>
      <ol className="briefing__actions">
        {briefing.actions.map((action) => (
          <li key={action}>{action}</li>
        ))}
      </ol>
      <p className="briefing__provenance">
        {briefing.generated_by === 'gemini' ? `Written by ${briefing.model ?? 'Gemini'}` : 'Template briefing'} at {formatTime(briefing.generated_at)}
        {briefing.note ? ` · ${briefing.note}` : ''}. Risk levels are computed by rules, not by the language model.
      </p>
    </div>
  );
}
