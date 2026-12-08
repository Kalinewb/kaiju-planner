// An edit form says once what marks Claude's text, instead of labelling every field. Each field Claude wrote keeps
// the dashed outline and says so in its description for screen readers; the owner's fields have neither.
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { createElement } from 'react';
import { RouterProvider, createMemoryRouter } from 'react-router-dom';
import ts from 'typescript';
import { KINDS } from '../shared/schema.ts';
import type { Entity } from '../shared/schema.ts';
import { draw, FakeNode } from './fake-page.ts';

// Node cannot read .tsx itself, so compile it as it is imported.
registerHooks({
  load(url, context, nextLoad) {
    if (!url.endsWith('.tsx')) return nextLoad(url, context);
    const source = ts.transpileModule(readFileSync(new URL(url), 'utf8'), { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2023 } }).outputText;
    return { format: 'module', source, shortCircuit: true };
  },
});
const load = async (file: string) => import(file);
const { EntityEditor } = await load('../web/src/EntityEditor.tsx');

const SENTENCE = 'A dashed outline around a field means Claude wrote it.';

const record = (kind: string, data: Record<string, string>, over: Partial<Entity> = {}): Entity => ({
  id: 'r1', project_id: 'p1', kind, status: '', title: data.name ?? data.title ?? '', data, prov: {}, flags: {},
  approved: null, approved_at: null, created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z', ...over,
});

/** Draws the edit form and returns ways to look at it. */
async function form(t: TestContext, entity: Entity) {
  const router = createMemoryRouter([{ path: '/', element: createElement(EntityEditor, { entity, kind: entity.kind, onSaved: () => {} }) }]);
  const box = await draw(t, createElement(RouterProvider, { router }), () => []);
  const all = box.all();
  const field = (key: string) => {
    const found = all.find((n) => n.attributes.id === `f-${key}`);
    assert.ok(found, `the form has the field ${key}`);
    return found;
  };
  /** What a screen reader reads as the field's description: the text of the elements it points to. */
  const described = (key: string) => (field(key).attributes['aria-describedby'] ?? '').split(' ').filter(Boolean)
    .map((id) => { const n = all.find((x) => x.attributes.id === id); assert.ok(n, `${key} points to an element that exists`); return n.textContent; }).join(' ');
  const outlined = (key: string) => /(^| )ai-suggestion( |$)/.test(field(key).attributes.class ?? '');
  /** The words anyone can see: not what is only for screen readers. */
  const seen = (n: FakeNode): string => n.attributes.class?.includes('sr-only') || 'hidden' in n.attributes ? ''
    : n.childNodes.length ? n.childNodes.map(seen).join('') : n.nodeValue;
  const count = (words: string) => seen(box).split(words).length - 1;
  return { all, field, described, outlined, count };
}

test('AI label once: one sentence, no badge per field, and every field Claude wrote stays marked and described', async (t) => {
  // One of each kind of control: a line of text, a long text, a choice from a list and a pointer to another record.
  const data = { name: 'Door sticks', problem: 'It catches.', fix: 'Oil the hinge.', severity: 'High', part_id: 'shed', found_in: 'Winter' };
  const claude = ['problem', 'fix', 'severity', 'part_id'];
  const view = await form(t, record('issue', data, { prov: Object.fromEntries(claude.map((k) => [k, 'ai' as const])) }));
  assert.equal(view.count(SENTENCE), 1);
  assert.equal(view.count('AI suggestion'), 0, 'no visible label is repeated on the fields');
  for (const key of claude) {
    assert.ok(view.outlined(key), `${key} has the outline`);
    assert.match(view.described(key), /Claude wrote this/, `${key} says Claude wrote it`);
  }
  for (const key of ['name', 'found_in']) {
    assert.ok(!view.outlined(key), `${key} is the owner's and has no outline`);
    assert.equal(view.field(key).attributes['aria-describedby'], undefined, `${key} has no problem`);
  }
});

test('AI label once: a date Claude filled in is marked too', async (t) => {
  const kind = Object.keys(KINDS).find((k) => KINDS[k].fields.some((f) => f.type === 'date' && !f.hidden))!;
  const key = KINDS[kind].fields.find((f) => f.type === 'date' && !f.hidden)!.key;
  const view = await form(t, record(kind, { [key]: '2026-03-01' }, { prov: { [key]: 'ai' } }));
  assert.ok(view.outlined(key));
  assert.match(view.described(key), /Claude wrote this/);
});

test('AI label once: a form with only the owner’s text has no sentence, outline or description', async (t) => {
  const view = await form(t, record('issue', { name: 'Door sticks', problem: 'It catches.', fix: '' }, { prov: { name: 'user', fix: 'ai' } }));
  assert.equal(view.count(SENTENCE), 0);
  // An empty field holds nothing Claude wrote, even if Claude once did.
  for (const key of ['name', 'problem', 'fix']) {
    assert.ok(!view.outlined(key), `${key} has no outline`);
    assert.equal(view.described(key), '');
  }
});

test('AI label once: unclear, not decided and approved fields keep their labels', async (t) => {
  const data = { name: 'Door sticks', problem: 'It catches.', fix: 'Oil the hinge.', found_in: 'Winter' };
  const view = await form(t, record('issue', data, {
    prov: { problem: 'ai', fix: 'ai', found_in: 'ai' }, flags: { problem: 'clarify', fix: 'undecided' }, approved: { found_in: 'Winter' },
  }));
  const beside = (key: string) => view.all.find((n) => n.nodeName === 'LABEL' && n.attributes.for === `f-${key}`)!.parentNode!.textContent;
  assert.match(beside('problem'), /Needs clarification$/);
  assert.match(beside('fix'), /Not decided$/);
  assert.match(beside('found_in'), /Approved$/);
  assert.equal(view.count(SENTENCE), 0, 'none of these is outlined');
});

test('AI label once: the mark is a dashed line, not only a colour', () => {
  const css = readFileSync(new URL('../web/src/styles.css', import.meta.url), 'utf8');
  assert.match(css, /\.ai-suggestion \{ border: 1px dashed var\(--ai\) !important;/);
});
