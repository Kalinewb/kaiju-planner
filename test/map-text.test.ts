import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import { MAP_LINE_MAX, mapExtras, mapLine, versionLabel } from '../web/src/map-text.ts';

const text = readFileSync(new URL('../web/src/structure.tsx', import.meta.url), 'utf8');
const source = ts.createSourceFile('structure.tsx', text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
const fn = (name: string) => source.statements.find((s): s is ts.FunctionDeclaration => ts.isFunctionDeclaration(s) && s.name?.text === name)!;
const LONG = 'Experimental cross-platform synchronisation service';

test('map text: a long custom type never makes the line longer than its box', () => {
  for (const [type, version, drafts] of [[LONG, '', 0], [LONG, '1.2.3', 0], [LONG, '1.2.3', 12], [LONG, 'v2026.12.12-beta.4', 3], ['App', '', 0], [undefined, undefined, 0], ['日本語のとても長い種類の名前です', '10', 1]] as const) {
    const line = mapLine(type, version, drafts);
    assert.ok(line.length <= MAP_LINE_MAX, `"${line}" fits`);
  }
});

test('map text: a long type gives way first, so the version and the drafts stay visible', () => {
  const line = mapLine(LONG, '1.2.3', 2);
  assert.match(line, /^Experi\w*… · v1\.2\.3 · 2 drafts$/);
  assert.match(mapLine(LONG, '', 1), / · 1 draft$/);
});

test('map text: short lines stay as they were', () => {
  assert.equal(mapLine('App', '', 0), 'App');
  assert.equal(mapLine('', undefined, 0), 'Component');
  assert.equal(mapLine('App', '1.0', 0), 'App · v1.0');
  assert.equal(mapLine('App', 'v1.0', 1), 'App · v1.0 · 1 draft');
  assert.equal(mapLine('Service', '2', 3), 'Service · v2 · 3 drafts');
  assert.equal(versionLabel('  V3 '), 'v3');
});

test('map text: if the version and drafts alone are too long, the whole line is cut with …', () => {
  const line = mapLine('App', '1.2.3-release-candidate-with-a-long-tail', 40);
  assert.ok(line.length <= MAP_LINE_MAX);
  assert.ok(line.endsWith('…'));
});

test('map text: the full text stays on the box, with the version and drafts', () => {
  assert.equal(mapExtras('1.2', 2), ', v1.2, 2 drafts');
  assert.equal(mapExtras(undefined, 0), '');
  const body = fn('MapView').getText();
  assert.match(body, /const full = `[^`]*\$\{p\.status\}\$\{mapExtras\(p\.data\.version, drafts\)\}`;/);
  assert.match(body, /aria-label=\{full\}/);
  assert.match(body, /<title>\{full\}<\/title>/);
  assert.match(body, /mapLine\(p\.data\.type, p\.data\.version, drafts\)/);
});

test('map text: every line in a box is clipped to the box as a last resort', () => {
  const body = fn('MapView').getText();
  assert.match(body, /<clipPath id="map-clip">/);
  assert.equal([...body.matchAll(/<text [^>]*clipPath="url\(#map-clip\)"/g)].length, 2);
});

test('map text: with no components the page shows one empty message, not two', () => {
  const map = fn('MapView').getText();
  assert.doesNotMatch(map, /<Empty>/, 'the map draws no message of its own');
  assert.match(map, /if \(!parts\.length\) return null;/);
  const page = fn('Structure').getText();
  assert.equal([...page.matchAll(/<Empty>/g)].length, 1);
  assert.match(page, /d\.P\.length === 0 && <Empty>/);
  assert.match(page, /d\.P\.length > 0 && view === 'map' && <MapView/);
  assert.doesNotMatch(text, /No components yet\./);
});
