// The edits turned down, on a record's page, read as plain text: names and plain phrases, never a record id (K-484).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { act, createElement } from 'react';
import ts from 'typescript';
import { FakeNode } from './fake-page.ts';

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
Object.assign(globalThis, { document: doc, window: { document: doc, HTMLIFrameElement: class {}, addEventListener() {}, removeEventListener() {} }, IS_REACT_ACT_ENVIRONMENT: true });

const file: string = '../web/src/turned-down.tsx';
const { TurnedDownEdits, turnedDownText } = await import(file);

const SHED = 'id-shed-4f1a', GARDEN = 'id-garden-9c2b', FEATURE = 'id-feature-77aa', PHASE = 'id-phase-31de';
const parts = [{ id: GARDEN, title: 'Garden', data: {} }, { id: SHED, title: 'Shed', data: { parent_id: GARDEN } }];
const data = { name: 'Dark mode', description: 'All black.\nAll day.', notes: '', part_id: SHED, feature_id: FEATURE, phase_id: PHASE, origin: 'Typed in Quick add' };

const noIds = (text: string) => { for (const id of [SHED, GARDEN, FEATURE, PHASE]) assert.ok(!text.includes(id), `${id} is on screen: ${text}`); };

test('turned down: links read as a path or a plain phrase, and origin and empty fields are left out', () => {
  const pathOf = (id: string) => (id === SHED ? 'Garden › Shed' : '');
  const text = turnedDownText('feature', data, pathOf, true);
  assert.ok(text.includes('Component it belongs to: Garden › Shed'), text);
  assert.ok(text.includes(': a linked feature'), text);
  assert.ok(text.includes(': a roadmap phase'), text);
  assert.ok(!text.includes('Where this came from') && !text.includes('Quick add'), text);
  assert.ok(!text.includes('Notes'), text);
  noIds(text);
  // While the components are loading, or could not be read, nothing is called removed.
  assert.equal(turnedDownText('feature', { part_id: SHED }), 'Component it belongs to: a component');
  assert.equal(turnedDownText('part', { parent_id: SHED }, () => '', false), 'Lives inside: a component');
});

for (const [when, status, path] of [['loaded', 200, 'Garden › Shed'], ['failed', 500, 'a component']] as const) {
  test(`turned down on screen: readable text with no <pre> and no id, components ${when}`, async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async (url: string) => {
      const turned = String(url).includes('/turned-down');
      const body = turned ? [{ id: 'h1', at: '2026-01-02T03:04:00.000Z', actor: 'You', data }] : status === 200 ? parts : { error: 'Broken' };
      return new Response(JSON.stringify(body), { status: turned ? 200 : status, headers: { 'content-type': 'application/json' } });
    }) as typeof fetch;
    const { createRoot } = await import('react-dom/client');
    const box: any = doc.createElement('div');
    const root = createRoot(box);
    t.after(async () => { await act(async () => root.unmount()); globalThis.fetch = realFetch; });
    const entity = { id: 'e1', kind: 'feature', project_id: 'p1', approved: {}, updated_at: '2026-01-02T03:04:00.000Z' };
    await act(async () => root.render(createElement(TurnedDownEdits, { entity })));
    for (let i = 0; i < 20; i++) await act(async () => new Promise<void>((done) => { setImmediate(done); }));
    const text: string = box.textContent;
    assert.ok(text.includes(`Component it belongs to: ${path}`), text);
    assert.ok(text.includes('Description: All black.\nAll day.'), text);
    assert.ok(!text.includes('Where this came from'), text);
    noIds(text);
    assert.deepEqual(box.all().filter((n: FakeNode) => n.nodeName === 'PRE'), []);
  });
}
