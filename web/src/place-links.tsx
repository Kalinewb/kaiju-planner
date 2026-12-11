import { createContext, useContext } from 'react';
import { Link, useOutletContext } from 'react-router-dom';
import type { Attention, Experimental } from './api.ts';
import type { ProjectCtx } from './App.tsx';
import { needsHint, visiblePlaceLinks } from './places.ts';
import type { PlaceLink } from './places.ts';

/** What waits for you, as the Shell read it for the menu. null while it loads or when it could not be read. */
export const AttentionContext = createContext<Attention | null | undefined>(null);
export const useAttention = () => useContext(AttentionContext);

/**
 * A list of the pages a place links to: the name, one plain sentence, and a number when there is one.
 * Links that belong to a switch that is off are left out. `badges` is by address, for example { needs: 3 }.
 */
export function MoreLinks({ pid, links, badges }: { pid: string; links: PlaceLink[]; badges?: Record<string, number | undefined> }) {
  const attn = useAttention();
  const ctx = useOutletContext<Pick<ProjectCtx, 'expState'> | undefined>();
  const exp: Partial<Experimental> | null = ctx && typeof ctx.expState === 'object' ? ctx.expState : null;
  return (
    <ul className="divide-y divide-line rounded-xl border border-line bg-panel">
      {visiblePlaceLinks(links, exp).map((l) => {
        const badge = badges?.[l.to];
        return (
          <li key={l.to}>
            <Link to={`/p/${pid}/${l.to}`} className="flex min-h-11 items-center justify-between gap-3 px-4 py-2 hover:bg-sunken">
              <span className="min-w-0 break-words"><span className="font-medium text-accent">{l.label}</span><span className="block text-sm text-muted">{l.to === 'needs' ? needsHint(attn, l.hint) : l.hint}</span></span>
              {badge !== undefined && badge > 0 && <span className="shrink-0 rounded-full bg-accent-soft px-2 text-xs text-accent">{badge}</span>}
            </Link>
          </li>
        );
      })}
    </ul>
  );
}
