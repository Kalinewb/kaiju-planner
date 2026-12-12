// Statuses through bulk import (POST /api/bulk, the kaiju_bulk_import tool), for every token level.
// The single status route keeps an issue's "Verified" and "Won't fix" for the owner (login, admin or full token);
// bulk import must not be a way around that.
import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../server/db.ts';
import { Store } from '../server/store.ts';
import { Auth, LoginLimiter } from '../server/auth.ts';
import { createApp } from '../server/app.ts';

const PW = 'correct horse battery';
type Call = (m: string, p: string, b?: unknown) => Promise<{ status: number; json: any; text: string }>;

async function setup() {
  const db = openDb(':memory:'); const store = new Store(db); const auth = new Auth(db); auth.setPassword(PW);
  const app = createApp({ store, auth, trustProxy: true, limiter: new LoginLimiter() });
  const call = async (m: string, p: string, b?: unknown, h: Record<string, string> = {}) => {
    const r = await app.request(p, { method: m, headers: { 'content-type': 'application/json', 'x-forwarded-for': '192.168.1.5', ...h }, body: b === undefined ? undefined : JSON.stringify(b) });
    const t = await r.text(); return { status: r.status, cookie: r.headers.get('set-cookie'), json: t ? JSON.parse(t) : null, text: t };
  };
  const cookie = (await call('POST', '/api/auth/login', { password: PW })).cookie!.split(';')[0];
  const owner: Call = (m, p, b) => call(m, p, b, { cookie });
  const as = async (scope: string): Promise<Call> => {
    const t = (await owner('POST', '/api/tokens', { name: `${scope} bot`, scope })).json.token as string;
    return (m, p, b) => call(m, p, b, { authorization: `Bearer ${t}` });
  };
  return { owner, as };
}

const byName = async (owner: Call, pid: string, kind: string) =>
  Object.fromEntries((await owner('GET', `/api/entities?project=${pid}&kind=${kind}`)).json.map((e: any) => [e.title, e]));

