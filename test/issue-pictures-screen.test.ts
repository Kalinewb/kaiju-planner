// Pictures on issues, drawn the way a person sees them: a new issue keeps its pictures in the tab until Create, then the
// issue goes first and each picture after it; a saved issue shows thumbnails that open the Screenshots viewer outside
// the issue's form; paste and drop; failures in plain words; the Screenshots line; and nothing at all while it is off.
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { act, createElement } from 'react';
import { MemoryRouter, Outlet, Route, Routes } from 'react-router-dom';
import ts from 'typescript';
import { FakeNode, draw } from './fake-page.ts';
import { screenSettler } from './settle.ts';
import { MAX_PICTURE_BYTES } from '../server/pictures.ts';

// Node cannot read .tsx itself, so compile it as it is imported.
registerHooks({
  load(url, context, nextLoad) {
    if (!url.endsWith('.tsx')) return nextLoad(url, context);
    const source = ts.transpileModule(readFileSync(new URL(url), 'utf8'), { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2023 } }).outputText;
    return { format: 'module', source, shortCircuit: true };
  },
});
// What the side panel and the viewer ask of the page they sit in.
Object.assign(FakeNode.prototype, {
  querySelectorAll() { return []; },
  querySelector() { return null; },
  contains(n: unknown) { return n === this || (this as unknown as FakeNode).all().includes(n as FakeNode); },
});
// The browser's FileReader, which gives the data: address of a picture.
class FakeReader {
  result: string | null = null; error: Error | null = null; onload: (() => void) | null = null; onerror: (() => void) | null = null;
  readAsDataURL(f: Blob) { void f.arrayBuffer().then((b) => { this.result = `data:${f.type};base64,${Buffer.from(b).toString('base64')}`; this.onload?.(); }); }
}
Object.assign(globalThis, { FileReader: FakeReader });

const issuesFile: string = '../web/src/issues.tsx';
const picturesFile: string = '../web/src/issue-pictures.tsx';
const editorFile: string = '../web/src/EntityEditor.tsx';
const looksFile: string = '../web/src/looks.tsx';
const scopeFile: string = '../web/src/scope.tsx';
const toastFile: string = '../web/src/toast.tsx';
const unsavedFile: string = '../web/src/unsaved.ts';
const layersFile: string = '../web/src/layers.ts';
const { IssuesPage, ReportIssueButton } = await import(issuesFile);
const pics = await import(picturesFile);
const { EntityEditor } = await import(editorFile) as { EntityEditor: (p: Record<string, unknown>) => null };
const { LooksPage } = await import(looksFile);
const { ScopeContext } = await import(scopeFile);
const { ToastHost } = await import(toastFile);
const { unsaved, blocksPage } = await import(unsavedFile);
const { openLayer, takeBack } = await import(layersFile);

const ON = { four_places: false, issue_pictures: true };
/** A page drawn without the setting in its context at all. */
const UNKNOWN = Symbol('unknown');
const project = { id: 'p1', title: 'Garden', kind: 'project' };
const NOT_A_PICTURE = 'Only PNG, JPEG, GIF and WEBP pictures are accepted (SVG is not).';
const OFFLINE = "Can't reach your planner right now. Check your connection, then try again.";

function ent(kind: string, id: string, title: string, data: Record<string, string> = {}, created = '2026-01-01T00:00:00Z') {
  return { id, kind, project_id: 'p1', title, status: kind === 'issue' ? 'Open' : '', approved: null, approved_at: null, prov: {}, data: { name: title, ...data }, flags: {}, created_at: created, updated_at: created };
}
const png = (name: string, type = 'image/png') => new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], name, { type });

type Call = { method: string; url: string; body?: any; name?: string };

