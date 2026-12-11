// Settings → Install as an app → "On your phone": for every address that has a problem, one plain sentence on
// what is wrong and one next step. The Docker, npm run local, proxy and Proxmox details sit behind a closed
// "How to set this up". An address that works says nothing of the kind.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { readFileSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';

registerHooks({
  load(url, context, nextLoad) {
    if (!url.endsWith('.tsx')) return nextLoad(url, context);
    const source = ts.transpileModule(readFileSync(new URL(url), 'utf8'), { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2023 } }).outputText;
    return { format: 'module', source, shortCircuit: true };
  },
});
Object.assign(globalThis, { window: { addEventListener() {}, removeEventListener() {} } });
const { InstallHelp } = await import('../web/src/install-card.tsx');

const base = { protocol: 'https:', hostname: 'planner.example.com', address: 'https://planner.example.com/', narrow: false, coarse: false, standalone: false };
/** Only the "On your phone" part, as html. */
function part(over: object): string {
  const html = renderToStaticMarkup(createElement(InstallHelp, { step: 'none', secure: true, onInstall: () => {}, phone: { ...base, ...over } }));
  return html.slice(html.indexOf('<h3'));
}
/** The html with the set-up disclosure taken out, and the disclosure on its own. */
const split = (html: string) => ({ outside: html.replace(/<details.*<\/details>/s, ''), inside: /<details.*<\/details>/s.exec(html)?.[0] ?? '' });
const sentences = (html: string) => [...html.replace(/<h3.*?<\/h3>/, '').matchAll(/<p>([^<]*)<\/p>/g)].map((m) => m[1]);
const DETAILS = /Docker|npm run local|proxy|Proxmox/i;
const README = 'https://github.com/Kalinewb/kaiju-planner#';

test('an address only this computer can open: one sentence, one next step, the rest closed', () => {
  for (const over of [{ protocol: 'http:', hostname: 'localhost' }, { protocol: 'https:', hostname: '127.0.0.1' }, { protocol: 'http:', hostname: '[::1]' }]) {
    const { outside, inside } = split(part(over));
    assert.deepEqual(sentences(outside), [
      'Your phone cannot open this address, because it only works on this computer.',
      'To use Kaiju on your phone, open your planner at an address your phone can reach.',
    ]);
    assert.ok(!DETAILS.test(outside), outside);
    assert.match(inside, /^<details[^>]*>/);
    assert.ok(!/<details[^>]* open/.test(inside), 'closed until opened');
    assert.match(inside, /<summary[^>]*>How to set this up<\/summary>/);
    assert.match(inside, /Started with Docker\?/);
    assert.match(inside, /Started with npm run local\?/);
    const links = [...inside.matchAll(/href="([^"]+)"/g)].map((m) => m[1]);
    assert.deepEqual(links, [`${README}an-https-proxy-with-docker`, `${README}install-on-proxmox`]);
    assert.ok(!/<svg|<button/.test(outside));
  }
});

test('an http address on the home network: one sentence, one next step, the proxy details closed', () => {
  for (const hostname of ['192.168.1.20', '10.0.0.5', 'planner.local']) {
    const { outside, inside } = split(part({ protocol: 'http:', hostname, address: `http://${hostname}:3210/` }));
    assert.deepEqual(sentences(outside), [
      'Your phone can open this address only on the same Wi-Fi, and cannot install Kaiju from it, because it is not https.',
      'To install Kaiju on your phone, open your planner at an https address.',
    ]);
    assert.ok(!DETAILS.test(outside), outside);
    assert.match(inside, /<summary[^>]*>How to set this up<\/summary>/);
    assert.ok(!/<details[^>]* open/.test(inside));
    assert.match(inside, /HTTPS proxy/);
    assert.deepEqual([...inside.matchAll(/href="([^"]+)"/g)].map((m) => m[1]), [`${README}using-it-on-the-internet-https--nginx`]);
  }
});

test('any other http address: one sentence and one next step, nothing to open', () => {
  const html = part({ protocol: 'http:', hostname: 'planner.example.com', address: 'http://planner.example.com/' });
  assert.deepEqual(sentences(html), [
    'Your phone cannot install Kaiju from this address, because it is not https.',
    'Open your planner’s https address on your phone.',
  ]);
  assert.ok(!/<details|<a |<button|<svg/.test(html));
  assert.ok(!DETAILS.test(html));
});

test('an https address, or a phone, has nothing wrong to say and no "How to set this up"', () => {
  const https = part({});
  assert.ok(!/<details|How to set this up/.test(https));
  assert.ok(!DETAILS.test(https));
  const installedApp = part({ protocol: 'http:', hostname: 'localhost', address: 'http://localhost:3210/', standalone: true });
  assert.ok(/only works on this computer/.test(installedApp), 'this computer still comes first, even in the installed app');
  const device = part({ protocol: 'http:', hostname: '192.168.1.20', address: 'http://192.168.1.20:3210/', narrow: true, coarse: true });
  assert.ok(!/<details|How to set this up|not https/.test(device));
});

test('the disclosure is a real, keyboard-reachable control at least 44 px tall', () => {
  const { inside } = split(part({ protocol: 'http:', hostname: 'localhost' }));
  const summary = /<summary class="([^"]*)"/.exec(inside)![1];
  assert.match(summary, /cursor-pointer/);
  assert.match(summary, /py-3/); // 20 px line + 2 × 12 px = 44 px
  for (const m of inside.matchAll(/<a class="([^"]*)"/g)) assert.match(m[1], /min-h-11/);
});
