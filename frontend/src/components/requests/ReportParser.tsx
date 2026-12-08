import { useId, useState } from 'react';
import type { Product, ReportDraft } from '../../api/logistics';

interface Props {
  siteName: (id: string) => string;
  products: Map<string, Product>;
  onParse: (text: string) => Promise<{ ok: true; draft: ReportDraft } | { ok: false; message: string }>;
  onUseDraft: (draft: ReportDraft) => void;
}

const EXAMPLE =
  'Falaknuma camp: 300 more people arrived overnight, water nearly gone, need ~900 bottles and 40 tins of baby formula within 6 hrs. Kids with diarrhoea so ORS 80 packs.';

const PARSER_LABEL: Record<ReportDraft['parsed_by'], string> = { gemini: 'Gemini', huggingface: 'Hugging Face model', rules: 'keyword parser' };

/**
 * Turns a free-text field report into a draft. The draft is shown for review
 * and only becomes a request when the operator submits the form.
 */
export function ReportParser({ siteName, products, onParse, onUseDraft }: Props) {
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [draft, setDraft] = useState<ReportDraft | null>(null);
  const [error, setError] = useState<string | null>(null);
  const textId = useId();
  const hintId = useId();

  const parse = async () => {
    setBusy(true);
    setError(null);
    const outcome = await onParse(text);
    setBusy(false);
    if (outcome.ok) setDraft(outcome.draft);
    else setError(outcome.message);
  };

  return (
    <div className="controls">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void parse();
        }}
      >
        <label htmlFor={textId} className="field-label">
          Field report
        </label>
        <textarea id={textId} rows={4} maxLength={2000} value={text} aria-describedby={hintId} onChange={(e) => setText(e.target.value)} />
        <p className="field-hint" id={hintId}>
          Paste a message from a camp or hospital. Nothing is ordered until you review the draft and create the request.{' '}
          <button type="button" className="link-button" onClick={() => setText(EXAMPLE)}>
            Use an example
          </button>
        </p>
        <div className="controls__actions">
          <button type="submit" className="button" disabled={busy || text.trim().length < 10}>
            {busy ? 'Reading report…' : 'Draft a request'}
          </button>
        </div>
      </form>

      <div role="status">
        {error && <p className="notice notice--danger">{error}</p>}
        {draft && (
          <div className="draft">
            <p className="field-hint">
              Read by the {PARSER_LABEL[draft.parsed_by]}
              {draft.model ? ` (${draft.model})` : ''}. Urgency: {draft.urgency}.
            </p>
            <dl className="kv">
              <dt>Facility</dt>
              <dd>{draft.facility_id ? siteName(draft.facility_id) : <span className="text-danger">Not identified</span>}</dd>
              <dt>Items</dt>
              <dd>
                {draft.items.length ? draft.items.map((i) => `${products.get(i.item_id)?.name ?? i.item_id} ${i.quantity.toLocaleString()}`).join(' · ') : '—'}
              </dd>
              <dt>Needed within</dt>
              <dd>{draft.deadline_hours !== null ? `${draft.deadline_hours} h` : 'Not stated'}</dd>
            </dl>
            {draft.issues.length > 0 && (
              <ul className="plain-list issue-list">
                {draft.issues.map((issue, i) => (
                  <li key={i} className={issue.severity === 'error' ? 'text-danger' : undefined}>
                    {issue.severity === 'error' ? 'Fix: ' : 'Check: '}
                    {issue.message}
                  </li>
                ))}
              </ul>
            )}
            <div className="controls__actions">
              <button type="button" className="button button--primary" onClick={() => onUseDraft(draft)}>
                Review in form
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
