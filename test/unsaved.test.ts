// Nothing typed is thrown away without asking: closing a side panel, following a link, the Back button,
// logging out and closing the tab.
import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { join } from 'node:path';
import { act, createElement } from 'react';
import ts from 'typescript';
import { createMemoryRouter } from 'react-router-dom';
import { QUESTION, blocksPage, commentQuestion, createUnsaved, hasChanges, mustAsk, unsaved, warnBeforeUnload } from '../web/src/unsaved.ts';
import type { Form } from '../web/src/unsaved.ts';

const read = (f: string) => readFileSync(join(import.meta.dirname, '..', 'web', 'src', f), 'utf8');

const panel = { close: () => {} }, otherPanel = { close: () => {} };
const onPage = (dirty: boolean): Form => ({ panel: null, dirty });
const inPanel = (dirty: boolean, p = panel): Form => ({ panel: p, dirty });
const everyWay = (form: Form) => [
  { by: 'closing a panel', panel }, { by: 'opening a page', from: '/a', to: '/b' }, { by: 'replacing a form', form }, { by: 'leaving the app' },
] as const;

const removers: (() => void)[] = [];
const onScreen = (form: Form) => { removers.push(unsaved.add(form)); return form; };
afterEach(() => { unsaved.pending()?.stay(); for (const remove of removers.splice(0)) remove(); });

test('unsaved: nothing is asked when nothing changed, or after saving', () => {
  const form = inPanel(false);
  for (const leaving of everyWay(form)) {
    assert.equal(mustAsk([], leaving), false, leaving.by);
    assert.equal(mustAsk([form, onPage(false)], leaving), false, leaving.by);
  }
});

test('unsaved: every way of leaving an edited form asks', () => {
  const form = inPanel(true);
  for (const leaving of everyWay(form)) assert.equal(mustAsk([form], leaving), true, leaving.by);
});

test('unsaved: closing a panel asks only about what is in that panel', () => {
  const close = { by: 'closing a panel', panel } as const;
  assert.equal(mustAsk([onPage(true), inPanel(true, otherPanel), inPanel(false)], close), false);
  assert.equal(mustAsk([onPage(false), inPanel(true)], close), true);
});

test('unsaved: staying on the same page loses nothing, so it is not asked', () => {
  assert.equal(mustAsk([onPage(true)], { by: 'opening a page', from: '/p/1/issues', to: '/p/1/issues' }), false);
  assert.equal(mustAsk([inPanel(true)], { by: 'opening a page', from: '/p/1/features/2', to: '/p/1/features/3' }), true);
});

test('unsaved: replacing one form asks only about that form', () => {
  const clean = onPage(false);
  assert.equal(mustAsk([clean, inPanel(true)], { by: 'replacing a form', form: clean }), false);
});

test('unsaved: typing something and undoing it is not a change', () => {
  const saved = { name: 'Dark mode' };
  assert.equal(hasChanges(saved, { name: 'Dark mode' }), false);
  assert.equal(hasChanges(saved, { name: 'Dark mode', notes: '' }), false);
  assert.equal(hasChanges(saved, { name: 'Dark mode ' }), true);
  assert.equal(hasChanges(saved, { name: '' }), true);
  assert.equal(hasChanges(saved, {}), true);
  assert.equal(hasChanges(saved, { ...saved, notes: 'x' }), true);
});

test('unsaved: a list that was never set reads as its first choice', () => {
  const defaults = { priority: 'Not set' };
  assert.equal(hasChanges({}, { priority: 'Not set' }, defaults), false);
  assert.equal(hasChanges({}, { priority: 'High' }, defaults), true);
  assert.equal(hasChanges({ priority: 'High' }, { priority: 'Not set' }, defaults), true);
});

test('unsaved: leaving goes at once when nothing would be lost', () => {
  const changes = createUnsaved();
  changes.add(onPage(false));
  let went = 0;
  changes.leave({ by: 'leaving the app' }, () => { went++; });
  assert.equal(went, 1);
  assert.equal(changes.pending(), null);
});

test('unsaved: "Keep editing" stays; "Discard changes" goes, once', () => {
  const changes = createUnsaved();
  changes.add(inPanel(true));
  let went = 0, told = 0;
  const stop = changes.subscribe(() => { told++; });
  const close = () => changes.leave({ by: 'closing a panel', panel }, () => { went++; });
  close();
  assert.equal(went, 0);
  changes.pending()!.stay();
  assert.equal(went, 0);
  assert.equal(changes.pending(), null);
  close();
  changes.pending()!.leave();
  assert.equal(went, 1);
  assert.equal(changes.pending(), null);
  assert.equal(told, 4);
  stop();
});