/** What the planner holds and answers. `gate` keeps picture uploads waiting; `offline` makes the named uploads fail. */
function planner() {
  const db: Record<string, any[]> = {
    issue: [ent('issue', 'i1', 'Tap drips', { part_id: 'shed', severity: 'Low' })],
    part: [ent('part', 'shed', 'Shed', { type: 'Plugin' })], feature: [], page: [],
    shot: [ent('shot', 's1', 'Door photo', { file: 'f1', issue_id: 'i1', part_id: 'shed' }), ent('shot', 's2', 'Other photo', { file: 'f2', issue_id: 'i2' }), ent('shot', 's0', 'Plain photo', { file: 'f0' })],
  };
  const calls: Call[] = [];
  const state = { failShots: false, offline: new Set<string>(), gate: null as null | { wait: Promise<void>; open: () => void }, atGate: 0 };
  let n = 0;
  const answer = (url: string): any => {
    const [path, query = ''] = url.split('?');
    const q = new URLSearchParams(query);
    if (path === '/api/entities') return db[q.get('kind')!] ?? [];
    if (path === '/api/projects/p1/issues') return db.issue.map((issue) => ({ issue, where: '', comment_count: 0 }));
    if (path === '/api/ai/status') return { hasKey: false, keyHint: '', enabled: false, model: '', models: [] };
    return path.endsWith('/links') || path.endsWith('/comments') ? [] : null;
  };
  const reply = (json: unknown, status = 200) => new Response(JSON.stringify(json), { status });
  const fetchFn = (async (url: string, init: RequestInit = {}) => {
    const method = init.method ?? 'GET';
    const call: Call = { method, url: String(url) };
    if (typeof init.body === 'string') call.body = JSON.parse(init.body);
    const name = (init.headers as Record<string, string> | undefined)?.['x-filename'];
    if (name) call.name = name;
    calls.push(call);
    if (method === 'GET') return state.failShots && call.url.includes('kind=shot') ? reply({ error: 'The planner could not read that.' }, 500) : reply(answer(call.url));
    if (call.url === '/api/files') {
      if (state.gate) { state.atGate++; try { await state.gate.wait; } finally { state.atGate--; } }
      if (state.offline.has(name ?? '')) throw new TypeError('Failed to fetch');
      return reply({ id: `file-${++n}`, url: '' }, 201);
    }
    if (call.url === '/api/entities' && method === 'POST') {
      // The planner files a new issue under Shed, so a picture must take the component the planner returned.
      const data = call.body.kind === 'issue' ? { ...call.body.data, part_id: 'shed' } : call.body.data;
      const e = ent(call.body.kind, `${call.body.kind}-${++n}`, data.name, data, '2026-02-01T00:00:00Z');
      db[call.body.kind].push(e);
      return reply(e, 201);
    }
    if (method === 'PATCH') {
      const id = call.url.split('/').pop();
      const e = Object.values(db).flat().find((x) => x.id === id);
      return reply({ ...e, data: { ...e.data, ...call.body.data }, updated_at: '2026-03-01T00:00:00Z' });
    }
    return reply(null);
  }) as typeof fetch;
  const hold = () => { let open = () => {}; const wait = new Promise<void>((done) => { open = done; }); state.gate = { wait, open: () => { state.gate = null; open(); } }; };
  return { db, calls, state, answer, fetch: fetchFn, hold, changes: () => calls.filter((c) => c.method !== 'GET') };
}

const reactProps = (n: any) => n[Object.keys(n).find((k) => k.startsWith('__reactProps'))!];
const sleep = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));
const insideForm = (n: FakeNode | null): boolean => { for (let p = n?.parentNode ?? null; p; p = p.parentNode) if (p.nodeName === 'FORM') return true; return false; };

