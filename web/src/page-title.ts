/** The browser tab's words for every screen, worked out apart from the layout so they can be tested. */

const APP = 'Kaiju Planner';
const tabTitle = (...parts: (string | undefined)[]) => [...parts.filter((p) => p !== undefined), APP].join(' · ');

export const LOGIN_TITLE = tabTitle('Log in');
export const OFFLINE_TITLE = tabTitle("Can't reach your planner");
export const CRASH_TITLE = tabTitle('This page stopped working');

/** Pages outside a project, by address. */
const APP_PAGES: Record<string, string> = { '': 'Overview', projects: 'My projects', 'projects/new': 'New project', idea: 'New idea', settings: 'Settings', trash: 'Trash' };

/** Pages of a project or of one component, by the part of the address after it. '' is a project's first page. */
const PAGES: Record<string, string> = {
  '': 'Dashboard', dashboard: 'Dashboard', progress: 'Progress', project: 'Project', plan: 'Print your plan', chat: 'Chat', needs: 'Needs you', team: 'AI team', issues: 'Issues', looks: 'Screenshots', qa: 'Test checklists', design: 'Design',
  structure: 'Structure', parts: 'Structure', definition: 'Project definition',
  features: 'Features', 'features/new': 'New feature', 'features/future': 'Future feature',
  roadmap: 'Roadmap', tasks: 'Tasks', decisions: 'Decisions', docs: 'Documentation', debt: 'Technical debt',
  dependencies: 'Dependencies and impact', history: 'Change history', assistant: 'Planning assistant',
};

/** A list's own entry only: an address such as /constructor is typed by hand, and names nothing. */
const own = (list: Record<string, string>, key: string): string | undefined => (Object.hasOwn(list, key) ? list[key] : undefined);

/** The name a project page goes by, so that links to it say the same as its tab. */
export const pageName = (page: string): string => PAGES[page] ?? page;

/** The name a page outside a project goes by ("/projects", "/trash/", "/"), or undefined when there is none. */
export const appPageName = (pathname: string): string | undefined => own(APP_PAGES, pathname.split('/').filter(Boolean).join('/'));

/** Which records an address is about, so that their names can be looked up. */
export function routeParts(pathname: string): { pid?: string; nid?: string; fid?: string; page: string } {
  const path = pathname.split('/').filter(Boolean);
  if (path[0] !== 'p' || !path[1]) return { page: path.join('/') };
  const nid = path[2] === 'n' ? path[3] : undefined;
  const rest = path.slice(nid ? 4 : 2);
  const fid = rest[0] === 'features' && rest.length === 2 && !['new', 'future'].includes(rest[1]) ? rest[1] : undefined;
  return { pid: path[1], nid, fid, page: fid ? 'features/:fid' : rest.join('/') };
}

/** A record's name, but only once the record the address asks for has arrived and is still there. */
export function recordName(
  found: { data: { entity: { id: string; kind: string; project_id: string | null; title: string } } | null; errorStatus?: number },
  want: { id?: string; kind: string; projectId?: string },
): string | undefined {
  const e = found.data?.entity;
  if (found.errorStatus === 404 || !e || e.id !== want.id || e.kind !== want.kind) return undefined;
  if (want.projectId !== undefined && e.project_id !== want.projectId) return undefined;
  return e.title;
}

/** Names are `undefined` while loading or when the record is gone: the title then goes without them. */
export function pageTitle(pathname: string, names: { project?: string; component?: string; feature?: string } = {}): string {
  const { pid, nid, fid, page } = routeParts(pathname);
  if (!pid) return tabTitle(own(APP_PAGES, page));
  const named = (name: string | undefined) => (name === undefined ? undefined : name.trim() || 'Untitled');
  const projectName = named(names.project);
  // The app's own name already ends every title, so a project called the same is left out rather than said twice.
  const project = projectName?.toLowerCase() === APP.toLowerCase() ? undefined : projectName;
  const component = nid ? named(names.component) : undefined;
  // A component's own first page goes by the component's name.
  if (nid && page === '') return tabTitle(component ?? 'Component', project);
  const label = fid ? named(names.feature) ?? 'Feature' : own(PAGES, page);
  return tabTitle(label, component, project);
}
