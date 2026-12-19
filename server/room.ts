// Room on your planner (experimental, planner_room): how much free space the data folder's disk has, how much of it the
// old copies Kaiju keeps before each update and import take, and removing the old ones the keep rule lets go. Only two
// folders are looked at, with lstat so that a link is never followed, and only names that Kaiju's own writers use:
// server/db.ts (before an update), server/backup.ts (before an import), deploy/remote-update.sh and ct/kaijuplanner.sh
// (the update scripts). Reading changes nothing. Removing happens only in remove(), only for names that are removable
// when it runs, and every path it touches is built from what it read in the folder itself, never from what was sent.
import { lstatSync, statfsSync } from 'node:fs';
import { lstat, readdir, rename, rm, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { UPDATE_COPIES } from './db.ts';
import { HttpError } from './store.ts';

export const ROOM_OWNER_ONLY = 'Only you, signed in to the app, can see how much room your planner has.';
export const ROOM_OFF = 'Room on your planner is switched off, so nothing was read. To use it, turn it on in Settings, under Experimental.';
export const ROOM_NOT_AVAILABLE = 'This planner was started without a way to look at its room, so nothing was read. Ask whoever set up your planner to start it the usual way.';
export const ROOM_REMOVE_OWNER_ONLY = 'Only you, signed in to the app, can remove old copies.';
export const ROOM_REMOVE_OFF = 'Room on your planner is switched off, so nothing was removed. To use it, turn it on in Settings, under Experimental.';
export const ROOM_REMOVE_NOT_AVAILABLE = 'This planner was started without a way to remove old copies, so nothing was removed. Ask whoever set up your planner to start it the usual way.';
export const ROOM_REMOVE_NAMES = 'Kaiju did not understand which old copies to remove, so nothing was removed. Reload the page, then try again.';
export const ROOM_BUSY = 'Old copies are already being removed.';

const MB = 1024 * 1024;
/** Room is "low" under this much free space... */
export const LOW_FREE_BYTES = 500 * MB;
/** ...or under this many times the size of kaiju.db: an update writes up to two copies of it and then installs packages. */
export const LOW_DB_TIMES = 3;

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
/** The keep rule, for each folder on its own and by file time: the 3 newest, */
export const KEEP_NEWEST = 3;
/** the newest from each of the last 7 days (24-hour stretches counted back from now), */
export const KEEP_DAYS = 7;
/** and anything from the last hour or with a time in the future: the copy of an update that is running now. */
export const KEEP_RECENT_MS = HOUR;
/** An unfinished file or folder may still be being written; it is removable only when older than this. */
export const LEFTOVER_AGE_MS = DAY;

/** The folders of old copies, as named inside the data folder. */
export const COPY_FOLDERS = [UPDATE_COPIES, 'pre-import-copies'] as const;

// The two time forms Kaiju writes in a copy's name, then an optional counter ("-2") for a name that was taken:
//   2026-12-15T18-42-10-123Z      server/db.ts and server/backup.ts (an ISO time with : and . made into -)
//   20261215-184210-<commit>      remote-update.sh and kaijuplanner.sh (a short commit as the label)
const STAMP = String.raw`(?:\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z|\d{8}-\d{6}-[0-9a-f]{4,40})(?:-\d+)?`;
/** A copy's database (`.db`) or its pictures folder (`-files`); both carry the same base name. */
const COPY_NAME = new RegExp(`^(kaiju-${STAMP})(\\.db|-files)$`);
/**
 * What a writer leaves when it is cut short: `<copy>.db.incomplete` and its `-journal` (db.ts, backup.ts),
 * `<copy>-files.incomplete` (backup.ts, kaijuplanner.sh) and `unfinished-<copy>.db.part` (both update scripts).
 */
const LEFTOVER = new RegExp(`^(?:kaiju-${STAMP}(?:\\.db\\.incomplete(?:-journal)?|-files\\.incomplete)|unfinished-kaiju-${STAMP}\\.db\\.part)$`);
/** A copy's pictures folder while remove() takes it away. It never ends in -files, so it is never taken for a whole copy. */
const REMOVING = new RegExp(`^\\.removing-(kaiju-${STAMP})$`);
const removingName = (base: string) => `.removing-${base}`;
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
/** What remove() may take away now: one name per copy (its database and pictures together) or per leftover. */
export interface Removable { names: string[]; bytes: number }
/** What remove() did. `free` is the room afterwards, null when the disk cannot be asked. */
export interface Removed { removed: number; bytes: number; failed: number; free: number | null }
export interface RoomReader {
  /** Cheap: one statfs and one file size. Never throws. */
  room(): RoomNow;
  /** Reads the folders of old copies, with async calls, so a large pictures copy does not hold up other requests. */
  oldCopies(): Promise<OldCopies>;
  /** oldCopies() and what the keep rule lets go, in one reading. A reader without it offers nothing for removal. */
  oldCopiesAndRemovable?(): Promise<OldCopies & { removable: Removable }>;
  /**
   * Works out the removable list again and removes only the names in both lists. One removal at a time: a second call
   * while one runs throws a 409. Never throws for a copy that cannot be removed; that copy is counted in `failed`.
   */
  remove?(names: readonly string[]): Promise<Removed>;
}
/** The three file calls remove() makes, all async, so other requests are answered meanwhile. Tests pass failing ones. */
export interface RemoveCalls {
  rename(from: string, to: string): Promise<void>;
  unlink(path: string): Promise<void>;
  rm(path: string, options: { recursive: true; force: true }): Promise<void>;
}
const FILE_CALLS: RemoveCalls = { rename, unlink, rm };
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

/** A copy: its database, its pictures folder, or both, under one base name. */
interface Copy {
  name: string; base: string; time: number; bytes: number;
  db: boolean; files: boolean;
  /** Its pictures folder is under the .removing- name: a removal was stopped before the database was deleted. */
  parked: boolean;
}
/** An unfinished file or folder, or a .removing- folder whose copy's database is gone. */
interface Leftover { name: string; entry: string; time: number; bytes: number; atOnce: boolean }
interface Folder { dir: string; copies: Copy[]; leftovers: Leftover[]; kept: number }

/** What one folder holds, by Kaiju's names only; anything else is passed over. A missing folder holds nothing. */
async function scan(dataDir: string, folder: string): Promise<Folder | 'unchecked'> {
  const dir = join(dataDir, folder);
  let names: string[];
  try {
    const st = await lstat(dir);
    if (!st.isDirectory()) return 'unchecked'; // a link, or something else in its place
    names = await readdir(dir);
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'ENOENT' ? { dir, copies: [], leftovers: [], kept: 0 } : 'unchecked';
  }
  const entry = (name: string) => lstat(join(dir, name)).catch(() => undefined); // undefined: gone since it was listed
  const bases = new Set<string>(), removing = new Set<string>(), unfinished: string[] = [];
  let kept = 0;
  for (const name of names) {
    const copy = COPY_NAME.exec(name), parked = REMOVING.exec(name);
    if (copy) bases.add(copy[1]);
    else if (parked) removing.add(parked[1]);
    else if (LEFTOVER.test(name)) unfinished.push(name);
    else if (KEPT_FOR_HELP.test(name) && (await entry(name))?.isFile()) kept++;
  }
  const copies: Copy[] = [];
  for (const base of bases) {
    const db = await entry(`${base}.db`), files = await entry(`${base}-files`);
    const hasDb = !!db?.isFile(), hasFiles = !!files?.isDirectory();
    if (!hasDb && !hasFiles) continue;
    // While its database is there, a .removing- folder still belongs to the copy and is never removed on its own.
    const parked = hasDb && removing.has(base) && !!(await entry(removingName(base)))?.isDirectory();
    if (parked) removing.delete(base);
    let bytes = hasDb ? db!.size : 0;
    if (hasFiles) bytes += await folderBytes(join(dir, `${base}-files`));
    if (parked) bytes += await folderBytes(join(dir, removingName(base)));
    copies.push({ name: `${folder}/${base}`, base, time: hasDb ? db!.mtimeMs : files!.mtimeMs, bytes, db: hasDb, files: hasFiles, parked });
  }
  const leftovers: Leftover[] = [];
  for (const [name, atOnce] of [...[...removing].map((b) => [removingName(b), true] as const), ...unfinished.map((n) => [n, false] as const)]) {
    const st = await entry(name);
    if (!st || !(st.isFile() || st.isDirectory())) continue; // links are never touched
    if (atOnce && !st.isDirectory()) continue; // remove() only ever makes a folder under that name
    leftovers.push({ name: `${folder}/${name}`, entry: name, time: st.mtimeMs, bytes: st.isFile() ? st.size : await folderBytes(join(dir, name)), atOnce });
  }
  return { dir, copies, leftovers, kept };
}

/** The names of the copies the keep rule keeps, out of one folder's copies. */
export function keptCopies(copies: readonly { name: string; time: number }[], now: number): Set<string> {
  const newest = [...copies].sort((a, b) => b.time - a.time || (a.name < b.name ? 1 : a.name > b.name ? -1 : 0));
  const kept = new Set(newest.slice(0, KEEP_NEWEST).map((c) => c.name));
  for (const c of newest) if (c.time > now - KEEP_RECENT_MS) kept.add(c.name);
  for (let day = 0; day < KEEP_DAYS; day++) {
    const first = newest.find((c) => c.time <= now - day * DAY && c.time > now - (day + 1) * DAY);
    if (first) kept.add(first.name);
  }
  return kept;
}

/** What may be removed from one folder now: copies the keep rule lets go, leftovers over a day old, and .removing- folders. */
function removableIn(folder: Folder, now: number): { copies: Copy[]; leftovers: Leftover[] } {
  const kept = keptCopies(folder.copies, now);
  return {
    copies: folder.copies.filter((c) => !kept.has(c.name)),
    leftovers: folder.leftovers.filter((l) => l.atOnce || now - l.time > LEFTOVER_AGE_MS),
  };
}

/**
 * Removes one copy in an order where a stop at any point leaves either a whole copy or something removable at once:
 * 1. its `-files` folder is renamed to `.removing-<base>`, so no partial folder ever ends in -files;
 * 2. the `.db` is deleted; if that fails, the folder is renamed back and the copy stays whole;
 * 3. only then is the renamed folder deleted, the long part, while no database looks like a whole copy.
 */
async function removeCopy(dir: string, c: Copy, calls: RemoveCalls): Promise<boolean> {
  const files = join(dir, `${c.base}-files`), parked = join(dir, removingName(c.base));
  let holding = c.parked;
  if (c.files) {
    try { await calls.rename(files, parked); holding = true; } catch { return false; }
  }
  if (c.db) {
    try { await calls.unlink(join(dir, `${c.base}.db`)); } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') {
        if (holding) try { await calls.rename(parked, files); } catch { /* still a .removing- folder beside its database: kept with it */ }
        return false;
      }
    }
  }
  if (holding) {
    try { await calls.rm(parked, { recursive: true, force: true }); } catch { return false; } // what is left is removable at once
  }
  return true;
}

