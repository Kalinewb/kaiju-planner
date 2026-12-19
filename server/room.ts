// Room on your planner (experimental, planner_room): how much free space the data folder's disk has, and how much of
// it the old copies Kaiju keeps before each update and import take. This module only READS. It never changes or removes
// anything. Only two folders are looked at, with lstat so that a link is never followed, and only names that Kaiju's own
// writers use: server/db.ts (before an update), server/backup.ts (before an import), deploy/remote-update.sh and
// ct/kaijuplanner.sh (the update scripts).
import { lstatSync, statfsSync } from 'node:fs';
import { lstat, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { UPDATE_COPIES } from './db.ts';

export const ROOM_OWNER_ONLY = 'Only you, signed in to the app, can see how much room your planner has.';
export const ROOM_OFF = 'Room on your planner is switched off, so nothing was read. To use it, turn it on in Settings, under Experimental.';
export const ROOM_NOT_AVAILABLE = 'This planner was started without a way to look at its room, so nothing was read. Ask whoever set up your planner to start it the usual way.';

const MB = 1024 * 1024;
/** Room is "low" under this much free space... */
export const LOW_FREE_BYTES = 500 * MB;
/** ...or under this many times the size of kaiju.db: an update writes up to two copies of it and then installs packages. */
export const LOW_DB_TIMES = 3;

/** The folders of old copies, as named inside the data folder. */
export const COPY_FOLDERS = [UPDATE_COPIES, 'pre-import-copies'] as const;

// The two time forms Kaiju writes in a copy's name, then an optional counter ("-2") for a name that was taken:
//   2026-12-15T18-42-10-123Z      server/db.ts and server/backup.ts (an ISO time with : and . made into -)
//   20261215-184210-<commit>      remote-update.sh and kaijuplanner.sh (a short commit as the label)
const STAMP = String.raw`(?:\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z|\d{8}-\d{6}-[0-9a-f]{4,40})(?:-\d+)?`;
/** A copy's database (`.db`) or its pictures folder (`-files`); both carry the same base name. */
const COPY_NAME = new RegExp(`^(kaiju-${STAMP})(\\.db|-files)$`);
/** The live database saved when an update failed. It can hold text that exists nowhere else, so it is never a copy to count. */
const KEPT_FOR_HELP = /^kaiju-written-after-failed-update-\d{8}-\d{6}(?:-\d+)?\.db$/;

export interface RoomNow { free: number | null; low: boolean }
export interface OldCopies extends RoomNow {
  /** Copies, a database and its pictures folder counted as one. */
  copies: number;
  /** What they take together. */
  bytes: number;
  /** Files holding text saved when an update failed. Never counted as copies. */
  kept_for_help: number;
  /** Folders that are a link, or could not be read, named as in COPY_FOLDERS. They are left alone and not counted. */
  unchecked: string[];
}
export interface RoomReader {
  /** Cheap: one statfs and one file size. Never throws. */
  room(): RoomNow;
  /** Reads the folders of old copies, with async calls, so a large pictures copy does not hold up other requests. */
  oldCopies(): Promise<OldCopies>;
}
type Statfs = (path: string) => { bavail: number | bigint; bsize: number | bigint };

/** Free bytes for a user who is not root (bavail × bsize); null when the disk cannot be asked. */
export function freeRoom(dataDir: string, statfs: Statfs = statfsSync): number | null {
  try {
    const s = statfs(dataDir);
    const free = Number(s.bavail) * Number(s.bsize);
    return Number.isFinite(free) && free >= 0 ? free : null;
  } catch { return null; }
}

/** Low: under 500 MB, or under 3 times the database. Not known is not low: nothing is claimed about what is not known. */
export const isLow = (free: number | null, dbBytes: number): boolean =>
  free !== null && (free < LOW_FREE_BYTES || free < LOW_DB_TIMES * dbBytes);

function databaseBytes(dataDir: string): number {
  try { return lstatSync(join(dataDir, 'kaiju.db')).size; } catch { return 0; }
}

/** The ordinary files under a folder, added up. Links are not followed; what cannot be read counts as nothing. */
async function folderBytes(dir: string): Promise<number> {
  let total = 0;
  let entries: string[];
  try { entries = await readdir(dir); } catch { return 0; }
  for (const name of entries) {
    try {
      const path = join(dir, name);
      const st = await lstat(path);
      if (st.isFile()) total += st.size;
      else if (st.isDirectory()) total += await folderBytes(path);
    } catch { /* gone since it was listed */ }
  }
  return total;
}

type Looked = { copies: number; bytes: number; kept: number } | 'unchecked';

async function look(dataDir: string, folder: string): Promise<Looked> {
  const dir = join(dataDir, folder);
  let names: string[];
  try {
    const st = await lstat(dir);
    if (!st.isDirectory()) return 'unchecked'; // a link, or something else in its place
    names = await readdir(dir);
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'ENOENT' ? { copies: 0, bytes: 0, kept: 0 } : 'unchecked';
  }
  const bases = new Set<string>();
  let kept = 0;
  for (const name of names) {
    const m = COPY_NAME.exec(name);
    if (m) bases.add(m[1]);
    else if (KEPT_FOR_HELP.test(name)) {
      try { if ((await lstat(join(dir, name))).isFile()) kept++; } catch { /* gone */ }
    }
  }
  let copies = 0, bytes = 0;
  for (const base of bases) {
    let counted = false;
    try {
      const db = await lstat(join(dir, `${base}.db`)).catch(() => undefined);
      if (db?.isFile()) { counted = true; bytes += db.size; }
      const files = await lstat(join(dir, `${base}-files`)).catch(() => undefined);
      if (files?.isDirectory()) { counted = true; bytes += await folderBytes(join(dir, `${base}-files`)); }
    } catch { /* what could not be read adds nothing */ }
    if (counted) copies++;
  }
  return { copies, bytes, kept };
}

export function roomReader({ dataDir, statfs = statfsSync }: { dataDir: string; statfs?: Statfs }): RoomReader {
  const room = (): RoomNow => {
    const free = freeRoom(dataDir, statfs);
    return { free, low: isLow(free, databaseBytes(dataDir)) };
  };
  return {
    room,
    async oldCopies() {
      const out: OldCopies = { ...room(), copies: 0, bytes: 0, kept_for_help: 0, unchecked: [] };
      for (const folder of COPY_FOLDERS) {
        const found = await look(dataDir, folder);
        if (found === 'unchecked') { out.unchecked.push(folder); continue; }
        out.copies += found.copies; out.bytes += found.bytes; out.kept_for_help += found.kept;
      }
      return out;
    },
  };
}