test('unsaved: discarding by moving to another page closes only the panels that held changes, once each', () => {
  const changes = createUnsaved();
  const closed: string[] = [];
  const edited = { close: () => closed.push('edited') }, untouched = { close: () => closed.push('untouched') };
  for (const form of [inPanel(true, edited), inPanel(true, edited), inPanel(false, untouched), onPage(true)]) changes.add(form);
  changes.closeEdited();
  assert.deepEqual(closed, ['edited']);
});

test('unsaved: a form that left the screen is forgotten', () => {
  const changes = createUnsaved();
  const remove = changes.add(onPage(true));
  assert.equal(changes.mustAsk({ by: 'leaving the app' }), true);
  remove();
  assert.equal(changes.mustAsk({ by: 'leaving the app' }), false);
});

test('unsaved: after choosing to leave the app, the browser does not ask a second time', () => {
  const changes = createUnsaved();
  const form = onPage(true);
  changes.add(form);
  changes.discardAll();
  form.dirty = true; // the form may draw itself again before the page has gone
  assert.equal(changes.mustAsk({ by: 'leaving the app' }), false);
});

test('unsaved: closing the tab brings up the browser warning only while something is unsaved', () => {
  const listeners = new Map<string, (e: BeforeUnloadEvent) => void>();
  const tab = {
    addEventListener: (type: string, f: (e: BeforeUnloadEvent) => void) => { listeners.set(type, f); },
    removeEventListener: (type: string, f: (e: BeforeUnloadEvent) => void) => { if (listeners.get(type) === f) listeners.delete(type); },
  };
  const changes = createUnsaved();
  const form = onPage(false);
  changes.add(form);
  const stop = warnBeforeUnload(tab, changes);
  const closing = () => {
    const e = { prevented: false, returnValue: undefined as unknown, preventDefault() { this.prevented = true; } };
    listeners.get('beforeunload')!(e as unknown as BeforeUnloadEvent);
    return e;
  };
  assert.deepEqual([closing().prevented, closing().returnValue], [false, undefined]);
  form.dirty = true;
  assert.deepEqual([closing().prevented, closing().returnValue], [true, '']);
  stop();
  assert.equal(listeners.size, 0);
});

const router = (at: string[]) => {
  const r = createMemoryRouter([{ path: '*', element: null }], { initialEntries: at, initialIndex: at.length - 1 });
  r.getBlocker('leave', blocksPage);
  return r;
};
const settle = () => new Promise((done) => setTimeout(done, 0));

test('unsaved: a link waits for an answer; staying keeps the page and discarding moves on', async () => {
  const r = router(['/p/1/features/2']);
  onScreen(onPage(true));
  await r.navigate('/settings');
  let blocker = r.state.blockers.get('leave')!;
  assert.equal(blocker.state, 'blocked');
  assert.equal(r.state.location.pathname, '/p/1/features/2');
  blocker.reset!();
  assert.equal(r.state.location.pathname, '/p/1/features/2');
  await r.navigate('/settings');
  blocker = r.state.blockers.get('leave')!;
  blocker.proceed!();
  await settle();
  assert.equal(r.state.location.pathname, '/settings');
});

test('unsaved: the Back button is held back too', async () => {
  const r = router(['/projects', '/p/1/definition']);
  onScreen(onPage(true));
  await r.navigate(-1);
  await settle();
  assert.equal(r.state.blockers.get('leave')!.state, 'blocked');
  assert.equal(r.state.location.pathname, '/p/1/definition');
});

test('unsaved: with nothing changed a link just opens', async () => {
  const r = router(['/projects']);
  onScreen(onPage(false));
  await r.navigate('/settings');
  assert.equal(r.state.location.pathname, '/settings');
});

test('unsaved: the question is plain and says what each answer does', () => {
  assert.equal(QUESTION.stay, 'Keep editing');
  assert.equal(QUESTION.leave, 'Discard changes');
  assert.match(QUESTION.body, /not been saved\..*“Keep editing”.*Save/);
});

