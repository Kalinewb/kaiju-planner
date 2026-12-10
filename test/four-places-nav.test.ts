// Four places in the sidebar and on a phone: the project menu, the bottom bar, the Needs you row in Chat, the switch and what keeps clear of the bar.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { act, createElement } from 'react';
import type { ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import ts from 'typescript';
import { FakeNode, draw } from './fake-page.ts';
import { PLACE_LINKS, isCurrentPlace, needsRow, placeLinks } from '../web/src/places.ts';

// Node cannot read .tsx itself, so compile it as it is imported.
registerHooks({
  load(url, context, nextLoad) {
    if (!url.endsWith('.tsx')) return nextLoad(url, context);
    const source = ts.transpileModule(readFileSync(new URL(url), 'utf8'), { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2023 } }).outputText;
    return { format: 'module', source, shortCircuit: true };
  },
});
// The page the bar looks at: <html>, the focused element and the listeners it asks for.
const htmlClasses = new Set<string>();
const listeners = new Map<string, Set<() => void>>();
let focused: { tagName: string; type?: string } | null = null;
Object.defineProperties(FakeNode.prototype, {
  documentElement: { configurable: true, get: () => ({ classList: { add: (c: string) => htmlClasses.add(c), remove: (c: string) => htmlClasses.delete(c) }, dataset: {} }) },
  activeElement: { configurable: true, get: () => focused },
});
// Only what the bar asks of the page itself: React's own listeners sit on its container.
FakeNode.prototype.addEventListener = function (this: unknown, type: string, fn: () => void) { if (this !== globalThis.document) return; if (!listeners.has(type)) listeners.set(type, new Set()); listeners.get(type)!.add(fn); } as never;
FakeNode.prototype.removeEventListener = function (type: string, fn: () => void) { listeners.get(type)?.delete(fn); } as never;
const loader: any = new FakeNode(9, '#document', null);
Object.assign(globalThis, { document: loader, matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }) });
const file = (name: string): string => `../web/src/${name}`;
const { ProjectNav } = await import(file('project-nav.tsx'));
const { PlacesBar, isTyping } = await import(file('places-bar.tsx'));
const { MoreLinks } = await import(file('place-links.tsx'));
const { FourPlacesSwitch } = await import(file('pages-misc.tsx'));

const src = (name: string) => readFileSync(new URL(file(name), import.meta.url), 'utf8');
const attn = (o: Record<string, unknown> = {}) => ({ decide: [], drafts: [], retest: [], count: 0, issues_open: 0, ...o }) as never;
const at = (path: string, el: ReactElement) => renderToStaticMarkup(createElement(MemoryRouter, { initialEntries: [path] }, el));
const items = (chatOn = true) => placeLinks('x', { chat: chatOn }, attn({ count: 2, issues_open: 5, chat_waiting: [{}] }), { unread: 4 });
const hrefs = (html: string) => [...html.matchAll(/href="([^"]*)"/g)].map((m) => m[1]);
const between = (text: string, from: string, to: string) => text.slice(text.indexOf(from), text.indexOf(to, text.indexOf(from)) + to.length);

test('four places nav (5): the project menu links to the four places and to no page of the app', () => {
  const html = at('/p/x/issues', createElement(ProjectNav, { title: 'My app', items: items(), pathname: '/p/x/issues' }));
  assert.deepEqual(hrefs(html), ['/p/x/chat', '/p/x/progress', '/p/x/issues', '/p/x/project']);
  for (const h of ['/', '/projects', '/trash', '/settings']) assert.ok(!hrefs(html).includes(h), `the project menu links to ${h}`);
  // The Main menu is the one copy of those links.
  const aside = between(src('App.tsx'), '<aside', '</aside>');
  for (const to of ['/', '/projects', '/trash', '/settings']) assert.equal(aside.split(`to="${to}"`).length - 1, 1, `to="${to}" is not in the sidebar exactly once`);
  const main = between(aside, 'aria-label="Main"', '</nav>');
  for (const to of ['/', '/projects', '/trash', '/settings']) assert.ok(main.includes(`to="${to}"`), `${to} is not in the Main menu`);
});