/** Draws a screen in a project, with messages, and records what it listens for on the window. */
async function show(t: TestContext, server: ReturnType<typeof planner>, element: unknown, expState: unknown = ON) {
  const scope = { nodeId: null, includeInside: false, ids: null, base: '/p/p1', projectBase: '/p/p1' };
  const screen = createElement(MemoryRouter, { initialEntries: ['/p1/here'] },
    createElement(ScopeContext.Provider, { value: scope },
      createElement(Routes, null, createElement(Route, { element: createElement(Outlet, { context: expState === UNKNOWN ? { project } : { project, expState } }) },
        createElement(Route, { path: '/p1/here', element: createElement('div', null, element as any, createElement(ToastHost)) })))));
  const page = await draw(t, screen, server.answer);
  globalThis.fetch = server.fetch;
  const listeners = new Map<string, Set<(e: any) => void>>();
  Object.assign((globalThis as any).window, {
    addEventListener: (type: string, f: (e: any) => void) => { if (!listeners.has(type)) listeners.set(type, new Set()); listeners.get(type)!.add(f); },
    removeEventListener: (type: string, f: (e: any) => void) => { listeners.get(type)?.delete(f); },
  });
  const settle = screenSettler(page, { held: () => server.state.atGate });
  const all = () => page.all();
  const panel = () => all().find((n) => n.attributes['data-panel'] !== undefined) ?? null;
  const viewer = () => all().find((n) => n.attributes.role === 'dialog' && n.attributes['data-panel'] === undefined && n.attributes['aria-label'] === 'Door photo') ?? null;
  const named = (n: FakeNode) => (n.attributes['aria-label'] ?? n.textContent).trim();
  const button = (label: string, within: FakeNode = page) => {
    const list = within.all().filter((n) => n.nodeName === 'BUTTON');
    return (list.find((n) => named(n) === label) ?? list.find((n) => n.textContent.includes(label))) as any;
  };
  const press = async (label: string, within?: FakeNode) => {
    const b = button(label, within);
    assert.ok(b, `there is a "${label}" button; the page says: ${page.textContent.slice(0, 400)}`);
    await act(async () => reactProps(b).onClick({ preventDefault() {}, stopPropagation() {}, button: 0 }));
    await settle();
  };
  const until = async (ok: () => unknown, what: string) => {
    for (let i = 0; i < 500 && !ok(); i++) await act(async () => sleep(20));
    assert.ok(ok(), `${what}; the page says: ${page.textContent.slice(0, 400)}`);
  };
  const choose = async (files: File[]) => {
    const input: any = (panel() ?? page).all().find((n) => n.nodeName === 'INPUT' && (n.attributes.type ?? (n as any).type) === 'file');
    assert.ok(input, 'there is a file chooser');
    await act(async () => reactProps(input).onChange({ target: { files, value: 'chosen' } }));
    await settle();
  };
  const fire = async (type: string, e: Record<string, unknown>) => {
    let prevented = false;
    const event = { ...e, preventDefault() { prevented = true; }, stopPropagation() {}, returnValue: undefined };
    await act(async () => { for (const f of [...(listeners.get(type) ?? [])]) f(event); });
    await settle();
    return prevented;
  };
  const previews = () => (panel()?.all() ?? []).filter((n) => n.nodeName === 'IMG' && String(n.attributes.src ?? '').startsWith('data:'));
  const typeTitle = async (text: string) => {
    const field: any = all().find((n) => n.nodeName === 'INPUT' && (n.attributes.id ?? (n as any).id) === 'f-name');
    assert.ok(field, 'there is a Title box');
    await act(async () => { field.value = text; reactProps(field).onChange({ target: field, currentTarget: field }); });
  };
  const submit = async () => {
    const form: any = (panel() ?? page).all().find((n) => n.nodeName === 'FORM');
    await act(async () => reactProps(form).onSubmit({ preventDefault() {} }));
    await settle();
  };
  const toasts = () => all().filter((n) => n.attributes.role === 'alert' || n.attributes.role === 'status').map((n) => n.textContent.replace(/×$/, ''));
  return { page, settle, panel, viewer, button, press, until, choose, fire, previews, typeTitle, submit, toasts, listeners, text: () => page.textContent, all };
}

const openNew = async (s: Awaited<ReturnType<typeof show>>) => { await s.press('Report an issue'); assert.ok(s.panel(), 'the panel is open'); };
const openSaved = async (s: Awaited<ReturnType<typeof show>>) => { await s.press('Tap drips'); assert.ok(s.panel(), 'the issue is open'); };
const pictureButtons = (s: Awaited<ReturnType<typeof show>>) => {
  const section = s.panel()!.all().find((n) => n.nodeName === 'SECTION')!;
  return section.all().filter((n) => n.nodeName === 'BUTTON');
};
const after = (calls: Call[], from: number) => calls.slice(from).filter((c) => c.method !== 'GET');

// ---- Rules that need no screen ----

test('issue pictures: the limit and the refusals are the planner\'s, with the right plural', () => {
  assert.equal(pics.PICTURE_MAX_BYTES, MAX_PICTURE_BYTES);
  assert.deepEqual(pics.PICTURE_TYPES, ['image/png', 'image/jpeg', 'image/gif', 'image/webp']);
  const big = Object.defineProperty(png('big.png'), 'size', { value: MAX_PICTURE_BYTES + 1 });
  const r = pics.checkPictures([png('a.png'), png('notes.txt', 'text/plain'), png('logo.svg', 'image/svg+xml'), big]);
  assert.deepEqual(r.ok.map((f: File) => f.name), ['a.png']);
  assert.equal(r.refused, `notes.txt, logo.svg were not added. ${NOT_A_PICTURE} big.png is over 10 MB, so it was not added. Make it smaller (for example save it as JPEG) and add it again.`);
  assert.equal(pics.checkPictures([png('a.png')]).refused, '');
  assert.equal(pics.checkPictures([png('x.txt', 'text/plain')]).refused, `x.txt was not added. ${NOT_A_PICTURE}`);
});

