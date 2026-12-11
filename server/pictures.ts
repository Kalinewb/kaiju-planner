// Uploaded pictures (screenshots): which bytes count as a picture, and how pictures travel inside an export file.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { HttpError } from './store.ts';

/** The most one picture may be, uploaded or in an export file. */
export const MAX_PICTURE_BYTES = 10 * 1024 * 1024;
/** A picture id as the server makes them (randomUUID). Nothing else is ever looked up or written. */
export const PICTURE_ID = /^[0-9a-f-]{36}$/;

const IMG: { mime: string; ok: (b: Uint8Array) => boolean }[] = [
  { mime: 'image/png', ok: (b) => b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47 },
  { mime: 'image/jpeg', ok: (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
  { mime: 'image/gif', ok: (b) => b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x38 },
  { mime: 'image/webp', ok: (b) => b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 && b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50 },
];

/** The picture type the bytes really are (never what a name or a file claims), or undefined. */
export function pictureType(bytes: Uint8Array): string | undefined {
  return bytes.length < 16 ? undefined : IMG.find((k) => k.ok(bytes))?.mime;
}

/** One picture as it is written into an export file. `id` is the id it had on the planner it came from. */
export interface ExportedPicture { id: string; mime: string; name: string; data: string }
/** One picture read from an export file, checked and ready to be saved under a new name. */
export interface ImportedPicture { mime: string; name: string; bytes: Buffer }

const fileOf = (e: { kind: string; data?: Record<string, unknown> | null; approved?: Record<string, unknown> | null }) =>
  e.kind === 'shot' ? [e.data?.file, e.approved?.file].filter((f): f is string => typeof f === 'string' && PICTURE_ID.test(f)) : [];

type Shown = { id?: string; kind: string; data?: Record<string, unknown> | null; approved?: Record<string, unknown> | null };

/** Where else an export names a screenshot's picture: its earlier versions, and the change history of screenshots. */
export interface EarlierCopies {
  revisions?: { entity_id?: unknown; data?: unknown }[];
  history?: { kind?: unknown; before?: unknown; after?: unknown }[];
}

const pictureIn = (d: unknown) => {
  const f = d && typeof d === 'object' ? (d as Record<string, unknown>).file : undefined;
  return typeof f === 'string' && PICTURE_ID.test(f) ? [f] : [];
};

/**
 * The pictures the exported screenshots show, and how many of those pictures the planner no longer has (no record,
 * or no file on disk). A missing picture is left out of the file, so the export still works; the count lets the
 * person be told. A picture that is listed more than once counts once.
 * With `earlier`, the pictures named only by the screenshots' earlier versions or by screenshot history (also of a
 * screenshot deleted before the export) come along too, so those still show after a move. One of those that is gone
 * is left out without being counted: the screenshots themselves still show what they did.
 */
export function picturesWithMissing(db: DatabaseSync, filesDir: string, entities: Shown[], earlier: EarlierCopies = {}): { files: ExportedPicture[]; missing: number } {
  const files: ExportedPicture[] = [];
  let missing = 0;
  const read = (id: string): ExportedPicture | undefined => {
    const row = db.prepare('SELECT mime, name FROM files WHERE id = ?').get(id) as { mime: string; name: string } | undefined;
    if (!row) return undefined;
    try { return { id, mime: row.mime, name: row.name, data: readFileSync(join(filesDir, id)).toString('base64') }; } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
      throw e;
    }
  };
  const shown = new Set(entities.flatMap(fileOf));
  for (const id of shown) {
    const p = read(id);
    if (p) files.push(p); else missing++;
  }
  const shots = new Set(entities.filter((e) => e.kind === 'shot').map((e) => e.id));
  const older = [
    ...(earlier.revisions ?? []).filter((r) => typeof r.entity_id === 'string' && shots.has(r.entity_id)).flatMap((r) => pictureIn(r.data)),
    ...(earlier.history ?? []).filter((h) => h.kind === 'shot').flatMap((h) => [...pictureIn(h.before), ...pictureIn(h.after)]),
  ];
  for (const id of new Set(older)) {
    if (shown.has(id)) continue;
    const p = read(id);
    if (p) files.push(p);
  }
  return { files, missing };
}

/**
 * How many screenshots point at a picture this planner does not have (no record, or no file on disk). Used after an
 * import: an older export file carries no pictures, and a newer one leaves out those that were missing on disk.
 */
export function screenshotsWithoutPicture(db: DatabaseSync, filesDir: string | undefined, shots: Shown[]): number {
  const find = db.prepare('SELECT 1 FROM files WHERE id = ?');
  const have = (id: string) => !!filesDir && PICTURE_ID.test(id) && !!find.get(id) && existsSync(join(filesDir, id));
  return shots.filter((s) => typeof s.data?.file === 'string' && s.data.file !== '' && !have(s.data.file)).length;
}

/** The pictures the exported screenshots show. A picture that is listed but gone from disk is left out. */
export function picturesFor(db: DatabaseSync, filesDir: string, entities: Shown[]): ExportedPicture[] {
  return picturesWithMissing(db, filesDir, entities).files;
}

/**
 * The header that tells the web app how many pictures an export had to leave out. It is sent only when some are
 * missing, and the file itself is the same as before.
 */
export const MISSING_PICTURES_HEADER = 'X-Kaiju-Missing-Pictures';

const AGAIN = 'so nothing was imported. Export the file again from the planner it came from, then try again.';
export const PICTURES_NOT_A_LIST = `The pictures in this file are damaged, ${AGAIN}`;
export const PICTURE_DAMAGED = `A picture in this file is damaged or is not a PNG, JPEG, GIF or WEBP image, ${AGAIN}`;
export const PICTURE_TOO_LARGE = `A picture in this file is over 10 MB, the most your planner keeps for one picture, ${AGAIN}`;

/**
 * Reads and checks the optional `files` list of an export file. Undefined when there is none (older files).
 * Any damaged or unsafe entry refuses the whole file. The bytes decide the picture type; the id is only used to
 * match the file's screenshots, and must look like an id this planner makes, so no path in the file can matter.
 */
export function readPictures(file: unknown): Map<string, ImportedPicture> | undefined {
  if (!file || typeof file !== 'object' || !('files' in file) || (file as { files: unknown }).files === undefined) return undefined;
  const list = (file as { files: unknown }).files;
  if (!Array.isArray(list)) throw new HttpError(400, PICTURES_NOT_A_LIST);
  const out = new Map<string, ImportedPicture>();
  for (const p of list as unknown[]) {
    if (!p || typeof p !== 'object') throw new HttpError(400, PICTURE_DAMAGED);
    const { id, data, name } = p as Record<string, unknown>;
    if (typeof id !== 'string' || !PICTURE_ID.test(id) || out.has(id) || typeof data !== 'string') throw new HttpError(400, PICTURE_DAMAGED);
    if (data.length > Math.ceil(MAX_PICTURE_BYTES / 3) * 4) throw new HttpError(400, PICTURE_TOO_LARGE);
    const bytes = Buffer.from(data, 'base64');
    // Only exact base64 comes back the same; anything the decoder skipped or guessed at is damage.
    if (bytes.toString('base64') !== data) throw new HttpError(400, PICTURE_DAMAGED);
    if (bytes.length > MAX_PICTURE_BYTES) throw new HttpError(400, PICTURE_TOO_LARGE);
    const mime = pictureType(bytes);
    if (!mime) throw new HttpError(400, PICTURE_DAMAGED);
    // The name is shown as the picture's label only; it is never a file name.
    out.set(id, { mime, name: typeof name === 'string' ? name.split(/[\\/]/).pop()!.slice(0, 200) : '', bytes });
  }
  return out;
}