test('four places nav (5): the switch only chooses between the two project menus, and today\'s lines stay as they are', () => {
  const app = src('App.tsx');
  assert.match(app, /\{pid && project\.data && \(fourPlaces \? <ProjectNav [^>]*\/> : \(\n {10}<nav className="mt-5 space-y-0\.5 border-t border-line pt-4" aria-label="Project">/);
  assert.match(app, /\n {10}<\/nav>\n {8}\)\)\}\n {8}<div className="mt-auto/);
  assert.match(app, /const fourPlaces = experimental\.data\?\.four_places === true;/);
});

test('four places nav (6): Needs you is a link at 0, at 3 and when the numbers did not load', () => {
  const row = (a: unknown) => at('/p/x/chat', createElement(MoreLinks, { pid: 'x', links: PLACE_LINKS.chat, badges: { needs: needsRow(a as never).badge } }));
  for (const [what, a] of [['0', attn({ count: 0 })], ['failed', null]] as const) {
    const html = row(a);
    assert.deepEqual(hrefs(html), ['/p/x/needs'], what);
    assert.match(html, />Needs you</, what);
    assert.doesNotMatch(html, /rounded-full/, `${what}: no number`);
  }
  const three = row(attn({ count: 3 }));
  assert.deepEqual(hrefs(three), ['/p/x/needs']);
  assert.match(three, /Needs you.*<span class="[^"]*text-xs[^"]*">3<\/span>/);
  // With Chat off, the first place is Needs you itself.
  assert.equal(items(false)[0].to, '/p/x/needs');
  assert.equal(items(false)[0].label, 'Needs you');
});

test('four places nav (6): the Chat page shows the row with Four places on, above and outside what it loads', () => {
  const chat = src('chat.tsx');
  const page = chat.slice(chat.indexOf('export function ChatPage'));
  assert.match(page, /expState\.four_places === true && <div className="mb-4"><MoreLinks pid=\{pid\} links=\{PLACE_LINKS\.chat\} badges=\{\{ needs: needsRow\(attn\)\.badge \}\} \/><\/div>/);
  // The row is a sibling of the page header in each of the three screens: loading or failed, switched off, and the conversation.
  assert.match(page, /if \(!view\) return <><PageHeader title="Chat" help=\{CHAT_INTRO\} \/>\{needsLink\}<LoadState /);
  assert.match(page, /if \(view\.state === 'off'\) return <><PageHeader title="Chat" \/>\{needsLink\}<ChatOff \/>/);
  assert.match(page, /<PageHeader title="Chat" help=\{CHAT_INTRO\} \/>\n\s*\{needsLink\}/);
  assert.ok(!/<LoadState[^>]*>[^]*<MoreLinks/.test(page), 'the row is inside a LoadState');
});

test('four places nav (10): the project menu lights the place of the page, names the project once and never shouts or cuts it', () => {
  const title = 'A very long project name that must wrap on a phone and never be cut off';
  const html = at('/p/x/roadmap', createElement(ProjectNav, { title, items: items(), pathname: '/p/x/roadmap' }));
  assert.match(html, /^<nav [^>]*aria-label="Project"/);
  assert.equal(html.split(title).length - 1, 1);
  const lit = [...html.matchAll(/<a [^>]*aria-current="page"[^>]*>(.*?)<\/a>/g)];
  assert.equal(lit.length, 1);
  assert.match(lit[0][1], /Progress/);
  const heading = /<div class="([^"]*)">A very long/.exec(html)![1];
  assert.match(heading, /\bbreak-words\b/);
  assert.doesNotMatch(heading, /uppercase|lowercase|capitalize|truncate/);
  // A component page and the Needs you page keep their places lit too.
  assert.match(at('/p/x/n/9/qa', createElement(ProjectNav, { title: 't', items: items(), pathname: '/p/x/n/9/qa' })), /aria-current="page"[^>]*>.*?Project/);
  assert.match(at('/p/x/needs', createElement(ProjectNav, { title: 't', items: items(), pathname: '/p/x/needs' })), /aria-current="page"[^>]*>.*?Chat/);
  assert.match(at('/p/x/needs', createElement(ProjectNav, { title: 't', items: items(false), pathname: '/p/x/needs' })), /aria-current="page"[^>]*>.*?Needs you/);
  assert.equal(isCurrentPlace({ id: 'needs' }, 'chat'), true);
  assert.equal(isCurrentPlace({ id: 'issues' }, 'chat'), false);
});

