// The pasted command keeps a working connector when the download is wrong, and says what failed.
// It runs against stand-in "curl" and "claude" programs in a temporary HOME: no network.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CONNECTOR_END, CONNECTOR_PATH, CONNECTOR_START, connectCommand } from '../shared/connect.ts';

const SOURCE = readFileSync('mcp/server.ts', 'utf8');
const OLD = '// the connector that already works\n';
const ORIGIN = 'https://planner.example.com';
const TOKEN = 'kpt_' + 'Ab1-_'.repeat(9);
const posix = { skip: process.platform === 'win32' };

const NOT_CONNECTOR = /not the complete Kaiju connector.*paste this command again\. Claude Code was not changed\./;
const NO_DOWNLOAD = /Could not download from your planner.*paste this command again\. Claude Code was not changed\./;
const NO_ADD = 'Claude Code could not save the connection. Read the message above.';

// Writes what the test planned to the "-o" file (nothing when the body is null) and ends with the planned code.
const FAKE_CURL = `#!${process.execPath}
const fs = require('node:fs');
const args = process.argv.slice(2);
const plan = JSON.parse(fs.readFileSync(process.env.HOME + '/curl-plan.json', 'utf8'));
fs.writeFileSync(process.env.HOME + '/curl-args.json', JSON.stringify(args));
if (plan.body !== null) fs.writeFileSync(args[args.indexOf('-o') + 1], plan.body);
process.exit(plan.exit);
`;
const FAKE_CLAUDE = `#!${process.execPath}
const fs = require('node:fs');
const args = process.argv.slice(2);
fs.appendFileSync(process.env.HOME + '/claude-calls.txt', args[1] + '\\n');
if (args[1] === 'add' && fs.existsSync(process.env.HOME + '/add-fails')) { console.error('stand-in: add failed'); process.exit(1); }
`;

function program(file: string, text: string) { writeFileSync(file, text); chmodSync(file, 0o755); }

interface Setup { body?: string | null; exit?: number; installed?: boolean; curl?: boolean; addFails?: boolean; stale?: string; mvFails?: boolean }
/** Pastes the macOS/Linux command in a fresh HOME. PATH holds only the stand-ins and the few tools the line uses. */
function paste({ body = SOURCE, exit = 0, installed = true, curl = true, addFails = false, stale, mvFails = false }: Setup = {}) {
  const home = mkdtempSync(join(tmpdir(), 'kaiju download home ')); // spaces on purpose
  try {
    const bin = join(home, 'bin');
    const folder = join(home, '.kaiju-planner');
    mkdirSync(bin);
    program(join(bin, 'claude'), FAKE_CLAUDE);
    if (curl) program(join(bin, 'curl'), FAKE_CURL);
    symlinkSync(process.execPath, join(bin, 'node'));
    for (const tool of ['mkdir', 'rm', 'mv', 'head', 'tail', 'grep']) {
      if (tool === 'mv' && mvFails) { program(join(bin, 'mv'), '#!/bin/sh\nexit 1\n'); continue; }
      const real = spawnSync('/bin/sh', ['-c', `command -v ${tool}`], { encoding: 'utf8' }).stdout.trim();
      assert.ok(real.startsWith('/'), `${tool} is needed to run this test`);
      symlinkSync(real, join(bin, tool));
    }
    if (installed) { mkdirSync(folder); writeFileSync(join(folder, 'server.mts'), OLD); }
    if (stale !== undefined) writeFileSync(join(folder, 'server.mts.download'), stale);
    if (addFails) writeFileSync(join(home, 'add-fails'), '');
    writeFileSync(join(home, 'curl-plan.json'), JSON.stringify({ body, exit }));
    const r = spawnSync('/bin/sh', ['-c', connectCommand('posix', ORIGIN, TOKEN)], { cwd: home, encoding: 'utf8', env: { HOME: home, PATH: bin }, timeout: 30_000 });
    const read = (f: string) => (existsSync(f) ? readFileSync(f, 'utf8') : null);
    return {
      code: r.status, out: r.stdout + r.stderr,
      saved: read(join(folder, 'server.mts')),
      files: existsSync(folder) ? readdirSync(folder).sort() : null,
      claude: read(join(home, 'claude-calls.txt'))?.trim().split('\n') ?? [],
      curlArgs: JSON.parse(read(join(home, 'curl-args.json')) ?? 'null') as string[] | null,
    };
  } finally { rmSync(home, { recursive: true, force: true }); }
}

/** The command stopped with this message, and the connector and registration are as they were. */
function untouched(r: ReturnType<typeof paste>, message: RegExp) {
  assert.notEqual(r.code, 0, r.out);
  assert.match(r.out, message);
  assert.doesNotMatch(r.out, /Done\. Go back/);
  assert.ok(!r.out.includes(TOKEN), 'the token is never printed');
  assert.equal(r.saved, OLD, 'the old connector is still there');
  assert.deepEqual(r.files, ['server.mts'], 'no temporary file is left behind');
  assert.deepEqual(r.claude, [], 'Claude Code was not called');
}

test('the real connector starts and ends the way the command checks for', () => {
  assert.ok(SOURCE.startsWith(CONNECTOR_START));
  assert.ok(SOURCE.endsWith(`\n${CONNECTOR_END}\n`), 'new code goes above the last line');
  assert.equal(SOURCE.split(CONNECTOR_END).length, 2, 'only the last line says it is the end, so a cut-off copy never does');
});

