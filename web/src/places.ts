/** The four places of a project (Chat, Progress, Issues, Project) and what each links to. Pure data, no layout. */
import type { Attention, Experimental } from './api.ts';
import { ISSUE_OPEN } from '../../shared/schema.ts';
import type { Entity } from '../../shared/schema.ts';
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
    link('dashboard', 'Totals, work in progress, milestones and recent activity'),
  ],
  issues: [],
  project: [
    link('definition', 'Edit what the project is'),
    link('structure', 'Its components, as a tree'),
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
export const visiblePlaceLinks = (links: PlaceLink[], exp: Partial<Experimental> | null | undefined): PlaceLink[] =>
  links.filter((l) => !l.when || exp?.[l.when] === true);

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

/** Whether a link of placeLinks is the place the person is in. With Chat off, 'Needs you' stands where Chat would. */
export const isCurrentPlace = (item: Pick<PlaceItem, 'id'>, current: PlaceId): boolean => (item.id === 'needs' ? 'chat' : item.id) === current;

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

/**
 * The 'Needs you' row of the Chat page: always there, with a number only when it loaded and is above 0. The number is
 * everything that waits for your OK, the same count the Chat number in the menu adds its questions and messages to.
 */
export function needsRow(attn: Attention | null | undefined): { to: 'needs'; label: string; badge?: number } {
  const badge = attn ? count(attn.count) : undefined;
  return { to: 'needs', label: pageName('needs'), ...(badge ? { badge } : {}) };
}

/**
 * The sentence under 'Needs you' on the Chat page. Claude is named only for what Claude added: drafts you added
 * yourself are called yours, and a mix says how many of them are Claude's (`from_claude`, known while Chat is on).
 */
export function needsHint(attn: Attention | null | undefined, plain: string): string {
  const n = attn?.count ?? 0;
  const claude = attn?.from_claude;
  if (n <= 0 || claude === undefined || claude >= n) return plain;
  const waiting = n === 1 ? '1 draft waits for your OK' : `${n} drafts wait for your OK`;
  if (claude <= 0) return waiting;
  return `${waiting}. Claude added ${claude === 1 ? '1' : claude}.`;
}

/** The experimental switches as the project's pages see them: still loading, could not be read, or read. */
export type ExpState = 'loading' | 'failed' | Pick<Experimental, 'four_places'> & Partial<Pick<Experimental, 'one_project_list' | 'chat' | 'quick_answers' | 'next_step' | 'print_plan' | 'build_order' | 'pages_from_code' | 'paste_list' | 'what_changed' | 'idea_box' | 'idea_replies' | 'issue_pictures' | 'try_it' | 'planner_room' | 'share_to'>>;

/** Where a project's first address goes: wait for the setting, the Dashboard, or Progress. */
export function projectHome(exp: ExpState): 'wait' | 'dashboard' | 'progress' {
  if (exp === 'loading') return 'wait';
  if (exp === 'failed') return 'dashboard';
  return exp.four_places === true ? 'progress' : 'dashboard';
}

export interface ProgressGroup {
  id: string;
  title: string;
  /** Folded groups (Done, Not going ahead) start closed. */
  folded: boolean;
  /** Every feature in the group. The page shows the first GROUP_LIMIT until 'Show all' is pressed. */
  rows: ProgressRow[];
}
export interface ProgressRow { feature: Entity; /** Titles of the tasks In progress, for features being built. */ working: string[] }

/** Each feature status is in exactly one group, in the order the page shows them. */
export const PROGRESS_GROUPS: { id: string; title: string; statuses: string[]; folded?: true }[] = [
  { id: 'doing', title: 'Doing now', statuses: ['In development', 'Testing'] },
  { id: 'next', title: 'Next', statuses: ['Approved', 'Planned'] },
  { id: 'suggested', title: 'Suggested', statuses: ['Proposed', 'Needs clarification', 'Under review'] },
  { id: 'ideas', title: 'Ideas', statuses: ['Idea'] },
  { id: 'paused', title: 'Paused', statuses: ['On hold'] },
  { id: 'done', title: 'Done', statuses: ['Completed'], folded: true },
  { id: 'rejected', title: 'Not going ahead', statuses: ['Rejected'], folded: true },
];
export const GROUP_LIMIT = 20;

/** The features of a project in the groups of the Progress page. Empty groups are left out. A status nobody knows yet is shown as an idea, never dropped. */
export function progressGroups(features: Entity[], tasks: Entity[]): ProgressGroup[] {
  const groupOf = new Map<string, string>();
  for (const g of PROGRESS_GROUPS) for (const s of g.statuses) groupOf.set(s, g.id);
  const working = new Map<string, string[]>();
  for (const t of tasks) {
    const f = t.data.feature_id;
    if (t.status !== 'In progress' || !f) continue;
    const list = working.get(f); if (list) list.push(t.title); else working.set(f, [t.title]);
  }
  const rows = new Map<string, ProgressRow[]>(PROGRESS_GROUPS.map((g) => [g.id, []]));
  for (const f of features) rows.get(groupOf.get(f.status) ?? 'ideas')!.push({ feature: f, working: groupOf.get(f.status) === 'doing' ? working.get(f.id) ?? [] : [] });
  return PROGRESS_GROUPS.filter((g) => rows.get(g.id)!.length).map((g) => ({ id: g.id, title: g.title, folded: g.folded === true, rows: rows.get(g.id)! }));
}

const NEXT_STATUSES = PROGRESS_GROUPS.find((g) => g.id === 'next')!.statuses;

/** Build order: each Approved or Planned feature's number, 1 first, in list order. Give it all of a project's features. */
export function buildNumbers(features: Entity[]): Map<string, number> {
  return new Map(features.filter((f) => NEXT_STATUSES.includes(f.status)).map((f, i) => [f.id, i + 1]));
}

/**
 * Build order: every feature id after moving one row of Next up (-1) or down (1). It trades places with its neighbour
 * in Next and every other id stays where it was. A move that cannot be made returns `allIds` itself.
 */
export function moveInBuildOrder(allIds: string[], nextIds: string[], id: string, dir: -1 | 1): string[] {
  const row = nextIds.indexOf(id), other = row < 0 ? undefined : nextIds[row + dir];
  if (other === undefined) return allIds;
  const a = allIds.indexOf(id), b = allIds.indexOf(other);
  if (a < 0 || b < 0) return allIds;
  const out = [...allIds];
  [out[a], out[b]] = [other, id];
  return out;
}

/** The rows a group shows: the first GROUP_LIMIT, or all of them once asked. */
export const visibleRows = (g: ProgressGroup, all: boolean): ProgressRow[] => (all ? g.rows : g.rows.slice(0, GROUP_LIMIT));
/** The label of the button that shows the rest, or undefined when everything already shows. */
export const showAllLabel = (g: ProgressGroup): string | undefined => (g.rows.length > GROUP_LIMIT ? `Show all ${g.rows.length}` : undefined);

/** How many open issues each feature has. */
export function openIssuesByFeature(issues: Entity[]): Map<string, number> {
  const out = new Map<string, number>();
  for (const i of issues) { const f = i.data.feature_id; if (f && ISSUE_OPEN.includes(i.status)) out.set(f, (out.get(f) ?? 0) + 1); }
  return out;
}
