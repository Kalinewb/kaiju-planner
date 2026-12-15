// "Answers to your ideas" (experimental): the part that the Features, Progress and idea pages always carry. It asks for the
// ideas once and holds the three pieces of screen, whose words and buttons are in idea-reply.tsx and are fetched only when needed.
import { useMemo, useRef, useState } from 'react';
import type { ComponentProps, ReactNode } from 'react';
import { api } from './api.ts';
import type { IdeaRow } from './api.ts';
import { CrashCatcher } from './error-screen.tsx';
import { lazyPage } from './lazy-page.tsx';
import { useAsync, useOnce, useUnsaved } from './ui.tsx';

/**
 * What the AI team said about each idea of this project, by idea: one request for the whole page, never one per row, and
 * only while the switch is on. Off, not known yet, loading or failed, it is null and the page stays as it always was.
 */
export function useIdeas(pid: string, on: boolean): Map<string, IdeaRow> | null {
  const asked = useAsync(() => (on ? api.ideas(pid) : Promise.resolve(null)), [pid, on]);
  const ideas = asked.data?.ideas;
  const byId = useMemo(() => new Map((ideas ?? []).filter((i) => i.project_id === pid).map((i) => [i.id, i])), [ideas, pid]);
  return on && ideas && !asked.error ? byId : null;
}

const NOTHING = {
  text: null as string | null, // null: nothing typed that the box would have to stay for
  back: '', // once the idea was put back in the list from here: the version it was put back from
  refused: '', // why the idea was not put back
  failed: '', // why the words were not sent
};
/**
 * What "Anything to add?" holds and how far sending got. Kept by the idea's page, so that moving between the read view and the
 * form, which draw the card in different places, never loses the words. Guarded as unsaved text. It is per idea, and a request
 * that ends after you moved to another idea cannot touch that one.
 */
export function useIdeaAsk(id: string) {
  const fresh = { id, ...NOTHING };
  const [s, set] = useState(fresh);
  const live = useRef(id); live.current = id;
  const [busy, once] = useOnce();
  const now = s.id === id ? s : fresh;
  const patch = (p: Partial<typeof NOTHING>) => { if (live.current === id) set((prev) => ({ ...(prev.id === id ? prev : fresh), ...p })); };
  const clear = () => patch(NOTHING);
  useUnsaved(!!now.text?.trim(), clear);
  return { ...now, busy, once, patch, clear };
}
export type IdeaAsk = ReturnType<typeof useIdeaAsk>;

const Line = lazyPage(() => import('./idea-reply.tsx'), 'IdeaLine', null);
const Card = lazyPage(() => import('./idea-reply.tsx'), 'IdeaCard', null);
const Copy = lazyPage(() => import('./idea-reply.tsx'), 'IdeaCopy', null);

// An extra: if its code cannot be fetched, show nothing rather than the crash screen.
const quiet = (part: ReactNode) => <CrashCatcher visit="" fallback={null}>{part}</CrashCatcher>;
export const IdeaLine = (props: ComponentProps<typeof Line>) => quiet(<Line {...props} />);
export const IdeaCard = (props: ComponentProps<typeof Card>) => quiet(<Card {...props} />);
export const IdeaCopy = () => quiet(<Copy />);
