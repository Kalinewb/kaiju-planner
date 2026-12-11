// kaiju_pages_from_code against a planner in this process, through the real connector.
import test from 'node:test';
import assert from 'node:assert/strict';
import { serve } from '@hono/node-server';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, rmSync, truncateSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDb } from '../server/db.ts';
import { Store } from '../server/store.ts';
import { Auth, ApiTokens } from '../server/auth.ts';
import { createApp } from '../server/app.ts';
import { saveExperimentalSettings } from '../server/experimental.ts';
import { mcpClient } from './mcp-client.ts';

const QML = 'Item { USection { title: "Corner radius" } URow { label: "All monitors"; UStepper { from: 0; to: 120; unit: " px" } } }';

async function connect(t: test.TestContext, on = true) {
  const db = openDb(':memory:'); const store = new Store(db); const auth = new Auth(db); auth.setPassword('correct horse battery');
  const { token } = new ApiTokens(db).create('loop', 'drafts');
  const app = createApp({ store, auth });
  const requests: string[] = [];
  const server = serve({ fetch: (req: Request, env: unknown) => { requests.push(`${req.method} ${new URL(req.url).pathname}`); return app.fetch(req, env as never); }, port: 0, hostname: '127.0.0.1' });
  await new Promise((r) => server.once('listening', r));
  const dir = mkdtempSync(join(tmpdir(), 'kaiju-qml-'));
  const { call, kill } = mcpClient({ HOME: dir, USERPROFILE: dir, KAIJU_CHECK: '', KAIJU_URL: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, KAIJU_TOKEN: token });
  t.after(() => { kill(); server.close(); rmSync(dir, { recursive: true, force: true }); });
  if (on) saveExperimentalSettings(db, { pages_from_code: true });
  const pid = store.create({ kind: 'project', data: { name: 'P' } }).id;
  const part = store.create({ kind: 'part', project_id: pid, data: { name: 'Corners' } }).id;
  const file = join(dir, 'CornersPanel.qml'); writeFileSync(file, QML);
  const run = async (args: Record<string, unknown> = {}) => {
    const r = await call('tools/call', { name: 'kaiju_pages_from_code', arguments: { project_id: pid, part: 'Corners', files: [file], ...args } });
    return { error: !!r.result.isError, text: r.result.content[0].text as string };
  };
  const ok = async (args?: Record<string, unknown>) => { const r = await run(args); assert.ok(!r.error, r.text); return JSON.parse(r.text); };
  const pages = () => store.list({ project_id: pid, kind: 'page' });
  return { store, run, ok, pages, part, dir, file, requests };
}

test('off: a plain refusal, no file read and no import', async (t) => {
  const { run, pages, dir, requests } = await connect(t, false);
  // A missing file would be reported if the tool looked at it.
  const r = await run({ files: [join(dir, 'missing.qml')] });
  assert.equal(r.text, 'Turn on "Pages from code" in Settings → Experimental first. Nothing was read or added.');
  assert.deepEqual(requests, ['GET /api/experimental']);
  assert.equal(pages().length, 0);
});

test('dry_run reports the page and saves nothing; a real run adds it under the component', async (t) => {
  const { ok, pages, part, requests } = await connect(t);
  const preview = await ok({ dry_run: true });
  assert.deepEqual(preview.added, ['Corners panel (from code)']);
  assert.match(preview.message, /preview: nothing was saved/);
  assert.equal(pages().length, 0);
  const r = await ok();
  assert.deepEqual(r.added, ['Corners panel (from code)']);
  assert.equal(r.message, 'Open the component\'s Design tab to see them.');
  assert.deepEqual([r.skipped, r.warnings], [[], []]);
  const [page] = pages();
  assert.equal(page.data.part_id, part);
  const els = JSON.parse(page.data.elements);
  assert.deepEqual(els.map((e: any) => e.type), ['section', 'stepper']);
  assert.deepEqual([els[1].props.label, els[1].props.to, els[1].props.step], ['All monitors', '120', '1']);
  assert.ok(els.every((e: any) => e.id) && els[0].id !== els[1].id, 'each element keeps its own id');
  assert.equal(requests.filter((x) => x === 'POST /api/bulk').length, 2, 'one request per run');
});

test('a second run leaves a page that is already there as it was', async (t) => {
  const { ok, pages, store } = await connect(t);
  await ok();
  const edited = JSON.stringify([{ id: 'abc', type: 'tip', props: { text: 'Mine' } }]);
  store.update(pages()[0].id, { data: { elements: edited } });
  const before = pages()[0].data.elements;
  const r = await ok();
  assert.deepEqual(r.added, []);
  assert.deepEqual(r.skipped, [{ page: 'Corners panel (from code)', reason: 'already exists. Not changed.' }]);
  assert.match(r.message, /rename or delete it first/);
  assert.equal(pages().length, 1);
  assert.equal(pages()[0].data.elements, before);
});

test('files that cannot be used are skipped with a plain reason while the others go in', async (t) => {
  const { ok, pages, dir, file } = await connect(t);
  const missing = join(dir, 'Missing.qml');
  const other = join(dir, 'notes.md'); writeFileSync(other, 'URow {}');
  const big = join(dir, 'Big.qml'); writeFileSync(big, ''); truncateSync(big, 300_001);
  const empty = join(dir, 'Empty.qml'); writeFileSync(empty, 'Item {}');
  const r = await ok({ files: [missing, other, big, empty, file] });
  assert.deepEqual(r.added, ['Corners panel (from code)']);
  assert.deepEqual(r.skipped, [
    { file: missing, reason: 'There is no file at this path. Check the path and try again.' },
    { file: other, reason: 'This file was not read: only .qml files are read. Give a .qml file.' },
    { file: big, reason: 'The file is over 300 KB, so it was not read. Split it into smaller files.' },
    { file: empty, reason: 'no UI kit pieces found' },
  ]);
  assert.equal(pages().length, 1);
});

test('an unknown component gets the planner\'s own message', async (t) => {
  const { ok, pages } = await connect(t);
  const r = await ok({ part: 'Nope' });
  assert.deepEqual(r.added, []);
  assert.deepEqual(r.skipped, [{ page: 'Corners panel (from code)', reason: 'part "Nope" was not found. Import it first or fix the name.' }]);
  assert.equal(pages().length, 0);
});

test('a missing component name or a quoted dry_run is refused and nothing is saved', async (t) => {
  const { run, pages } = await connect(t);
  assert.match((await run({ part: ' ' })).text, /Give "part"/);
  assert.match((await run({ dry_run: 'true' })).text, /Nothing was saved/);
  assert.equal(pages().length, 0);
});