test('issue pictures: a paste is a picture only when the clipboard holds one and no plain text', () => {
  assert.equal(pics.picturesFromClipboard({ types: ['text/plain'], files: [] }), null);
  assert.equal(pics.picturesFromClipboard({ types: ['text/plain', 'Files'], files: [png('image.png')] }), null);
  assert.equal(pics.picturesFromClipboard({ types: ['Files'], files: [png('notes.txt', 'text/plain')] }), null);
  assert.equal(pics.picturesFromClipboard(null), null);
  assert.deepEqual(pics.picturesFromClipboard({ types: ['Files'], files: [png('image.png')] }).map((f: File) => f.name), ['image.png']);
});

test('issue pictures: the "not added" message names each picture, gives the planner\'s reason and the next step', () => {
  assert.equal(pics.notAddedMessage({ added: 1, failed: [{ name: 'IMG_2041.jpg', reason: '' }] }), 'Your issue is saved. 1 picture was not added: IMG_2041. Open the issue and add it again.');
  assert.equal(pics.notAddedMessage({ added: 0, failed: [{ name: 'IMG_1.png', reason: OFFLINE }, { name: 'IMG_2.png', reason: OFFLINE }] }),
    `Your issue is saved. 2 pictures were not added: IMG_1, IMG_2. ${OFFLINE} Open the issue and add them again.`);
});

test('issue pictures: previews are data: addresses, read with FileReader', async () => {
  const url = await pics.dataAddress(png('a.png'));
  assert.match(url, /^data:image\/png;base64,/);
  const source = readFileSync(new URL('../web/src/issue-pictures.tsx', import.meta.url), 'utf8');
  assert.doesNotMatch(source, /createObjectURL/);
});

// ---- Off ----

for (const [name, exp] of [['unknown', UNKNOWN], ['still loading', 'loading'], ['failed to load', 'failed'], ['off', { four_places: false, issue_pictures: false }]] as const) {
  test(`issue pictures ${name}: the issue form is as it always was, and nothing extra is asked for`, async (t) => {
    const server = planner();
    const s = await show(t, server, createElement(IssuesPage), exp);
    await openNew(s);
    assert.doesNotMatch(s.panel()!.textContent, /Pictures|Add pictures|Claude Code can see these/);
    assert.equal(s.listeners.get('paste')?.size ?? 0, 0, 'nothing listens for a paste');
    assert.equal(s.listeners.get('drop')?.size ?? 0, 0, 'nothing listens for a drop');
    // The new-issue form is drawn exactly as the form on its own.
    const drawn = serial(s.panel()!.all().find((n) => n.nodeName === 'FORM')!);
    await s.press('Close');
    await openSaved(s);
    assert.doesNotMatch(s.panel()!.textContent, /Pictures|Add pictures/);
    assert.ok(!server.calls.some((c) => c.url.includes('kind=shot')), 'the pictures are not read');
    const plain = await show(t, planner(), createElement(EntityEditor, { kind: 'issue', projectId: 'p1', initial: { part_id: '', type: 'Bug', severity: 'Not set' }, options: { part: server.db.part, feature: [] }, onSaved() {} }), exp);
    assert.equal(drawn, serial(plain.all().find((n) => n.nodeName === 'FORM')!));
  });
}

/** A form's markup, with the ids React makes up left out (they differ between two drawings). */
function serial(n: FakeNode): string {
  if (n.nodeType === 3) return n.nodeValue;
  const attrs = Object.entries(n.attributes).map(([k, v]) => `${k}=${v.replace(/«[^»]*»|:r[0-9a-z]+:|_r_[0-9a-z]+_/g, 'ID')}`).sort().join(' ');
  return `<${n.nodeName} ${attrs}>${n.childNodes.map(serial).join('')}</${n.nodeName}>`;
}

// ---- New issue ----

