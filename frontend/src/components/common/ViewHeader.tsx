import type { ReactNode } from 'react';

/** Page heading for a workspace view. The heading receives focus on navigation. */
export function ViewHeader({ eyebrow, title, lede, actions }: { eyebrow: string; title: string; lede?: ReactNode; actions?: ReactNode }) {
  return (
    <header className="view__header">
      <div>
        <p className="view__eyebrow">{eyebrow}</p>
        <h2 className="view__title" id="view-title" tabIndex={-1}>
          {title}
        </h2>
        {lede && <p className="view__lede">{lede}</p>}
      </div>
      {actions && <div className="view__actions">{actions}</div>}
    </header>
  );
}
