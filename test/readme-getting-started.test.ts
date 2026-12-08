import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const readme = readFileSync(new URL('../README.md', import.meta.url), 'utf8');
const lines = readme.split('\n');

/** The way GitHub turns a heading into a link target. */
const anchor = (heading: string): string => heading.toLowerCase().replace(/[^\p{L}\p{N} _-]/gu, '').trim().replace(/ /g, '-');
const anchors = new Set(lines.filter((l) => /^#{1,6} /.test(l)).map((l) => anchor(l.replace(/^#+ /, ''))));

const start = lines.findIndex((l) => l === '## Getting started');
const end = lines.findIndex((l, i) => i > start && l.startsWith('## '));
const section = start < 0 ? '' : lines.slice(start + 1, end).join('\n');

test('Getting started is the first ## heading', () => {
  assert.equal(lines.find((l) => l.startsWith('## ')), '## Getting started');
});

test('Getting started covers logging in, a project, Quick add and Needs you', () => {
  for (const word of ['Log in', 'project', 'Quick add', 'Needs you', 'My projects']) assert.ok(section.includes(word), `missing: ${word}`);
  assert.ok(/^1\. /m.test(section) && /^6\. /m.test(section), 'a numbered list of steps');
});

test('Getting started links to all three ways to run Kaiju', () => {
  for (const a of ['#run-it-on-your-own-computer', '#run-it-with-docker', '#install-on-proxmox']) assert.ok(section.includes(`](${a})`), a);
});

test('every link in Getting started points to a heading in the README', () => {
  const links = [...section.matchAll(/\]\(([^)]*)\)/g)].map((m) => m[1]);
  assert.ok(links.length >= 4);
  for (const l of links) {
    assert.ok(l.startsWith('#'), `${l} should be an anchor`);
    assert.ok(anchors.has(l.slice(1)), `${l} has no heading in README.md`);
  }
});

test('the buttons and pages it names exist in the app', () => {
  const app = ['App.tsx', 'pages-projects.tsx', 'needs.tsx', 'quickadd.tsx'].map((f) => readFileSync(new URL(`../web/src/${f}`, import.meta.url), 'utf8')).join('\n');
  for (const name of ['My projects', 'New project', 'Quick add', 'Needs you', 'Log in']) assert.ok(app.includes(name), name);
});

test('Start Kaiju lists all three ways, one line each', () => {
  const from = lines.indexOf('## Start Kaiju');
  const to = lines.findIndex((l, i) => i > from && l.startsWith('## '));
  const ways = lines.slice(from + 1, to).filter((l) => l.startsWith('- '));
  assert.equal(ways.length, 3);
  ['#run-it-on-your-own-computer', '#run-it-with-docker', '#install-on-proxmox'].forEach((a, i) => {
    assert.ok(ways[i].includes(`](${a})`), a);
    assert.ok(anchors.has(a.slice(1)), `${a} has no heading in README.md`);
  });
});