test('new issue: chosen pictures stay as previews, nothing is sent before Create, Remove takes one out, closing asks', async (t) => {
  const server = planner();
  const s = await show(t, server, createElement(IssuesPage));
  await openNew(s);
  const text = s.panel()!.textContent;
  assert.match(text, /Pictures/);
  assert.match(text, /Claude Code can see these when it reads this issue\./);
  assert.ok(s.button('Add pictures', s.panel()!), 'there is an Add pictures button');
  await s.choose([png('IMG_2041.png'), png('IMG_2042.png')]);
  assert.equal(s.previews().length, 2);
  assert.ok(s.all().filter((n) => n.nodeName === 'IMG').every((n) => !String(n.attributes.src ?? '').startsWith('blob:')), 'no preview is a blob: address');
  assert.ok(s.button('Remove IMG_2041', s.panel()!) && s.button('Remove IMG_2042', s.panel()!), 'each Remove names its picture');
  assert.deepEqual(server.changes(), [], 'nothing is sent before Create');
  // Closing asks first, in words about the pictures.
  await s.press('Close', s.panel()!.all().find((n) => n.nodeName === 'DIV')!);
  const q = unsaved.pending();
  assert.ok(q, 'closing asks first');
  assert.equal(q.words.title, 'Discard unsaved changes?');
  assert.match(q.words.body, /pictures you chose are not added yet/);
  await act(async () => q.stay());
  assert.ok(s.panel(), 'Keep editing keeps the panel');
  await s.press('Remove IMG_2042');
  assert.equal(s.previews().length, 1);
  assert.deepEqual(s.previews().map((n) => n.attributes.alt), ['IMG_2041']);
  // A file that is not a picture is refused in the planner's words, and the others are kept.
  await s.choose([png('notes.txt', 'text/plain'), png('IMG_2043.png')]);
  assert.equal(s.previews().length, 2);
  assert.ok(s.panel()!.all().some((n) => n.attributes.role === 'alert' && n.textContent === `notes.txt was not added. ${NOT_A_PICTURE}`));
  // Removing every picture leaves nothing unsaved.
  await s.press('Remove IMG_2041'); await s.press('Remove IMG_2043');
  await s.press('Close', s.panel()!.all().find((n) => n.nodeName === 'DIV')!);
  assert.equal(unsaved.pending(), null);
  assert.equal(s.panel(), null);
});

test('new issue: Create saves the issue first and closes, then each picture goes after it, with the issue and its component', async (t) => {
  const server = planner();
  const s = await show(t, server, createElement(IssuesPage));
  await openNew(s);
  await s.choose([png('IMG_2041.png'), png('IMG_2042.png')]);
  await s.typeTitle('Gate squeaks');
  server.hold();
  await s.submit();
  assert.equal(s.panel(), null, 'the panel closes as before');
  const first = server.changes();
  assert.equal(first.length, 2);
  assert.deepEqual([first[0].method, first[0].url, first[0].body.kind], ['POST', '/api/entities', 'issue']);
  assert.deepEqual([first[1].url, first[1].name], ['/api/files', 'IMG_2041.png']);
  // While they are on their way, closing the tab asks, but a move inside the app does not.
  assert.equal(pics.stillSending(), true);
  assert.equal(await s.fire('beforeunload', {}), true, 'closing the tab asks');
  assert.equal(blocksPage({ currentLocation: { pathname: '/p1/here' }, nextLocation: { pathname: '/p1/tasks' } }), false, 'a move inside the app does not ask');
  assert.equal(unsaved.mustAsk({ by: 'opening a page', from: '/p1/here', to: '/p1/tasks' }), false);
  server.state.gate!.open();
  await s.settle();
  const issue = server.db.issue.find((i) => i.title === 'Gate squeaks')!;
  assert.deepEqual(server.changes().map((c) => `${c.method} ${c.url} ${c.body?.kind ?? c.name}`), [
    'POST /api/entities issue', 'POST /api/files IMG_2041.png', 'POST /api/entities shot', 'POST /api/files IMG_2042.png', 'POST /api/entities shot']);
  for (const c of server.changes().filter((x) => x.body?.kind === 'shot')) {
    assert.equal(c.body.data.issue_id, issue.id);
    assert.equal(c.body.data.part_id, 'shed', 'the component the planner returned for the issue');
    assert.match(c.body.data.file, /^file-/);
  }
  assert.equal(pics.stillSending(), false);
  assert.equal(await s.fire('beforeunload', {}), false, 'once everything is in, closing the tab does not ask');
  assert.ok(s.toasts().includes('Added 2 pictures to the issue.'), `the message says so: ${s.toasts()}`);
});

