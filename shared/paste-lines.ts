// Turns pasted text into a list: one line each, without list marks, empty lines or repeats.

/** The most lines one paste keeps. The rest are only counted. */
const MAX_LINES = 50;
/** One leading mark. A space (or the end) must follow, except after a bullet or box, so "2FA login", "+1" and "-5" stay as written. */
const MARK = /^(?:(?:-\s+)?\[[ xX]?\]|•|[-*+](?=\s|$)|\d{1,3}[.)](?=\s|$))\s*/;

/** `lines`: the first 50. `more`: how many further lines were left out. Fewer than 2 lines is not a list. */
export function splitPasted(text: string): { lines: string[]; more: number } {
  const seen = new Set<string>(); const lines: string[] = [];
  for (const raw of text.split(/\r\n|\r|\n/)) {
    const line = raw.trim().replace(MARK, '').trim();
    const key = line.toLowerCase();
    if (!line || seen.has(key)) continue;
    seen.add(key); lines.push(line);
  }
  return { lines: lines.slice(0, MAX_LINES), more: Math.max(0, lines.length - MAX_LINES) };
}
