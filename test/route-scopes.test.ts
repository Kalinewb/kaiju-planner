import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDb } from '../server/db.ts';
import { Store } from '../server/store.ts';
import { Auth, LoginLimiter, tokenMay, scopeNeeded, TOKEN_SCOPES } from '../server/auth.ts';
import { createApp } from '../server/app.ts';

const temps: string[] = [];
const tempDir = (prefix: string) => { const d = mkdtempSync(join(tmpdir(), prefix)); temps.push(d); return d; };
after(() => { for (const d of temps) rmSync(d, { recursive: true, force: true }); });

type Scope = (typeof TOKEN_SCOPES)[number];
type Route = { method: string; path: string };

// One row per real route: the weakest token level that may call it, written down from today's behaviour.
// A new route fails this test until it gets a row here, which forces a decision about its power level.
const D: Scope = 'drafts', M: Scope = 'manager', A: Scope = 'admin', F: Scope = 'full';
const TABLE: [string, string, Scope][] = [
  ['GET', '/api/health', D],
  ['GET', '/mcp/server.ts', D],
  ['GET', '/api/auth/status', F],
  ['POST', '/api/auth/login', F],
  ['POST', '/api/auth/logout', F],
  ['POST', '/api/auth/change-password', F],
  ['GET', '/api/whoami', D],
  ['GET', '/api/kinds', D],
  ['GET', '/api/page-elements', D],
  ['GET', '/api/entities', D],
  ['POST', '/api/entities', D],
  ['GET', '/api/entities/:id', D],
  ['PATCH', '/api/entities/:id', D],
  ['POST', '/api/entities/:id/status', M],
  ['GET', '/api/entities/:id/comments', D],
  ['POST', '/api/entities/:id/comments', M],
  ['DELETE', '/api/comments/:id', A],
  ['PATCH', '/api/comments/:id', M],
  ['GET', '/api/projects/:id/comment-counts', D],
  ['POST', '/api/entities/:id/approve', A],
  ['POST', '/api/entities/:id/turn-down-edit', A],
  ['GET', '/api/entities/:id/turned-down', D],
  ['DELETE', '/api/entities/:id', M],
  ['GET', '/api/trash', D],
  ['POST', '/api/trash/:id/restore', M],
  ['DELETE', '/api/trash/:id', A],
  ['POST', '/api/trash/empty', A],
  ['POST', '/api/reorder', A],
  ['GET', '/api/overview', D],
  ['GET', '/api/projects/:id/summary', D],
  ['GET', '/api/projects/:id/links', D],
  ['GET', '/api/projects/:id/history', D],
  ['GET', '/api/history', D],
  ['POST', '/api/links', D],
  ['POST', '/api/bulk', D],
  ['POST', '/api/files', D],
  ['GET', '/api/files/:id', D],
  ['GET', '/api/entities/:id/design-spec', D],
  ['GET', '/api/projects/:id/issues', D],
  ['GET', '/api/projects/:id/issues-brief', D],
  ['GET', '/api/entities/:id/issue-brief', D],
  ['GET', '/api/projects/:id/attention', D],
  ['POST', '/api/projects/:id/approve-many', A],
  ['GET', '/api/projects/:id/snapshot', D],
  ['GET', '/api/tokens', F],
  ['GET', '/api/tokens/connector', F],
  ['POST', '/api/tokens', F],
  ['DELETE', '/api/tokens/:id', F],
  ['POST', '/api/links/:id/confirm', A],
  ['DELETE', '/api/links/:id', A],
  ['GET', '/api/entities/:id/brief', D],
  ['GET', '/api/export', D],
  ['POST', '/api/import', A],
  ['GET', '/api/experimental', D],
  ['GET', '/api/ideas', D],
  ['POST', '/api/experimental', A],
  ['GET', '/api/daily-copies', D], // its handler refuses every token (daily-copies-routes.test.ts)
  ['GET', '/api/daily-copies/:name/projects', D], // its handler refuses every token (daily-copies-routes.test.ts)
  ['POST', '/api/daily-copies/:name/restore', A], // its handler refuses every token (daily-copies-routes.test.ts)
  ['GET', '/api/room', D], // its handler refuses every token (room-routes.test.ts)
  ['GET', '/api/old-copies', D], // its handler refuses every token (room-routes.test.ts)
  ['POST', '/api/old-copies/remove', A], // its handler refuses every token (room-remove.test.ts)
  ['GET', '/api/projects/:id/chat', D],
  ['POST', '/api/projects/:id/chat/seen', A],
  ['POST', '/api/entities/:id/answer', A],
  ['POST', '/api/comments/:id/mark', A],
  ['POST', '/api/projects/:id/team-report', A],
  ['GET', '/api/projects/:id/team', D],
  ['POST', '/api/projects/:id/loop-usage', A],
  ['GET', '/api/projects/:id/loop-usage', D],
  ['POST', '/api/projects/:id/team-activity', A],
  ['GET', '/api/projects/:id/team-activity', D],
  ['GET', '/api/ai/status', A],
  ['POST', '/api/ai/settings', A],
  ['GET', '/api/ai/chat/:pid', A],
  ['DELETE', '/api/ai/chat/:pid', A],
  ['POST', '/api/ai/chat', A],
  ['POST', '/api/ai/suggest-links', A],
  ['POST', '/api/ai/accept-feature', A],
];

