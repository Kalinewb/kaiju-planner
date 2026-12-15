// The safety copy kept before an import: the database, and next to it the folder of uploaded pictures.
import { copyFileSync, constants, lstatSync, mkdirSync, readdirSync, renameSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { HttpError } from './store.ts';

export const PICTURES_NOT_COPIED = 'Your planner could not copy your pictures for safekeeping, so nothing was imported. Ask whoever set up your planner to check the free disk space and the "files" folder on the server, then try again.';

export const DATABASE_NOT_COPIED = 'Your planner could not make a safety copy of its database, so nothing was imported. Ask whoever set up your planner to check the free disk space on the server (older safety copies in the "pre-import-copies" folder can be moved elsewhere), then try again.';

// lstat, so that a link counts as taken even when it points nowhere.
const taken = (path: string) => lstatSync(path, { throwIfNoEntry: false }) !== undefined;

/** Copies the folders and ordinary files inside. Links are left out, so nothing outside the folder is read. */
function copyFolder(from: string, to: string): void {
  mkdirSync(to);
  for (const entry of readdirSync(from, { withFileTypes: true })) {
    const source = join(from, entry.name), target = join(to, entry.name);
    if (entry.isDirectory()) copyFolder(source, target);
    else if (entry.isFile()) copyFileSync(source, target, constants.COPYFILE_EXCL);
  }
}

/**
 * Writes `pre-import-copies/kaiju-<time>.db` and, if anything was ever uploaded, `kaiju-<time>-files/` beside it, and
 * returns the database copy's path. Never overwrites: a taken name gets a counter. If the pictures cannot be copied it
 * throws, keeping the database copy; a folder named `-files` is therefore always a complete one.
 */
export function safetyCopy(db: DatabaseSync, dataDir: string, filesDir: string): string {
  const dir = join(dataDir, 'pre-import-copies');
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const names = (base: string) => ({ database: `${base}.db`, building: `${base}.db.incomplete`, files: `${base}-files`, partial: `${base}-files.incomplete` });
  let to = names(join(dir, `kaiju-${stamp}`));
  try {
    mkdirSync(dir, { recursive: true });
    for (let i = 2; Object.values(to).some(taken); i++) to = names(join(dir, `kaiju-${stamp}-${i}`));
    // Under a name no one mistakes for a finished copy; it only becomes `.db` once it is whole.
    db.exec(`VACUUM INTO '${to.building.replace(/'/g, "''")}'`);
    renameSync(to.building, to.database);
  } catch (e) {
    console.error(e);
    // Only this attempt's unfinished file (its name was free when chosen); earlier copies are never touched.
    try { rmSync(to.building, { force: true }); } catch (left) { console.error(left); }
    throw new HttpError(500, DATABASE_NOT_COPIED);
  }
  try {
    const source = lstatSync(filesDir, { throwIfNoEntry: false });
    if (!source) return to.database; // nothing has been uploaded yet
    // A link or a file where the folder should be: stop, rather than report a copy that holds no pictures.
    if (!source.isDirectory()) throw new Error(`${filesDir} is not an ordinary folder, so it was not copied.`);
    copyFolder(filesDir, to.partial);
    renameSync(to.partial, to.files);
  } catch (e) {
    console.error(e);
    // Only the half-made folder from this attempt; it also gives its disk space back.
    try { rmSync(to.partial, { recursive: true, force: true }); } catch (left) { console.error(left); }
    throw new HttpError(500, PICTURES_NOT_COPIED);
  }
  return to.database;
}
