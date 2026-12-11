/** The name the token form starts with. */
export const DEFAULT_TOKEN_NAME = 'Claude Code';

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/** The first of "Claude Code", "Claude Code 2", "Claude Code 3"… that no token in the list already has. */
export function freshTokenName(existing: readonly string[], base = DEFAULT_TOKEN_NAME): string {
  for (let n = 1; ; n++) {
    const candidate = n === 1 ? base : `${base} ${n}`;
    if (!existing.some((e) => same(e, candidate))) return candidate;
  }
}
