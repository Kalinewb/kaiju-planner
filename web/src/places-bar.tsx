import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { activePlace, isCurrentPlace } from './places.ts';
import type { PlaceItem } from './places.ts';
import { BADGE } from './project-nav.tsx';
import { cx } from './ui.tsx';

/** The class on <html> while the bar shows. index.css gives --places-bar its height under it. */
export const BAR_CLASS = 'has-places-bar';

const NO_KEYBOARD = new Set(['button', 'checkbox', 'radio', 'range', 'submit', 'reset', 'file', 'color', 'image']);
/** Whether this element is somewhere to type or choose from a list, which brings up the keyboard on a phone. */
export function isTyping(el: { tagName?: string; type?: string; isContentEditable?: boolean } | null | undefined): boolean {
  const tag = el?.tagName?.toUpperCase();
  if (tag === 'TEXTAREA' || tag === 'SELECT') return true;
  return tag === 'INPUT' && !NO_KEYBOARD.has((el!.type ?? 'text').toLowerCase());
}

/** True while the person is typing, so that the bar does not ride up above the phone's keyboard. */
function useTyping(): boolean {
  const [typing, setTyping] = useState(false);
  useEffect(() => {
    const check = () => setTyping(isTyping(document.activeElement as Element | null));
    check();
    document.addEventListener('focusin', check); document.addEventListener('focusout', check);
    return () => { document.removeEventListener('focusin', check); document.removeEventListener('focusout', check); };
  }, []);
  return typing;
}

/**
 * The four places as a bar along the bottom of a phone screen (below md). It sits under every menu, panel and
 * message (z-20), and while it shows, <html> carries has-places-bar so that pinned things keep clear of it.
 */
export function PlacesBar({ items, pathname }: { items: PlaceItem[]; pathname: string }) {
  const typing = useTyping();
  useEffect(() => {
    if (typing) return;
    const root = document.documentElement;
    root.classList.add(BAR_CLASS);
    return () => { root.classList.remove(BAR_CLASS); };
  }, [typing]);
  if (typing) return null;
  const current = activePlace(pathname);
  return (
    <nav aria-label="Project places" className="fixed inset-x-0 bottom-0 z-20 border-t border-line bg-panel px-1.5 pt-1.5 pb-[calc(0.375rem+env(safe-area-inset-bottom))] md:hidden print:hidden">
      <ul className="grid grid-cols-4 gap-1">
        {items.map((it) => {
          const here = isCurrentPlace(it, current);
          return (
            <li key={it.id}>
              <Link to={it.to} aria-current={here ? 'page' : undefined}
                className={cx('flex min-h-11 flex-wrap content-center items-center justify-center gap-x-1 rounded-lg px-1 text-center text-sm leading-tight', here ? 'bg-accent-soft font-semibold text-accent' : 'text-fg')}>
                {it.label}
                {it.badge !== undefined && <span className={cx('rounded-full px-1.5 text-xs', BADGE[it.id])}>{it.badge}</span>}
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
