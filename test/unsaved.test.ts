// Nothing typed is thrown away without asking: closing a side panel, following a link, the Back button,
// logging out and closing the tab.
import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createMemoryRouter } from 'react-router-dom';
import { QUESTION, blocksPage, createUnsaved, hasChanges, mustAsk, unsaved, warnBeforeUnload } from '../web/src/unsaved.ts';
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
  assert.match(editor, /guard=\{\(go\) => unsaved\.leave\(\{ by: 'replacing a form', form \}, go\)\}/);
  assert.match(editor, /<Comments [^\n]*onTyped=\{setCommentTyped\}/);
  assert.match(read('App.tsx'), /const logOut = \(\) => unsaved\.leave\(\{ by: 'leaving the app' \}/);
});