test('a manager token cannot mark an issue Verified or Won\'t fix through bulk import; it lands as Open with a plain warning', async () => {
  const { owner, as } = await setup();
  const mgr = await as('manager');
  const body = {
    project: { name: 'Shop' },
    issues: [
      { name: 'Checkout crashes', status: 'Verified' },
      { name: 'Old browser', status: "Won't fix" },
      { name: 'Typo on login', status: 'Fixed (needs retest)', status_note: 'Fixed in commit abc123' },
    ],
  };
  // A dry run warns the same way and saves nothing.
  const dry = await mgr('POST', '/api/bulk', { ...body, dry_run: true });
  assert.equal(dry.status, 200, dry.text);
  assert.equal(dry.json.created.filter((c: any) => c.kind === 'issue').length, 3);
  const dryWarn = dry.json.warnings.join('\n');
  assert.match(dryWarn, /"Checkout crashes": added as "Open", not "Verified"\. Only the owner, or an "admin" or "full" token, can set an issue to "Verified"/);
  assert.match(dryWarn, /"Old browser": added as "Open", not "Won't fix"\. Only the owner, or an "admin" or "full" token, can set an issue to "Won't fix"/);
  assert.doesNotMatch(dryWarn, /Typo on login/);
  assert.equal((await owner('GET', '/api/entities?kind=project')).json.length, 0);

  // The real import is not refused: every issue is added, the two owner-only statuses are not applied.
  const r = await mgr('POST', '/api/bulk', body);
  assert.equal(r.status, 200, r.text);
  assert.equal(r.json.created.filter((c: any) => c.kind === 'issue').length, 3);
  assert.deepEqual(r.json.warnings, dry.json.warnings);
  const issues = await byName(owner, r.json.project_id, 'issue');
  assert.equal(issues['Checkout crashes'].status, 'Open');
  assert.equal(issues['Old browser'].status, 'Open');
  assert.equal(issues['Typo on login'].status, 'Fixed (needs retest)');
  const hist = (await owner('GET', `/api/projects/${r.json.project_id}/history`)).json;
  assert.ok(hist.length > 0, 'the import left no history, so the check below proves nothing');
  assert.ok(!hist.some((h: any) => /→ (Verified|Won't fix)/.test(h.summary)), 'no owner-only status change was recorded');
});

// What each level may do with statuses in one import. 'owner' is the signed-in owner (no token).
const LEVELS = ['drafts', 'manager', 'admin', 'full', 'owner'] as const;
const CHANGES_STATUS: Record<string, boolean> = { drafts: false, manager: true, admin: true, full: true, owner: true };
const OWNER_ONLY: Record<string, boolean> = { drafts: false, manager: false, admin: true, full: true, owner: true };

for (const level of LEVELS) {
  test(`bulk statuses with ${level === 'owner' ? 'the owner\'s login' : `a "${level}" token`}`, async () => {
    const { owner, as } = await setup();
    const who = level === 'owner' ? owner : await as(level);
    const r = await who('POST', '/api/bulk', {
      project: { name: `Statuses ${level}` },
      features: [{ name: 'Search', status: 'Approved' }, { name: 'Export', status: 'Completed' }],
      tasks: [{ name: 'Write the form', feature: 'Search', status: 'Completed', status_note: 'Merged in commit def456' }],
      issues: [
        { name: 'I verified', status: 'Verified' },
        { name: 'I wontfix', status: "Won't fix" },
        { name: 'I retest', status: 'Fixed (needs retest)', status_note: 'Fixed in commit abc123' },
        { name: 'I progress', status: 'In progress' },
      ],
      qa: [{ name: 'Smoke test', items: [{ text: 'Opens', state: 'pass' }, 'Closes'] }],
    });
    assert.equal(r.status, 200, r.text);
    const pid = r.json.project_id;
    // Nothing is refused or skipped: every item is added, whatever the token may do with its status.
    assert.equal(r.json.created.length, 9, JSON.stringify(r.json));
    assert.equal(r.json.skipped.length, 0);
    const warn = r.json.warnings.join('\n');

    const issues = await byName(owner, pid, 'issue');
    const changes = CHANGES_STATUS[level]; const ownerOnly = OWNER_ONLY[level];
    assert.equal(issues['I verified'].status, ownerOnly ? 'Verified' : 'Open');
    assert.equal(issues['I wontfix'].status, ownerOnly ? "Won't fix" : 'Open');
    assert.equal(issues['I retest'].status, changes ? 'Fixed (needs retest)' : 'Open');
    assert.equal(issues['I progress'].status, changes ? 'In progress' : 'Open');
    if (changes && !ownerOnly) {
      assert.match(warn, /"I verified": added as "Open", not "Verified"\. Only the owner, or an "admin" or "full" token/);
      assert.match(warn, /"I wontfix": added as "Open", not "Won't fix"\. Only the owner, or an "admin" or "full" token/);
    } else assert.doesNotMatch(warn, /added as "Open"/);
    if (!changes) assert.match(warn, /"I verified": status not set \(this token cannot change statuses/);

    const task = (await byName(owner, pid, 'task'))['Write the form'];
    assert.equal(task.status, changes ? 'Completed' : 'Backlog');
    if (changes) {
      // The reason is kept in the Change History and as a comment.
      const hist = (await owner('GET', `/api/projects/${pid}/history`)).json;
      assert.ok(hist.some((h: any) => h.entity_id === task.id && h.action === 'completed' && /→ Completed \(reason: Merged in commit def456\)/.test(h.summary)), JSON.stringify(hist));
      const comments = (await owner('GET', `/api/entities/${task.id}/comments`)).json;
      assert.ok(comments.some((c: any) => /→ Completed\. Reason: Merged in commit def456/.test(c.body)), JSON.stringify(comments));
      const retestComments = (await owner('GET', `/api/entities/${issues['I retest'].id}/comments`)).json;
      assert.ok(retestComments.some((c: any) => /Reason: Fixed in commit abc123/.test(c.body)));
    }

    // An unapproved feature never becomes Approved or Completed, whatever the level.
    const feats = await byName(owner, pid, 'feature');
    for (const f of ['Search', 'Export']) {
      assert.equal(feats[f].status, 'Proposed', `${level}: ${f}`);
      assert.equal(feats[f].approved, null);
    }
    if (changes) assert.match(warn, /"Export": status "Completed" not set: A feature cannot be "Completed" until it is approved/);

    // A QA check's result is a status too: kept for manager and stronger, ignored for drafts.
    const qa = (await byName(owner, pid, 'qa'))['Smoke test'];
    const items = JSON.parse(qa.data.items);
    assert.deepEqual(items.map((i: any) => [i.text, i.state]), [['Opens', changes ? 'pass' : 'todo'], ['Closes', 'todo']]);
  });
}

test('a drafts token changes no status at all through bulk import, also in a dry run', async () => {
  const { owner, as } = await setup();
  const drafts = await as('drafts');
  const body = { project: { name: 'D' }, issues: [{ name: 'A', status: 'Verified' }, { name: 'B', status: 'Fixed (needs retest)', status_note: 'done' }], tasks: [{ name: 'T', status: 'Completed', status_note: 'done' }] };
  const dry = (await drafts('POST', '/api/bulk', { ...body, dry_run: true })).json;
  assert.equal(dry.warnings.filter((w: string) => /status not set/.test(w)).length, 3);
  const r = (await drafts('POST', '/api/bulk', body)).json;
  assert.ok(r.project_id);
  const hist = (await owner('GET', `/api/projects/${r.project_id}/history`)).json;
  assert.ok(hist.length > 0, 'the import left no history, so the check below proves nothing');
  assert.ok(!hist.some((h: any) => h.action === 'status' || h.action === 'completed'), JSON.stringify(hist));
  const issueRows = (await owner('GET', `/api/entities?project=${r.project_id}&kind=issue`)).json;
  assert.equal(issueRows.length, 2);
  assert.equal((await owner('GET', `/api/entities?project=${r.project_id}&kind=issue`)).json.every((e: any) => e.status === 'Open'), true);
});
