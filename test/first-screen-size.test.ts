// The first screen has a size budget. A visitor on a phone downloads and parses the entry script before the
// login or Overview shows, so the pages it does not need (designer, QA, Team, planning...) load only when opened.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';

/** Most gzipped bytes the entry script may have: what it measured when the pages were split off, plus 5%. Raise it only on purpose. */
const FIRST_SCREEN_BUDGET = 149_000;
/** Text only the designer page has. If it turns up in the entry, the designer is back in the first download. */
const DESIGNER_MARKER = 'Describe what it should look like.';

const root = join(import.meta.dirname, '..');
let out = '';
before(() => {
  out = mkdtempSync(join(tmpdir(), 'kaiju-size-')); // never dist/: this must not disturb a build someone is using
  const built = spawnSync(join(root, 'node_modules/.bin/vite'), ['build', '--configLoader', 'runner', '--outDir', out, '--emptyOutDir'], { cwd: root, encoding: 'utf8' });
  assert.equal(built.status, 0, `the build failed:\n${built.stdout}\n${built.stderr}`);
});
after(() => { if (out) rmSync(out, { recursive: true, force: true }); });

const read = (file: string) => readFileSync(join(out, file));
const jsFiles = (dir = ''): string[] => readdirSync(join(out, dir), { withFileTypes: true })
  .flatMap((e) => (e.isDirectory() ? jsFiles(join(dir, e.name)) : e.name.endsWith('.js') ? [join(dir, e.name)] : []));

/** The script the page starts: the module script in index.html (not theme.js, which is a few lines and comes first). */
function entryName(html: string): string {
  const tag = [...html.matchAll(/<script\b[^>]*>/g)].map((m) => m[0]).find((t) => /\stype="module"/.test(t));
  const src = tag && /\ssrc="\/?([^"]+)"/.exec(tag)?.[1];
  assert.ok(src, 'index.html names no module script');
  return src;
}

/** What is wrong with an entry script, in plain words. Nothing is wrong when the list is empty. */
function entryProblems(entry: Buffer, budget: number): string[] {
  const problems: string[] = [];
  const size = gzipSync(entry).length;
  if (size > budget) problems.push(`the entry is ${size} bytes gzipped, over the budget of ${budget}`);
  if (entry.includes(DESIGNER_MARKER)) problems.push('the entry holds the designer page');
  return problems;
}

test('first screen: the entry script is named by index.html and is the real app, not theme.js', () => {
  const name = entryName(read('index.html').toString('utf8'));
  assert.match(name, /^assets\/index-[\w-]+\.js$/);
  assert.ok(read(name).length > 100_000, 'the entry is too small to be the app');
});

test('first screen: the entry script fits the size budget', () => {
  const name = entryName(read('index.html').toString('utf8'));
  const size = gzipSync(read(name)).length;
  assert.ok(FIRST_SCREEN_BUDGET <= 150_000, 'the budget may not be above 150,000 bytes');
  assert.ok(size <= FIRST_SCREEN_BUDGET, `The first script is ${size} bytes gzipped, over the budget of ${FIRST_SCREEN_BUDGET}. Load the page that grew with lazyPage (web/src/lazy-page.tsx) instead of raising the budget.`);
});

test('first screen: a check against a budget of 1 byte does fail, so the size check can fail', () => {
  const entry = read(entryName(read('index.html').toString('utf8')));
  assert.match(entryProblems(entry, 1).join(), /over the budget of 1$/);
  assert.deepEqual(entryProblems(entry, FIRST_SCREEN_BUDGET), []);
});

test('first screen: the build has more than one script', () => {
  assert.ok(jsFiles().length > 1, `the build has ${jsFiles().length} script file(s); the pages should load on their own`);
});

