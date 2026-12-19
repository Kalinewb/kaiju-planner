// A size in MB or GB, in plain words, for "room" on the planner's disk. One helper, so that the same number is never
// written two ways. Free room is rounded DOWN (never promise more than there is) and room that is used is rounded UP
// (never claim less than is taken). megabytes() in importLimit.ts is a different helper and stays as it is.

const MB = 1024 * 1024;
const GB = 1024 * MB;

/** "180 MB" under a gigabyte (whole MB), else "2.1 GB" (one decimal). `round` is 'down' for free room, 'up' for used room. */
export function sizeText(bytes: number, round: 'down' | 'up'): string {
  const r = round === 'down' ? Math.floor : Math.ceil;
  const b = Math.max(0, bytes);
  const mb = r(b / MB);
  if (mb < 1024) return `${mb} MB`;
  return `${r((b * 10) / GB) / 10} GB`;
}

/** Room that is left: rounded down. */
export const roomLeft = (bytes: number): string => sizeText(bytes, 'down');
/** Room that is taken: rounded up. */
export const roomUsed = (bytes: number): string => sizeText(bytes, 'up');