test('a good download replaces the connector and registers it', posix, () => {
  for (const installed of [true, false]) {
    const r = paste({ installed });
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /Done\. Go back to your planner/);
    assert.equal(r.saved, SOURCE);
    assert.deepEqual(r.files, ['server.mts']);
    assert.deepEqual(r.claude, ['remove', 'add', 'get']);
    assert.ok(r.curlArgs!.includes(`${ORIGIN}${CONNECTOR_PATH}`));
  }
});

test('a connector with Windows line endings is accepted', posix, () => {
  const body = SOURCE.replaceAll('\n', '\r\n');
  const r = paste({ body });
  assert.equal(r.code, 0, r.out);
  assert.equal(r.saved, body);
});

const WRONG: [string, string | null][] = [
  ['a sign-in page answered with 200', '<!doctype html>\n<title>Sign in</title>\n<form>Password</form>\n'],
  ['a page that quotes the first and last lines', `<pre>\n${CONNECTOR_START}\n${CONNECTOR_END}\n</pre>\n`],
  ['a download cut off half way', SOURCE.slice(0, SOURCE.length / 2)],
  ['a download that lost its last line', SOURCE.slice(0, SOURCE.indexOf(CONNECTOR_END))],
  ['a download cut off inside its last line', SOURCE.slice(0, -5)],
  ['a download that lost its beginning', SOURCE.slice(100)],
  ['an empty answer', ''],
  ['an answer that saved no file', null],
];
for (const [name, body] of WRONG) {
  test(`${name} leaves the old connector and Claude Code alone`, posix, () => untouched(paste({ body }), NOT_CONNECTOR));
}

test('a failed download says so, even when part of the file arrived', posix, () => {
  untouched(paste({ body: null, exit: 22 }), NO_DOWNLOAD);
  untouched(paste({ body: SOURCE.slice(0, 500), exit: 18 }), NO_DOWNLOAD);
});

test('a file left by an earlier, interrupted paste is never taken for this download', posix, () => {
  untouched(paste({ body: null, stale: SOURCE }), NOT_CONNECTOR);
});

test('a connector that cannot be put in place says so, before Claude Code is touched', posix, () => {
  untouched(paste({ mvFails: true }), /Could not save the connector.*paste this command again\. Claude Code was not changed\./);
});

test('a missing curl gets its own plain sentence and changes nothing', posix, () => {
  const sentence = /curl was not found\. Install curl on this computer and paste this command again\./;
  untouched(paste({ curl: false }), sentence);
  const first = paste({ curl: false, installed: false });
  assert.match(first.out, sentence);
  assert.doesNotMatch(first.out, /Could not download/);
  assert.equal(first.files, null, 'no folder is made');
});

test('a failed "claude mcp add" gets a plain sentence and no "Done"', posix, () => {
  const r = paste({ addFails: true });
  assert.notEqual(r.code, 0, r.out);
  assert.ok(r.out.includes(NO_ADD), r.out);
  assert.doesNotMatch(r.out, /Done\. Go back/);
  assert.deepEqual(r.claude, ['remove', 'add'], 'nothing is checked after a failed add');
});

test('the Windows command only replaces the connector after checking the download', () => {
  const ps = connectCommand('powershell', ORIGIN, TOKEN);
  assert.ok(ps.includes('$t = "$d\\server.mts.download"'));
  assert.match(ps, /Invoke-WebRequest [^;{}]*-OutFile \$t /);
  assert.doesNotMatch(ps, /-OutFile "\$d\\server\.mts"/, 'never downloads over the working connector');
  const order = [
    'Remove-Item -Force -ErrorAction SilentlyContinue -LiteralPath $t', 'Invoke-WebRequest', 'Get-Content -Raw',
    'What arrived was not the complete Kaiju connector', 'Move-Item -Force -ErrorAction Stop -LiteralPath $t -Destination "$d\\server.mts"',
    'claude mcp remove', 'claude mcp add', NO_ADD,
  ].map((part) => ps.indexOf(part));
  assert.ok(order.every((at, i) => at >= 0 && (i === 0 || at > order[i - 1])), `out of order: ${order}`);
  // a wrong file and a failed move both end the line
  assert.match(ps, /-notmatch '[^']*'\) \{ Remove-Item [^{}]*; throw 'What arrived was not the complete Kaiju connector[^']*' \}/);
  assert.match(ps, /try \{ Move-Item [^{}]*\} catch \{[^{}]*throw 'Could not save the connector[^']*' \}/);
});

test('the Windows check accepts the real connector and refuses wrong ones', () => {
  // The same pattern PowerShell is given; JavaScript spells "start and end of the whole text" as ^ and $.
  const given = connectCommand('powershell', ORIGIN, TOKEN).match(/-notmatch '([^']*)'/)![1];
  assert.ok(given.startsWith('\\A') && given.endsWith('\\z'));
  const check = new RegExp(`^${given.slice(2, -2)}$`);
  assert.match(SOURCE, check);
  assert.match(SOURCE.replaceAll('\n', '\r\n'), check);
  for (const [name, body] of WRONG) assert.doesNotMatch(body ?? '', check, name);
});