async function removeLeftover(dir: string, l: Leftover, calls: RemoveCalls): Promise<boolean> {
  try { await calls.rm(join(dir, l.entry), { recursive: true, force: true }); return true; } catch { return false; }
}

export function roomReader({ dataDir, statfs = statfsSync, now = Date.now, calls = FILE_CALLS }: {
  dataDir: string; statfs?: Statfs; now?: () => number; calls?: RemoveCalls;
}): RoomReader {
  const room = (): RoomNow => {
    const free = freeRoom(dataDir, statfs);
    return { free, low: isLow(free, databaseBytes(dataDir)) };
  };
  const survey = async (): Promise<OldCopies & { removable: Removable }> => {
    const out: OldCopies & { removable: Removable } = { ...room(), copies: 0, bytes: 0, kept_for_help: 0, unchecked: [], removable: { names: [], bytes: 0 } };
    const at = now();
    for (const folder of COPY_FOLDERS) {
      const found = await scan(dataDir, folder);
      if (found === 'unchecked') { out.unchecked.push(folder); continue; }
      out.copies += found.copies.length;
      for (const c of found.copies) out.bytes += c.bytes;
      out.kept_for_help += found.kept;
      const { copies, leftovers } = removableIn(found, at);
      for (const item of [...leftovers, ...copies]) { out.removable.names.push(item.name); out.removable.bytes += item.bytes; }
    }
    return out;
  };
  let removing = false;
  return {
    room,
    async oldCopies() {
      const { removable: _, ...copies } = await survey();
      return copies;
    },
    oldCopiesAndRemovable: survey,
    async remove(names) {
      // Set before the first await, so a second request can never start alongside this one.
      if (removing) throw new HttpError(409, ROOM_BUSY);
      removing = true;
      try {
        const wanted = new Set(names);
        const done = { removed: 0, bytes: 0, failed: 0 };
        const count = (ok: boolean, bytes: number) => { if (ok) { done.removed++; done.bytes += bytes; } else done.failed++; };
        const at = now();
        for (const folder of COPY_FOLDERS) {
          const found = await scan(dataDir, folder);
          if (found === 'unchecked') continue;
          const { copies, leftovers } = removableIn(found, at);
          // Leftovers first: a .removing- folder from a stop frees the name a copy's pictures are renamed to.
          for (const l of leftovers) if (wanted.has(l.name)) count(await removeLeftover(found.dir, l, calls), l.bytes);
          for (const c of copies) if (wanted.has(c.name)) count(await removeCopy(found.dir, c, calls), c.bytes);
          // A copy whose removal stopped before its database was deleted, and that stays: its pictures get their name back.
          for (const c of found.copies) {
            if (c.parked && !c.files && !(wanted.has(c.name) && copies.includes(c))) {
              await calls.rename(join(found.dir, removingName(c.base)), join(found.dir, `${c.base}-files`)).catch(() => { /* tried again next time */ });
            }
          }
        }
        return { ...done, free: freeRoom(dataDir, statfs) };
      } finally { removing = false; }
    },
  };
}
