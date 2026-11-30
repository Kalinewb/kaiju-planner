/** The words the top bar shows, worked out apart from the layout so they can be tested. */

/** Macs, iPhones and iPads label the shortcut key Command (⌘); everything else says Ctrl. */
export function searchShortcut(platform: string, userAgent: string): string {
  return /Mac|iPhone|iPad|iPod/.test(`${platform} ${userAgent}`) ? '⌘ K' : 'Ctrl K';
}

const PAGES: Record<string, string> = { '': 'Overview', '/projects': 'My Projects', '/projects/new': 'New project', '/settings': 'Settings', '/trash': 'Trash' };

/** The one title on a phone: the open project's name, otherwise the page's name.
 *  `projectTitle` is undefined while the project is still loading. */
export function headerTitle(pathname: string, projectTitle?: string): string {
  if (pathname.startsWith('/p/')) return projectTitle === undefined ? 'Project' : projectTitle.trim() || 'Untitled';
  return PAGES[pathname.replace(/\/+$/, '')] ?? 'Kaiju Planner';
}
