import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer, type AddressInfo } from 'node:net';
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..');
// On Windows only a real .exe is found as "git", so the fake one cannot run there.
const skip = process.platform === 'win32' && 'the fake git is a shell script';
const COMMIT = '0123456789abcdef0123456789abcdef01234567';
const GIT_ERROR = 'fatal: not a git repository (fake git error)';

const freePort = () => new Promise<number>((done, fail) => {
  const s = createServer().once('error', fail);
  s.listen(0, '127.0.0.1', () => {
    const { port } = s.address() as AddressInfo;
    s.close(() => done(port));
  });
});

/** Starts a copy of Kaiju with a fake git on PATH; returns the commit it reports, its output and git's calls. */
async function start(o: { dotGit?: 'folder' | 'file'; fail?: boolean; env?: Record<string, string> } = {}) {
  const temp = realpathSync(mkdtempSync(join(tmpdir(), 'kaiju-commit-')));
  const root = join(temp, 'kaiju');
  const bin = join(temp, 'bin');
  const calls = join(temp, 'git-calls');
  try {
    // The folder around the copy is a repository, as when a ZIP is unpacked inside one.
    mkdirSync(join(temp, '.git'));
    for (const name of ['server', 'shared', 'package.json']) cpSync(join(repo, name), join(root, name), { recursive: true });
    symlinkSync(join(repo, 'node_modules'), join(root, 'node_modules'), 'dir');
    if (o.dotGit === 'folder') mkdirSync(join(root, '.git'));
    if (o.dotGit === 'file') writeFileSync(join(root, '.git'), 'gitdir: elsewhere\n');
    mkdirSync(bin);
    writeFileSync(join(bin, 'git'), `#!/bin/sh\necho "$@" >> '${calls}'\n${o.fail ? `echo '${GIT_ERROR}' >&2\nexit 128` : `echo ${COMMIT}`}\n`);
    chmodSync(join(bin, 'git'), 0o755);

    const port = await freePort();
    const env: NodeJS.ProcessEnv = { ...process.env, PATH: bin + delimiter + process.env.PATH, PORT: String(port), HOST: '127.0.0.1', KAIJU_DATA: join(temp, 'data') };
    delete env.KAIJU_COMMIT;
    const child = spawn(process.execPath, [join(root, 'server', 'index.ts')], { env: { ...env, ...o.env } });
    const closed = new Promise((done) => child.once('close', done));
    let output = '';
    try {
      await new Promise<void>((done, fail) => {
        const timer = setTimeout(() => fail(new Error(`Kaiju did not start:\n${output}`)), 20000);
        const read = (chunk: Buffer) => {
          output += chunk;
          if (output.includes(`Kaiju Planner listening on http://127.0.0.1:${port}\n`)) { clearTimeout(timer); done(); }
        };
        child.stdout.on('data', read);
        child.stderr.on('data', read);
        child.once('exit', () => { clearTimeout(timer); fail(new Error(`Kaiju stopped:\n${output}`)); });
      });
      const { commit } = await (await fetch(`http://127.0.0.1:${port}/api/health`)).json() as { commit: string };
      child.kill();
      await closed;
      const gitCalls = existsSync(calls) ? readFileSync(calls, 'utf8').trim().split('\n') : [];
      return { commit, output, gitCalls, root };
    } finally {
      child.kill();
      await closed;
    }
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}

test('without .git (a ZIP download) git is never run and the commit is unknown', { skip }, async () => {
  const r = await start();
  assert.deepEqual(r.gitCalls, []);
  assert.equal(r.commit, 'unknown');
});

for (const dotGit of ['folder', 'file'] as const) {
  test(`with a .git ${dotGit} the commit comes from git`, { skip }, async () => {
    const r = await start({ dotGit });
    assert.equal(r.commit, COMMIT);
    assert.deepEqual(r.gitCalls, [`-c safe.directory=${r.root} -C ${r.root} rev-parse HEAD`]);
  });
}

test('a failing git means unknown, and its error text is not shown', { skip }, async () => {
  const r = await start({ dotGit: 'folder', fail: true });
  assert.equal(r.gitCalls.length, 1);
  assert.equal(r.commit, 'unknown');
  assert.doesNotMatch(r.output, /fatal|fake git error/);
});

test('KAIJU_COMMIT wins and git is not run', { skip }, async () => {
  const r = await start({ dotGit: 'folder', env: { KAIJU_COMMIT: 'chosen' } });
  assert.deepEqual(r.gitCalls, []);
  assert.equal(r.commit, 'chosen');
});
