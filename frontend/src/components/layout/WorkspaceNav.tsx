import { viewHref, type ViewId } from '../../lib/router';

export interface NavItem {
  view: ViewId;
  label: string;
  /** Agent build step (1–7); absent for non-agent views. */
  step?: number;
  status: 'online' | 'degraded' | 'planned' | 'none';
  statusText: string;
  count?: number;
  /** `alert` draws the count as needing attention. */
  countTone?: 'alert' | 'neutral';
  countLabel?: string;
}

/**
 * Primary navigation. Each agent is a destination; agents that are not built
 * yet are listed (so the swarm is visible) but are not links.
 */
export function WorkspaceNav({ items, current }: { items: NavItem[]; current: ViewId }) {
  return (
    <nav className="workspace-nav" aria-label="Workspace">
      <h2 className="rail-heading">Workspace</h2>
      <ol>
        {items.map((item) => {
          const body = (
            <>
              <span className="nav-item__step" aria-hidden="true">
                {item.step ?? '·'}
              </span>
              <span className="nav-item__text">
                <span className="nav-item__name">{item.label}</span>
                <span className={`nav-item__status nav-item__status--${item.status}`}>{item.statusText}</span>
              </span>
              {item.count !== undefined && item.count > 0 ? (
                <span className={`nav-item__count${item.countTone === 'alert' ? ' nav-item__count--alert' : ''}`}>
                  {item.count}
                  <span className="visually-hidden"> {item.countLabel ?? 'items'}</span>
                </span>
              ) : (
                <span />
              )}
            </>
          );
          return (
            <li key={item.view}>
              {item.status === 'planned' ? (
                <span className="nav-item" aria-disabled="true">
                  {body}
                </span>
              ) : (
                <a className="nav-item" href={viewHref(item.view)} aria-current={item.view === current ? 'page' : undefined}>
                  {body}
                </a>
              )}
            </li>
          );
        })}
      </ol>
    </nav>
  );
}
