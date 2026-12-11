import test from 'node:test';
import assert from 'node:assert/strict';
import { cardState, parseOptions, questionWaiting } from '../shared/chatView.ts';
import { openDb } from '../server/db.ts';
import { Store } from '../server/store.ts';
import { Auth, LoginLimiter } from '../server/auth.ts';
import { createApp } from '../server/app.ts';
import { cardFor } from '../shared/chatView.ts';

test('parseOptions removes list marks, blanks and repeats', () => {
  const r = parseOptions('- Simple chat\n* Full form\n• Phone first\n1. Wizard\n2) Email\n\n   \n- Simple chat\r\n  Plain  ');
  assert.deepEqual(r.options, ['Simple chat', 'Full form', 'Phone first', 'Wizard', 'Email', 'Plain']);
  assert.equal(r.buttons, true);
  assert.deepEqual(parseOptions('1.5 hours\n2026-12-01'), { options: ['1.5 hours', '2026-12-01'], buttons: true });
  assert.deepEqual(parseOptions(''), { options: [], buttons: true });
  assert.deepEqual(parseOptions(undefined), { options: [], buttons: true });
});

test('parseOptions turns the buttons off for 9 options or one line over 120 characters', () => {
  const lines = (n: number) => Array.from({ length: n }, (_, i) => `Option ${i + 1}`).join('\n');
  assert.equal(parseOptions(lines(8)).buttons, true);
  assert.equal(parseOptions(lines(9)).buttons, false);
  assert.equal(parseOptions(lines(9)).options.length, 9);
  assert.equal(parseOptions(`a\n${'x'.repeat(120)}`).buttons, true);
  assert.equal(parseOptions(`a\n${'x'.repeat(121)}`).buttons, false);
  assert.equal(parseOptions(`- ${'x'.repeat(120)}`).buttons, true, 'the list mark does not count');
});

const dec = (status: string, chosen = ''): { kind: string; status: string; data: Record<string, string> } => ({ kind: 'decision', status, data: chosen ? { chosen } : {} });
const FIXTURES: [string, ReturnType<typeof dec>, boolean, 'waiting' | 'suggested'][] = [
  ['Not decided, nothing chosen', dec('Not decided'), true, 'waiting'],
  ['Not decided, chosen filled', dec('Not decided', 'A'), false, 'waiting'],
  ['Proposed, nothing chosen', dec('Proposed'), true, 'waiting'],
  ['Proposed, chosen filled', dec('Proposed', 'A'), true, 'suggested'],
  ['Approved', dec('Approved', 'A'), false, 'waiting'],
  ['Rejected', dec('Rejected'), false, 'waiting'],
];
for (const [name, e, waiting, state] of FIXTURES)
  test(`questionWaiting and cardState: ${name}`, () => {
    assert.equal(questionWaiting(e), waiting);
    assert.equal(cardState(e), state);
  });

test('questionWaiting: a chosen text of only spaces is not an answer, and only decisions wait', () => {
  assert.equal(questionWaiting(dec('Not decided', '   ')), true);
  assert.equal(cardState(dec('Proposed', '  ')), 'waiting');
  assert.equal(questionWaiting({ kind: 'feature', status: 'Proposed', data: {} }), false);
});

test('Needs you and Chat use one rule: the store lists exactly the decisions questionWaiting accepts', () => {
  const store = new Store(openDb(':memory:'));
  const pid = store.create({ kind: 'project', data: { name: 'P' } }).id;
  const ids = new Map<string, string>();
  for (const [name, e] of FIXTURES) {
    const d = store.create({ kind: 'decision', project_id: pid, data: { name, ...(e.data.chosen ? { chosen: e.data.chosen } : {}) } });
    store.db.prepare('UPDATE entities SET status = ? WHERE id = ?').run(e.status, d.id);
    ids.set(d.id, name);
  }
  const listed = new Set(store.attention(pid).decide.filter((r) => r.kind === 'decision').map((r) => r.id));
  const expected = new Set(store.list({ project_id: pid, kind: 'decision' }).filter(questionWaiting).map((d) => d.id));
  assert.deepEqual(listed, expected);
  assert.equal(expected.size, 3);
});

