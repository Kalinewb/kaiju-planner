// Wrong current passwords sent with an access token: counted per token and per address, cleared by a right one,
// and no way to buy unlimited guesses with fresh tokens.
import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../server/db.ts';
import { Store } from '../server/store.ts';
import { Auth, LoginLimiter } from '../server/auth.ts';
import { createApp } from '../server/app.ts';

const PW = 'correct horse battery';
const NEXT = 'another long password';
const ADDR = '192.168.1.5';
const MIN = 60_000;

async function setup() {
  const db = openDb(':memory:'); const store = new Store(db); const auth = new Auth(db); auth.setPassword(PW);
  const clock = { t: 1_000_000_000_000 };
  const limiter = new LoginLimiter(() => clock.t);
  const app = createApp({ store, auth, trustProxy: true, limiter });
  const call = async (m: string, p: string, b?: unknown, h: Record<string, string> = {}) => {
    const r = await app.request(p, { method: m, headers: { 'content-type': 'application/json', 'x-forwarded-for': ADDR, ...h }, body: b === undefined ? undefined : JSON.stringify(b) });
    const t = await r.text(); return { status: r.status, json: t ? JSON.parse(t) : null };
  };
  // Each token is made from its own fresh sign-in, so only the token and address counts below are in play.
  const signIn = async () => {
    const login = await app.request('/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json', 'x-forwarded-for': ADDR }, body: JSON.stringify({ password: PW }) });
    return login.headers.get('set-cookie')!.split(';')[0];
  };
  const as = (token: string) => (m: string, p: string, b?: unknown) => call(m, p, b, { authorization: `Bearer ${token}` });
  const mkToken = async (name: string) => {
    const t = (await call('POST', '/api/tokens', { name, scope: 'full' }, { cookie: await signIn() })).json;
    return { id: t.id as string, as: as(t.token) };
  };
  const wrong = (t: { as: ReturnType<typeof as> }) => t.as('POST', '/api/auth/change-password', { current: 'wrong guess!!', next: NEXT });
  return { auth, limiter, clock, as, mkToken, wrong };
}

test('the right current password clears the count for that token', async () => {
  const { mkToken, wrong, auth } = await setup();
  const a = await mkToken('A');
  for (let i = 0; i < 4; i++) assert.equal((await wrong(a)).status, 401);
  assert.equal((await a.as('POST', '/api/auth/change-password', { current: PW, next: NEXT })).status, 200);
  assert.ok(auth.check(NEXT));
  // without the clear, the next wrong try would be the fifth and the one after it refused; now there are 5 again
  for (let i = 0; i < 5; i++) assert.equal((await wrong(a)).status, 401);
  assert.equal((await a.as('POST', '/api/auth/change-password', { current: NEXT, next: PW })).status, 429);
});

test('the right current password clears the address count too, even when the new password is refused', async () => {
  const { mkToken, wrong, limiter, auth } = await setup();
  const [a, b, c, d] = [await mkToken('A'), await mkToken('B'), await mkToken('C'), await mkToken('D')];
  for (let i = 0; i < 5; i++) assert.equal((await wrong(a)).status, 401);
  for (let i = 0; i < 5; i++) assert.equal((await wrong(b)).status, 401);
  for (let i = 0; i < 4; i++) assert.equal((await wrong(c)).status, 401); // 14 wrong tries from the address
  const short = await c.as('POST', '/api/auth/change-password', { current: PW, next: 'short' });
  assert.equal(short.status, 400); // the new password is too short, but the current one was right
  assert.ok(auth.check(PW));
  assert.equal(limiter.retryAfter(`pw-ip:${ADDR}`), 0);
  // the address starts afresh: D gets its 5 tries (it would have been stopped after 1 without the clear)
  for (let i = 0; i < 5; i++) assert.equal((await wrong(d)).status, 401);
  // A and B guessed wrong and never proved the password: they stay locked
  assert.equal((await a.as('POST', '/api/auth/change-password', { current: PW, next: NEXT })).status, 429);
  assert.equal((await b.as('POST', '/api/auth/change-password', { current: PW, next: NEXT })).status, 429);
});

