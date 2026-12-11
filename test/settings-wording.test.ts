// Settings uses plain words for the assistant's models and for new access tokens, without changing what is saved or what a level can do.
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { createElement } from 'react';
import ts from 'typescript';
import { draw } from './fake-page.ts';
import { modelName } from '../web/src/model-names.ts';

registerHooks({
  load(url, context, nextLoad) {
    if (!url.endsWith('.tsx')) return nextLoad(url, context);
    const source = ts.transpileModule(readFileSync(new URL(url), 'utf8'), { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2023 } }).outputText;
    return { format: 'module', source, shortCircuit: true };
  },
});
Object.defineProperty(globalThis, 'location', { configurable: true, value: { origin: 'https://planner.example', protocol: 'https:', hostname: 'planner.example' } });

const IDS = ['claude-sonnet-5-5', 'claude-opus-5-5', 'claude-haiku-5-5'];

async function settings(t: TestContext) {
  const { SettingsPage } = await import('../web/src/pages-misc.tsx' as string);
  const box = await draw(t, createElement(SettingsPage), (url) => {
    const path = new URL(url, 'http://planner').pathname;
    if (path === '/api/tokens') return [];
    if (path === '/api/auth/status') return { passwordSet: true, loggedIn: true, minPassword: 12 };
    if (path === '/api/ai/status') return { enabled: false, hasKey: true, keyHint: 'WXYZ', model: IDS[0], models: IDS };
    if (path === '/api/experimental') return { team_page: false };
    return [];
  });
  const props = (n: any) => n[Object.keys(n).find((k) => k.startsWith('__reactProps'))!];
  const tokenSelect: any = box.all().find((n: any) => n.nodeName === 'SELECT' && props(n)['aria-label'] === 'What this token may do');
  const modelSelect: any = box.all().find((n: any) => n.nodeName === 'SELECT' && props(n).id === 'aimodel');
  const card = (inside: any, title: string) => { let c = inside; while (!c.textContent.includes(title)) c = c.parentNode; return c; };
  return { box, props, tokenSelect, modelSelect, tokenCard: card(tokenSelect, 'Claude Code access'), aiCard: card(modelSelect, 'Claude planning assistant') };
}

test('the model list shows plain names and keeps the model id as the saved value', async (t) => {
  const s = await settings(t);
  const options = s.modelSelect.options;
  assert.deepEqual(options.map((o: any) => s.props(o).value), IDS);
  for (const o of options) assert.doesNotMatch(o.textContent, /claude-|\d-\d/, o.textContent);
  assert.deepEqual(options.map((o: any) => o.textContent.split(':')[0]), ['Sonnet 5.5', 'Opus 5.5', 'Haiku 5.5']);
  assert.match(options[0].textContent, /recommended/);
  assert.equal(s.props(s.modelSelect).value, IDS[0]);
  assert.doesNotMatch(s.aiCard.textContent, /claude-sonnet|claude-opus|claude-haiku/);
});

test('a model id it does not know is shown as it is, never hidden', () => {
  assert.equal(modelName('claude-next-9-9'), 'claude-next-9-9');
  assert.equal(modelName('something-else'), 'something-else');
});

test('Settings does not mention a Proxmox backup of the container', async (t) => {
  const s = await settings(t);
  assert.doesNotMatch(s.box.textContent, /Proxmox/);
  assert.doesNotMatch(readFileSync(new URL('../README.md', import.meta.url), 'utf8'), /Proxmox backup of the container/);
});

test('the new-token introduction is one sentence', async (t) => {
  const s = await settings(t);
  const intro: any = s.tokenCard.all().find((n: any) => n.nodeName === 'P');
  assert.ok(intro.textContent.length > 20);
  const sentences = intro.textContent.split(/[.!?](?:\s|$)/).filter((x: string) => x.trim());
  assert.equal(sentences.length, 1, intro.textContent);
});

test('the recommended level is chosen for you and admin and full are under Advanced', async (t) => {
  const s = await settings(t);
  assert.equal(s.props(s.tokenSelect).value, 'drafts');
  assert.match(s.tokenCard.textContent, /The recommended level, “Read and add drafts only”, is already chosen/);
  const values = (n: any) => n.all().filter((o: any) => o.nodeName === 'OPTION').map((o: any) => s.props(o).value);
  assert.deepEqual(values(s.tokenSelect), ['drafts', 'manager', 'admin', 'full']);
  const groups = s.tokenSelect.all().filter((n: any) => n.nodeName === 'OPTGROUP');
  assert.equal(groups.length, 1);
  assert.match(s.props(groups[0]).label, /^Advanced/);
  assert.deepEqual(values(groups[0]), ['admin', 'full']);
  // The two ordinary levels stay outside it.
  const outside = s.tokenSelect.childNodes.filter((n: any) => n.nodeName === 'OPTION').map((n: any) => s.props(n).value);
  assert.deepEqual(outside, ['drafts', 'manager']);
});

test('each level is still described truthfully, including the warnings for admin and full', async (t) => {
  const s = await settings(t);
  const labels = s.tokenSelect.options.map((o: any) => o.textContent);
  assert.deepEqual(labels, ['Read and add drafts only', 'Also change statuses, comment and delete', 'Admin: almost everything you can do', 'Full: everything, including password and tokens']);
  assert.match(s.tokenCard.textContent, /cannot change statuses, comment or delete; one with “Also change statuses, comment and delete” can\. Only an Admin or Full token can approve or change settings/);
});
