// The export card in Settings, drawn: it says it is busy, puts the answer under the button that was pressed, opens
// "Export one project" when everything is too large, and says when the export or the project list failed.
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { act, createElement } from 'react';
import ts from 'typescript';
import { draw } from './fake-page.ts';
import type { FakeNode } from './fake-page.ts';
import { IMPORT_MAX_BYTES } from '../shared/importLimit.ts';
import { downloadFile as browserDownload } from '../web/src/export-file.ts';

// Node cannot read .tsx itself, so compile it as it is imported.
registerHooks({
  load(url, context, nextLoad) {
    if (!url.endsWith('.tsx')) return nextLoad(url, context);
    const source = ts.transpileModule(readFileSync(new URL(url), 'utf8'), { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2023 } }).outputText;
    return { format: 'module', source, shortCircuit: true };
  },
});
const buttonsFile: string = '../web/src/export-buttons.tsx';
const { ExportButtons } = await import(buttonsFile);

const BUSY = 'Preparing your file…';
const projects = [{ id: 'p1', title: 'Shed' }, { id: 'p2', title: 'Boat' }];
const props = (n: any) => n[Object.keys(n).find((k) => k.startsWith('__reactProps'))!];
const settle = () => act(async () => { for (let i = 0; i < 5; i++) await new Promise((done) => setImmediate(done)); });
const exportFile = () => new Response('{}', { headers: { 'content-type': 'application/json' } });

/** Gives the fake page what a download needs, and records what was downloaded. Everything is put back after the test. */
function downloads(t: TestContext) {
  const page = globalThis.document as any;
  const seen: { name: string; href: string; attached: boolean }[] = [];
  const revoked: string[] = [];
  const links: FakeNode[] = [];
  const create = page.createElement;
  page.body = create('body');
  page.createElement = (tag: string) => {
    const node = create(tag);
    if (tag === 'a') {
      links.push(node);
      node.click = () => { seen.push({ name: node.download, href: node.href, attached: node.parentNode === page.body }); };
      node.remove = () => { node.parentNode?.removeChild(node); };
    }
    return node;
  };
  t.mock.method(URL, 'createObjectURL', () => 'blob:export');
  t.mock.method(URL, 'revokeObjectURL', (url: string) => { revoked.push(url); });
  t.after(() => { page.createElement = create; delete page.body; });
  return { page, seen, revoked, links };
}

/** The card with its project list loaded. `answer` is what the planner says to an export. */
async function card(t: TestContext, answer: () => Response | Promise<Response> = exportFile) {
  const box = await draw(t, createElement(ExportButtons, null), () => projects);
  const files = downloads(t);
  t.mock.timers.enable({ apis: ['setTimeout'] }); // the download keeps a 5 minute timer
  const asked: string[] = [];
  globalThis.fetch = (async (url: string) => { asked.push(url); return answer(); }) as typeof fetch; // draw() puts the real one back
  const all = () => box.all();
  const button = (name: string) => all().find((n) => n.nodeName === 'BUTTON' && (n.attributes['aria-label'] ?? n.textContent) === name)!;
  const press = async (name: string) => { await act(async () => { props(button(name)).onClick(); }); await settle(); };
  const exportButtons = () => all().filter((n) => n.nodeName === 'BUTTON');
  const details = () => all().find((n) => n.nodeName === 'DETAILS')!;
  const rows = () => all().filter((n) => n.nodeName === 'LI');
  const said = () => all().filter((n) => n.nodeName === 'P' && ['status', 'alert'].includes(n.attributes.role));
  return { box, files, asked, button, press, exportButtons, details, rows, said };
}

/** The message is under "Export everything": after its row, before the project list, and in no project's row. */
function assertUnderEverything(view: Awaited<ReturnType<typeof card>>, note: FakeNode) {
  const at = view.box.childNodes.indexOf(note);
  const row = view.box.childNodes.findIndex((n) => n.all().includes(view.button('Export everything')));
  assert.ok(row >= 0 && at > row, 'after the Export everything button');
  assert.ok(at < view.box.childNodes.indexOf(view.details()), 'before the project list');
}