test('one token that ran the address count up alone does not stop other tokens there from creating tokens', async () => {
  const { mkToken, wrong, limiter, clock } = await setup();
  const a = await mkToken('A'); const b = await mkToken('B');
  // A guesses alone, waiting out each of its own lockouts, until the address limit (15) is reached too
  for (let i = 0; i < 15; i++) { clock.t += 61 * MIN; assert.equal((await wrong(a)).status, 401); }
  assert.ok(limiter.retryAfter(`pw-ip:${ADDR}`) > 0); // the address is locked
  const own = limiter.retryAfter(`pw-token:${a.id}`);
  assert.ok(own >= limiter.retryAfter(`pw-ip:${ADDR}`)); // and A's own lock is at least as long
  const mintA = await a.as('POST', '/api/tokens', { name: 'from A', scope: 'full' });
  assert.equal(mintA.status, 429); assert.match(mintA.json.error, /This token is locked out after wrong passwords, so it cannot create tokens\. Try again in \d+ minute/);
  const mintB = await b.as('POST', '/api/tokens', { name: 'from B', scope: 'drafts' });
  assert.equal(mintB.status, 201); assert.match(mintB.json.token, /^kpt_/);
  // password tries from the address stay blocked for everyone until the address lock ends
  assert.equal((await b.as('POST', '/api/auth/change-password', { current: PW, next: NEXT })).status, 429);
  assert.equal((await b.as('GET', '/api/whoami')).status, 200);
});

test('fresh tokens cannot be used for unlimited guessing', async () => {
  const { mkToken, as, wrong, clock } = await setup();
  const maker = await mkToken('maker'); // never guesses itself
  const fresh: { as: ReturnType<typeof as> }[] = [];
  for (let i = 0; i < 10; i++) fresh.push(await mkToken(`fresh ${i}`)); // each from its own sign-in
  // each fresh token tries 5 times; only 15 wrong tries from the address are ever checked
  let checked = 0;
  for (const t of fresh) for (let i = 0; i < 5; i++) { const s = (await wrong(t)).status; if (s === 401) checked++; else assert.equal(s, 429); }
  assert.equal(checked, 15);
  // several tokens guessed, so no token at this address may make another one now
  const blocked = await maker.as('POST', '/api/tokens', { name: 'one more', scope: 'full' });
  assert.equal(blocked.status, 429);
  assert.match(blocked.json.error, /several tokens, so no token here can create tokens for now\. Try again in \d+ minutes?, or create it in the app/);
  // once the address lock ends, a fresh token buys one try, then the lock is back and twice as long
  clock.t += 2 * MIN;
  const next = await maker.as('POST', '/api/tokens', { name: 'after the wait', scope: 'full' });
  assert.equal(next.status, 201);
  const late = { as: as(next.json.token) };
  assert.equal((await wrong(late)).status, 401);
  assert.equal((await wrong(late)).status, 429);
  // no token is locked on its own now, so the maker may create one, but it buys no try while the address is locked
  const during = await maker.as('POST', '/api/tokens', { name: 'during the lock', scope: 'full' });
  assert.equal(during.status, 201);
  assert.equal((await wrong({ as: as(during.json.token) })).status, 429);
  clock.t += 1 * MIN + 1000; // 1 minute is no longer enough
  assert.equal((await wrong(late)).status, 429);
  clock.t += 1 * MIN;
  assert.equal((await wrong(late)).status, 401);
});

