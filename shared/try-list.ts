// "Try it" (experimental): what was built and can be tried now, one card at a time. Pure, so it is tested without a
// browser. Nothing is stored for it: it reads the issues, the features and their comments as they are.
import { ISSUE_OPEN, ISSUE_RETEST, SEVERITIES } from './schema.ts';
import type { Entity } from './schema.ts';
import { readStatusSentence } from './statusSentence.ts';

/** What these rules read of a record. */
export type TryRecord = Pick<Entity, 'id' | 'kind' | 'status' | 'data' | 'updated_at'>;
/** A built feature that still has issues open or waiting for a retest, with how many. */
export interface WaitingFeature<T> { feature: T; issues: number }

/** Worst first: Blocker, High, Medium, Low, then Not set (an empty or unknown severity counts as Not set). */
const badness = (i: TryRecord) => Math.max(0, SEVERITIES.indexOf(i.data.severity || 'Not set'));
const oldestFirst = (a: TryRecord, b: TryRecord) => (a.updated_at < b.updated_at ? -1 : a.updated_at > b.updated_at ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/**
 * What is ready to try, in the order to try it: fixes marked "Fixed (needs retest)", worst severity first and then oldest
 * change first; then features in Testing with no linked issue that is open or waiting for a retest, oldest change first.
 * `waiting` holds the features in Testing that do have such an issue, so nothing is hidden.
 */
export function tryList<T extends TryRecord>({ issues, features }: { issues: T[]; features: T[] }): { ready: T[]; waiting: WaitingFeature<T>[] } {
  const fixes = issues.filter((i) => ISSUE_RETEST.includes(i.status)).sort((a, b) => badness(b) - badness(a) || oldestFirst(a, b));
  const holding = new Map<string, number>();
  for (const i of issues) {
    const f = i.data.feature_id;
    if (f && (ISSUE_OPEN.includes(i.status) || ISSUE_RETEST.includes(i.status))) holding.set(f, (holding.get(f) ?? 0) + 1);
  }
  const built = features.filter((f) => f.status === 'Testing').sort(oldestFirst);
  return {
    ready: [...fixes, ...built.filter((f) => !holding.has(f.id))],
    waiting: built.filter((f) => holding.has(f.id)).map((feature) => ({ feature, issues: holding.get(feature.id)! })),
  };
}

/**
 * Keeps the order the person started with while the lists are read again: items that are gone drop out, new ones join
 * at the end. It only decides what comes next; the card on screen is held by itself.
 */
export function keepOrder<T extends { id: string }>(shownIds: readonly string[], ready: readonly T[]): T[] {
  const byId = new Map(ready.map((r) => [r.id, r]));
  const kept = shownIds.flatMap((id) => (byId.has(id) ? [byId.get(id)!] : []));
  const shown = new Set(shownIds);
  return [...kept, ...ready.filter((r) => !shown.has(r.id))];
}

/** A comment as these rules read it. */
export interface TryComment { author: string; body: string; at: string }
const CLAUDE = 'Claude Code';

/**
 * What Claude Code last said about a record: its newest comment, without the opening "Status X → Y. Reason: " that a
 * status change writes. Null when Claude Code said nothing.
 */
export function claudeSaid(comments: readonly TryComment[]): string | null {
  let newest: TryComment | null = null;
  for (const c of comments) if (c.author === CLAUDE && c.body.trim() && (!newest || c.at >= newest.at)) newest = c;
  if (!newest) return null;
  return readStatusSentence(newest.body)?.reason ?? newest.body.trim();
}

/** Most characters in the name of an issue made from the words someone typed. */
export const ISSUE_NAME_MAX = 80;

/** The letters as a person sees them: an emoji made of several parts, or a letter with a mark, is one. */
function graphemes(text: string): string[] {
  const Seg = (Intl as { Segmenter?: typeof Intl.Segmenter }).Segmenter;
  return Seg ? [...new Seg(undefined, { granularity: 'grapheme' }).segment(text)].map((s) => s.segment) : Array.from(text);
}

/**
 * The name of an issue made from typed words: their first line, at most ISSUE_NAME_MAX characters. A longer line is cut
 * at a word and ends in "…"; one very long word is cut where it must be, but never in the middle of an emoji.
 */
export function issueName(words: string): string {
  const line = (words.split('\n').find((l) => l.trim()) ?? '').trim().replace(/\s+/g, ' ');
  if (line.length <= ISSUE_NAME_MAX) return line;
  const room = ISSUE_NAME_MAX - 1; // for the "…"
  let cut = '';
  for (const g of graphemes(line)) { if (cut.length + g.length > room) break; cut += g; }
  const nextIsSpace = line[cut.length] === ' ';
  const space = cut.lastIndexOf(' ');
  if (!nextIsSpace && space > 0) cut = cut.slice(0, space);
  return `${cut.trimEnd()}…`;
}

/** The sentence at the end: how many things were tried, how many work and how many went back to be fixed. */
export function closingSentence(works: number, back: number): string {
  const tried = works + back;
  if (tried === 0) return 'You did not try anything this time.';
  if (tried === 1) return `You tried 1 thing. ${works ? 'It works.' : 'It went back to be fixed.'}`;
  const parts = [works ? `${works} work${works === 1 ? 's' : ''}` : '', back ? `${back} went back to be fixed` : ''].filter(Boolean);
  return `You tried ${tried} things. ${parts.join(', ')}.`;
}

/** Under "Fixes to retest": how many built features can be tried, and how many wait for a fix first. */
export function builtLine(features: number, waiting: number): string {
  const wait = `${waiting === 1 ? 'waits' : 'wait'} for a fix first.`;
  if (features === 0) return waiting === 0 ? 'No built features can be tried yet.' : `No built features can be tried yet: ${waiting} ${wait}`;
  const can = features === 1 ? '1 built feature can be tried.' : `${features} built features can be tried.`;
  return waiting === 0 ? can : `${can} ${waiting} more ${wait}`;
}

/** The words of the starting points: "5 things are ready to try". */
export const readyToTry = (n: number) => (n === 1 ? '1 thing is ready to try' : `${n} things are ready to try`);
