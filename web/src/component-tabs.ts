// Which tabs a component page draws. Pure, so the rule is tested without a browser.
// With Four places off it is today's layout; with it on, empty Design and Test checklists
// tabs, Roadmap and the working records go under More.
export type TabKey = '' | '/features' | '/issues' | '/design' | '/qa' | '/roadmap' | '/tasks' | '/decisions' | '/docs' | '/debt';
export type TabCount = number | 'loading' | 'failed';

const ALWAYS: TabKey[] = ['', '/features', '/issues'];
const TODAY_ROW: TabKey[] = ['', '/features', '/issues', '/design', '/qa', '/roadmap'];
const WORKING: TabKey[] = ['/tasks', '/decisions', '/docs', '/debt'];
// Fixed order under More when quiet.
const QUIET_MORE: TabKey[] = ['/design', '/qa', '/roadmap', ...WORKING];

export interface ComponentTabsInput {
  quiet: boolean;
  counts: { design: TabCount; qa: TabCount };
  current: TabKey;
  moreOpen: boolean;
}
export interface ComponentTabsResult {
  /** Tabs always drawn, in order. */
  row: TabKey[];
  /** Tabs drawn after the row: the ones under More that are not in the row, only while More is open or the current page is one of them. */
  more: TabKey[];
  /** How many tabs are under More and not in the row. */
  hiddenCount: number;
}

const shows = (c: TabCount) => c === 'failed' || (typeof c === 'number' && c > 0);

export function componentTabs({ quiet, counts, current, moreOpen }: ComponentTabsInput): ComponentTabsResult {
  let row: TabKey[];
  let under: TabKey[];
  if (!quiet) {
    row = [...TODAY_ROW];
    under = [...WORKING];
  } else {
    row = [...ALWAYS];
    if (shows(counts.design)) row.push('/design');
    if (shows(counts.qa)) row.push('/qa');
    under = QUIET_MORE.filter((t) => !row.includes(t));
    if (!row.includes(current) && QUIET_MORE.includes(current)) {
      // The current page's tab is always in the row (kept in the usual order).
      row = [...ALWAYS, ...QUIET_MORE.filter((t) => row.includes(t) || t === current)];
      under = QUIET_MORE.filter((t) => !row.includes(t));
    }
  }
  const open = moreOpen || under.includes(current);
  return { row, more: open ? under : [], hiddenCount: under.length };
}
