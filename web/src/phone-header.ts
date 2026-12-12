import { appPageName } from './page-title.ts';

/** The words the top bar shows, worked out apart from the layout so they can be tested. */

/** Macs, iPhones and iPads label the shortcut key Command (⌘); everything else says Ctrl. */
export function searchShortcut(platform: string, userAgent: string): string {
  return /Mac|iPhone|iPad|iPod/.test(`${platform} ${userAgent}`) ? '⌘ K' : 'Ctrl K';
}

/** The key that sends a message in the assistant: Command on Apple keyboards, Ctrl elsewhere (the box takes both). */
export function sendShortcut(platform: string, userAgent: string): string {
  return /Mac|iPhone|iPad|iPod/.test(`${platform} ${userAgent}`) ? '⌘ Enter' : 'Ctrl+Enter';
}

/** The one title on a phone: the open project's name, otherwise the page's name.
 *  `projectTitle` is undefined while the project is still loading. */
export function headerTitle(pathname: string, projectTitle?: string): string {
  if (pathname.startsWith('/p/')) return projectTitle === undefined ? 'Project' : projectTitle.trim() || 'Untitled';
  return appPageName(pathname) ?? 'Kaiju Planner';
}
