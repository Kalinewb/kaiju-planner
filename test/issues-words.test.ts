// The Issues screen uses plain words: no "Markdown" or "commit" for the user, and the brief stays compatible.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { KINDS } from '../shared/schema.ts';
import { buildIssueBrief } from '../shared/issue-brief.ts';
import type { Entity } from '../shared/schema.ts';

const file = (p: string) => readFileSync(new URL(p, import.meta.url), 'utf8');

test('the found_in field keeps its key but has a plain label', () => {
  const f = KINDS.issue.fields.find((x) => x.key === 'found_in');
  assert.ok(f, 'found_in still exists');
  assert.ok(!/commit/i.test(f.label) && !/markdown/i.test(f.label), f.label);
});

test('no visible button text on the Issues page says Markdown', () => {
  const src = file('../web/src/issues.tsx');
  const buttons = [...src.matchAll(/>([^<>]*)<\/(?:CopyButton|Button)>/g)].map((m) => m[1]);
  assert.ok(buttons.some((b) => b === 'Copy for Claude Code'));
  for (const b of buttons) assert.ok(!/markdown/i.test(b), b);
  assert.ok(!src.includes('Copy as Markdown'));
});

test('the README names the new button and not the old one', () => {
  const readme = file('../README.md');
  assert.ok(readme.includes('**Copy for Claude Code**'));
  assert.ok(!readme.includes('Copy as Markdown for Claude Code'));
});

test('the issue brief still prints "**Found in:**"', () => {
  const issue = { id: 'i1', title: 'Broken', status: 'Open', data: { found_in: '1.2.0', problem: 'x' }, prov: {} } as unknown as Entity;
  const md = buildIssueBrief({ issues: [issue], parts: [], features: [], comments: {} });
  assert.ok(md.includes('**Found in:** 1.2.0'));
});
