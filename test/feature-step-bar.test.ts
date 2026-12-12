// The step bar above the new-feature questions is a progress bar for screen readers: it says "Step N of M" and
// moves on with every step, on both the "Describe a new feature" and the "Plan a future feature" pages.
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { act, createElement } from 'react';
import { Outlet, RouterProvider, createMemoryRouter } from 'react-router-dom';
import ts from 'typescript';
import { openDb } from '../server/db.ts';
import { Store } from '../server/store.ts';
import { Auth, LoginLimiter } from '../server/auth.ts';
import { createApp } from '../server/app.ts';
import { draw } from './fake-page.ts';

registerHooks({
  load(url, context, nextLoad) {
    if (!url.endsWith('.tsx')) return nextLoad(url, context);
    const source = ts.transpileModule(readFileSync(new URL(url), 'utf8'), { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2023 } }).outputText;
    return { format: 'module', source, shortCircuit: true };
  },
});
const featuresFile: string = '../web/src/features.tsx';
const { FeatureWizard } = await import(featuresFile);
const scopeFile: string = '../web/src/scope.tsx';
const { ScopeContext } = await import(scopeFile);

async function open(t: TestContext, future: boolean) {
  const store = new Store(openDb(':memory:'));
  const auth = new Auth(store.db); auth.setPassword('correct horse battery');
  const app = createApp({ store, auth, trustProxy: true, limiter: new LoginLimiter() });
  const from = { 'x-forwarded-for': '192.168.1.5', 'content-type': 'application/json' };
  const login = await app.request('/api/auth/login', { method: 'POST', headers: from, body: JSON.stringify({ password: 'correct horse battery' }) });
  const cookie = login.headers.get('set-cookie')!.split(';')[0];
  const project = store.create({ kind: 'project', data: { name: 'Garden' } });
  const base = `/p/${project.id}`;
  const start = `${base}/features/${future ? 'future' : 'new'}`;
  const scope = { nodeId: null, includeInside: false, ids: null, base, projectBase: base };
  const router = createMemoryRouter([{
    element: createElement(ScopeContext.Provider, { value: scope }, createElement(Outlet, { context: { project } })),
    children: [{ path: start, element: createElement(FeatureWizard, { future }) }, { path: '*', element: null }],
  }], { initialEntries: [start] });
  const box = await draw(t, createElement(RouterProvider, { router }), (url) => store.list(Object.fromEntries(new URLSearchParams(url.split('?')[1]))));
  t.after(() => router.dispose());
  globalThis.fetch = (async (url: string, init: RequestInit = {}) =>
    app.request(url, { ...init, headers: { ...(init.headers as Record<string, string>), ...from, cookie } })) as typeof fetch;

  const all = (): any[] => box.all();
  const props = (n: any) => n[Object.keys(n).find((k) => k.startsWith('__reactProps'))!];
  const bars = () => all().filter((n) => n.attributes.role === 'progressbar');
  const headings = () => all().filter((n) => n.nodeName === 'H2').map((n) => n.textContent as string);
  const buttons = () => all().filter((n) => n.nodeName === 'BUTTON');
  const type = (id: string, value: string) => act(async () => props(all().find((x) => x.attributes.id === id)).onChange({ target: { value } }));
  /** Presses the button that moves on from a question, and waits until the next step is shown. */
  const next = async () => {
    const before = headings()[0];
    const leave = buttons().findIndex((n) => n.textContent === 'Save and finish later'); // a question: Next stands just before it
    const button = leave >= 0 ? buttons()[leave - 1] : buttons().find((n) => n.textContent === 'Continue to approval'); // the Review step
    assert.ok(button, `no way on from "${before}"`);
    await act(async () => { props(button).onClick({}); });
    const giveUp = Date.now() + 5000;
    while (headings()[0] === before) {
      assert.ok(Date.now() < giveUp, `never moved on from "${before}". On screen: ${box.textContent}`);
      await act(async () => new Promise<void>((done) => setTimeout(done, 5)));
    }
  };
  return { bars, headings, type, next, text: () => box.textContent as string };
}

for (const future of [false, true]) {
  test(`${future ? 'Future feature' : 'New feature'} questions: the step bar is a progress bar that says which step you are on`, async (t) => {
    const p = await open(t, future);
    const total = future ? 9 : 7; // every question, then Review, then Approval
    assert.equal(p.bars().length, 1, 'there must be exactly one progress bar');
    let step = 1;
    await p.type('name', 'Rain gauge');
    await p.type('description', 'Measure the rain.');
    while (true) {
      const [bar] = p.bars();
      assert.equal(bar.attributes.role, 'progressbar');
      assert.equal(bar.attributes['aria-label'], 'Progress');
      assert.equal(bar.attributes['aria-valuemin'], '1');
      assert.equal(bar.attributes['aria-valuemax'], String(total));
      assert.equal(bar.attributes['aria-valuenow'], String(step));
      assert.equal(bar.attributes['aria-valuetext'], `Step ${step} of ${total}`);
      assert.equal(bar.childNodes.length, total, 'one segment for each step, as before');
      if (step === total) break;
      await p.next();
      step += 1;
    }
    assert.equal(step, total, 'the bar must reach the last step');
  });
}