test('an old typo from another token does not make one guesser count as several', async () => {
  const { mkToken, wrong, limiter, clock } = await setup();
  const [a, b, c] = [await mkToken('A'), await mkToken('B'), await mkToken('C')];
  assert.equal((await wrong(b)).status, 401); // B makes one typo
  clock.t += 3 * 24 * 60 * MIN; // days later, A alone guesses 14 times, waiting out each of its own lockouts
  for (let i = 0; i < 14; i++) { clock.t += 61 * MIN; assert.equal((await wrong(a)).status, 401); }
  assert.ok(limiter.retryAfter(`pw-ip:${ADDR}`) > 0); // the address is locked, by tries from A and B
  assert.equal((await a.as('POST', '/api/tokens', { name: 'from A', scope: 'full' })).status, 429);
  const mintC = await c.as('POST', '/api/tokens', { name: 'from C', scope: 'drafts' });
  assert.equal(mintC.status, 201); // C never guessed and only A is locked
  assert.equal((await b.as('POST', '/api/tokens', { name: 'from B', scope: 'drafts' })).status, 201);
  assert.equal((await wrong(c)).status, 429); // the address cap still holds for C's password tries
});

test('a token whose own lock has ended no longer counts as a second guesser', async () => {
  const { mkToken, wrong, limiter, clock } = await setup();
  const [a, b, c] = [await mkToken('A'), await mkToken('B'), await mkToken('C')];
  for (let i = 0; i < 5; i++) assert.equal((await wrong(b)).status, 401); // B locks itself for a minute
  clock.t += 2 * MIN; // B's lock has ended
  for (let i = 0; i < 10; i++) { clock.t += 61 * MIN; assert.equal((await wrong(a)).status, 401); }
  assert.ok(limiter.retryAfter(`pw-ip:${ADDR}`) > 0);
  assert.equal(limiter.retryAfter(`pw-token:${b.id}`), 0);
  assert.equal((await c.as('POST', '/api/tokens', { name: 'from C', scope: 'drafts' })).status, 201);
});

test('while two guessing tokens are locked and the address is too, no token there can create tokens', async () => {
  const { mkToken, wrong } = await setup();
  const [a, b, c, d] = [await mkToken('A'), await mkToken('B'), await mkToken('C'), await mkToken('D')];
  for (const t of [a, b, c]) for (let i = 0; i < 5; i++) assert.equal((await wrong(t)).status, 401);
  const r = await d.as('POST', '/api/tokens', { name: 'from D', scope: 'full' });
  assert.equal(r.status, 429);
  assert.match(r.json.error, /create it in the app under Settings/);
});

test('the address lock grows like the login lock and stops at one hour', async () => {
  const { mkToken, wrong, limiter, clock } = await setup();
  const tokens: Awaited<ReturnType<typeof mkToken>>[] = [];
  for (let i = 0; i < 30; i++) tokens.push(await mkToken(`T${i}`));
  let n = 0;
  const next = () => tokens[n++ % tokens.length]; // a different token each time, so only the address limit applies
  for (let i = 0; i < 15; i++) assert.equal((await wrong(next())).status, 401);
  const waits = [Math.round(limiter.retryAfter(`pw-ip:${ADDR}`) / 60)];
  for (let i = 0; i < 8; i++) {
    clock.t += 61 * MIN;
    assert.equal((await wrong(next())).status, 401);
    waits.push(Math.round(limiter.retryAfter(`pw-ip:${ADDR}`) / 60));
  }
  assert.deepEqual(waits, [1, 2, 4, 8, 16, 32, 60, 60, 60]);
});

test('the limiter lists the different sources on a key and forgets them when cleared', () => {
  const l = new LoginLimiter(() => 0);
  assert.deepEqual(l.sources('k'), []);
  l.fail('k', 15, 'a'); l.fail('k', 15, 'a'); assert.deepEqual(l.sources('k'), ['a']);
  l.fail('k', 15, 'b'); assert.deepEqual(l.sources('k'), ['a', 'b']);
  l.fail('k'); assert.deepEqual(l.sources('k'), ['a', 'b']); // a try with no source still counts as a try
  l.ok('k'); assert.deepEqual(l.sources('k'), []); assert.equal(l.retryAfter('k'), 0);
});
