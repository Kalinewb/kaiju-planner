// Settings → Install as an app → "On your phone": what it shows for each kind of address and device, and that
// with the switch off it is not there and nothing extra is loaded.
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { act, createElement } from 'react';
import type { ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { RouterProvider, createMemoryRouter } from 'react-router-dom';
import ts from 'typescript';
import { openDb } from '../server/db.ts';
import { Store } from '../server/store.ts';
import { Auth, LoginLimiter } from '../server/auth.ts';
import { createApp } from '../server/app.ts';
import { FakeNode } from './fake-page.ts';

// Node cannot read .tsx itself, so compile it as it is imported.
registerHooks({
  load(url, context, nextLoad) {
    if (!url.endsWith('.tsx')) return nextLoad(url, context);
    const source = ts.transpileModule(readFileSync(new URL(url), 'utf8'), { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2023 } }).outputText;
    return { format: 'module', source, shortCircuit: true };
  },
});

const doc: any = new FakeNode(9, '#document', null);
doc.createElement = doc.createElementNS = (a: string, b?: string) => new FakeNode(1, (typeof b === 'string' ? b : a).toUpperCase(), doc);
doc.createTextNode = (text: string) => { const n = new FakeNode(3, '#text', doc); n.nodeValue = text; return n; };
/** The device the screen thinks it is on. Each test sets what it needs. */
const media = { narrow: false, coarse: false, standalone: false };
const win: any = {
  document: doc, HTMLIFrameElement: class {}, addEventListener() {}, removeEventListener() {}, isSecureContext: true,
  location: { protocol: 'https:', hostname: 'planner.example.com', origin: 'https://planner.example.com' },
  matchMedia: (query: string) => ({
    get matches() { return query.includes('width') ? media.narrow : query.includes('coarse') ? media.coarse : query.includes('standalone') && media.standalone; },
    addEventListener() {}, removeEventListener() {},
  }),
};
Object.assign(globalThis, { document: doc, window: win, IS_REACT_ACT_ENVIRONMENT: true });

const { InstallCard, InstallHelp, PhoneLinkOn } = await import('../web/src/install-card.tsx');
const { qrEncoder } = await import('../web/src/phone-qr.tsx');
const { SettingsPage } = await import('../web/src/pages-misc.tsx');

const ADDRESS = 'https://planner.example.com/';
const phone = (over: object = {}) => ({ protocol: 'https:', hostname: 'planner.example.com', address: ADDRESS, narrow: false, coarse: false, standalone: false, ...over });
const home = { protocol: 'http:', hostname: '192.168.1.20', address: 'http://192.168.1.20:3210/' };
const markup = (props?: object) => renderToStaticMarkup(createElement(InstallHelp, { step: 'none', secure: true, onInstall: () => {}, phone: props as never }));

/** Draws an element on a fake page, and waits for things to appear on it. */
async function show(t: TestContext, element: ReactElement) {
  const { createRoot } = await import('react-dom/client');
  const box: any = doc.createElement('div'); const root = createRoot(box);
  t.after(async () => { await act(async () => root.unmount()); });
  await act(async () => root.render(element));
  const find = async (what: (n: any) => unknown): Promise<any> => {
    for (let i = 0; i < 500; i++) { const n = box.all().find(what); if (n) return n; await act(async () => { await new Promise((r) => setTimeout(r, 10)); }); }
    assert.fail(`not on screen: ${box.textContent}`);
  };
  return { box, find, tags: (name: string) => box.all().filter((n: any) => n.nodeName === name) };
}

const realLoad = qrEncoder.load;
/** Replaces the loader of the code writer for one test, keeping count. */
function spy(t: TestContext, load = realLoad) {
  const calls = { count: 0 };
  qrEncoder.load = () => { calls.count++; return load(); };
  t.after(() => { qrEncoder.load = realLoad; });
  return calls;
}

