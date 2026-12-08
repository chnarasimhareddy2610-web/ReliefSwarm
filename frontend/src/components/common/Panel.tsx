import { useId, type ReactNode } from 'react';

interface PanelProps {
  title: string;
  /** Short context shown after the title, e.g. a count or timestamp. */
  meta?: ReactNode;
  actions?: ReactNode;
  className?: string;
  /** Anchor target, e.g. for the skip link. */
  id?: string;
  children: ReactNode;
}

/** A titled region of the console. The heading names the landmark for screen readers. */
export function Panel({ title, meta, actions, className, id, children }: PanelProps) {
  const headingId = useId();
  return (
    <section id={id} tabIndex={id ? -1 : undefined} className={`panel${className ? ` ${className}` : ''}`} aria-labelledby={headingId}>
      <header className="panel__header">
        <h2 id={headingId} className="panel__title">
          {title}
        </h2>
        {meta && <span className="panel__meta">{meta}</span>}
        {actions && <div className="panel__actions">{actions}</div>}
      </header>
      <div className="panel__body">{children}</div>
    </section>
  );
}
