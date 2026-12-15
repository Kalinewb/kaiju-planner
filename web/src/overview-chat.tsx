// The chat on the Overview (an experimental setting, Chat): one tab for each project, a count on a tab that has
// questions waiting or new messages, and the open project's questions with their one-tap answers and a box to write to
// Claude Code. It is the project's own Chat (chat.tsx) drawn small: the same reading, the same answering and the same rules.
// It loads apart from the first screen (overview.tsx), so the entry script stays small.
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { useOutletContext } from 'react-router-dom';
import type { Entity } from '../../shared/schema.ts';
import { api } from './api.ts';
import type { ProjectCtx } from './App.tsx';
import { ChatComposer, ChatLog, ChatOff, LastRead, chatBadge, useChat } from './chat.tsx';
import { Tabs, tabId, tabPanelId } from './tabs.tsx';
import { setOpenProject } from './idea-box.ts';
import { LoadState, cx, segmentClass, useUnsaved } from './ui.tsx';

const REFRESH_MS = 60_000;

/** The number on a tab, with words for a screen reader. */
export function TabCount({ n }: { n: number | undefined }) {
  if (!n) return null;
  return <><span aria-hidden="true" className="ml-1.5 rounded-full bg-accent-soft px-2 text-xs text-accent">{n}</span><span className="sr-only">, {n === 1 ? '1 to look at' : `${n} to look at`}</span></>;
}

/** How many questions wait and messages are new in each project's chat. A project whose chat cannot be read has no number. */
export async function readCounts(ids: string[], read: (id: string) => Promise<Parameters<typeof chatBadge>[0]> = (id) => api.chat(id)): Promise<Record<string, number>> {
  const counts: Record<string, number> = {};
  await Promise.all(ids.map(async (id) => {
    try { const n = chatBadge(await read(id)); if (n) counts[id] = n; } catch { /* no number for this one */ }
  }));
  return counts;
}

/** The tab that opens first: the first project with something to look at, else the first project. */
export const firstTab = (ids: string[], counts: Record<string, number>): string | undefined => ids.find((id) => counts[id]) ?? ids[0];

function Panel({ pid, quick, draft, base, onWaiting }: { pid: string; quick: boolean; draft: [string, (t: string) => void]; base: string; onWaiting: (n: number) => void }) {
  const c = useChat(pid, { draft, scrollBox: true });
  const { view } = c;
  const waiting = view?.state === 'chat' ? view.waiting : undefined;
  useEffect(() => { if (waiting !== undefined) onWaiting(waiting); }, [waiting, onWaiting]);
  return (
    <div role="tabpanel" id={tabPanelId(base)} aria-labelledby={tabId(base, pid)} className="mt-3">
      {!view ? <LoadState error={c.error} onRetry={c.load} />
        : view.state === 'off' ? <ChatOff />
        : <>
          {view.receipts && <LastRead at={view.read_at} />}
          <ChatLog c={c} view={view} quick={quick} className="max-h-96 overflow-y-auto pr-1" />
          <ChatComposer c={c} id={`${base}-message`} />
        </>}
    </div>
  );
}

export function OverviewChat({ projects }: { projects: Pick<Entity, 'id' | 'title'>[] }) {
  const ctx = useOutletContext<Pick<ProjectCtx, 'expState'> | undefined>();
  const quick = typeof ctx?.expState === 'object' && ctx.expState.chat === true && ctx.expState.quick_answers === true;
  const base = useId();
  const ids = projects.map((p) => p.id);
  const [counts, setCounts] = useState<Record<string, number> | null>(null);
  const [picked, setPicked] = useState<string | null>(null);
  // The open tab's own number: its questions are on screen, and what it had not shown you has been marked as seen.
  const [open, setOpen] = useState<{ pid: string; n: number } | null>(null);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const current = picked && ids.includes(picked) ? picked : counts ? firstTab(ids, counts) : undefined;
  // The idea box (idea-box.tsx) saves to the project whose tab is open.
  useEffect(() => { setOpenProject(current); return () => setOpenProject(undefined); }, [current]);
  useUnsaved(Object.values(drafts).some((t) => t.trim() !== ''));

  const key = ids.join(',');
  const latest = useRef(0);
  const read = useCallback(async () => {
    const n = ++latest.current;
    const found = await readCounts(key ? key.split(',') : []);
    if (n === latest.current) setCounts(found);
  }, [key]);
  // Once on opening, again whenever another tab is opened (the one left has been read), and every minute while visible.
  useEffect(() => {
    read();
    const timer = setInterval(() => { if (document.visibilityState !== 'hidden') read(); }, REFRESH_MS);
    return () => { clearInterval(timer); latest.current++; };
  }, [read, current]);

  const onWaiting = useCallback((n: number) => setOpen((o) => (current && (o?.pid !== current || o.n !== n) ? { pid: current, n } : o)), [current]);
  const numberOn = (id: string) => (open?.pid === id && id === current ? open.n || undefined : counts?.[id]);

  if (!ids.length) return null;
  return (
    <section aria-labelledby={`${base}-title`} className="mb-6 rounded-xl border border-line bg-panel p-4">
      <h2 id={`${base}-title`} className="mb-3 font-semibold">Chat with Claude Code</h2>
      {!counts || !current ? <LoadState error={null} /> : <>
        <Tabs label="Projects" idBase={base} value={current} onChange={setPicked} className="flex gap-1 overflow-x-auto rounded-lg bg-sunken p-1"
          items={projects.map((p) => ({ value: p.id, label: <span className="flex min-w-0 items-center"><span className="max-w-[12rem] truncate" title={p.title}>{p.title}</span><TabCount n={numberOn(p.id)} /></span> }))}
          tabClass={(on) => cx('inline-flex min-h-11 min-w-11 shrink-0 items-center rounded-md px-3 text-sm', segmentClass(on))} />
        <Panel key={current} pid={current} quick={quick} base={base} onWaiting={onWaiting}
          draft={[drafts[current] ?? '', (t) => setDrafts((d) => ({ ...d, [current]: t }))]} />
      </>}
    </section>
  );
}