const sample = (path: string) => path.replace(/:[A-Za-z]+/g, 'sample1');
// Middleware entries (method ALL, or a '*' path) are not routes a person calls.
const isRealRoute = (r: Route) => r.method !== 'ALL' && !r.path.includes('*');
const key = (r: Route) => `${r.method} ${r.path}`;

/** Compares a route list to the table and returns one plain line per problem, each naming the route. */
function check(routes: Route[], table: [string, string, Scope][] = TABLE): string[] {
  const problems: string[] = [];
  const rows = new Map(table.map(([m, p, s]) => [`${m} ${p}`, s]));
  const seen = new Set<string>();
  for (const r of routes.filter(isRealRoute)) {
    const k = key(r);
    if (seen.has(k)) continue; // Hono lists a route twice when it has extra middleware.
    seen.add(k);
    const min = rows.get(k);
    if (!min) { problems.push(`${k} is a route with no row in the table: state its token level`); continue; }
    const p = sample(r.path);
    const needed = scopeNeeded(r.method, p);
    if (needed !== min) problems.push(`${k}: table says ${min}, scopeNeeded says ${needed}`);
    for (const s of TOKEN_SCOPES) {
      const want = TOKEN_SCOPES.indexOf(s) >= TOKEN_SCOPES.indexOf(min);
      if (tokenMay(s, r.method, p) !== want) problems.push(`${k}: tokenMay(${s}) is ${!want}, table says ${min}`);
    }
  }
  for (const k of rows.keys()) if (!seen.has(k)) problems.push(`${k} is in the table but no route matches it`);
  return problems;
}

function appRoutes(): Route[] {
  const db = openDb(':memory:');
  const app = createApp({ store: new Store(db), auth: new Auth(db), trustProxy: true, limiter: new LoginLimiter(), filesDir: join(tempDir('kaiju-route-scopes-'), 'files') });
  return app.routes.map((r) => ({ method: r.method, path: r.path }));
}

test('every route is in the table and the table agrees with tokenMay and scopeNeeded', () => {
  assert.deepEqual(check(appRoutes()), []);
});

test('the table has no duplicate rows', () => {
  const keys = TABLE.map(([m, p]) => `${m} ${p}`);
  assert.equal(new Set(keys).size, keys.length);
});

test('the check fails with the route name when a route is missing from the table', () => {
  const problems = check([...appRoutes(), { method: 'POST', path: '/api/brand-new/:id' }]);
  assert.equal(problems.length, 1);
  assert.match(problems[0], /POST \/api\/brand-new\/:id/);
});

test('the check fails when a table row matches no route, or a level is wrong', () => {
  assert.match(check(appRoutes().filter((r) => r.path !== '/api/whoami')).join('\n'), /GET \/api\/whoami is in the table but no route matches/);
  const wrong = TABLE.map(([m, p, s]) => (p === '/api/export' ? [m, p, A] : [m, p, s])) as [string, string, Scope][];
  assert.match(check(appRoutes(), wrong).join('\n'), /GET \/api\/export: table says admin/);
});
