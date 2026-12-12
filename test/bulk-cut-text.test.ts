// Bulk import keeps its text limits but says when text was cut short or list entries were left out.
import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../server/db.ts';
import { Store } from '../server/store.ts';
import { Auth, LoginLimiter } from '../server/auth.ts';
import { createApp } from '../server/app.ts';

const PW = 'correct horse battery';

async function setup() {
  const db = openDb(':memory:'); const store = new Store(db); const auth = new Auth(db); auth.setPassword(PW);
  const app = createApp({ store, auth, trustProxy: true, limiter: new LoginLimiter() });
  const call = async (m: string, p: string, b?: unknown, h: Record<string, string> = {}) => {
    const r = await app.request(p, { method: m, headers: { 'content-type': 'application/json', 'x-forwarded-for': '192.168.1.5', ...h }, body: b === undefined ? undefined : JSON.stringify(b) });
    const t = await r.text(); return { status: r.status, cookie: r.headers.get('set-cookie'), json: t ? JSON.parse(t) : null, text: t };
  };
  const cookie = (await call('POST', '/api/auth/login', { password: PW })).cookie!.split(';')[0];
  const owner = (m: string, p: string, b?: unknown) => call(m, p, b, { cookie });
  return { owner, store };
}

const cutRe = (n: number, total: number) => new RegExp(`Only ${n} of ${total} characters were kept\\. Send the text in smaller records or shorten it`);
const run = async (body: any, dry_run: boolean) => { const s = await setup(); const r = await s.owner('POST', '/api/bulk', { ...body, dry_run }); assert.equal(r.status, 200, r.text); return { ...s, report: r.json }; };
const find = (store: Store, kind: string, name: string) => store.list({ kind }).find((e: any) => e.data.name === name) as any;

for (const [kind, field, label, limit] of [['feature', 'description', 'Description', 20000], ['doc', 'body', 'Content', 300000], ['doc', 'name', 'Title', 20000]] as const) {
  for (const over of [0, 1]) {
    for (const dry of [true, false]) {
      test(`${kind} ${field} ${over ? 'one over' : 'at'} the limit, ${dry ? 'dry run' : 'real'}`, async () => {
        const text = 'x'.repeat(limit + over);
        const rec: any = { name: 'Thing', [field]: text };
        if (field === 'name') rec.name = text;
        const { report, store } = await run({ project: { name: 'P' }, [kind === 'doc' ? 'docs' : 'features']: [rec] }, dry);
        const cut = report.warnings.filter((w: string) => /cut short/.test(w));
        if (over) { assert.equal(cut.length, 1, JSON.stringify(report.warnings)); assert.match(cut[0], cutRe(limit, limit + 1)); assert.ok(cut[0].includes(label)); if (field !== 'name') assert.ok(cut[0].includes('"Thing"')); }
        else assert.deepEqual(cut, []);
        if (!dry) assert.equal(store.list({ kind })[0].data[field].length, limit);
        else assert.equal(store.list({ kind }).length, 0);
      });
    }
  }
}

test('text only trimmed of outer spaces gives no warning', async () => {
  const { report, store } = await run({ project: { name: 'P' }, features: [{ name: 'F', description: `  ${'y'.repeat(20000)}  \n` }] }, false);
  assert.deepEqual(report.warnings, []);
  assert.equal(find(store, 'feature', 'F').data.description, 'y'.repeat(20000));
});

test('lists: mixed, all non-text, and clean', async () => {
  const body = { project: { name: 'P' }, features: [
    { name: 'Mixed', requirements: ['One', { text: 'obj' }, 'Two', 5] },
    { name: 'None', requirements: [{ text: 'a' }, { text: 'b' }] },
    { name: 'One', requirements: [{ text: 'a' }] },
    { name: 'Clean', requirements: ['A', 'B'] },
  ] };
  for (const dry of [true, false]) {
    const { report, store } = await run(body, dry);
    const w: string[] = report.warnings;
    assert.equal(w.length, 3, JSON.stringify(w));
    assert.match(w[0], /features\[0\] "Mixed": 2 entries in Requirements were left out because they were not text\.$/);
    assert.match(w[1], /"None": 2 entries in Requirements were left out because they were not text\. Requirements was left empty\.$/);
    assert.match(w[2], /"One": 1 entry in Requirements was left out because it was not text\. Requirements was left empty\.$/);
    if (!dry) {
      assert.equal(find(store, 'feature', 'Mixed').data.requirements, 'One\nTwo');
      assert.equal(find(store, 'feature', 'None').data.requirements ?? '', '');
      assert.equal(find(store, 'feature', 'Clean').data.requirements, 'A\nB');
    }
  }
});