const help = (props: object) => createElement(InstallHelp, { step: 'none', secure: true, onInstall: () => {}, phone: phone(props) });
const label = (address: string) => (n: any) => n.nodeName === 'SVG' && n.attributes['aria-label'] === `QR code for ${address}` && n.attributes.role === 'img';
const COPY = /<button[^>]*class="[^"]*min-h-11[^"]*"[^>]*>(?:<span[^>]*>)*Copy address/;
const CAMERA = /Point your phone’s camera at the code, log in, then install it as above\./;
const WIFI = /Your phone can open this address only on the same Wi-Fi, and cannot install Kaiju from it, because it is not https\./;

test('open on your phone: https shows the code, the address, Copy and what to do', async (t) => {
  const s = await show(t, help({}));
  const code = await s.find(label(ADDRESS));
  assert.equal(code.attributes.width, '200');
  assert.equal(s.tags('PATH').length, 1);
  assert.equal(s.tags('RECT')[0].attributes.fill, '#fff');
  assert.match(s.box.textContent, CAMERA);
  assert.ok(s.box.textContent.includes(`On your phone${ADDRESS}Copy address`));
  assert.ok(!/Wi-Fi/.test(s.box.textContent));
  assert.match(markup(phone()), COPY);
});

test('open on your phone: a home network address shows the code, the Wi-Fi advice and the README link', async (t) => {
  const s = await show(t, help(home));
  await s.find(label(home.address));
  assert.match(s.box.textContent, WIFI);
  assert.ok(!CAMERA.test(s.box.textContent));
  const [link] = s.tags('A');
  assert.equal(link.attributes.href, 'https://github.com/Kalinewb/kaiju-planner#using-it-on-the-internet-https--nginx');
  assert.equal(link.attributes.target, '_blank');
  assert.equal(link.attributes.rel, 'noopener noreferrer');
  assert.equal(link.textContent, 'Using it on the internet');
});

test('open on your phone: an address only this computer can open explains both ways out, with no code', (t) => {
  const calls = spy(t);
  for (const over of [{ protocol: 'http:', hostname: 'localhost' }, { protocol: 'https:', hostname: '127.0.0.1' }, { protocol: 'http:', hostname: '[::1]', standalone: true }]) {
    const html = markup(phone(over));
    assert.match(html, /Your phone cannot open this address, because it only works on this computer\./);
    assert.match(html, /Started with Docker\? Set up an HTTPS proxy on this computer, then open the https address on your phone\./);
    assert.match(html, /Started with npm run local\? Run Kaiju as a home server instead\./);
    const links = [...html.matchAll(/<a [^>]*href="([^"]+)" target="_blank" rel="noopener noreferrer">/g)].map((m) => m[1]);
    assert.deepEqual(links, ['an-https-proxy-with-docker', 'install-on-proxmox'].map((a) => `https://github.com/Kalinewb/kaiju-planner#${a}`));
    assert.ok(!/<button|<svg|camera|another device/.test(html));
  }
  assert.equal(calls.count, 0);
});

test('open on your phone: any other plain http address only says to use the https one', () => {
  const html = markup(phone({ protocol: 'http:' }));
  assert.match(html, /On your phone<\/h3><p>Your phone cannot install Kaiju from this address, because it is not https\.<\/p><p>Open your planner’s https address on your phone\.<\/p><\/div>/);
  assert.ok(!/<button|<svg|<a /.test(html));
});

test('open on your phone: on a phone or in the installed app there is only the address and Copy', (t) => {
  const calls = spy(t);
  for (const over of [{ narrow: true, coarse: true }, { standalone: true }, { ...home, narrow: true, coarse: true }, { protocol: 'http:', standalone: true }]) {
    const html = markup(phone(over));
    assert.match(html, /This is your planner’s address\. Copy it to open Kaiju on another device\./);
    assert.match(html, COPY);
    assert.ok(html.includes(phone(over).address));
    assert.ok(!/<svg|camera|Wi-Fi|<a /.test(html));
  }
  assert.equal(calls.count, 0);
});

test('open on your phone: the card reads the device, and a wide touch screen still gets the code', async (t) => {
  t.after(() => { Object.assign(media, { narrow: false, coarse: false, standalone: false }); });
  const card = () => createElement(PhoneLinkOn.Provider, { value: true }, createElement(InstallCard));
  for (const on of [{ narrow: true, coarse: true }, { standalone: true }]) {
    Object.assign(media, { narrow: false, coarse: false, standalone: false }, on);
    assert.match((await show(t, card())).box.textContent, /This is your planner’s address\./);
  }
  Object.assign(media, { narrow: false, coarse: true, standalone: false });
  await (await show(t, card())).find(label(ADDRESS));
});

test('open on your phone: the code holds the address and nothing else', async (t) => {
  const asked: string[] = [];
  spy(t, async () => { const m = await realLoad(); return { ...m, qrPicture: (text: string) => { asked.push(text); return m.qrPicture(text); } }; });
  doc.cookie = 'kaiju_session=secret-session';
  Object.assign(globalThis, { localStorage: { getItem: () => 'kp_secret-token', setItem() {} } });
  win.location = { ...win.location, href: `${ADDRESS}settings?token=kp_secret-token#secret` };
  const s = await show(t, createElement(PhoneLinkOn.Provider, { value: true }, createElement(InstallCard)));
  await s.find(label(ADDRESS));
  assert.deepEqual(asked, [ADDRESS]);
  assert.ok(!s.box.textContent.includes('secret'));
});

test('open on your phone: when the code cannot be loaded or made, the address and Copy still show', async (t) => {
  const failures = [
    async () => { throw new TypeError('Failed to fetch dynamically imported module'); },
    async () => ({ ...(await import('../web/src/qr-encode.ts')), qrPicture: () => { throw new Error('The text is too long for a QR code.'); } }),
  ];
  for (const load of failures) {
    spy(t, load);
    for (const over of [{}, home]) {
      const s = await show(t, help(over));
      await s.find((n) => n.nodeName === 'P' && n.textContent === 'The code could not be shown. Type this address on your phone, or reload this page.');
      assert.ok(s.box.textContent.includes(`${phone(over).address}Copy address`));
      assert.equal(s.tags('SVG').length, 0);
      assert.ok(!/camera|Wi-Fi|fetch|QR code/.test(s.box.textContent));
    }
  }
});

test('open on your phone: off, the card is exactly as before and the code writer is never loaded', async (t) => {
  const calls = spy(t);
  const today = '<div class="rounded-xl border border-line bg-panel p-4 lg:col-span-2"><h2 class="mb-1 font-semibold">Install as an app</h2><p class="mb-3 text-sm text-muted">Put Kaiju on your device with its own icon.</p><div class="space-y-2 text-sm"><p role="status"></p><p><strong>iPhone or iPad:</strong> Tap Share, then Add to Home Screen.</p><p class="text-muted">No Install button here? Kaiju may already be installed, or your browser’s menu may offer it.</p></div></div>';
  assert.equal(renderToStaticMarkup(createElement(InstallCard)), renderToStaticMarkup(createElement(InstallHelp, { step: 'none', secure: true, onInstall: () => {} })));
  const strip = (html: string) => html.replace(/<div class="[^"]*"/, '<div');
  assert.equal(strip(markup()), strip(today));
  const s = await show(t, createElement(InstallCard));
  await act(async () => { await new Promise((r) => setTimeout(r, 10)); });
  assert.ok(!s.box.textContent.includes('On your phone'));
  assert.equal(calls.count, 0);
});

test('open on your phone: the Settings switch turns the section on and off at once', async (t) => {
  const db = openDb(':memory:');
  const auth = new Auth(db); auth.setPassword('correct horse battery');
  const app = createApp({ store: new Store(db), auth, trustProxy: true, limiter: new LoginLimiter() });
  const from = { 'x-forwarded-for': '192.168.1.5' };
  const login = await app.request('/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json', ...from }, body: JSON.stringify({ password: 'correct horse battery' }) });
  const cookie = login.headers.get('set-cookie')!.split(';')[0];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => app.request(String(url), { ...init, headers: { ...(init?.headers as Record<string, string>), ...from, cookie } });
  t.after(() => { globalThis.fetch = realFetch; });
  const calls = spy(t);
  const router = createMemoryRouter([{ path: '/', element: createElement(SettingsPage) }], { initialEntries: ['/'] });
  const s = await show(t, createElement(RouterProvider, { router }));
  const input = await s.find((n) => n.nodeName === 'INPUT' && n.attributes.role === 'switch'
    && n.parentNode.textContent === 'Open on your phone. Shows a code to scan in Install as an app, so you can open Kaiju on your phone without typing its address.');
  const props = input[Object.keys(input).find((k) => k.startsWith('__reactProps'))!];
  assert.equal(props.checked, false);
  assert.equal(calls.count, 0);
  await act(async () => { props.onChange({ target: { checked: true } }); });
  await s.find((n) => n.attributes.role === 'status' && n.textContent === 'Open on your phone switched on.');
  await s.find(label(ADDRESS));
});
