/** The small line under a component's name on the Map, kept short enough for its box. */

/** How many characters of the small line fit inside a Map box. */
export const MAP_LINE_MAX = 30;

const cut = (s: string, max: number) => (s.length > max ? s.slice(0, Math.max(0, max - 1)).trimEnd() + '…' : s);

/** The version as shown to people: always one "v", whatever was typed. */
export function versionLabel(version: string | undefined): string {
  const v = (version ?? '').trim();
  return v ? `v${v.replace(/^v/i, '')}` : '';
}

/** "Type · v1.2 · 3 drafts", shortened to `max` characters. A long type gives way first, so the version and
 *  the drafts stay visible; only when those alone are too long is the whole line cut. */
export function mapLine(type: string | undefined, version: string | undefined, drafts: number, max = MAP_LINE_MAX): string {
  const kind = (type ?? '').trim() || 'Component';
  const rest = [versionLabel(version), drafts ? `${drafts} draft${drafts === 1 ? '' : 's'}` : ''].filter(Boolean).map((s) => ` · ${s}`).join('');
  const room = max - rest.length;
  if (room >= 6 || !rest) return cut(kind, Math.max(room, 6)) + rest;
  return cut(kind + rest, max);
}

/** What the hover text and the screen-reader label add after "name, type, status": ", v1.2, 3 drafts". Nothing is cut. */
export function mapExtras(version: string | undefined, drafts: number): string {
  return [versionLabel(version), drafts ? `${drafts} draft${drafts === 1 ? '' : 's'}` : ''].filter(Boolean).map((s) => `, ${s}`).join('');
}