test('cardFor: for every fixture it is the card GET /chat returns, and a decision that does not wait gets none', async () => {
  const db = openDb(':memory:');
  const store = new Store(db);
  const auth = new Auth(db); auth.setPassword('correct horse battery');
  const app = createApp({ store, auth, trustProxy: true, limiter: new LoginLimiter() });
  const headers = { 'content-type': 'application/json', 'x-forwarded-for': '192.168.1.5' };
  const login = await app.request('/api/auth/login', { method: 'POST', headers, body: JSON.stringify({ password: 'correct horse battery' }) });
  const cookie = login.headers.get('set-cookie')!.split(';')[0];
  const owner = (method: string, path: string, body?: unknown) => app.request(path, { method, headers: { ...headers, cookie }, body: body === undefined ? undefined : JSON.stringify(body) });
  await owner('POST', '/api/experimental', { chat: true });
  const pid = store.create({ kind: 'project', data: { name: 'P' } }).id;
  const made: [string, string][] = [];
  for (const [name, e] of FIXTURES) {
    const d = store.create({ kind: 'decision', project_id: pid, data: { name, question: `Which ${name}?`, options: '- One\n- Two', ...(e.data.chosen ? { chosen: e.data.chosen } : {}) } });
    store.db.prepare('UPDATE entities SET status = ? WHERE id = ?').run(e.status, d.id);
    made.push([name, d.id]);
  }
  const feed = (await (await owner('GET', `/api/projects/${pid}/chat`)).json()) as { entries: { type: string; decision_id?: string }[] };
  const cards = new Map(feed.entries.filter((e) => e.type === 'card').map((e) => [e.decision_id!, e]));
  for (const [name, id] of made) {
    const d = store.get(id);
    const card = cardFor(d);
    if (FIXTURES.find(([n]) => n === name)![2]) assert.deepEqual(card, cards.get(id), name);
    else { assert.equal(card, null, name); assert.equal(cards.has(id), false, name); }
  }
  assert.equal(cards.size, 3);
  assert.equal(cardFor({ id: 'x', title: 'T', created_at: '2026-12-01T00:00:00.000Z', kind: 'feature', status: 'Proposed', data: {} }), null);
});

test('your own records are not labelled as from Claude, nor counted as things Claude added', async () => {
  const db = openDb(':memory:');
  const store = new Store(db);
  const auth = new Auth(db); auth.setPassword('correct horse battery');
  const app = createApp({ store, auth, trustProxy: true, limiter: new LoginLimiter() });
  const headers = { 'content-type': 'application/json', 'x-forwarded-for': '192.168.1.5' };
  const login = await app.request('/api/auth/login', { method: 'POST', headers, body: JSON.stringify({ password: 'correct horse battery' }) });
  const cookie = login.headers.get('set-cookie')!.split(';')[0];
  const as = (extra: Record<string, string>) => async (method: string, path: string, body?: unknown) => {
    const res = await app.request(path, { method, headers: { ...headers, ...extra }, body: body === undefined ? undefined : JSON.stringify(body) });
    assert.ok(res.ok, `${method} ${path}: ${res.status}`);
    return (await res.json()) as any;
  };
  const owner = as({ cookie });
  await owner('POST', '/api/experimental', { chat: true });
  const pid = (await owner('POST', '/api/entities', { kind: 'project', data: { name: 'Garden' } })).id;
  const feed = () => owner('GET', `/api/projects/${pid}/chat?who=1`);
  const attention = () => owner('GET', `/api/projects/${pid}/attention`);

  const mine = (await owner('POST', '/api/entities', { kind: 'decision', project_id: pid, data: { name: 'My gate', question: 'Wood or iron?', options: 'Wood\nIron', chosen: 'Wood' } })).id;
  await owner('POST', `/api/entities/${mine}/status`, { status: 'Proposed' });
  await owner('POST', '/api/entities', { kind: 'feature', project_id: pid, data: { name: 'My bench' } });
  let a = await attention();
  assert.equal(a.from_claude, 0, 'only your own records wait');
  assert.equal(a.count, 2, 'they still wait for you on Needs you (the project and the feature)');

  const claude: string[] = [];
  for (const scope of ['drafts', 'full']) {
    const token = (await owner('POST', '/api/tokens', { name: scope, scope, password: 'correct horse battery' })).token;
    const agent = as({ authorization: `Bearer ${token}` });
    claude.push((await agent('POST', '/api/entities', { kind: 'decision', project_id: pid, data: { name: `Path by ${scope}`, question: 'Which path?', options: 'Stone\nGravel', chosen: 'Stone' } })).id);
    await agent('POST', '/api/entities', { kind: 'feature', project_id: pid, data: { name: `Pond by ${scope}` } });
  }
  for (const id of claude) store.db.prepare("UPDATE entities SET status = 'Proposed' WHERE id = ?").run(id);

  assert.deepEqual((await feed()).yours, { questions: [mine], suggestions: [mine] }, 'only what you wrote is yours');
  assert.deepEqual((await owner('GET', `/api/entities/${mine}`)).yours, { question: true, suggestion: true }, 'the decision page is told the same');
  for (const id of claude) assert.deepEqual((await owner('GET', `/api/entities/${id}`)).yours, { question: false, suggestion: false });
  a = await attention();
  assert.equal(a.from_claude, 2, 'the two features written with a token; the questions are in Chat');
  assert.equal(a.count, 4);

  // A record keeps its author when answered, and your own answer to a question from Claude does not make it yours.
  await owner('POST', `/api/entities/${mine}/answer`, { choice: 'Iron' });
  await owner('POST', `/api/entities/${claude[0]}/answer`, { choice: 'Gravel' });
  assert.deepEqual((await feed()).yours.questions, [mine]);
});
