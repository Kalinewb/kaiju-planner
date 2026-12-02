import { serve } from '@hono/node-server';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { openDataOrStop } from './db.ts';
import { Store } from './store.ts';
import { Auth, DEFAULT_SESSION_DAYS, sessionDaysNotice } from './auth.ts';
import { createApp } from './app.ts';
import { safetyCopy as copyBeforeImport } from './backup.ts';
import { PASSWORD_HELP_TEXT } from '../shared/passwordHelp.ts';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const dataDir = resolve(process.env.KAIJU_DATA ?? join(root, 'data'));
// Keeps a copy in data/pre-update-copies/ first when this code has not opened the data before.
const db = openDataOrStop(dataDir, 'Kaiju did not start', 'start Kaiju again');

const filesDir = join(dataDir, 'files');

/** The copy kept before an import (database and uploaded pictures); returns the database copy's path. */
export const safetyCopy = (): string => copyBeforeImport(db, dataDir, filesDir);

function runningCommit(): string {
  if (process.env.KAIJU_COMMIT) return process.env.KAIJU_COMMIT;
  try { return execFileSync('git', ['-c', `safe.directory=${root}`, '-C', root, 'rev-parse', 'HEAD'], { encoding: 'utf8', timeout: 5000 }).trim(); } catch { return 'unknown'; }
}
const version: string = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version ?? 'unknown';

const store = new Store(db);
const auth = new Auth(db, Number(process.env.KAIJU_SESSION_DAYS ?? DEFAULT_SESSION_DAYS));
const sessionNotice = sessionDaysNotice(process.env.KAIJU_SESSION_DAYS);
if (sessionNotice) console.warn(sessionNotice);
const app = createApp({ store, auth, trustedProxies: (process.env.KAIJU_TRUSTED_PROXIES ?? '').split(',').map((x) => x.trim().replace(/^::ffff:/, '')).filter(Boolean), webDir: join(root, 'dist', 'web'), filesDir, safetyCopy, version, commit: runningCommit() });

const port = Number(process.env.PORT ?? 3210);
const host = process.env.HOST ?? '0.0.0.0';
serve({ fetch: app.fetch, port, hostname: host }, () => {
  console.log(`Kaiju Planner listening on http://${host}:${port}`);
  if (!auth.hasPassword()) console.warn(`No password is set yet. To choose one:\n${PASSWORD_HELP_TEXT}`);
});
