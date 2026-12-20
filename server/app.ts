import { Hono } from 'hono';
import type { Context } from 'hono';
import { getCookie, setCookie, deleteCookie } from 'hono/cookie';
import { bodyLimit } from 'hono/body-limit';
import { compress } from 'hono/compress';
import { serveStatic } from '@hono/node-server/serve-static';
import { getConnInfo } from '@hono/node-server/conninfo';
import { readFileSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { randomUUID, createHash } from 'node:crypto';
import { join, relative } from 'node:path';
import { noteConnector, oldConnectors, forgetConnector } from './connector.ts';
import { Auth, ApiTokens, LoginLimiter, isPrivateIp, MIN_PASSWORD, tokenMay, scopeNeeded } from './auth.ts';
import { BUSY_WORDS, isBusy } from './db.ts';
import { bulkImport } from './bulk.ts';
import { ignoredFields } from '../shared/fieldNames.ts';
import type { IgnoredField } from '../shared/fieldNames.ts';
import { MAX_PICTURE_BYTES, PICTURE_ID, pictureType, MISSING_PICTURES_HEADER, picturesWithMissing, readPictures, screenshotsWithoutPicture } from './pictures.ts';
import { Store, HttpError, attribution, checkImportFile, COMMENT_NOT_FOUND, LINK_ENDS_NEEDED, NOT_FOUND_EXTRA } from './store.ts';
import { buildBrief } from '../shared/brief.ts';
import { KINDS, SEVERITIES, ISSUE_OPEN, ISSUE_RETEST, ISSUE_CLOSED, ISSUE_OWNER_ONLY } from '../shared/schema.ts';
import type { Entity } from '../shared/schema.ts';
import { buildIssueBrief } from '../shared/issue-brief.ts';
import { pictureCounts } from '../shared/issue-pictures.ts';
import { buildDesignSpec, pageElementTypes, parseElements, specPage } from '../shared/uikit.ts';
import { descendantIds, pathTo } from '../shared/tree.ts';
import { parseItems } from '../shared/qa-items.ts';
import { CONNECTOR_HEADER, CONNECTOR_PATH, CONNECTOR_REVISION } from '../shared/connect.ts';
import { aiStatus, saveAiSettings, chat, chatHistory, clearChat, suggestLinks, acceptProposal } from './ai.ts';
import type { FetchLike } from './ai.ts';
import { COPIES_OWNER_ONLY } from './daily-copies.ts';
import { ROOM_NOT_AVAILABLE, ROOM_OFF, ROOM_OWNER_ONLY, ROOM_REMOVE_NAMES, ROOM_REMOVE_NOT_AVAILABLE, ROOM_REMOVE_OFF, ROOM_REMOVE_OWNER_ONLY } from './room.ts';
import type { RoomReader } from './room.ts';
import { asOn } from '../shared/copy-day.ts';
import type { DailyCopies } from './daily-copies.ts';
import type { DatabaseSync } from 'node:sqlite';
import { experimentalSettings, saveExperimentalSettings, chatIsOn, keepMineIsOn, commentEditIsOn, ideaRepliesOn, issuePicturesOn, plannerRoomOn } from './experimental.ts';
import { ideasList } from './ideas.ts';
import { chatFeed, markChatSeen, answerQuestion, markChatMessage, CHAT_OWNER_ONLY, MARK_OWNER_ONLY, MARK_HISTORY } from './chat.ts';
import { saveTeamReport, latestTeamReport, saveLoopUsage, latestLoopUsage, saveTeamActivity, latestTeamActivity } from './team.ts';
import { TEAM_REPORT_MAX_BYTES, TEAM_REPORT_HISTORY } from '../shared/teamReport.ts';
import { LOOP_USAGE_MAX_BYTES } from '../shared/loopUsage.ts';
import { TEAM_ACTIVITY_MAX_BYTES } from '../shared/teamActivity.ts';
import { IMPORT_MAX_BYTES, IMPORT_MAX_MB } from '../shared/importLimit.ts';

export interface AppOptions {
  store: Store;
  auth: Auth;
  trustProxy?: boolean;        // trust forwarded headers from everyone (tests only)
  trustedProxies?: string[];   // trust forwarded headers only when the connection comes from one of these addresses
  webDir?: string;
  limiter?: LoginLimiter;
  fetchImpl?: FetchLike;        // how the server talks to Claude (replaced in tests)
  filesDir?: string;            // where uploaded screenshots are kept
  safetyCopy?: () => string; // copies the database and uploads without overwriting, returns the database copy's path; throws to stop an import
  dailyCopies?: DailyCopies;    // the copy made every day while its experimental switch is on
  room?: RoomReader;            // reads the free room and the old copies while "Room on your planner" is on
  version?: string;             // app version shown by /api/health
  commit?: string;              // the code commit that is running, shown by /api/health
}


// Why a comment was not corrected (experimental "Let assistants correct their own comments"). Each says what to do instead.
const COMMENT_EDIT_OFF = 'Correcting comments is turned off in this planner, so nothing was changed. The owner can turn it on in the app: Settings, Experimental, "Let assistants correct their own comments". Until then, add a new comment with the correction.';
const COMMENT_EDIT_OWNER = 'Only an assistant can correct a comment, and only one it wrote itself, so nothing was changed. To change your own comment, delete it and add a new one.';
const COMMENT_EDIT_NO_TOKEN = 'This comment cannot be corrected, so nothing was changed. It was written by the owner, or before the planner kept track of which access token wrote each comment. Add a new comment with the correction instead.';
const COMMENT_EDIT_NOT_YOURS = 'This comment was written with a different access token, and a token can correct only the comments it wrote itself, so nothing was changed. Add a new comment with the correction instead.';

const COOKIE = 'kaiju_session';
const CONNECTOR_FILE = new URL('../mcp/server.ts', import.meta.url);
const tokenPwKey = (id: string) => `pw-token:${id}`; // wrong current passwords sent with one token
const ipPwKey = (ip: string) => `pw-ip:${ip}`;       // ... and from one address, whatever the token
// Wrong current passwords sent from one signed-in browser, keyed by a hash of its login cookie (never the cookie itself,
// so the limiter's memory holds nothing that could log anyone in). A stolen login cannot guess the password freely.
const sessionPwKey = (cookie: string) => `pw-session:${createHash('sha256').update(cookie).digest('hex')}`;
const badTokenKey = (ip: string) => `bad-token:${ip}`; // unknown or revoked tokens from one address (the login counts on the bare address)
// An address that sends no unknown or revoked token for this long has its bad-token count forgotten, so one old,
// stopped mistake does not make the next lockout longer. Only the bad-token count fades; the login counts do not.
const BAD_TOKEN_QUIET_MS = 24 * 60 * 60_000;
// Wrong current passwords sent with a token: each token has 5 free tries, like login. The address has 15, looser
// than login's 5 on purpose: several agents (Claude Code sessions, the build loops) usually share one address, and
// each already has its own 5, so a cap of 5 would let one mistaken agent lock every other agent out of the password.
// The 15 still holds however many tokens are made: every wrong try from the address counts, fresh tokens included,
// and past 15 the lockout doubles up to one hour, as login's does.
const TOKEN_PW_FREE = 5;
const ADDRESS_PW_FREE = 15;
const SESSION_PW_FREE = 5; // wrong current passwords from one signed-in browser, like the login page

/** Fields an agent wrote are labelled as Claude's text. */
const aiProv = (data: Record<string, unknown>) => Object.fromEntries(Object.entries(data).filter(([k, v]) => typeof v === 'string' && v !== '' && k !== 'origin').map(([k]) => [k, 'ai' as const]));

/** Claude is named as the writer only of fields whose text really differs from what is saved: sending the owner's words back unchanged leaves them the owner's. */
const aiChanged = (before: Record<string, unknown>, data: Record<string, unknown>) =>
  Object.fromEntries(Object.keys(data).filter((k) => (Object.hasOwn(before, k) ? before[k] ?? '' : '') !== data[k]).map((k) => [k, 'ai' as const]));

/** The wait left on a lockout, rounded up to whole minutes: "1 minute", "4 minutes". */
function minutesLeft(seconds: number): string {
  const n = Math.ceil(seconds / 60);
  return n === 1 ? '1 minute' : `${n} minutes`;
}

/** `?offset=N` on a history route skips the newest N entries, so Recent activity can page back. Left out, nothing changes. */
function historyOffset(raw: string | undefined): number | undefined {
  if (raw === undefined) return undefined;
  if (!/^\d{1,9}$/.test(raw)) throw new HttpError(400, 'The offset must be a whole number, 0 or more. Leave it out to get the newest entries.');
  return Number(raw);
}

/**
 * `?since=TIME` on a project's history route lists only the changes after that time, oldest first. A time that is
 * not a date and time is a plain 400. Left out, nothing changes. Returned as the ISO text the history stores.
 */
function historySince(raw: string | undefined): string | undefined {
  if (raw === undefined) return undefined;
  const ms = raw.length <= 64 && /^\d{4}-\d{2}-\d{2}/.test(raw) ? Date.parse(raw) : NaN;
  if (Number.isNaN(ms)) throw new HttpError(400, 'The time after "since" is not a date and time. Write it like 2026-11-30T22:40:00Z, or leave "since" out to get the newest changes.');
  return new Date(ms).toISOString();
}

/**
 * Writes that get no history line. A build loop sends loop-usage every few minutes and team-activity as often as every
 * 30 seconds, so lines for them would bury everything else. Suggesting relationships saves nothing, but it waits for Claude, and another request's write in that time would
 * count as its own (total_changes() covers the whole database connection).
 */
const NO_HISTORY = /^\/api\/(projects\/[^/]+\/(loop-usage|team-activity)|ai\/suggest-links)$/;

/** Plain words for a token's change that the store does not describe itself. */
function tokenAction(method: string, path: string): string {
  const known: [string, RegExp, string][] = [
    ['POST', /^\/api\/auth\/change-password$/, 'Changed the password'],
    ['POST', /^\/api\/tokens$/, 'Created an access token'],
    ['DELETE', /^\/api\/tokens\/[^/]+$/, 'Revoked an access token'],
    ['POST', /^\/api\/ai\/settings$/, 'Changed the Claude assistant settings'],
    ['POST', /^\/api\/experimental$/, 'Changed the experimental settings'],
    ['POST', /^\/api\/projects\/[^/]+\/team-report$/, TEAM_REPORT_HISTORY],
    ['POST', /^\/api\/trash\/empty$/, 'Emptied the trash (permanently)'],
    ['DELETE', /^\/api\/trash\/[^/]+$/, 'Permanently deleted one item from the trash'],
    ['POST', /^\/api\/reorder$/, 'Changed the order of items'],
    ['POST', /^\/api\/files$/, 'Uploaded a picture'],
    ['POST', /^\/api\/ai\/chat$/, 'Asked the Claude assistant'],
    ['DELETE', /^\/api\/ai\/chat\/[^/]+$/, 'Cleared the Claude assistant chat'],
    ['POST', /^\/api\/comments\/[^/]+\/mark$/, MARK_HISTORY],
  ];
  return known.find(([m, re]) => m === method && re.test(path))?.[2] ?? 'Made a change with an access token';
}

// The request body, which must be a JSON object. Anything else is the caller's mistake (400), not a server fault.
async function jsonObject(c: Context<any>): Promise<any> {
  const b: unknown = await c.req.json().catch(() => null);
  if (!b || typeof b !== 'object' || Array.isArray(b)) throw new HttpError(400, 'The request was not valid JSON. Send a JSON object.');
  return b;
}

/** The saved record, plus "ignored_fields" when the request named fields it does not have (their text was not saved). */
function withIgnored(e: Entity, sent: unknown): Entity & { ignored_fields?: IgnoredField[] } {
  const ignored = ignoredFields(e.kind, sent);
  return ignored.length ? { ...e, ignored_fields: ignored } : e;
}

export function createApp(o: AppOptions) {
  const { store, auth } = o;
  const limiter = o.limiter ?? new LoginLimiter();
  // When each address last sent an unknown or revoked token (counted or refused), by its bad-token key. Every try
  // moves the key to the end, so the map stays oldest first and the stale ones are cut from the front.
  const badTokenSeen = new Map<string, number>();
  const noteBadToken = (key: string) => {
    const now = limiter.now();
    const stale = (seen: number) => now - seen >= BAD_TOKEN_QUIET_MS;
    for (const [k, seen] of badTokenSeen) { // forget every address that has been quiet for a day, so neither map grows without limit
      if (!stale(seen)) break;
      limiter.ok(k); badTokenSeen.delete(k);
    }
    const seen = badTokenSeen.get(key); // in case the clock went backwards and the order is off
    if (seen !== undefined && stale(seen)) limiter.ok(key);
    badTokenSeen.delete(key); badTokenSeen.set(key, now); // this try restarts the quiet day, refused or not
  };
  const tokens = new ApiTokens(store.db);
  // Which sign-in made each access token, by token id: the hashed login key (sessionPwKey), never the login cookie.
  // A token made by a token gets the same sign-in. Wrong current passwords sent with the token also count against that
  // sign-in, so a signed-in browser cannot win extra guesses by making tokens. Kept in memory like the limiter itself:
  // after a restart, older tokens are counted only by themselves and their address, as the limiter's counts are gone too.
  const tokenSignIn = new Map<string, string>();
  // principal: 'owner' = you, or an admin/full token acting with your powers; 'claude' = a drafts or manager token.
  // actor: the name written in the history and on comments. agent: the request came with an access token.
  const app = new Hono<{ Variables: { principal: 'owner' | 'claude'; scope: string; actor: string; agent: boolean; tokenId: string; tokenName: string; picture: boolean } }>();

  const socketIp = (c: Context<any>): string => {
    try { return (getConnInfo(c).remote.address ?? 'unknown').replace(/^::ffff:/, ''); } catch { return 'unknown'; }
  };
  // Forwarded headers (who really connected, was it HTTPS) are only believed from a proxy you named.
  // Otherwise anyone could type them in and dodge the login limits.
  const trusts = (c: Context<any>) => !!o.trustProxy || (o.trustedProxies ?? []).includes(socketIp(c));
  const clientIp = (c: Context<any>): string => {
    if (trusts(c)) {
      const xff = c.req.header('x-forwarded-for');
      if (xff) return xff.split(',').pop()!.trim(); // last entry = added by our proxy; earlier ones can be forged by the client
    }
    return socketIp(c);
  };
  const isHttps = (c: Context<any>) => (trusts(c) ? c.req.header('x-forwarded-proto')?.split(',')[0].trim() === 'https' : new URL(c.req.url).protocol === 'https:');

  app.use('*', async (c, next) => {
    await next();
    c.header('X-Content-Type-Options', 'nosniff');
    c.header('X-Frame-Options', 'DENY');
    c.header('Referrer-Policy', 'same-origin');
    // A picture that was served keeps the stricter sandbox policy and the private caching its route set.
    if (c.get('picture')) return;
    c.header('Content-Security-Policy', "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-ancestors 'none'");
    if (c.req.path.startsWith('/api/')) c.header('Cache-Control', 'no-store');
    // The browser must check these on every load, so a new deploy replaces the installed app's files.
    else if (c.req.path === '/sw.js' || c.req.path === '/manifest.webmanifest') c.header('Cache-Control', 'no-cache');
  });

  app.onError((err, c) => {
    if (err instanceof HttpError) return c.json({ error: err.message, ...(err.extra as object | undefined) }, err.status as 400);
    if (isBusy(err)) return c.json({ error: BUSY_WORDS }, 503);
    console.error(err);
    return c.json({ error: 'Something went wrong on the server. If it keeps happening, ask whoever set up the planner to check the server log.' }, 500);
  });

  // ---------- public status (no login; nothing but version and commit) ----------
  app.get('/api/health', (c) => c.json({ ok: true, version: o.version ?? 'unknown', commit: o.commit ?? 'unknown' }));

  // ---------- the Claude Code connector (no login) ----------
  // This repository's own mcp/server.ts: program code, no data and no secrets. The path is fixed and nothing in the
  // request chooses the file. The token never travels here; it is only given to "claude mcp add".
  app.get(CONNECTOR_PATH, (c) => c.body(readFileSync(CONNECTOR_FILE, 'utf8'), 200, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-cache' }));

  // Block cross-site writes
  app.use('/api/*', async (c, next) => {
    if (c.req.method !== 'GET' && c.req.method !== 'HEAD') {
      const origin = c.req.header('origin');
      if (origin) {
        const host = (trusts(c) && c.req.header('x-forwarded-host')) || c.req.header('host');
        // "Origin: null" (a sandboxed page, a local file, a redirect) or an Origin that is not a web address says
        // nothing about where the request came from, so it is refused like another site, not left to fail as a server fault.
        let from = '';
        try { from = new URL(origin).host; } catch { /* unreadable: refused below */ }
        if (!from || from !== host) return c.json({ error: 'Blocked: this request came from another website, so it was refused and nothing was changed. Use the planner at its own address, or ask Claude Code to use its access token.' }, 403);
      }
    }
    await next();
  });

  // ---------- auth ----------
  app.get('/api/auth/status', (c) => c.json({
    passwordSet: auth.hasPassword(),
    loggedIn: auth.validSession(getCookie(c, COOKIE)),
    minPassword: MIN_PASSWORD,
  }));

  app.post('/api/auth/login', async (c) => {
    if (!auth.hasPassword()) return c.json({ error: 'No password has been set yet. Run the set-password command on the server.' }, 503);
    const ip = clientIp(c);
    if (!isHttps(c) && !isPrivateIp(ip))
      return c.json({ error: 'Login is only allowed over HTTPS when you are not on your home network. Open the planner at its https:// address, or connect from your home network, then log in again.' }, 403);
    const wait = limiter.retryAfter(ip);
    if (wait) return c.json({ error: `Too many wrong passwords. Try again in ${minutesLeft(wait)}.` }, 429);
    const body = await jsonObject(c);
    if (typeof body.password !== 'string' || !auth.check(body.password)) {
      limiter.fail(ip);
      return c.json({ error: 'Wrong password.' }, 401);
    }
    limiter.ok(ip);
    const { token, maxAge } = auth.createSession();
    setCookie(c, COOKIE, token, { httpOnly: true, sameSite: 'Strict', secure: isHttps(c), path: '/', maxAge });
    return c.json({ ok: true });
  });

  app.post('/api/auth/logout', (c) => {
    auth.destroy(getCookie(c, COOKIE));
    deleteCookie(c, COOKIE, { path: '/' });
    return c.json({ ok: true });
  });

  // Everything below needs a login
  app.use('/api/*', async (c, next) => {
    const authz = c.req.header('authorization');
    if (authz?.startsWith('Bearer ')) {
      // Access token for Claude Code. What each power level may call is decided in one place: tokenMay() in auth.ts.
      const ip = clientIp(c);
      if (!isHttps(c) && !isPrivateIp(ip)) return c.json({ error: 'Tokens are only accepted over HTTPS when you are not on your home network. Point Claude Code at the planner\'s https:// address (Settings → Claude Code access gives the connect command).' }, 403);
      // The token is checked first: a token that verifies is never refused by a lockout (256-bit tokens cannot be
      // guessed). Unknown tokens count on their own key, so they never lock the login, and wrong passwords never
      // lock tokens. A try refused while locked does not count, as at the login. After a quiet day the count is
      // forgotten; any unknown token, refused or not, starts that day again, so the limit holds while tries continue.
      const tok = tokens.verify(authz.slice(7).trim());
      if (!tok) {
        noteBadToken(badTokenKey(ip));
        const wait = limiter.retryAfter(badTokenKey(ip));
        if (wait) return c.json({ error: `Too many unknown or revoked access tokens came from this address, so they are refused for now. Try again in ${minutesLeft(wait)}. Check the token you gave Claude Code, or make a new one in Settings → Claude Code access.` }, 429);
        limiter.fail(badTokenKey(ip));
        return c.json({ error: 'This access token is not valid. It may have been revoked or mistyped. Make a new one in Settings → Claude Code access and give it to Claude Code.' }, 401);
      }
      // Remember which connector version this token came from (an optional header; a request without it is not refused).
      // A note that cannot be saved right now must never fail the request itself.
      try { noteConnector(store.db, tok.id, c.req.header(CONNECTOR_HEADER), c.req.header('user-agent')); } catch { /* the next request tries again */ }
      const m = c.req.method; const path = c.req.path;
      if (!tokenMay(tok.scope, m, path)) {
        const need = scopeNeeded(m, path);
        const what = need === 'manager' ? 'Changing statuses, commenting, deleting and restoring need a "manager" token.'
          : need === 'admin' ? 'Approving, verifying issues, confirming relationships, briefs, settings, imports, AI team reports and deleting projects need an "admin" token.'
          : 'Changing the password and creating, listing or revoking tokens need a "full" token.';
        return c.json({ error: `This token cannot do that. It has the "${tok.scope}" power level and this needs "${need}". ${what} The owner can create a stronger token in Settings, or do it in the app.`, needs_scope: need, token_scope: tok.scope }, 403);
      }
      // admin and full act with the owner's powers; drafts and manager stay on the restricted Claude paths
      c.set('principal', tok.scope === 'admin' || tok.scope === 'full' ? 'owner' : 'claude');
      c.set('scope', tok.scope); c.set('actor', 'Claude Code'); c.set('agent', true); c.set('tokenId', tok.id); c.set('tokenName', tok.name);
      // Everything this request writes to the history names the token. A write that the store does not log by
      // itself (settings, tokens, trash, uploads) still gets one plain entry, so the owner can see what an agent did.
      const ctx = { actor: 'Claude Code', via: `${tok.name} (${tok.scope} token)`, logged: 0, tokenId: tok.id };
      const changes = () => (store.db.prepare('SELECT total_changes() AS n').get() as { n: number }).n;
      return attribution.run(ctx, async () => {
        const before = changes();
        await next();
        if (m !== 'GET' && m !== 'HEAD' && c.res.status < 400 && ctx.logged === 0 && !NO_HISTORY.test(path) && changes() !== before)
          store.log(null, null, null, 'token', tokenAction(m, path), 'Claude Code');
      });
    }
    if (!auth.validSession(getCookie(c, COOKIE))) return c.json({ error: 'Please log in.' }, 401);
    c.set('principal', 'owner'); c.set('actor', 'You'); c.set('agent', false);
    await next();
  });

  app.post('/api/auth/change-password', async (c) => {
    const b = await jsonObject(c);
    const agent = c.get('agent');
    // Wrong guesses through a token count against that token AND the address it comes from (see ADDRESS_PW_FREE).
    // New tokens therefore do not buy new guesses. A try refused here while locked does not count.
    const tokenKey = agent ? tokenPwKey(c.get('tokenId')) : '';
    const addressKey = agent ? ipPwKey(clientIp(c)) : '';
    // A signed-in browser counts on its own login: 5 free tries, then the same doubling lockout as the login page.
    // The middleware above has already checked that this cookie is a valid login.
    // A token's tries also count against the sign-in that made it (5 free tries in all, shared with that browser).
    const sessionKey = agent ? tokenSignIn.get(c.get('tokenId')) ?? '' : sessionPwKey(getCookie(c, COOKIE) ?? '');
    if (agent) {
      const wait = Math.max(limiter.retryAfter(tokenKey), limiter.retryAfter(addressKey)) || (sessionKey ? limiter.retryAfter(sessionKey) : 0);
      if (wait) return c.json({ error: `Too many wrong passwords. Try again in ${minutesLeft(wait)}.` }, 429);
    } else {
      const wait = limiter.retryAfter(sessionKey);
      if (wait) return c.json({ error: `Too many wrong passwords. Try again in ${minutesLeft(wait)}.` }, 429);
    }
    if (typeof b.current !== 'string' || !auth.check(b.current)) {
      if (agent) { limiter.fail(tokenKey, TOKEN_PW_FREE); limiter.fail(addressKey, ADDRESS_PW_FREE, c.get('tokenId')); }
      if (sessionKey) limiter.fail(sessionKey, SESSION_PW_FREE);
      return c.json({ error: 'Your current password is wrong.' }, 401);
    }
    // The right current password proves whoever sent it knows it: start this token and this address afresh, as a
    // right login does, and the sign-in that made this token. Other tokens keep their own counts. In a browser, only
    // this login's count is cleared.
    if (agent) { limiter.ok(tokenKey); limiter.ok(addressKey); }
    if (sessionKey) limiter.ok(sessionKey);
    if (typeof b.next !== 'string' || b.next.length < MIN_PASSWORD) return c.json({ error: `The new password must be at least ${MIN_PASSWORD} characters.` }, 400);
    auth.setPassword(b.next);
    if (agent) return c.json({ ok: true }); // a token gets no login cookie; you log in again with the new password
    const { token, maxAge } = auth.createSession();
    setCookie(c, COOKIE, token, { httpOnly: true, sameSite: 'Strict', secure: isHttps(c), path: '/', maxAge });
    return c.json({ ok: true });
  });

  // Who is asking: lets an agent see its own power level before it tries something. Never shows the token itself.
  // team_page ('on' or 'off') says whether the experimental AI team page is on, so a session knows before it tries
  // kaiju_send_team_report, which is refused while the page is off.
  app.get('/api/whoami', (c) => {
    const team_page = experimentalSettings(store.db).team_page ? 'on' : 'off';
    return c.json(c.get('agent')
      ? { via: 'token', name: c.get('tokenName'), scope: c.get('scope'), team_page }
      : { via: 'login', name: 'You', scope: 'owner', team_page });
  });

  // ---------- records ----------
  // "data" holds the fields. Text, a number, true/false or a list there (a stringified object, say) would be spread into
  // meaningless keys and save nothing, while the answer said "saved". Refuse it before anything is created or changed.
  const requireDataObject = (b: Record<string, any>) => {
    const d = b.data;
    if (d === undefined || d === null || (typeof d === 'object' && !Array.isArray(d))) return;
    throw new HttpError(400, 'The fields must be sent in "data" as an object, for example {"name": "Export"}, not as text, a number or a list. Nothing was saved. Send them again as an object.');
  };
  // Recording QA results (a check's pass, fail or skip, and the past runs) needs a "manager" token, as in bulk import
  // (server/bulk.ts). A drafts token, or one with a level the planner does not know, may still make a checklist and add,
  // reword or reorder checks: each new check starts as not tested and each existing one (matched by its id) keeps its
  // result. Checks or runs that are not valid are left to the store, which answers with its own plain 400.
  const assertMayRecordQa = (scope: string, before: Record<string, string>, data: Record<string, unknown>) => {
    if (scope === 'manager') return;
    const read = (v: unknown) => { try { return typeof v === 'string' ? parseItems(v) : []; } catch { return []; } };
    const had = new Map(read(before.items).map((i) => [i.id, i.state]));
    const results = read(data.items).some((i) => i.state !== (had.get(i.id) ?? 'todo'));
    const noRuns = (v: unknown) => v === undefined || v === '' || v === '[]';
    const runs = typeof data.runs === 'string' && data.runs !== (before.runs ?? '') && !(noRuns(data.runs) && noRuns(before.runs));
    if (!results && !runs) return;
    const level = scope.slice(0, 20);
    throw new HttpError(403, `This token cannot record QA results. It has the "${level}" power level and marking a check as pass, fail or skip, or changing the past runs, needs "manager". Nothing was saved. This token can still add, reword or reorder checks: send each check with the result it already has, and new checks as not tested. The owner can create a stronger token in Settings, or record the results in the app.`, { needs_scope: 'manager', token_scope: scope });
  };
  app.get('/api/kinds', (c) => c.json(KINDS));
  app.get('/api/page-elements', (c) => c.json(pageElementTypes()));
  /**
   * A token that retries must not add the same task twice: an unfinished task with the same name (trimmed, any capitals)
   * under the same feature is refused, and the answer names it. Finished, rejected and deleted tasks do not count, and a
   * task with no feature is not compared. The signed-in owner is not held to this.
   */
  const refuseTaskTwice = (b: Record<string, any>) => {
    const name = typeof b.data?.name === 'string' ? b.data.name.trim().toLowerCase() : '';
    const feature = typeof b.data?.feature_id === 'string' ? b.data.feature_id : '';
    if (!name || !feature || typeof b.project_id !== 'string') return;
    const same = store.list({ project_id: b.project_id, kind: 'task' })
      .find((t) => t.data.feature_id === feature && t.status !== 'Completed' && t.status !== 'Rejected' && String(t.data.name ?? '').trim().toLowerCase() === name);
    if (same) throw new HttpError(409, `This task already exists under that feature (id ${same.id}, "${same.title}", status ${same.status}), so nothing was saved. To change it, use kaiju_update_item with that id.`, { id: same.id, existing_id: same.id });
  };
  app.get('/api/entities', (c) => c.json(store.list({ project_id: c.req.query('project'), kind: c.req.query('kind'), q: c.req.query('q') })));
  app.post('/api/entities', async (c) => {
    const b = await jsonObject(c);
    requireDataObject(b);
    if (c.get('agent') && b.kind === 'task') refuseTaskTwice(b);
    if (c.get('principal') === 'claude') {
      if (b.kind === 'brief') throw new HttpError(403, `Briefs are made and approved in the app (or with an "admin" or "full" token; this one is "${c.get('scope')}").`, { needs_scope: 'admin', token_scope: c.get('scope') });
      const data: Record<string, unknown> = { ...(b.data ?? {}) };
      delete data.original_input;
      if (b.kind === 'qa') assertMayRecordQa(c.get('scope'), {}, data);
      if (b.kind === 'feature') { data.origin = 'Imported by Claude Code'; data.original_input = ''; }
      const prov = Object.fromEntries(Object.entries(data).filter(([k, v]) => typeof v === 'string' && v !== '' && k !== 'origin').map(([k]) => [k, 'ai' as const]));
      return c.json(withIgnored(store.create({ kind: b.kind, project_id: b.project_id, data, status: b.kind === 'feature' ? 'Proposed' : undefined, flags: b.flags, prov, actor: 'Claude Code' }), b.data), 201);
    }
    if (c.get('agent')) {
      // admin/full token: your powers (any status, briefs), but what it writes is still labelled as Claude's text and
      // starts unapproved, like anything new. It becomes approved only when it is approved.
      const data: Record<string, unknown> = { ...(b.data ?? {}) };
      if (b.kind === 'feature') data.original_input = ''; // "your original words" are never written by an agent
      return c.json(withIgnored(store.create({ kind: b.kind, project_id: b.project_id, data, status: b.status, flags: b.flags, prov: aiProv(data), actor: 'Claude Code' }), b.data), 201);
    }
    return c.json(withIgnored(store.create({ kind: b.kind, project_id: b.project_id, data: b.data, status: b.status, flags: b.flags }), b.data), 201);
  });
  app.get('/api/entities/:id', (c) => {
    const e = store.get(c.req.param('id'));
    const wrote = e.kind === 'decision' ? store.authorship(e.project_id!)(e) : undefined;
    return c.json({ entity: e, revisions: store.revisions(e.id), referencedBy: e.kind === 'project' ? [] : store.referencedBy(e.id), ...(wrote ? { yours: { question: wrote.question, suggestion: wrote.suggestion } } : {}) });
  });
  app.patch('/api/entities/:id', async (c) => {
    const b = await jsonObject(c);
    // "Keep as mine" (experimental) says Claude's text is now the owner's, so every access token is refused, whatever
    // its power level. It is its own kind of save: nothing else may come with it.
    if (b.keep_mine !== undefined) {
      if (c.get('agent')) throw new HttpError(403, 'Only you can keep text written by Claude as your own, signed in to the app. Access tokens cannot. Nothing was changed.');
      if (!keepMineIsOn(store.db)) throw new HttpError(409, 'Nothing was changed. Turn on "Keep as mine" in Settings → Experimental first.');
      if (b.data !== undefined || b.flags !== undefined) throw new HttpError(400, 'Nothing was changed. Keeping text as your own cannot be sent together with other changes. Send it by itself.');
      return c.json(store.keepAsMine(c.req.param('id'), b.keep_mine, b.if_updated_at));
    }
    requireDataObject(b);
    if (c.get('principal') === 'claude') {
      const data: Record<string, unknown> = { ...(b.data ?? {}) };
      delete data.original_input; delete data.origin;
      // Like making one: a brief says whether questions are still open, so these tokens may not change any part of it.
      if (store.get(c.req.param('id')).kind === 'brief') throw new HttpError(403, `Briefs are made and approved in the app (or with an "admin" or "full" token; this one is "${c.get('scope')}").`, { needs_scope: 'admin', token_scope: c.get('scope') });
      store.assertAiMayEdit(c.req.param('id'), Object.keys(data));
      store.assertAiMayFlag(c.req.param('id'), b.flags);
      const target = store.get(c.req.param('id'));
      if (target.kind === 'qa') assertMayRecordQa(c.get('scope'), target.data, data);
      const prov = aiChanged(store.get(c.req.param('id')).data, data);
      return c.json(withIgnored(store.update(c.req.param('id'), { data, flags: b.flags, prov, actor: 'Claude Code', ifUpdatedAt: b.if_updated_at, countContents: true }), b.data));
    }
    if (c.get('agent')) {
      const data: Record<string, unknown> = { ...(b.data ?? {}) };
      delete data.original_input;
      return c.json(withIgnored(store.update(c.req.param('id'), { data, flags: b.flags, prov: aiChanged(store.get(c.req.param('id')).data, data), actor: 'Claude Code', ifUpdatedAt: b.if_updated_at, countContents: true }), b.data));
    }
    return c.json(withIgnored(store.update(c.req.param('id'), { data: b.data, flags: b.flags, ifUpdatedAt: b.if_updated_at, countContents: true }), b.data));
  });
  app.post('/api/entities/:id/status', async (c) => {
    const b = await jsonObject(c);
    if (c.get('principal') === 'claude') {
      // The owner gave this token the power to change statuses, but every change needs a stated reason.
      const target = store.get(c.req.param('id'));
      if (target.kind === 'issue' && ISSUE_OWNER_ONLY.includes(b.status)) throw new HttpError(403, `Only you can set an issue to "${b.status}" (or an "admin" or "full" token; this one is "${c.get('scope')}"). Claude can say "Fixed (needs retest)" and you verify it.`, { needs_scope: 'admin', token_scope: c.get('scope') });
      const note = typeof b.note === 'string' ? b.note.trim() : '';
      if (note.length < 3) throw new HttpError(400, 'Say why in "note" (at least 3 characters). Every status change by Claude needs a reason.');
      return c.json(store.setStatus(c.req.param('id'), b.status, true, 'Claude Code', note.slice(0, 1000), b.if_updated_at));
    }
    if (c.get('agent')) {
      // admin/full: your powers (Verified, Won't fix, Completed); a note, when given, is kept as a comment
      const note = typeof b.note === 'string' ? b.note.trim().slice(0, 1000) : '';
      return c.json(store.setStatus(c.req.param('id'), b.status, b.confirmed === true || note.length >= 3, 'Claude Code', note, b.if_updated_at));
    }
    return c.json(store.setStatus(c.req.param('id'), b.status, b.confirmed === true, 'You', '', b.if_updated_at));
  });
  app.get('/api/entities/:id/comments', (c) => { store.get(c.req.param('id')); return c.json(store.comments(c.req.param('id'))); });
  app.post('/api/entities/:id/comments', async (c) => {
    const b = await jsonObject(c);
    if (b.body != null && typeof b.body !== 'string') throw new HttpError(400, 'Write your comment as text, then send it again.');
    return c.json(store.addComment(c.req.param('id'), b.body ?? '', c.get('actor')), 201);
  });
  app.delete('/api/comments/:id', (c) => c.json({ ok: true, trash_id: store.removeComment(c.req.param('id'), c.get('actor')) }));
  // Correcting a comment (experimental, off by default). tokenMay lets manager, admin and full tokens reach this route;
  // here, a token may correct only a comment that carries its own id. You (signed in), other tokens and comments with
  // no token id (yours, and every comment from before ids were kept) are refused. The earlier text stays in the history.
  app.patch('/api/comments/:id', async (c) => {
    if (!commentEditIsOn(store.db)) throw new HttpError(403, COMMENT_EDIT_OFF, { code: 'off' });
    if (!c.get('agent')) throw new HttpError(403, COMMENT_EDIT_OWNER);
    const b = await jsonObject(c);
    if (typeof b.body !== 'string') throw new HttpError(400, 'Send the corrected comment as text in "body". Nothing was changed.');
    const r = store.commentWithToken(c.req.param('id'));
    if (!r) throw new HttpError(404, COMMENT_NOT_FOUND);
    if (!r.token_id) throw new HttpError(403, COMMENT_EDIT_NO_TOKEN);
    if (r.token_id !== c.get('tokenId')) throw new HttpError(403, COMMENT_EDIT_NOT_YOURS);
    return c.json(store.editComment(r.id, b.body));
  });
  app.get('/api/projects/:id/comment-counts', (c) => c.json(store.commentCounts(c.req.param('id'))));
  // The body is optional: `if_updated_at` names the version the caller read, and a newer one is then not approved.
  app.post('/api/entities/:id/approve', async (c) => {
    const b = await c.req.json().catch(() => null);
    return c.json(store.approve(c.req.param('id'), 'You', b?.if_updated_at));
  });
  // Like approving, owner only (or an admin or full token): drafts and manager tokens are refused in server/auth.ts.
  // As with approving, an optional `if_updated_at` in the body makes this and Delete refuse a newer version.
  app.post('/api/entities/:id/turn-down-edit', async (c) => {
    const b = await c.req.json().catch(() => null);
    return c.json(store.turnDownEdit(c.req.param('id'), c.get('actor'), b?.if_updated_at));
  });
  app.get('/api/entities/:id/turned-down', (c) => c.json(store.turnedDown(c.req.param('id'))));
  app.delete('/api/entities/:id', async (c) => {
    const id = c.req.param('id');
    const seen = (await c.req.json().catch(() => null))?.if_updated_at;
    if (c.get('principal') === 'claude') {
      // Allowed with a manager token because everything is snapshotted first and can be restored. Whole projects stay owner-only.
      if (store.get(id).kind === 'project') throw new HttpError(403, `Deleting a whole project is something only you can do (or an "admin" or "full" token; this one is "${c.get('scope')}").`, { needs_scope: 'admin', token_scope: c.get('scope') });
      const reason = (c.req.query('reason') ?? '').trim();
      if (reason.length < 3) throw new HttpError(400, 'Say why in "reason" (at least 3 characters). Every deletion by Claude needs a reason.');
      return c.json({ ok: true, trash_id: store.remove(id, true, 'Claude Code', reason.slice(0, 1000), seen) });
    }
    return c.json({ ok: true, trash_id: store.remove(id, c.req.query('force') === '1', c.get('actor'), (c.req.query('reason') ?? '').slice(0, 1000), seen) });
  });
  app.get('/api/trash', (c) => c.json(store.trash(c.req.query('project'))));
  app.post('/api/trash/:id/restore', (c) => c.json(store.restore(c.req.param('id'), c.get('actor'))));
  app.delete('/api/trash/:id', (c) => { store.purgeTrash(c.req.param('id')); return c.json({ ok: true }); });
  app.post('/api/trash/empty', (c) => { store.purgeTrash(); return c.json({ ok: true }); });
  app.post('/api/reorder', async (c) => {
    const b = await jsonObject(c);
    if (!Array.isArray(b.ids) || b.ids.some((x: unknown) => typeof x !== 'string')) throw new HttpError(400, 'Send the items in their new order as "ids", a list of record ids written as text. Nothing was moved.');
    store.reorder(b.ids);
    return c.json({ ok: true });
  });

  // ?changes=0 leaves the old and new copies of each record out of history entries: no screen shows them, and an
  // imported document would otherwise be sent again with every entry about it. Without it the answer is complete.
  const withChanges = (c: { req: { query: (k: string) => string | undefined } }) => c.req.query('changes') !== '0';
  app.get('/api/overview', (c) => c.json(store.list({ kind: 'project' }).map((p) => ({ project: p, summary: store.summary(p.id, { chat: chatIsOn(store.db), changes: withChanges(c) }) }))));
  app.get('/api/projects/:id/summary', (c) => c.json(store.summary(c.req.param('id'), { chat: chatIsOn(store.db), changes: withChanges(c) })));
  app.get('/api/projects/:id/links', (c) => c.json(store.linksWithAuthor(c.req.param('id'))));
  app.get('/api/projects/:id/history', (c) => c.json(store.history(c.req.param('id'), 200, historyOffset(c.req.query('offset')), withChanges(c), historySince(c.req.query('since')))));
  // As many as a project's history: team reports are folded into one line a day on screen and must not push your changes out.
  app.get('/api/history', (c) => c.json(store.history(null, 200, historyOffset(c.req.query('offset')), withChanges(c))));

  app.post('/api/links', async (c) => {
    const b = await jsonObject(c);
    if (typeof b.from_id !== 'string' || typeof b.to_id !== 'string') throw new HttpError(400, LINK_ENDS_NEEDED);
    if (c.get('principal') === 'claude') return c.json(store.addLink({ project_id: b.project_id, from_id: b.from_id, to_id: b.to_id, type: b.type, note: typeof b.note === 'string' ? b.note : '', source: 'ai', confirmed: false, actor: 'Claude Code' }), 201);
    // An admin or full token saves a possible relationship unless it asks for a confirmed one in so many words.
    // Connectors from before 'source' was sent leave both out, and what they suggest must not count as agreed.
    if (c.get('agent')) return c.json(store.addLink({ ...b, confirmed: b.confirmed === true, actor: c.get('actor') }), 201);
    return c.json(store.addLink({ ...b, actor: c.get('actor') }), 201);
  });
  const bulkLimit = bodyLimit({ maxSize: 5 * 1024 * 1024, onError: (c) => c.json({ error: 'This import is over 5 MB, so nothing was imported. Send it in smaller parts, for example fewer documents at a time.' }, 413) });
  app.post('/api/bulk', bulkLimit, async (c) => {
    const b = await c.req.json().catch(() => null);
    // A preview sent as "true" or 1, or under another spelling, must never turn into a real import, so anything unclear is refused before anything runs.
    const misspelled = b && typeof b === 'object' ? ['dryRun', 'dry-run'].find((k) => Object.hasOwn(b, k)) : undefined;
    if (misspelled) throw new HttpError(400, `Nothing was saved: "${misspelled}" is not understood. Write it as "dry_run": send true to preview, or false (or leave it out) to import.`);
    const dryRun: unknown = b?.dry_run ?? false;
    if (typeof dryRun !== 'boolean') throw new HttpError(400, 'Nothing was saved: "dry_run" must be true or false, without quotes. Send true to preview, or false (or leave it out) to import.');
    // Verified and Won't fix on an issue stay with you (login, or an admin/full token), as on the single status route.
    return c.json(bulkImport(store, b, { dry_run: dryRun, setStatus: c.get('principal') === 'owner' || c.get('scope') === 'manager', ownerStatuses: c.get('principal') === 'owner' }));
  });
  // ---------- uploaded pictures (screenshots) ----------
  const filesDir = o.filesDir;
  const PICTURE_NOT_FOUND = 'That picture was not found. It may have been deleted, or it was not kept when this planner was restored. Add the picture again.';
  const pictureLimit = bodyLimit({ maxSize: MAX_PICTURE_BYTES, onError: (c) => c.json({ error: 'This picture is over 10 MB, so it was not added. Make it smaller (for example save it as JPEG) and add it again.' }, 413) });
  app.post('/api/files', pictureLimit, async (c) => {
    if (!filesDir) throw new HttpError(503, 'This planner has no place to keep pictures, so the picture was not added. Ask whoever set up your planner to check its "files" folder, then try again.');
    const bytes = new Uint8Array(await c.req.arrayBuffer());
    const mime = pictureType(bytes);
    if (!mime) throw new HttpError(400, 'Only PNG, JPEG, GIF and WEBP pictures are accepted (SVG is not).');
    mkdirSync(filesDir, { recursive: true });
    const id = randomUUID();
    writeFileSync(join(filesDir, id), bytes);
    store.db.prepare('INSERT INTO files (id,mime,size,name,created_at) VALUES (?,?,?,?,?)').run(id, mime, bytes.length, (c.req.header('x-filename') ?? '').slice(0, 200), new Date().toISOString());
    return c.json({ id, url: `/api/files/${id}`, mime, size: bytes.length }, 201);
  });
  app.get('/api/files/:id', (c) => {
    const row = store.db.prepare('SELECT mime FROM files WHERE id = ?').get(c.req.param('id')) as { mime: string } | undefined;
    if (!row || !filesDir || !PICTURE_ID.test(c.req.param('id'))) throw new HttpError(404, PICTURE_NOT_FOUND, NOT_FOUND_EXTRA);
    let data: Buffer<ArrayBuffer>;
    try { data = readFileSync(join(filesDir, c.req.param('id'))); } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') throw new HttpError(404, PICTURE_NOT_FOUND, NOT_FOUND_EXTRA); // listed in the database, gone from disk
      throw e;
    }
    c.set('picture', true);
    return new Response(data, { headers: { 'content-type': row.mime, 'cache-control': 'private, max-age=3600', 'x-content-type-options': 'nosniff', 'content-security-policy': "default-src 'none'; sandbox" } });
  });

  // ---------- UI designs ----------
  app.get('/api/entities/:id/design-spec', (c) => {
    const part = store.get(c.req.param('id'));
    if (part.kind !== 'part') throw new HttpError(400, 'Only a component has a design. Open a component and ask for its design there.');
    const pages = store.list({ project_id: part.project_id!, kind: 'page' }).filter((p) => p.data.part_id === part.id);
    const spec = buildDesignSpec(part.title, pages.map((p) => specPage(p, parseElements(p.data.elements))));
    return c.json({ markdown: spec.markdown, gaps: spec.gaps, pages: pages.map((p) => ({ id: p.id, name: p.title })) });
  });

  // ---------- issues (QA) ----------
  // A filter is matched without regard to capitals, spaces, dashes and underscores ("Not set", "not-set", "NOTSET").
  // Anything else is refused with the valid values, so a typo never quietly returns everything or nothing.
  const filterKey = (v: string) => v.toLowerCase().replace(/[\s_-]+/g, '');
  const STATUS_GROUPS: Record<string, { name: string; states: string[] | null }> = {
    open: { name: 'open', states: ISSUE_OPEN }, retest: { name: 'retest', states: ISSUE_RETEST }, needsretest: { name: 'retest', states: ISSUE_RETEST },
    closed: { name: 'closed', states: ISSUE_CLOSED }, all: { name: 'all', states: null },
  };
  const issuesFor = (pid: string, query: Record<string, string | undefined>) => {
    const q = { ...query };
    const wantStatus = (q.status ?? '').trim();
    const group = wantStatus ? STATUS_GROUPS[filterKey(wantStatus)] : undefined;
    if (wantStatus && !group) throw new HttpError(400, `"${wantStatus}" is not an issue status filter. Use one of: open, retest, closed, all. Leave it out to list every issue.`);
    const wantSeverity = (q.severity ?? '').trim();
    const severity = wantSeverity ? SEVERITIES.find((v) => filterKey(v) === filterKey(wantSeverity)) : undefined;
    if (wantSeverity && !severity) throw new HttpError(400, `"${wantSeverity}" is not an issue severity. Use one of: ${SEVERITIES.join(', ')}. Leave it out to list every severity.`);
    q.status = group?.name; q.severity = severity;
    const all = store.list({ project_id: pid });
    const parts = all.filter((e) => e.kind === 'part'); const features = all.filter((e) => e.kind === 'feature');
    const states = group?.states ?? null;
    const scope = q.part ? new Set([q.part, ...(q.inside === '1' ? descendantIds(parts, q.part) : [])]) : null;
    const needle = (q.q ?? '').toLowerCase();
    const issues = all.filter((e) => e.kind === 'issue')
      .filter((e) => (!states || states.includes(e.status)) && (!q.severity || (e.data.severity || 'Not set') === q.severity)
        && (!scope || scope.has(e.data.part_id) || (!e.data.part_id && !!e.data.feature_id && scope.has(features.find((f) => f.id === e.data.feature_id)?.data.part_id ?? '')))
        && (!needle || (e.title + ' ' + (e.data.problem ?? '')).toLowerCase().includes(needle)));
    return { issues, parts, features };
  };
  app.get('/api/projects/:id/issues', (c) => {
    const pid = c.req.param('id');
    const { issues, parts } = issuesFor(pid, c.req.query());
    const counts = store.commentCounts(pid);
    return c.json(issues.map((i) => ({ issue: i, where: i.data.part_id ? pathTo(parts, i.data.part_id).map((p) => p.title).join(' > ') : '', comment_count: counts[i.id] ?? 0 })));
  });
  // How many pictures each issue has, read only while "Pictures on issues" is on. Off, the briefs are as they were.
  const picturesIn = (pid: string) => (issuePicturesOn(store.db) ? pictureCounts(store.list({ project_id: pid, kind: 'shot' })) : undefined);
  // An issue brief fetched with a token is worded for its power level; the owner's own copy keeps the cautious text.
  app.get('/api/projects/:id/issues-brief', (c) => {
    const pid = c.req.param('id');
    const { issues, parts, features } = issuesFor(pid, c.req.query());
    return c.json({ count: issues.length, markdown: buildIssueBrief({ issues, parts, features, comments: store.commentsFor(pid), title: c.req.query('title'), reader: c.get('agent') ? c.get('scope') : undefined, pictures: picturesIn(pid) }) });
  });
  app.get('/api/entities/:id/issue-brief', (c) => {
    const i = store.get(c.req.param('id'));
    if (i.kind !== 'issue') throw new HttpError(400, 'That is not an issue, so no issue brief was made. Use the id of an issue (kaiju_list_issues shows them).');
    const pid = i.project_id!;
    const all = store.list({ project_id: pid });
    return c.json({ count: 1, markdown: buildIssueBrief({ issues: [i], parts: all.filter((e) => e.kind === 'part'), features: all.filter((e) => e.kind === 'feature'), comments: store.commentsFor(pid), title: `Issue: ${i.title}`, reader: c.get('agent') ? c.get('scope') : undefined, pictures: picturesIn(pid) }) });
  });
  app.get('/api/projects/:id/attention', (c) => c.json(store.attention(c.req.param('id'), { chat: chatIsOn(store.db), ideaReplies: ideaRepliesOn(store.db) })));
  app.post('/api/projects/:id/approve-many', async (c) => {
    const b = await jsonObject(c);
    if (!Array.isArray(b.ids) || b.ids.some((x: unknown) => typeof x !== 'string')) throw new HttpError(400, 'Nothing was approved. Send "ids" as a list of record ids, each written as text.');
    if (b.ids.length > 500) throw new HttpError(400, 'Approve at most 500 at a time. Nothing was approved. Send the rest in a second request.');
    // Optional: the version of each item the caller read. One that changed since is skipped, not approved.
    const seen = b.if_updated_at;
    if (seen !== undefined && (!seen || typeof seen !== 'object' || Array.isArray(seen) || Object.values(seen).some((x) => typeof x !== 'string')))
      throw new HttpError(400, 'Send "if_updated_at" as a list of ids, each with the version you read written as text. Nothing was approved.');
    return c.json(store.approveMany(c.req.param('id'), b.ids, seen));
  });
  app.get('/api/projects/:id/snapshot', (c) => {
    const id = c.req.param('id');
    const all = store.list({ project_id: id });
    const pick = (k: string) => all.filter((e) => e.kind === k);
    return c.json({ project: store.get(id), parts: pick('part'), features: pick('feature'), tasks: pick('task'), phases: pick('phase'), decisions: pick('decision'), docs: pick('doc'), debt: pick('debt'), issues: pick('issue'), pages: pick('page'), qa: pick('qa'), shots: pick('shot'), links: store.links(id), summary: store.summary(id, { chat: chatIsOn(store.db) }) });
  });

  // Access tokens (owner only)
  app.get('/api/tokens', (c) => c.json(tokens.list()));
  // Connectors that were used lately and are older than this server expects (owner only, like the rest of /api/tokens).
  app.get('/api/tokens/connector', (c) => c.json({ expected: CONNECTOR_REVISION, old: oldConnectors(store.db) }));
  app.post('/api/tokens', async (c) => {
    // A token locked out for guessing the password may not make fresh tokens to keep guessing with.
    // While the address is locked, every token here is also refused when two or more of the tokens that guessed from
    // this address are locked out right now: tokens are being used in turn to guess. A token that made one old typo,
    // or whose own lock has ended, does not count, so one token guessing alone (held by its own lock, which is always
    // at least as long as the address lock it caused) does not stop the other tokens here from creating tokens.
    // This is a second fence only: password tries from a locked address are refused whatever token sends them, so a
    // token created here buys no extra guesses either way.
    if (c.get('agent')) {
      const own = limiter.retryAfter(tokenPwKey(c.get('tokenId')));
      if (own) return c.json({ error: `This token is locked out after wrong passwords, so it cannot create tokens. Try again in ${minutesLeft(own)}.` }, 429);
      const addressKey = ipPwKey(clientIp(c));
      const lockedGuessers = limiter.sources(addressKey).filter((id) => limiter.retryAfter(tokenPwKey(id)) > 0).length;
      const shared = lockedGuessers > 1 ? limiter.retryAfter(addressKey) : 0;
      if (shared) return c.json({ error: `Too many wrong passwords came from this address with several tokens, so no token here can create tokens for now. Try again in ${minutesLeft(shared)}, or create it in the app under Settings → Claude Code access.` }, 429);
      const signIn = tokenSignIn.get(c.get('tokenId'));
      const fromSignIn = signIn ? limiter.retryAfter(signIn) : 0;
      if (fromSignIn) return c.json({ error: `The login that made this token is locked out after wrong passwords, so this token cannot create tokens. Try again in ${minutesLeft(fromSignIn)}.` }, 429);
    } else {
      // A browser login locked out for guessing the current password may not make a token to keep guessing with.
      const own = limiter.retryAfter(sessionPwKey(getCookie(c, COOKIE) ?? ''));
      if (own) return c.json({ error: `This login is locked out after wrong passwords, so it cannot create tokens. Try again in ${minutesLeft(own)}.` }, 429);
    }
    const b = await jsonObject(c);
    if ([b.name, b.scope].some((v) => v != null && typeof v !== 'string')) throw new HttpError(400, 'Write the token name and power level as text, then send them again.');
    // The new token belongs to this browser's sign-in, or to the sign-in that made the token asking for it.
    const signIn = c.get('agent') ? tokenSignIn.get(c.get('tokenId')) : sessionPwKey(getCookie(c, COOKIE) ?? '');
    let made: ReturnType<ApiTokens['create']>;
    try { made = tokens.create(b.name ?? '', b.scope ?? 'drafts'); } catch (e) { throw isBusy(e) ? e : new HttpError(400, (e as Error).message); }
    if (signIn) tokenSignIn.set(made.id, signIn);
    return c.json(made, 201);
  });
  app.delete('/api/tokens/:id', (c) => {
    // A full token may revoke other tokens, but not the one it is using: that would cut the agent off halfway through
    // its work. You revoke it in Settings (or with another full token).
    if (c.get('agent') && c.req.param('id') === c.get('tokenId')) throw new HttpError(409, 'This is the token making this request, so it cannot revoke itself. Revoke it in the app under Settings → Claude Code access.');
    tokens.revoke(c.req.param('id')); forgetConnector(store.db, c.req.param('id')); tokenSignIn.delete(c.req.param('id')); return c.json({ ok: true });
  });
  app.post('/api/links/:id/confirm', (c) => { store.confirmLink(c.req.param('id')); return c.json({ ok: true }); });
  app.delete('/api/links/:id', (c) => c.json({ ok: true, trash_id: store.removeLink(c.req.param('id'), c.get('actor')) }));

  app.get('/api/entities/:id/brief', (c) => {
    const target = store.get(c.req.param('id'));
    if (target.kind !== 'feature' && target.kind !== 'task') throw new HttpError(400, 'Briefs are made for features or tasks. Open a feature or a task and ask for its brief there.');
    const pid = target.project_id!;
    const all = store.list({ project_id: pid });
    return c.json(buildBrief({
      project: store.get(pid), target,
      parts: all.filter((e) => e.kind === 'part'), features: all.filter((e) => e.kind === 'feature'),
      tasks: all.filter((e) => e.kind === 'task'), decisions: all.filter((e) => e.kind === 'decision'), links: store.links(pid),
    }));
  });

  // ---------- export / import ----------
  app.get('/api/export', (c) => {
    const data = store.export(c.req.query('project'));
    // The screenshots' pictures travel inside the file, so an export keeps them too, also those their earlier versions and history name.
    const { files, missing } = filesDir ? picturesWithMissing(store.db, filesDir, data.entities, data) : { files: [], missing: 0 };
    if (missing) c.header(MISSING_PICTURES_HEADER, String(missing)); // the file stays as it was; Settings reads this to say what is missing
    c.header('Content-Disposition', `attachment; filename="kaiju-planner-export-${new Date().toISOString().slice(0, 10)}.json"`);
    return c.json({ ...data, files });
  });
  const importLimit = bodyLimit({ maxSize: IMPORT_MAX_BYTES, onError: (c) => c.json({ error: `This file is over ${IMPORT_MAX_MB} MB, the most your planner can import, so nothing was imported. Ask whoever set up your planner to help you move this data.` }, 413) });
  /**
   * Adds an export file's projects as new projects: the one path for Import and for bringing a project back from a
   * daily safety copy. "suffix" is added to each project's name (by default " (imported YYYY-MM-DD)").
   */
  function importChecked(file: unknown, by: { actor: string; via: string } | undefined, suffix?: string) {
    // A wrong or damaged file, or a damaged or unsafe picture, refuses the file before anything is touched, the safety copy included.
    checkImportFile(file, by);
    const pictures = readPictures(file);
    if (pictures?.size && !filesDir) throw new HttpError(503, 'This planner has no place to keep pictures, so nothing was imported. Ask whoever set up your planner to check its "files" folder, then try again.');
    const backup = o.safetyCopy ? o.safetyCopy() : null; // always keep what you have before changing anything
    const r = store.import(file, by, pictures && filesDir ? { dir: filesDir, list: pictures } : undefined, suffix === undefined ? undefined : { suffix });
    // Counted apart from "skipped": these screenshots are in, only their picture is not.
    const shots = r.projects.flatMap((project_id) => store.list({ project_id, kind: 'shot' }));
    return { ...r, without_picture: screenshotsWithoutPicture(store.db, filesDir, shots), safetyCopy: backup };
  }
  app.post('/api/import', importLimit, async (c) => {
    const file = await c.req.json().catch(() => null);
    // With a token, nothing in the file may speak for you: authors, actors and the token are rewritten.
    return c.json(importChecked(file, c.get('agent') ? { actor: `Claude Code (${c.get('tokenName')})`, via: `${c.get('tokenName')} (${c.get('scope')} token)` } : undefined));
  });

  // ---------- experimental settings (off until someone turns them on) ----------
  app.get('/api/experimental', (c) => c.json(experimentalSettings(store.db)));
  app.post('/api/experimental', async (c) => {
    const body = await jsonObject(c);
    const saved = saveExperimentalSettings(store.db, body);
    // Switched on: make the first copy now rather than at the next hour. The reply does not wait for it.
    if (body.daily_copies === true) void o.dailyCopies?.run().catch(() => {});
    return c.json(saved);
  });

  // ---------- room on your planner (experimental): for the owner, signed in. No token sees it; the handlers refuse every token ----------
  // Off: nothing is read from the disk.
  app.get('/api/room', (c) => {
    if (c.get('agent')) throw new HttpError(403, ROOM_OWNER_ONLY);
    if (!plannerRoomOn(store.db)) return c.json({ on: false, free: null, low: false });
    // Without a reader the room is not known, which the card says in plain words.
    return c.json({ on: true, ...(o.room?.room() ?? { free: null, low: false }) });
  });
  app.get('/api/old-copies', async (c) => {
    if (c.get('agent')) throw new HttpError(403, ROOM_OWNER_ONLY);
    if (!plannerRoomOn(store.db)) throw new HttpError(409, ROOM_OFF);
    if (!o.room) throw new HttpError(503, ROOM_NOT_AVAILABLE);
    // A reader that cannot remove offers nothing for removal, so the answer then has no "removable".
    return c.json(o.room.oldCopiesAndRemovable ? await o.room.oldCopiesAndRemovable() : await o.room.oldCopies());
  });
  // Removes only names that are removable when it runs: the list is worked out again, and no path is built from what was sent.
  app.post('/api/old-copies/remove', async (c) => {
    if (c.get('agent')) throw new HttpError(403, ROOM_REMOVE_OWNER_ONLY);
    if (!plannerRoomOn(store.db)) throw new HttpError(409, ROOM_REMOVE_OFF);
    const names: unknown = (await c.req.json().catch(() => null))?.names;
    if (!Array.isArray(names) || !names.every((n) => typeof n === 'string')) throw new HttpError(400, ROOM_REMOVE_NAMES);
    if (!o.room?.remove) throw new HttpError(503, ROOM_REMOVE_NOT_AVAILABLE);
    return c.json(await o.room.remove(names));
  });

  // ---------- daily safety copies (experimental): for the owner, signed in. They hold logins, so no token sees them ----------
  app.get('/api/daily-copies', (c) => {
    if (c.get('agent')) throw new HttpError(403, COPIES_OWNER_ONLY);
    const copies = o.dailyCopies;
    return c.json({ on: experimentalSettings(store.db).daily_copies, available: !!copies, copies: copies?.list() ?? [], last_error: copies?.lastError() ?? null });
  });
  /** The copies for the two routes below, which read one: the owner's session, a planner that keeps them, the switch on. */
  const copiesToRead = (c: Context<any>) => {
    if (c.get('agent')) throw new HttpError(403, COPIES_OWNER_ONLY);
    if (!o.dailyCopies) throw new HttpError(503, 'This planner was started without a place for safety copies, so nothing was brought back. Ask whoever set up your planner to start it the usual way.');
    if (!experimentalSettings(store.db).daily_copies) throw new HttpError(409, 'Turn on Daily safety copies first.');
    return o.dailyCopies;
  };
  /** Reads a copy; one that cannot be opened (damaged) is said in plain words, with the detail only in the log. */
  const readCopy = <T,>(copies: DailyCopies, name: string, read: (db: DatabaseSync) => T): T | undefined => {
    try { return copies.read(name, read); } catch (e) {
      if (e instanceof HttpError) throw e;
      console.error(e);
      throw new HttpError(500, 'This safety copy could not be read, so nothing was brought back. Try the copy from another day.');
    }
  };
  const COPY_GONE = 'This safety copy is no longer there. Reload the page to see the copies you have.';
  const PROJECT_NOT_IN_COPY = 'This project is not in that safety copy. Reload the page to see the projects you can bring back.';
  app.get('/api/daily-copies/:name/projects', (c) => {
    const projects = readCopy(copiesToRead(c), c.req.param('name'), (db) => {
      const copy = new Store(db);
      // "now": the project's name today, or null when it is gone, so the question can name both.
      const here = new Map(store.list({ kind: 'project' }).map((p) => [p.id, p.title]));
      return copy.list({ kind: 'project' }).map((p) => ({ id: p.id, title: p.title, features: copy.list({ project_id: p.id, kind: 'feature' }).length, now: here.get(p.id) ?? null }));
    });
    if (!projects) throw new HttpError(404, COPY_GONE);
    return c.json(projects);
  });
  // A project as it was in the copy comes back as a new project, through Import: nothing that is there now is changed.
  app.post('/api/daily-copies/:name/restore', async (c) => {
    const copies = copiesToRead(c);
    const { project_id } = await jsonObject(c);
    const name = c.req.param('name');
    // From here on nothing waits, so the reading file is never left open across another request.
    const file = readCopy(copies, name, (db) => {
      const copy = new Store(db);
      if (typeof project_id !== 'string' || !copy.list({ kind: 'project' }).some((p) => p.id === project_id)) throw new HttpError(404, PROJECT_NOT_IN_COPY);
      const data = copy.export(project_id);
      // The rows come from the copy; the pictures from this planner's files folder. One deleted for good since is left out.
      let files: ReturnType<typeof picturesWithMissing>['files'] = [];
      try { if (filesDir) ({ files } = picturesWithMissing(db, filesDir, data.entities, data)); } catch (e) {
        console.error(e);
        throw new HttpError(500, 'Your planner could not read its pictures, so nothing was brought back. Ask whoever set up your planner to check the "files" folder on the server, then try again.');
      }
      return { ...data, files };
    });
    if (!file) throw new HttpError(404, COPY_GONE);
    const r = importChecked(file, undefined, asOn(name.slice(6, 16)));
    return c.json({ ...r, project_id: r.projects[0] });
  });

  // ---------- chat with the AI team (experimental): a view over decisions and comments ----------
  app.get('/api/projects/:id/chat', (c) => c.json(chatFeed(store, c.req.param('id'), c.req.query('before'), { agent: c.get('agent'), who: c.req.query('who') === '1' })));
  app.post('/api/projects/:id/chat/seen', (c) => {
    if (c.get('agent')) throw new HttpError(403, CHAT_OWNER_ONLY);
    return c.json(markChatSeen(store, c.req.param('id')));
  });
  // Answering is the owner's: drafts and manager tokens are refused by tokenMay, admin and full here.
  app.post('/api/entities/:id/answer', async (c) => {
    if (c.get('agent')) throw new HttpError(403, CHAT_OWNER_ONLY);
    return c.json(answerQuestion(store, c.req.param('id'), await jsonObject(c)));
  });
  // Read and done marks (experimental): Claude Code marks one of your messages as being worked on or done. Drafts and
  // manager tokens are refused by tokenMay (it is not on their list), so only admin and full tokens get here.
  app.post('/api/comments/:id/mark', async (c) => {
    if (!c.get('agent')) throw new HttpError(403, MARK_OWNER_ONLY);
    return c.json(markChatMessage(store, c.req.param('id'), await jsonObject(c)));
  });

  // ---------- answers to your ideas (experimental): what the AI team said about each idea you wrote ----------
  app.get('/api/ideas', (c) => c.json(ideasList(store, c.req.query('project'))));

  // ---------- AI team report (experimental) ----------
  const reportLimit = bodyLimit({ maxSize: TEAM_REPORT_MAX_BYTES, onError: (c) => c.json({ error: 'This report is over 1 MB, so it was not saved. Make it shorter, for example with fewer messages, and send it again.' }, 413) });
  app.post('/api/projects/:id/team-report', reportLimit, async (c) => c.json(saveTeamReport(store, c.req.param('id')!, await jsonObject(c))));
  app.get('/api/projects/:id/team', (c) => c.json(latestTeamReport(store, c.req.param('id'))));
  const usageLimit = bodyLimit({ maxSize: LOOP_USAGE_MAX_BYTES, onError: (c) => c.json({ error: 'These usage figures are over 256 KB, so they were not saved. Send fewer entries and try again.' }, 413) });
  app.post('/api/projects/:id/loop-usage', usageLimit, async (c) => c.json(saveLoopUsage(store, c.req.param('id')!, await jsonObject(c))));
  app.get('/api/projects/:id/loop-usage', (c) => c.json(latestLoopUsage(store, c.req.param('id'))));
  const activityLimit = bodyLimit({ maxSize: TEAM_ACTIVITY_MAX_BYTES, onError: (c) => c.json({ error: 'This update about your AI team is over 64 KB, so it was not saved. Send shorter text or fewer helpers and try again.' }, 413) });
  app.post('/api/projects/:id/team-activity', activityLimit, async (c) => c.json(saveTeamActivity(store, c.req.param('id')!, await jsonObject(c))));
  app.get('/api/projects/:id/team-activity', (c) => c.json(latestTeamActivity(store, c.req.param('id'))));

  // ---------- optional Claude assistant (suggestions only) ----------
  const doFetch: FetchLike = o.fetchImpl ?? ((url, init) => fetch(url, init));
  app.get('/api/ai/status', (c) => c.json(aiStatus(store.db)));
  app.post('/api/ai/settings', async (c) => c.json(saveAiSettings(store.db, await jsonObject(c))));
  app.get('/api/ai/chat/:pid', (c) => c.json(chatHistory(store.db, c.req.param('pid'))));
  // The conversation goes to the trash, so Undo can bring it back. trash_id is null when there was nothing to clear.
  app.delete('/api/ai/chat/:pid', (c) => c.json({ ok: true, trash_id: clearChat(store, c.req.param('pid'), c.get('actor')) }));
  app.post('/api/ai/chat', async (c) => { const b = await jsonObject(c); return c.json(await chat(store.db, store, doFetch, b.project_id, b.message)); });
  app.post('/api/ai/suggest-links', async (c) => { const b = await jsonObject(c); return c.json(await suggestLinks(store.db, store, doFetch, b.project_id)); });
  app.post('/api/ai/accept-feature', async (c) => { const b = await jsonObject(c); return c.json(acceptProposal(store, b.project_id, b), 201); });

  app.all('/api/*', (c) => c.json({ error: 'This address is not part of the planner. If Claude Code or another program sent it, update that program or check the address it uses.' }, 404));

  // ---------- web app ----------
  if (o.webDir && existsSync(o.webDir)) {
    const rel = relative(process.cwd(), o.webDir) || '.';
    // Registered after every /api/ route and the connector, which answer first: only the web app's files pass here.
    app.use('/*', compress());
    app.use('/*', async (c, next) => {
      await next();
      if (!c.res.ok) return;
      // A built file's name changes whenever its content does, so the browser may keep it for good.
      if (c.req.path.startsWith('/assets/')) c.header('Cache-Control', 'public, max-age=31536000, immutable');
      // The page names those files, so the browser must ask for it again to see a new deploy.
      else if (c.res.headers.get('content-type')?.startsWith('text/html')) c.header('Cache-Control', 'no-cache');
    });
    // "Send to Kaiju from other apps": the installed app's file, read once at start-up. With the switch off it is sent
    // exactly as built; with it on, Share and the icon's "New idea" shortcut are added. The headers come from the
    // middleware above, so the policy is the one every other page gets. A missing file falls through to the static handler.
    const manifestPath = join(o.webDir, 'manifest.webmanifest');
    let manifestFile: Buffer | null = null;
    try { manifestFile = readFileSync(manifestPath); } catch { /* missing or unreadable: the route steps aside */ }
    let manifestParsed: Record<string, unknown> | null = null;
    try { const m = manifestFile ? JSON.parse(manifestFile.toString('utf8')) : null; if (m && typeof m === 'object' && !Array.isArray(m)) manifestParsed = m; } catch { /* sent as built */ }
    app.get('/manifest.webmanifest', (c, next) => {
      if (!manifestFile) return next();
      const type = 'application/manifest+json';
      if (!manifestParsed || !experimentalSettings(store.db).share_to) return c.body(new Uint8Array(manifestFile), 200, { 'Content-Type': type });
      const withShare = {
        ...manifestParsed,
        share_target: { action: '/idea', method: 'POST', enctype: 'application/x-www-form-urlencoded', params: { title: 'title', text: 'text', url: 'url' } },
        shortcuts: [{ name: 'New idea', url: '/idea', icons: [{ src: '/icons/icon-192.png', sizes: '192x192', type: 'image/png' }] }],
      };
      return c.body(JSON.stringify(withShare, null, 2), 200, { 'Content-Type': type });
    });
    // A phone's Share button posts here only when no worker took the request (for example after site data was cleared).
    // The shared words are never read, stored or logged: the person is sent to the page, which says what to do.
    app.post('/idea', (c) => c.redirect('/idea?from=share-lost', 303));
    app.use('/*', serveStatic({ root: rel }));
    // A built file that is gone (an old page after an update) must not be answered with the app's page.
    app.get('/assets/*', (c) => c.text('This file is no longer on your planner. Reload the page to get the newest version.', 404));
    const index = readFileSync(join(o.webDir, 'index.html'), 'utf8');
    app.get('*', (c) => c.html(index));
  }
  return app;
}
