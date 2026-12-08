// The guards at the front of the pasted Connect command: without what it needs, it stops before changing anything.
// The macOS/Linux command is run with stand-in programs in a temporary HOME: no network. The Windows command is
// checked as text, so this works without PowerShell. Each check is also run on a deliberately broken copy of the
// command, to show that it notices.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { NODE_NEEDED, connectCommand } from '../shared/connect.ts';
import { assertBefore } from './text-order.ts';

const ORIGIN = 'https://planner.example.com';
const TOKEN = 'kpt_' + 'Ab1-_'.repeat(9);
const NO_CLAUDE = 'Claude Code was not found. Install it on this computer and paste this command again.';

/** The one part of the command that matches. */
function part(cmd: string, pattern: RegExp): string {
  const found = cmd.match(pattern);
  assert.ok(found, `the command has no part like ${pattern}`);
  return found[0];
}
/** A copy of the command with `piece` taken from its place and put right after `after`. */
function moved(cmd: string, piece: string, after: string, joiner: string): string {
  assert.ok(cmd.includes(piece + joiner), `cannot move ${piece}`);
  const without = cmd.replace(piece + joiner, () => '');
  assert.ok(without.includes(after), `cannot move after ${after}`);
  return without.replace(after, () => after + joiner + piece);
}

// ---------- macOS and Linux, run ----------

// Notes that it was called, then saves the real connector to the "-o" file.
const FAKE_CURL = `#!${process.execPath}
const fs = require('node:fs');
const args = process.argv.slice(2);
fs.writeFileSync(process.env.HOME + '/curl-called', '');
fs.copyFileSync(${JSON.stringify(join(process.cwd(), 'mcp/server.ts'))}, args[args.indexOf('-o') + 1]);
`;

function program(file: string, text: string) { writeFileSync(file, text); chmodSync(file, 0o755); }

/** Pastes a command in a fresh HOME. PATH holds the stand-ins and the few tools the line uses, but no "claude". */
function pasteWithoutClaude(cmd: string) {
  const home = mkdtempSync(join(tmpdir(), 'kaiju guard home ')); // spaces on purpose
  try {
    const bin = join(home, 'bin');
    mkdirSync(bin);
    program(join(bin, 'curl'), FAKE_CURL);
    symlinkSync(process.execPath, join(bin, 'node'));
    for (const tool of ['mkdir', 'rm', 'mv', 'head', 'tail', 'grep']) {
      const real = spawnSync('/bin/sh', ['-c', `command -v ${tool}`], { encoding: 'utf8' }).stdout.trim();
      assert.ok(real.startsWith('/'), `${tool} is needed to run this test`);
      symlinkSync(real, join(bin, tool));
    }
    const r = spawnSync('/bin/sh', ['-c', cmd], { cwd: home, encoding: 'utf8', env: { HOME: home, PATH: bin }, timeout: 30_000 });
    return {
      code: r.status, out: r.stdout + r.stderr,
      curlCalled: existsSync(join(home, 'curl-called')),
      folderMade: existsSync(join(home, '.kaiju-planner')),
    };
  } finally { rmSync(home, { recursive: true, force: true }); }
}

function stoppedForNoClaude(r: ReturnType<typeof pasteWithoutClaude>) {
  assert.equal(typeof r.code, 'number', r.out);
  assert.notEqual(r.code, 0, r.out);
  assert.ok(r.out.includes(NO_CLAUDE), r.out);
  assert.ok(!r.out.includes('Done.'), r.out);
  assert.ok(!r.out.includes(TOKEN), 'the token is never printed');
  assert.equal(r.curlCalled, false, 'nothing is downloaded');
  assert.equal(r.folderMade, false, 'no folder is made');
}

const posix = { skip: process.platform === 'win32' };

test('without Claude Code, the pasted command says so and changes nothing', posix, () => {
  stoppedForNoClaude(pasteWithoutClaude(connectCommand('posix', ORIGIN, TOKEN)));
});

