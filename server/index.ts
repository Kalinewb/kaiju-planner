import { serve } from '@hono/node-server';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { existsSync, readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { openDataOrStop, details } from './db.ts';
import { listenProblem, portFrom, UNEXPECTED } from './start-errors.ts';
import { Store } from './store.ts';
import { Auth, DEFAULT_SESSION_DAYS, sessionDaysNotice } from './auth.ts';
import { createApp } from './app.ts';
import { safetyCopy as copyBeforeImport } from './backup.ts';
import { dailyCopies } from './daily-copies.ts';
import { roomReader } from './room.ts';
import { PASSWORD_HELP_TEXT } from '../shared/passwordHelp.ts';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const dataDir = resolve(process.env.KAIJU_DATA ?? join(root, 'data'));
// Keeps a copy in data/pre-update-copies/ first when this code has not opened the data before.
const db = openDataOrStop(dataDir, 'Kaiju did not start', 'start Kaiju again');

/** Says in plain words why Kaiju could not start, without a stack trace, and ends the program. */
function stop(problem: string, e: unknown): never {
  console.error(problem);
  console.error(details(e));
  process.exit(1);
}
// Anything not foreseen while starting. Removed once Kaiju listens, so later errors behave as before.
const unexpected = (e: unknown) => stop(UNEXPECTED, e);
process.on('uncaughtException', unexpected);

const filesDir = join(dataDir, 'files');

/** The copy kept before an import (database and uploaded pictures); returns the database copy's path. */
export const safetyCopy = (): string => copyBeforeImport(db, dataDir, filesDir);

function runningCommit(): string {
  if (process.env.KAIJU_COMMIT) return process.env.KAIJU_COMMIT;
  // A ZIP download has no .git: running git would print its error, may ask a Mac to install tools,
  // and inside someone else's repository would report their commit.
  if (!existsSync(join(root, '.git'))) return 'unknown';
  try { return execFileSync('git', ['-c', `safe.directory=${root}`, '-C', root, 'rev-parse', 'HEAD'], { encoding: 'utf8', timeout: 5000, stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch { return 'unknown'; }
}
const version: string = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version ?? 'unknown';

const store = new Store(db);
const auth = new Auth(db, Number(process.env.KAIJU_SESSION_DAYS ?? DEFAULT_SESSION_DAYS));
const sessionNotice = sessionDaysNotice(process.env.KAIJU_SESSION_DAYS);
if (sessionNotice) console.warn(sessionNotice);
const copies = dailyCopies({ db, dataDir });
const app = createApp({ store, auth, trustedProxies: (process.env.KAIJU_TRUSTED_PROXIES ?? '').split(',').map((x) => x.trim().replace(/^::ffff:/, '')).filter(Boolean), webDir: join(root, 'dist', 'web'), filesDir, safetyCopy, dailyCopies: copies, room: roomReader({ dataDir }), version, commit: runningCommit() });

const port = portFrom(process.env.PORT);
const host = process.env.HOST ?? '0.0.0.0';
if (port === null) stop(listenProblem('ERR_SOCKET_BAD_PORT', host, NaN), new Error(`PORT is "${process.env.PORT}"`));
const cannotListen = (e: NodeJS.ErrnoException) => stop(listenProblem(e.code, host, port), e);
const server = serve({ fetch: app.fetch, port, hostname: host }, () => {
  server.off('error', cannotListen);
  process.off('uncaughtException', unexpected);
  console.log(`Kaiju Planner listening on http://${host}:${port}`);
  if (!auth.hasPassword()) console.warn(`No password is set yet. To choose one:\n${PASSWORD_HELP_TEXT}`);
  // Does nothing while the Daily safety copies switch is off. unref: the timer never keeps the planner running.
  void copies.run();
  setInterval(() => void copies.run(), 60 * 60_000).unref();
});
server.once('error', cannotListen);
