import { Link } from 'react-router-dom';
import { activePlace, isCurrentPlace } from './places.ts';
import type { PlaceItem } from './places.ts';
import { cx } from './ui.tsx';

/** Chat and Needs you are about you, Issues about problems: the number is coloured the way it was in the old list. */
export const BADGE: Record<PlaceItem['id'], string> = { chat: 'bg-accent-soft text-accent', needs: 'bg-warn-soft text-warn', issues: 'bg-bad-soft text-bad', progress: 'bg-accent-soft text-accent', project: 'bg-accent-soft text-accent' };

/**
 * The project's sidebar with Four places on: its title once, then the four places. It links to no page of the app
 * (Overview, My projects, Trash, Settings): those stay in the Main menu above it. A sub-page keeps its place lit.
 */
export function ProjectNav({ title, items, pathname }: { title: string; items: PlaceItem[]; pathname: string }) {
  const current = activePlace(pathname);
  return (
    <nav className="mt-5 space-y-0.5 border-t border-line pt-4" aria-label="Project">
      <div className="mb-1 break-words px-3 text-sm font-semibold text-muted">{title}</div>
      {items.map((it) => {
        const here = isCurrentPlace(it, current);
        return (
          <Link key={it.id} to={it.to} aria-current={here ? 'page' : undefined}
            className={cx('block rounded-lg px-3 py-1.5 text-sm', here ? 'bg-accent-soft font-medium text-accent' : 'text-fg hover:bg-sunken')}>
            <span className="flex items-center justify-between">{it.label}{it.badge !== undefined && <span className={cx('rounded-full px-2 text-xs', BADGE[it.id])}>{it.badge}</span>}</span>
          </Link>
        );
      })}
    </nav>
  );
}