test('new issue: when one of two pictures fails, a message of its own names it and says what to do', async (t) => {
  const server = planner();
  server.state.offline.add('IMG_2042.png');
  const s = await show(t, server, createElement(IssuesPage));
  await openNew(s);
  await s.choose([png('IMG_2041.png'), png('IMG_2042.png')]);
  await s.typeTitle('Gate squeaks');
  await s.submit();
  await s.until(() => s.toasts().some((x) => x.startsWith('Your issue is saved.')), 'the failure is said');
  assert.ok(s.toasts().includes(`Your issue is saved. 1 picture was not added: IMG_2042. ${OFFLINE} Open the issue and add it again.`), String(s.toasts()));
  assert.equal(server.changes().filter((c) => c.body?.kind === 'shot').length, 1, 'the other picture is added');
});

test('new issue: pasting text stays text; a picture pasted anywhere in the panel, also in a text box, is added', async (t) => {
  const server = planner();
  const s = await show(t, server, createElement(IssuesPage));
  await openNew(s);
  const box = s.panel()!.all().find((n) => n.nodeName === 'TEXTAREA');
  assert.equal(await s.fire('paste', { target: box, clipboardData: { types: ['text/plain'], files: [] } }), false, 'text is pasted as text');
  assert.equal(await s.fire('paste', { target: box, clipboardData: { types: ['text/plain', 'Files'], files: [png('image.png')] } }), false, 'with text in it, it is a paste of text');
  assert.equal(s.previews().length, 0);
  assert.equal(await s.fire('paste', { target: box, clipboardData: { types: ['Files'], files: [png('image.png')] } }), true);
  await s.until(() => s.previews().length === 1, 'the pasted picture is shown');
  assert.match(s.previews()[0].attributes.alt, /^Pasted picture \d+$/);
  // While a question is on top, paste and drop add nothing, and a dropped file is still kept from the browser.
  const question = openLayer({ contains: () => false });
  assert.equal(await s.fire('paste', { target: box, clipboardData: { types: ['Files'], files: [png('image.png')] } }), false);
  assert.equal(await s.fire('drop', { dataTransfer: { types: ['Files'], files: [png('IMG_9.png')] } }), true, 'the browser does not open the file');
  assert.equal(s.previews().length, 1);
  question();
  assert.equal(await s.fire('dragover', { dataTransfer: { types: ['Files'], files: [] } }), true, 'the panel takes a dragged file');
  assert.equal(await s.fire('drop', { dataTransfer: { types: ['Files'], files: [png('IMG_9.png')] } }), true);
  await s.until(() => s.previews().length === 2, 'the dropped picture is shown');
  assert.equal(await s.fire('drop', { dataTransfer: { types: ['text/plain'], files: [] } }), false, 'dropped text is left alone');
  assert.deepEqual(server.changes(), []);
  await act(async () => { unsaved.closeEdited(); });
});

test('new issue: Report an issue on other pages has the same Pictures part', async (t) => {
  const s = await show(t, planner(), createElement(ReportIssueButton, { partId: 'shed' }));
  await openNew(s);
  assert.match(s.panel()!.textContent, /Claude Code can see these when it reads this issue\./);
  await s.choose([png('IMG_1.png')]);
  assert.equal(s.previews().length, 1);
  await act(async () => { unsaved.closeEdited(); });
});

test('pictures part: every button has a name and is at least 44 px', async (t) => {
  const s = await show(t, planner(), createElement(IssuesPage));
  await openNew(s);
  await s.choose([png('IMG_1.png')]);
  const newButtons = pictureButtons(s);
  assert.equal(newButtons.length, 2);
  for (const b of newButtons) { assert.ok((b.attributes['aria-label'] ?? b.textContent).trim()); assert.match(b.attributes.class, /\bmin-h-11\b/); }
  await act(async () => { unsaved.closeEdited(); });
  await openSaved(s);
  await s.until(() => s.button('Door photo', s.panel()!), 'the thumbnail is shown');
  for (const b of pictureButtons(s)) { assert.ok((b.attributes['aria-label'] ?? b.textContent).trim()); assert.match(b.attributes.class, /\bmin-h-11\b|\bmin-h-24\b/); }
});

// ---- Saved issue ----

