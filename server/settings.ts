// The settings table: one text value per key. A key that was never saved reads as undefined.
import type { DatabaseSync } from 'node:sqlite';

export const getS = (db: DatabaseSync, k: string) => (db.prepare('SELECT value FROM settings WHERE key=?').get(k) as { value: string } | undefined)?.value;
export const setS = (db: DatabaseSync, k: string, v: string) => db.prepare('INSERT INTO settings (key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(k, v);
export const delS = (db: DatabaseSync, k: string) => db.prepare('DELETE FROM settings WHERE key=?').run(k);
