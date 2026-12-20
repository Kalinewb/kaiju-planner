// "Send to Kaiju from other apps": what a phone's Share button sends is a title, some text and a link, any of which
// can be empty. This turns them into the name of an idea and its details. Pure: nothing here reads a screen or storage.

export interface Shared { title?: string; text?: string; url?: string }
export interface IdeaWords {
  /** One line, at most NAME_MAX characters. Empty only when nothing with words was shared. */
  name: string;
  /** Everything that was shared, word for word, when that is more than the name. Otherwise empty. */
  details: string;
}

/** The longest name made from shared words. */
export const NAME_MAX = 120;

/** Where each kind keeps its details when it is made with them (description: shared/schema.ts task and feature, problem: issue). */
export const DETAILS_FIELD = { feature: 'description', task: 'description', issue: 'problem' } as const;

/** One line from some words: runs of spaces and line breaks become one space. */
const oneLine = (s: string) => s.replace(/\s+/g, ' ').trim();

/**
 * Cuts `s` to at most `max` characters, at the last space when it has to cut, and never inside a letter made of two
 * parts (an emoji, for example).
 */
export function cutAtWord(s: string, max = NAME_MAX): string {
  const line = oneLine(s);
  if (line.length <= max) return line;
  let kept = '';
  for (const ch of line) { if (kept.length + ch.length > max) break; kept += ch; }
  // The cut falls on a word boundary when the next character is a space; otherwise back up to the last space.
  if (line[kept.length] === ' ') return kept.trimEnd();
  const space = kept.lastIndexOf(' ');
  return (space > 0 ? kept.slice(0, space) : kept).trimEnd();
}

/** The name and details of the idea that shared words make. */
export function ideaFromShared(shared: Shared): IdeaWords {
  const title = (shared.title ?? '').trim();
  const text = (shared.text ?? '').trim();
  const url = (shared.url ?? '').trim();
  // Many apps put the title or the link into the text as well: it is not said twice.
  const parts = [
    title && !text.startsWith(title) ? title : '',
    text,
    url && !text.includes(url) ? url : '',
  ].filter(Boolean);
  const firstLine = text.split(/\r?\n/).find((l) => l.trim()) ?? '';
  const name = cutAtWord(title || firstLine || url);
  const all = parts.join('\n\n');
  return { name, details: all && oneLine(all) !== name ? all : '' };
}