test('saved issue: its own pictures show as named thumbnails of at least 88 px; one that cannot load says so', async (t) => {
  const server = planner();
  const s = await show(t, server, createElement(IssuesPage));
  await openSaved(s);
  await s.until(() => s.button('Door photo', s.panel()!), 'the thumbnail is shown');
  const thumbs = pictureButtons(s).filter((b) => b.textContent !== 'Add pictures');
  assert.deepEqual(thumbs.map((b) => b.attributes['aria-label']), ['Door photo'], 'only the pictures of this issue');
  assert.match(thumbs[0].attributes.class, /\bw-24\b/);
  assert.match(thumbs[0].attributes.class, /\bmin-h-24\b/);
  const img: any = thumbs[0].all().find((n) => n.nodeName === 'IMG');
  assert.equal(img.attributes.src, '/api/files/f1');
  await act(async () => reactProps(img).onError());
  const broken = pictureButtons(s).find((b) => b.textContent.includes('Door photo'))!;
  assert.match(broken.textContent, /This picture could not be shown/);
  assert.equal(broken.attributes['aria-label'], 'Door photo: this picture could not be shown');
});

test('saved issue: when the pictures cannot be read, the part says so with Try again, and the issue still works', async (t) => {
  const server = planner();
  server.state.failShots = true;
  const s = await show(t, server, createElement(IssuesPage));
  await openSaved(s);
  await s.until(() => /The pictures could not be loaded/.test(s.panel()!.textContent), 'the part says so');
  assert.ok(s.button('Save', s.panel()!), 'the issue can still be saved');
  server.state.failShots = false;
  await s.press('Try again', s.panel()!);
  await s.until(() => s.button('Door photo', s.panel()!), 'Try again shows the pictures');
});

test('saved issue: Add pictures adds at once, says Uploading…, with the issue and its component', async (t) => {
  const server = planner();
  const s = await show(t, server, createElement(IssuesPage));
  await openSaved(s);
  server.hold();
  await s.choose([png('IMG_3001.png')]);
  assert.ok(s.button('Uploading…', s.panel()!), 'the button says Uploading…');
  assert.equal(await s.fire('beforeunload', {}), true, 'closing the tab asks while it is sent');
  server.state.gate!.open();
  await s.settle();
  const sent = server.changes();
  assert.deepEqual(sent.map((c) => c.url), ['/api/files', '/api/entities']);
  assert.deepEqual([sent[1].body.kind, sent[1].body.data.issue_id, sent[1].body.data.part_id, sent[1].body.data.name], ['shot', 'i1', 'shed', 'IMG 3001']);
  assert.ok(s.toasts().includes('Added 1 picture.'));
  await s.until(() => s.button('IMG 3001', s.panel()!), 'the new picture is shown');
});

test('saved issue: the viewer opens outside the form; its Save, Close and Delete send nothing for the issue', async (t) => {
  const server = planner();
  const s = await show(t, server, createElement(IssuesPage));
  await openSaved(s);
  await s.until(() => s.button('Door photo', s.panel()!), 'the thumbnail is shown');
  const openViewer = async () => { await s.press('Door photo', s.panel()!); await s.until(() => s.viewer(), 'the viewer opens'); };
  await openViewer();
  assert.equal(insideForm(s.viewer()), false, 'the viewer is not inside the issue form');
  assert.equal(s.panel()!.all().includes(s.viewer()!), false, 'the viewer is drawn after the side panel, not in it');
  let from = server.calls.length;
  await s.press('Save', s.viewer()!);
  assert.deepEqual(after(server.calls, from).map((c) => `${c.method} ${c.url}`), ['PATCH /api/entities/s1'], 'Save saves the picture only');
  await s.until(() => !s.viewer(), 'the viewer closes after saving');
  await openViewer();
  from = server.calls.length;
  await s.press('Close', s.viewer()!);
  assert.equal(s.viewer(), null);
  assert.deepEqual(after(server.calls, from), [], 'Close sends nothing');
  await openViewer();
  from = server.calls.length;
  await s.press('Delete', s.viewer()!);
  assert.deepEqual(after(server.calls, from), [], 'Delete only asks');
  await s.press('Cancel');
  assert.ok(s.viewer() && s.panel(), 'Cancel keeps the picture and the issue open');
  await s.press('Close', s.viewer()!);
  assert.ok(s.panel(), 'the issue stays open');
});