test('while Export everything runs, the card says so and every Export button is disabled', async (t) => {
  let finish!: (res: Response) => void;
  const view = await card(t, () => new Promise<Response>((done) => { finish = done; }));
  assert.equal(view.exportButtons().length, 3);
  await view.press('Export everything');
  assert.deepEqual(view.said().map((n) => [n.attributes.role, n.textContent]), [['status', BUSY]]);
  assert.deepEqual(view.exportButtons().map((n) => props(n).disabled), [true, true, true]);
  await act(async () => { finish(exportFile()); });
  await settle();
  assert.ok(!view.box.textContent.includes(BUSY));
  assert.deepEqual(view.exportButtons().map((n) => props(n).disabled), [false, false, false]);
});

test('a finished export of everything says so under Export everything, not under a project', async (t) => {
  const view = await card(t);
  await view.press('Export everything');
  assert.deepEqual(view.asked, ['/api/export']);
  const [note, ...more] = view.said();
  assert.equal(more.length, 0);
  assert.equal(note.attributes.role, 'status');
  const name = view.files.seen[0].name;
  assert.match(name, /^kaiju-planner-export-\d{4}-\d\d-\d\d\.json$/);
  assert.equal(note.textContent, `Your export is ready. Look for “${name}” in your downloads.`);
  assertUnderEverything(view, note);
  assert.equal(view.details().attributes.open, undefined, 'the project list stays closed');
});

test("a project's Export puts the message in that project's row only", async (t) => {
  const view = await card(t);
  await view.press('Export Boat');
  assert.deepEqual(view.asked, ['/api/export?project=p2']);
  const [note, ...more] = view.said();
  assert.equal(more.length, 0);
  assert.equal(note.attributes.role, 'status');
  assert.match(note.textContent, /“kaiju-planner-Boat-\d{4}-\d\d-\d\d\.json”/);
  assert.deepEqual(view.rows().map((row) => row.all().includes(note)), [false, true]);
});

test('when everything is too large to import, the project list opens by itself', async (t) => {
  // Only the size is measured, so no 50 MB file is built.
  const large = Object.defineProperty(new Blob(['{}']), 'size', { value: IMPORT_MAX_BYTES + 1 });
  const view = await card(t, () => Object.assign(exportFile(), { blob: async () => large }));
  assert.equal(view.details().attributes.open, undefined);
  await view.press('Export everything');
  assert.notEqual(view.details().attributes.open, undefined, 'Export one project is open');
  const [note] = view.said();
  assert.equal(note.attributes.role, 'alert');
  assert.match(note.textContent, /^Do not count on this file as a backup: .*Use “Export one project” below/);
  assertUnderEverything(view, note);
});

test('a failed export says what happened and what to do, and downloads nothing', async (t) => {
  const view = await card(t, () => Response.json({ error: 'Something went wrong on the server.' }, { status: 500 }));
  await view.press('Export everything');
  const [note, ...more] = view.said();
  assert.equal(more.length, 0);
  assert.equal(note.attributes.role, 'alert');
  assert.equal(note.textContent, 'Could not export. Something went wrong on the server. Press the button to try again.');
  assertUnderEverything(view, note);
  assert.deepEqual(view.files.seen, []);
});

test('a project list that did not load says so, and Try again loads it', async (t) => {
  let offline = true;
  const box = await draw(t, createElement(ExportButtons, null), () => { if (offline) throw new Error('offline'); return projects; });
  const alert = () => box.all().find((n) => n.attributes.role === 'alert');
  assert.match(alert()!.textContent, /^Can't reach your planner right now\. Check your connection, then try again\./);
  const retry = alert()!.all().find((n) => n.nodeName === 'BUTTON' && n.textContent === 'Try again')!;
  offline = false;
  await act(async () => { props(retry).onClick(); });
  await settle();
  assert.equal(alert(), undefined);
  assert.deepEqual(box.all().filter((n) => n.nodeName === 'LI').map((n) => n.textContent), ['ShedExport', 'BoatExport']);
});

test('the browser download clicks a link with the file name, removes it, and frees the file only after 5 minutes', async (t) => {
  await draw(t, createElement('div'), () => null);
  const files = downloads(t);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  browserDownload(new Blob(['{}']), 'my-export.json');
  assert.deepEqual(files.seen, [{ name: 'my-export.json', href: 'blob:export', attached: true }]);
  assert.equal(files.links.length, 1);
  assert.equal(files.links[0].parentNode, null, 'the link is removed again');
  t.mock.timers.tick(5 * 60_000 - 1);
  assert.deepEqual(files.revoked, []);
  t.mock.timers.tick(1);
  assert.deepEqual(files.revoked, ['blob:export']);
});