test('that check notices a Claude Code guard that only comes after the download', posix, () => {
  const cmd = connectCommand('posix', ORIGIN, TOKEN);
  const guard = part(cmd, /\{ command -v claude [^{}]*\{[^{}]*\}; \}/);
  const download = part(cmd, /\{ rm -f [^{}]*curl -fsSL [^{}]*\{[^{}]*\}; \}/);
  const r = pasteWithoutClaude(moved(cmd, guard, download, ' && '));
  assert.equal(r.curlCalled, true, r.out);
  assert.equal(r.folderMade, true, r.out);
  assert.throws(() => stoppedForNoClaude(r), /nothing is downloaded/);
});

// ---------- Windows, as text ----------

const claudeGuard = (ps: string) => part(ps, /if \(-not \(Get-Command claude [^{}]*\)\) \{ throw '[^']*' \}/);
const nodeGuard = (ps: string) => part(ps, new RegExp(`if \\(\\$v -lt ${NODE_NEEDED}\\) \\{ throw '[^']*Node\\.js ${NODE_NEEDED} or newer[^']*' \\}`));
const download = (ps: string) => part(ps, /try \{[^{}]*Invoke-WebRequest [^{}]*\} catch \{[^{}]*\}/);

/** The guard comes before the download and before Claude Code is called. */
function guardsFirst(ps: string, guard: string) {
  for (const later of ['Invoke-WebRequest', 'claude mcp ']) assertBefore(ps, guard, later);
}
const claudeChecked = (ps: string) => {
  const guard = claudeGuard(ps);
  assert.ok(guard.includes(`throw '${NO_CLAUDE}'`), guard);
  guardsFirst(ps, guard);
};
const nodeChecked = (ps: string) => guardsFirst(ps, nodeGuard(ps));
/** A "node" that is missing leaves 0 behind, not a number from an earlier paste in the same window. */
const versionReset = (ps: string) => {
  assertBefore(ps, '$v = 0', '$v = [int](node ');
  assertBefore(ps, '$v = [int](node ', nodeGuard(ps));
};
/** KAIJU_CHECK is on only for the one check start, after registering, and does not stay in the window. */
function checkSwitchContained(ps: string) {
  const set = "$env:KAIJU_CHECK = '1'";
  const unset = 'Remove-Item Env:KAIJU_CHECK';
  for (const once of [set, unset, 'Push-Location', 'Pop-Location']) assert.equal(ps.split(once).length, 2, `${once} appears once`);
  assert.equal(ps.split('KAIJU_CHECK').length, 3, 'nothing else touches KAIJU_CHECK');
  assertBefore(ps, 'claude mcp add', set);
  assertBefore(ps, 'Push-Location', set);
  assertBefore(ps, set, unset);
  assertBefore(ps, unset, 'Pop-Location');
}

const windows = () => connectCommand('powershell', ORIGIN, TOKEN);
const afterDownload = (ps: string, piece: string) => moved(ps, piece, download(ps), '; ');
const OUT_OF_ORDER = /should come before/;

test('Windows: the Claude Code guard throws before anything is downloaded or changed', () => {
  const ps = windows();
  claudeChecked(ps);
  assert.throws(() => claudeChecked(afterDownload(ps, claudeGuard(ps))), OUT_OF_ORDER);
});

test('Windows: the Node.js guard throws before anything is downloaded or changed', () => {
  const ps = windows();
  nodeChecked(ps);
  assert.throws(() => nodeChecked(afterDownload(ps, nodeGuard(ps))), OUT_OF_ORDER);
});

test('Windows: the Node.js version starts at 0 before it is asked for', () => {
  const ps = windows();
  versionReset(ps);
  assert.throws(() => versionReset(afterDownload(ps, '$v = 0')), OUT_OF_ORDER);
});

test('Windows: KAIJU_CHECK is set only for the check start, and removed again', () => {
  const ps = windows();
  checkSwitchContained(ps);
  const set = "$env:KAIJU_CHECK = '1'";
  assert.throws(() => checkSwitchContained(afterDownload(ps, set)), OUT_OF_ORDER);
  assert.throws(() => checkSwitchContained(moved(ps, 'Remove-Item Env:KAIJU_CHECK', 'Pop-Location', '; ')), OUT_OF_ORDER);
  assert.throws(() => checkSwitchContained(`${ps}; ${set}`), /appears once/);
});