test('four places nav (10): the bar has four finger-sized links and small numbers', () => {
  const html = at('/p/x/progress', createElement(PlacesBar, { items: items(), pathname: '/p/x/progress' }));
  assert.match(html, /^<nav [^>]*aria-label="Project places"/);
  assert.deepEqual(hrefs(html), ['/p/x/chat', '/p/x/progress', '/p/x/issues', '/p/x/project']);
  assert.equal(html.split(/<a /).length - 1, 4);
  for (const a of html.split('<a ').slice(1)) assert.match(a.split('>')[0], /\bmin-h-11\b/);
  const badges = [...html.matchAll(/<span class="([^"]*rounded-full[^"]*)">/g)];
  assert.equal(badges.length, 2); // Chat 7 and Issues 5
  for (const b of badges) assert.match(b[1], /\btext-xs\b/);
  assert.match(html, /aria-current="page"[^>]*>Progress/);
  assert.match(html, />7</);
  assert.match(html, /env\(safe-area-inset-bottom\)/);
  assert.match(html, /\bmd:hidden\b/);
});

test('four places nav (8): the bar is under every menu, panel, question and message', () => {
  const html = at('/p/x/progress', createElement(PlacesBar, { items: items(), pathname: '/p/x/progress' }));
  assert.deepEqual(html.match(/\bz-[^\s"]+/g), ['z-20']);
  const level = (s: string) => Number(/z-\[?(\d+)\]?/.exec(s)![1]);
  for (const f of ['App.tsx', 'ui.tsx', 'quickadd.tsx', 'palette.tsx', 'looks.tsx', 'copy-button.tsx']) {
    const overlays = src(f).match(/fixed inset-0 z-[^\s"]+/g) ?? [];
    for (const o of overlays) assert.ok(level(o) > 20, `${f}: ${o} is not above the bar`);
  }
  assert.ok(level(/fixed inset-y-0 left-0 z-\d+/.exec(src('App.tsx'))![0]) > 20, 'the menu is not above the bar');
  assert.ok(level(/fixed bottom-3 left-3 z-\[\d+\]/.exec(src('toast.tsx'))![0]) > 20, 'the toast host is not above the bar');
  assert.match(src('designer.tsx'), /from '\.\/toast\.tsx'/, 'the builder messages do not use the toast host checked above');
  // Nothing in the app sits at the bar's own level except the offline notice, which is pinned to the top.
  const sameLevel = ['App.tsx', 'ui.tsx', 'quickadd.tsx', 'palette.tsx', 'looks.tsx', 'copy-button.tsx', 'toast.tsx', 'needs.tsx', 'chat.tsx'].filter((f) => /\bfixed\b[^"]*\bz-20\b/.test(src(f)));
  assert.deepEqual(sameLevel, []);
});

test('four places nav (8): what is pinned to the bottom keeps clear of the bar', () => {
  const css = readFileSync(new URL('../web/src/index.css', import.meta.url), 'utf8');
  assert.match(css, /\.has-places-bar \{ --places-bar: calc\(3\.5rem \+ env\(safe-area-inset-bottom\)\); \}/);
  assert.match(css, /@media \(min-width: 48rem\) \{ \.has-places-bar \{ --places-bar: 0px; \} \}/);
  assert.match(src('main.tsx'), /import '\.\/index\.css';/);
  const uses = (f: string, anchor: RegExp) => { const m = anchor.exec(src(f)); assert.ok(m, `${f} lost its pinned element`); assert.ok(m![0].includes('var(--places-bar,0px)'), `${f} does not keep clear of the bar`); };
  uses('toast.tsx', /fixed bottom-3 left-3 z-\[60\][^"]*"/);
  uses('needs.tsx', /<div ref=\{aboveBar\} className="[^"]*"/);
  assert.doesNotMatch(src('designer.tsx'), /\bfixed bottom-/); // its messages are in the toast host above
  uses('chat.tsx', /<form className="sticky bottom-0[^"]*"/);
  uses('App.tsx', /<main id="main"[^>]*>/);
  // Without the class the variable is not set, so every offset is 0.
  assert.ok(!/--places-bar/.test(readFileSync(new URL('../web/src/styles.css', import.meta.url), 'utf8')));
});

test('four places nav (8): the bar puts its class on <html> while it shows, and hides while someone types', async (t) => {
  htmlClasses.clear(); focused = null; listeners.clear();
  const view = await draw(t, createElement(MemoryRouter, { initialEntries: ['/p/x/progress'] }, createElement(PlacesBar, { items: items(), pathname: '/p/x/progress' })), () => ({}));
  assert.ok(htmlClasses.has('has-places-bar'));
  assert.equal(view.all().filter((n) => n.nodeName === 'NAV').length, 1);
  const move = async (to: typeof focused) => { focused = to; await act(async () => { for (const type of ['focusin', 'focusout']) for (const fn of listeners.get(type) ?? []) fn(); }); };
  await move({ tagName: 'TEXTAREA' });
  assert.equal(view.all().filter((n) => n.nodeName === 'NAV').length, 0, 'the bar stays while a text box has the keyboard');
  assert.ok(!htmlClasses.has('has-places-bar'), 'the class stays while the bar is hidden');
  await move({ tagName: 'BUTTON' });
  assert.equal(view.all().filter((n) => n.nodeName === 'NAV').length, 1);
  assert.ok(htmlClasses.has('has-places-bar'));
  await move(null);
  assert.ok(htmlClasses.has('has-places-bar'));
});

test('four places nav (8): only a place to type or pick from a list hides the bar', () => {
  for (const el of [{ tagName: 'INPUT' }, { tagName: 'INPUT', type: 'search' }, { tagName: 'INPUT', type: 'password' }, { tagName: 'TEXTAREA' }, { tagName: 'SELECT' }]) assert.equal(isTyping(el), true, el.tagName + (el as { type?: string }).type);
  for (const el of [null, undefined, { tagName: 'BUTTON' }, { tagName: 'A' }, { tagName: 'INPUT', type: 'checkbox' }, { tagName: 'INPUT', type: 'radio' }]) assert.equal(isTyping(el as never), false);
});

test('four places nav: the switch is in Settings → Experimental, labelled, finger-sized, and says what it does', () => {
  const html = (on: boolean) => renderToStaticMarkup(createElement(FourPlacesSwitch, { on, busy: false, onChange: () => {} }));
  assert.match(html(false), /^<label class="[^"]*\bmin-h-11\b[^"]*"><input type="checkbox" role="switch"/);
  assert.match(html(false), /Four places\..*Show each project as four places \(Chat, Progress, Issues and Project\) with a bottom bar on phones\. Everything else stays one tap away\.<\/span><\/label>$/);
  assert.doesNotMatch(html(false), /checked/);
  assert.match(html(true), /checked/);
  const misc = src('pages-misc.tsx');
  assert.match(misc, /<FourPlacesSwitch on=\{st\.data\.four_places\} busy=\{busy\} onChange=\{\(four_places\) => save\(\{ four_places \}, 'Four places'\)\} \/>/);
});

test('four places nav: the README says in plain words how to use it', () => {
  const readme = readFileSync(new URL('../README.md', import.meta.url), 'utf8');
  const section = between(readme, '### Four places', '\n### Read first');
  for (const word of ['Settings → Experimental', 'Chat', 'Progress', 'Issues', 'Project', 'Needs you', 'bottom', 'switching it off']) assert.ok(section.includes(word), `the README section does not mention ${word}`);
});