test('unsaved: the web app registers beforeunload and holds back page changes', () => {
  assert.match(read('unsaved.ts'), /addEventListener\('beforeunload'/);
  const guard = read('leave-guard.tsx');
  assert.match(guard, /useEffect\(\(\) => warnBeforeUnload\(window\), \[\]\)/);
  assert.match(guard, /useBlocker\(blocksPage\)/);
  assert.match(guard, /unsaved\.closeEdited\(\); blocker\.proceed\(\);/);
  assert.match(guard, /<Confirm [^\n]*focusCancel/);
  assert.match(read('App.tsx'), /<LeaveGuard /);
  // useBlocker only works under a data router.
  assert.match(read('main.tsx'), /import \{ BrowserRouter \} from '\.\/router\.tsx';/);
  assert.match(read('router.tsx'), /createBrowserRouter\(/);
});

test('unsaved: the side panel asks on Close, Escape and a click outside', () => {
  const drawer = /export function Drawer\([\s\S]*?\n}\n/.exec(read('ui.tsx'))![0];
  assert.match(drawer, /unsaved\.leave\(\{ by: 'closing a panel', panel: id \}, onClose\)/);
  assert.equal(drawer.match(/onClick=\{close\}/g)?.length, 2);
  assert.doesNotMatch(drawer, /onClick=\{onClose\}|onClose\(\)/);
  assert.match(drawer, /e\.stopPropagation\(\); close\(\);/);
  assert.match(drawer, /<PanelContext\.Provider value=\{id\}>/);
});

test('unsaved: the record form reports its changes and its typed comment, and is clean after save and delete', () => {
  const editor = read('EntityEditor.tsx');
  assert.match(editor, /useUnsaved\(!gone && \(dirty \|\| commentTyped\)\)/);
  assert.match(editor, /form\.dirty = commentTyped; onSaved\(e\)/);
  assert.match(editor, /form\.dirty = false; setGone\(true\); setAskDelete\(null\); onDeleted\?\.\(\)/);
  assert.match(editor, /<StatusControl entity=\{entity\} onChanged=\{setRestatused\} \/>/); // no question, and typed text stays
  assert.match(editor, /<Comments [^\n]*onTyped=\{setCommentTyped\}/);
  assert.match(read('App.tsx'), /const logOut = \(\) => unsaved\.leave\(\{ by: 'leaving the app' \}/);
});

// The record form itself, drawn by React into just enough of a page to type in it and press its buttons.
registerHooks({
  load(url, context, nextLoad) {
    if (!url.endsWith('.tsx')) return nextLoad(url, context);
    const source = ts.transpileModule(readFileSync(new URL(url), 'utf8'), { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2023 } }).outputText;
    return { format: 'module', source, shortCircuit: true };
  },
});

class Node_ {
  childNodes: Node_[] = []; parentNode: Node_ | null = null; style = { setProperty() {} }; attributes: Record<string, string> = {};
  namespaceURI = 'http://www.w3.org/1999/xhtml'; value = ''; nodeValue = ''; nodeType: number; nodeName: string; ownerDocument: any;
  constructor(nodeType: number, nodeName: string, ownerDocument: any) { this.nodeType = nodeType; this.nodeName = nodeName; this.ownerDocument = ownerDocument; }
  get tagName() { return this.nodeName; }
  get firstChild() { return this.childNodes[0] ?? null; }
  get options(): Node_[] { return this.all().filter((n) => n.nodeName === 'OPTION'); }
  set textContent(text: string) { this.childNodes = []; this.nodeValue = text; }
  get textContent(): string { return this.childNodes.length ? this.childNodes.map((n) => n.textContent).join('') : this.nodeValue; }
  all(): Node_[] { return this.childNodes.flatMap((n) => [n, ...n.all()]); }
  appendChild(n: Node_) { return this.insertBefore(n, null); }
  insertBefore(n: Node_, before: Node_ | null) { n.parentNode?.removeChild(n); this.childNodes.splice(before ? this.childNodes.indexOf(before) : this.childNodes.length, 0, n); n.parentNode = this; return n; }
  removeChild(n: Node_) { this.childNodes.splice(this.childNodes.indexOf(n), 1); n.parentNode = null; return n; }
  setAttribute(k: string, v: string) { this.attributes[k] = String(v); }
  removeAttribute(k: string) { delete this.attributes[k]; }
  addEventListener() {} removeEventListener() {} scrollIntoView() {} focus() {}
}
const page: any = new Node_(9, '#document', null);
page.createElement = page.createElementNS = (a: string, b?: string) => new Node_(1, (typeof b === 'string' ? b : a).toUpperCase(), page);
page.createTextNode = (text: string) => { const n = new Node_(3, '#text', page); n.nodeValue = text; return n; };
Object.assign(globalThis, { document: page, window: { document: page, HTMLIFrameElement: class {}, addEventListener() {}, removeEventListener() {} }, IS_REACT_ACT_ENVIRONMENT: true });

/** Draws the form for a saved record and notes what it sends to the server. */
async function recordForm(t: { after(f: () => unknown): void }, kind = 'task') {
  const { createRoot } = await import('react-dom/client');
  const file: string = '../web/src/EntityEditor.tsx';
  const { EntityEditor } = await import(file);
  const task = { id: 't1', project_id: 'p1', kind, title: 'Dark mode', status: 'Planned', data: { name: 'Dark mode' }, flags: {}, prov: {}, approved: null, approved_at: null, updated_at: '2026-01-01' };
  const sent: string[] = []; let saved = 0;
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    if (init.method !== 'GET') sent.push(`${init.method} ${url}`);
    return new Response(JSON.stringify(url.endsWith('/comments') ? [] : task));
  }) as typeof fetch;
  const box = page.createElement('div');
  const root = createRoot(box);
  t.after(async () => { await act(async () => root.unmount()); globalThis.fetch = realFetch; });
  await act(async () => root.render(createElement(EntityEditor, { entity: task, kind, projectId: 'p1', onSaved: () => { saved++; } })));
  const find = (what: (n: any) => boolean): any => { const n = box.all().find(what); assert.ok(n, 'not on screen'); return n; };
  const props = (n: any) => n[Object.keys(n).find((k) => k.startsWith('__reactProps'))!];
  const event = { preventDefault() {} };
  const commentBox = () => find((n) => n.attributes['aria-label'] === 'New comment');
  return {
    sent, saved: () => saved, commentBox,
    typeComment: (value: string) => act(async () => props(commentBox()).onChange({ target: { value } })),
    save: () => act(async () => props(find((n) => n.nodeName === 'FORM')).onSubmit(event)),
    press: (label: string) => act(async () => props(find((n) => n.nodeName === 'BUTTON' && n.textContent === label)).onClick(event)),
    answer: (how: 'stay' | 'leave') => act(async () => unsaved.pending()![how]()),
  };
}

