/** The four places of a project (Chat, Progress, Issues, Project) and what each links to. Pure data, no layout. */
import type { Attention, Experimental } from './api.ts';
import { pageName, routeParts } from './page-title.ts';

export type PlaceId = 'chat' | 'progress' | 'issues' | 'project';
export const PLACES: Record<PlaceId, string> = { chat: 'Chat', progress: 'Progress', issues: 'Issues', project: 'Project' };

export interface PlaceLink {
  /** The page's address after /p/:pid/. */
  to: string;
  /** The page's name in the browser tab, so a link and its page say the same. */
  label: string;
  /** A plain sentence about the page. */
  hint: string;
  /** Shown only while this experimental switch is on. */
  when?: keyof Experimental;
}
const link = (to: string, hint: string, when?: keyof Experimental): PlaceLink => ({ to, label: pageName(to), hint, ...(when ? { when } : {}) });

/** The one list of what each place's page links to. Every project page is a place or is here once. */
export const PLACE_LINKS: Record<PlaceId, PlaceLink[]> = {
  chat: [link('needs', 'Things Claude added, waiting for you to look at them')],
  progress: [
    link('features', 'Every feature, with its status'),
    link('roadmap', 'What is planned, in order'),
    link('tasks', 'The work, as a board'),
    link('team', 'What the AI team is doing', 'team_page'),
    link('dashboard', 'The page you had before'),
  ],
  issues: [],
  project: [
    link('definition', 'Edit what the project is'),
    link('structure', 'Its parts, as a tree'),
    link('decisions', 'What was decided, and why'),
    link('docs', 'Notes and guides'),
    link('looks', 'Pictures of how it looks'),
    link('qa', 'Things to try out, ticked pass or fail'),
    link('dependencies', 'What depends on what'),
    link('debt', 'Things to tidy up later'),
    link('history', 'Everything that changed, and who changed it'),
    link('assistant', 'Talk an idea through with Claude'),
  ],
};

/** The links whose switch is on. */
export const visiblePlaceLinks = (links: PlaceLink[], exp: Pick<Experimental, 'team_page'> | null | undefined): PlaceLink[] =>
  links.filter((l) => !l.when || (exp as Partial<Experimental> | null | undefined)?.[l.when] === true);

const PROGRESS_PAGES = new Set(['', 'progress', 'dashboard', 'features', 'features/new', 'features/future', 'features/:fid', 'roadmap', 'tasks', 'team']);

/** Which place an address belongs to, so that its sub-pages keep their place lit. */
export function activePlace(pathname: string): PlaceId {
  const { nid, page } = routeParts(pathname);
  if (nid) return 'project';
  if (page === 'chat' || page === 'needs') return 'chat';
  if (page === 'issues') return 'issues';
  return PROGRESS_PAGES.has(page) ? 'progress' : 'project';
}

export interface PlaceItem { id: PlaceId | 'needs'; to: string; label: string; badge?: number }

type ChatSeen = { unread: number } | null | undefined;
const count = (n: number | undefined) => (n && n > 0 ? n : undefined);

/** Exactly four links. A count that did not load is left out; a count of 0 is not shown. */
export function placeLinks(pid: string, exp: Pick<Experimental, 'chat'> | null | undefined, attn: Attention | null | undefined, chat: ChatSeen): PlaceItem[] {
  const base = `/p/${pid}`;
  const item = (id: PlaceItem['id'], to: string, label: string, badge?: number): PlaceItem => (badge === undefined ? { id, to: `${base}/${to}`, label } : { id, to: `${base}/${to}`, label, badge });
  const first = exp?.chat === true
    ? item('chat', 'chat', PLACES.chat, attn && chat ? count((attn.chat_waiting?.length ?? 0) + chat.unread + attn.count) : undefined)
    : item('needs', 'needs', pageName('needs'), attn ? count(attn.count) : undefined);
  return [
    first,
    item('progress', 'progress', PLACES.progress),
    item('issues', 'issues', PLACES.issues, attn ? count(attn.issues_open) : undefined),
    item('project', 'project', PLACES.project),
  ];
}

/** The 'Needs you' row of the Chat page: always there, with a number only when it loaded and is above 0. */
export function needsRow(attn: Attention | null | undefined): { to: 'needs'; label: string; badge?: number } {
  const badge = attn ? count(attn.count) : undefined;
  return { to: 'needs', label: pageName('needs'), ...(badge ? { badge } : {}) };
}

/** Where a project's first address goes: wait for the setting, the Dashboard, or Progress. */
export function projectHome(exp: 'loading' | 'failed' | Pick<Experimental, 'four_places'>): 'wait' | 'dashboard' | 'progress' {
  if (exp === 'loading') return 'wait';
  if (exp === 'failed') return 'dashboard';
  return exp.four_places === true ? 'progress' : 'dashboard';
}