test('status_note at and over 1000, with the stored note unchanged', async () => {
  for (const over of [0, 1]) for (const dry of [true, false]) {
    const { report, store } = await run({ project: { name: 'P' }, issues: [{ name: 'Bug', status: 'Fixed (needs retest)', status_note: ` ${'n'.repeat(1000 + over)} ` }] }, dry);
    const cut = report.warnings.filter((w: string) => /cut short/.test(w));
    if (over) { assert.equal(cut.length, 1); assert.match(cut[0], /"Bug": Status note was cut short/); assert.match(cut[0], cutRe(1000, 1001)); } else assert.deepEqual(cut, []);
    if (!dry) assert.ok(JSON.stringify(store.history(null, 50)).includes('n'.repeat(1000)));
  }
});

test('link reason at and over 600, stored note unchanged', async () => {
  for (const over of [0, 1]) for (const dry of [true, false]) {
    const { report, store } = await run({ project: { name: 'P' }, features: [{ name: 'A' }, { name: 'B' }], links: [{ from: 'A', to: 'B', type: 'related', reason: 'r'.repeat(600 + over) }] }, dry);
    const cut = report.warnings.filter((w: string) => /cut short/.test(w));
    if (over) { assert.equal(cut.length, 1); assert.match(cut[0], /link "A → B": Reason was cut short/); assert.match(cut[0], cutRe(600, 601)); } else assert.deepEqual(cut, []);
    if (!dry) { const pid = store.list({ kind: 'feature' })[0].project_id!; assert.equal(store.links(pid)[0].note, 'r'.repeat(600)); }
  }
});

test('QA check note at and over 1000, and QA entries that are not text', async () => {
  for (const over of [0, 1]) for (const dry of [true, false]) {
    const { report, store } = await run({ project: { name: 'P' }, qa: [{ name: 'Smoke', items: [{ text: 'Opens', note: 'q'.repeat(1000 + over) }, 'Saves', 7] }, { name: 'Empty', items: [1, null] }] }, dry);
    const cut = report.warnings.filter((w: string) => /cut short/.test(w));
    if (over) { assert.equal(cut.length, 1); assert.match(cut[0], /"Smoke": the note on the check "Opens" was cut short/); assert.match(cut[0], cutRe(1000, 1001)); } else assert.deepEqual(cut, []);
    assert.ok(report.warnings.some((w: string) => /"Smoke": 1 entry in Checks was left out because it was not text\.$/.test(w)));
    assert.ok(report.warnings.some((w: string) => /"Empty": 2 entries in Checks were left out because they were not text\. Checks was left empty\.$/.test(w)));
    if (!dry) {
      const items = JSON.parse(find(store, 'qa', 'Smoke').data.items);
      assert.deepEqual(items.map((i: any) => i.text), ['Opens', 'Saves']);
      assert.equal(items[0].note.length, 1000);
    }
  }
});

test('a dry run gives the same warnings as a real import and saves nothing', async () => {
  const body = { project: { name: 'P' }, features: [{ name: 'A', description: 'd'.repeat(20001), requirements: [1] }, { name: 'B' }], links: [{ from: 'A', to: 'B', type: 'related', reason: 'r'.repeat(700) }] };
  const dry = await run(body, true); const real = await run(body, false);
  assert.ok(dry.report.warnings.length >= 3);
  assert.deepEqual(dry.report.warnings, real.report.warnings);
  assert.equal(dry.store.list({ kind: 'feature' }).length, 0);
  assert.equal(real.store.list({ kind: 'feature' }).length, 2);
});