test('unsaved: Save with a typed comment asks first, and "Keep editing" keeps the comment', async (t) => {
  const form = await recordForm(t);
  await form.typeComment('Remember the phone layout');
  await form.save();
  assert.deepEqual(unsaved.pending()?.words, commentQuestion('save'));
  assert.deepEqual([form.sent, form.saved()], [[], 0]);
  await form.answer('stay');
  assert.deepEqual([form.sent, form.saved()], [[], 0]);
  assert.equal(form.commentBox().value, 'Remember the phone layout');
  await form.save();
  await form.answer('leave');
  assert.deepEqual([form.sent, form.saved()], [['PATCH /api/entities/t1'], 1]);
});

test('unsaved: Approve with a typed comment asks before anything is saved or approved', async (t) => {
  const form = await recordForm(t, 'feature');
  await form.typeComment('Not yet');
  await form.press('Approve');
  assert.deepEqual(unsaved.pending()?.words, commentQuestion('approve'));
  await form.answer('stay');
  assert.deepEqual([form.sent, form.saved()], [[], 0]);
  assert.equal(form.commentBox().value, 'Not yet');
  await form.press('Approve');
  await form.answer('leave');
  assert.deepEqual(form.sent, []); // the usual "Approve this feature?" question comes next
  await form.press('Yes, approve');
  assert.deepEqual(form.sent, ['POST /api/entities/t1/approve']);
});

test('unsaved: Save with no typed comment just saves', async (t) => {
  const form = await recordForm(t);
  await form.typeComment('   ');
  await form.save();
  assert.equal(unsaved.pending(), null);
  assert.deepEqual([form.sent, form.saved()], [['PATCH /api/entities/t1'], 1]);
});

test('unsaved: the question about a comment says how to keep it', () => {
  for (const action of ['save', 'approve'] as const) {
    const words = commentQuestion(action);
    assert.equal(words.stay, 'Keep editing');
    assert.equal(words.leave, `Discard comment and ${action}`);
    assert.match(words.body, new RegExp(`“Keep editing”, press “Add comment”, then ${action} again`));
  }
});