test('first screen: the designer page is not in the entry script', () => {
  assert.ok(readFileSync(join(root, 'web/src/designer.tsx'), 'utf8').includes(DESIGNER_MARKER), 'the marker text is no longer in designer.tsx; choose another');
  const name = entryName(read('index.html').toString('utf8'));
  assert.ok(!read(name).includes(DESIGNER_MARKER), 'the designer is in the entry script');
  assert.ok(jsFiles().some((f) => f !== name && read(f).includes(DESIGNER_MARKER)), 'the designer is in no script at all');
  assert.deepEqual(entryProblems(Buffer.from(`x${DESIGNER_MARKER}`), 1_000_000), ['the entry holds the designer page']);
});

test('first screen: sw.js lists every built script, so the offline shell still works', () => {
  const listed = /const BUILD_ASSETS = (\[.*\]);/.exec(read('sw.js').toString('utf8'))?.[1];
  assert.ok(listed, 'sw.js has no stamped file list');
  const assets: string[] = JSON.parse(listed);
  const missing = jsFiles().map((f) => '/' + f.split('\\').join('/')).filter((f) => f !== '/sw.js' && !assets.includes(f));
  assert.deepEqual(missing, [], 'scripts the offline shell would lack');
});

/** Words of "Read your plans without a connection" and the file that has them: the store, and what a saved plan is made of. */
const PLAN_COPY_MARKERS = [
  ['This device has no room to keep your plans', 'web/src/plan-copies.ts'],
  ['Approved, not planned yet', 'shared/readView.ts'],
  ['It may be out of date, and nothing can be changed here.', 'web/src/saved-plans.tsx'],
];

test('first screen: the plans kept on a device are not in the entry script', () => {
  const name = entryName(read('index.html').toString('utf8'));
  for (const [marker, file] of PLAN_COPY_MARKERS) {
    assert.ok(readFileSync(join(root, file), 'utf8').includes(marker), `"${marker}" is no longer in ${file}; choose another`);
    assert.ok(!read(name).includes(marker), `"${marker}" is in the entry script`);
    assert.ok(jsFiles().some((f) => f !== name && read(f).includes(marker)), `"${marker}" is in no script at all`);
  }
});

/** The label of the code to scan in "Open on your phone": only the lazily loaded QR code writer has it. */
const QR_MARKER = 'QR code for';
const QR_BUDGET = 8_000;

test('first screen: the QR code writer is not in the entry script', () => {
  assert.ok(readFileSync(join(root, 'web/src/qr-encode.ts'), 'utf8').includes(QR_MARKER), 'the marker text is no longer in qr-encode.ts; choose another');
  assert.ok(!read(entryName(read('index.html').toString('utf8'))).includes(QR_MARKER), 'the QR code writer is in the entry script');
});

test('first screen: the script holding the QR code writer is at most 8,000 bytes gzipped', () => {
  const holding = jsFiles().filter((f) => read(f).includes(QR_MARKER));
  assert.equal(holding.length, 1, `the marker should be in one script, not ${holding.join(', ') || 'none'}`);
  assert.ok(read(holding[0]).includes('too long for a QR code'), 'the script with the label does not hold the writer');
  const size = gzipSync(read(holding[0])).length;
  assert.ok(size <= QR_BUDGET, `${holding[0]} is ${size} bytes gzipped, over ${QR_BUDGET}`);
});

/** The heading only the Overview's chat (web/src/overview-chat.tsx) has. */
const OVERVIEW_CHAT_MARKER = 'Chat with Claude Code';

test('first screen: the Overview chat and the Chat page are not in the entry script', () => {
  assert.ok(readFileSync(join(root, 'web/src/overview-chat.tsx'), 'utf8').includes(OVERVIEW_CHAT_MARKER), 'the marker text is no longer in overview-chat.tsx; choose another');
  const name = entryName(read('index.html').toString('utf8'));
  assert.ok(!read(name).includes(OVERVIEW_CHAT_MARKER), 'the Overview chat is in the entry script');
  assert.ok(jsFiles().some((f) => f !== name && read(f).includes(OVERVIEW_CHAT_MARKER)), 'the Overview chat is in no script at all');
  assert.ok(!read(name).includes('Message to Claude Code'), 'the Chat page is in the entry script');
});