test('saved issue: Back with a picture open closes the picture and keeps the issue open', async (t) => {
  const server = planner();
  const s = await show(t, server, createElement(IssuesPage));
  await openSaved(s);
  await s.until(() => s.button('Door photo', s.panel()!), 'the thumbnail is shown');
  await s.press('Door photo', s.panel()!);
  await s.until(() => s.viewer(), 'the viewer opens');
  assert.equal(blocksPage({ currentLocation: { pathname: '/p1/here' }, nextLocation: { pathname: '/p1' }, historyAction: 'POP' }), true, 'Back is held for the picture');
  const close = takeBack();
  assert.ok(close);
  await act(async () => close!());
  await s.settle();
  assert.equal(s.viewer(), null, 'the picture is closed');
  assert.ok(s.panel(), 'the issue is still open');
  // Paste goes to the issue again once the picture is closed; while it was open, the viewer was on top.
  assert.ok(s.listeners.get('paste')?.size, 'the issue listens for a paste');
});

test('saved issue: if the viewer cannot be loaded, a message says to reload the page and nothing else goes', async (t) => {
  t.mock.method(console, 'error', () => {});
  let closed = 0;
  const Broken = pics.viewerFrom(() => Promise.reject(new Error('Failed to fetch dynamically imported module')));
  const shot = ent('shot', 's1', 'Door photo', { file: 'f1', issue_id: 'i1' });
  const s = await show(t, planner(), createElement(Broken, { shot, parts: [], onClose: () => { closed++; } }));
  await s.until(() => s.toasts().includes(pics.VIEWER_FAILED), 'the message is shown');
  assert.match(pics.VIEWER_FAILED, /Reload the page/);
  assert.equal(closed, 1, 'the viewer closes, so the issue and its thumbnails stay');
});

test('the viewer is the Screenshots one, fetched only when opened, and the issue page does not carry it', () => {
  const looks = readFileSync(new URL('../web/src/looks.tsx', import.meta.url), 'utf8');
  assert.match(looks, /^export \{ Lightbox \};$/m);
  assert.match(looks, /^function Lightbox\(/m);
  assert.match(looks, /useBackCloses\(dialog, close\)/);
  const source = readFileSync(new URL('../web/src/issue-pictures.tsx', import.meta.url), 'utf8');
  assert.match(source, /lazyPage\(load, 'Lightbox'/);
  assert.match(source, /import\('\.\/looks\.tsx'\)/);
  assert.doesNotMatch(source, /^import \{[^}]*\} from '\.\/looks\.tsx'/m, 'looks.tsx is only imported for its types');
  const issues = readFileSync(new URL('../web/src/issues.tsx', import.meta.url), 'utf8');
  assert.doesNotMatch(issues, /from '\.\/looks\.tsx'/);
});

test('the code that adds pictures is fetched only when pictures are added, on both pages, so the first screen does not carry it', () => {
  for (const file of ['issue-pictures.tsx', 'looks.tsx']) {
    const source = readFileSync(new URL(`../web/src/${file}`, import.meta.url), 'utf8');
    assert.doesNotMatch(source, /^import \{[^}]*\} from '\.\/add-pictures\.ts'/m, `${file} imports add-pictures.ts only for its types`);
    assert.match(source, /await import\('\.\/add-pictures\.ts'\)/, `${file} fetches add-pictures.ts when pictures are added`);
  }
  // When that code cannot be fetched, a new issue's pictures are each named as not added, with what to do.
  const text = pics.notAddedMessage({ added: 0, failed: [{ name: 'IMG_2041.png', reason: pics.PART_NOT_LOADED }, { name: 'IMG_2042.png', reason: pics.PART_NOT_LOADED }] });
  assert.equal(text, 'Your issue is saved. 2 pictures were not added: IMG_2041, IMG_2042. Part of the page did not load. Reload the page first. Open the issue and add them again.');
});

// ---- Screenshots page ----

test('Screenshots page: a picture of an issue says which one, only while the setting is on', async (t) => {
  const on = planner();
  const s = await show(t, on, createElement(LooksPage));
  await s.until(() => /Door photo/.test(s.text()), 'the pictures are shown');
  await s.until(() => /Issue: Tap drips/.test(s.text()), 'the issue is named');
  assert.equal(s.text().match(/Issue: /g)?.length, 1, 'only the picture whose issue exists says so');
  const off = planner();
  const o = await show(t, off, createElement(LooksPage), { four_places: false, issue_pictures: false });
  await o.until(() => /Door photo/.test(o.text()), 'the pictures are shown');
  assert.doesNotMatch(o.text(), /Issue: /);
  assert.ok(!off.calls.some((c) => c.url.includes('kind=issue')), 'the issues are not read while it is off');
});
