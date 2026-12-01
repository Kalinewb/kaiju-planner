// The Docker files, checked without Docker or the network: the server is started from a temporary folder that holds
// only what the image's last stage copies, with the image's own settings and start command.
import test from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { basename, dirname, join, posix, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CONNECTOR_PATH } from '../shared/connect.ts';

const repo = fileURLToPath(new URL('..', import.meta.url));
const read = (path: string) => readFileSync(join(repo, path), 'utf8');
const PASSWORD = 'correct horse battery';

interface Step { op: string; rest: string }
/** The Dockerfile's instructions, one list for each stage. */
function stages(): Step[][] {
  const out: Step[][] = [];
  const lines = read('Dockerfile').split(/\r?\n/).filter((l) => !/^\s*#/.test(l)).join('\n').replace(/\\\n/g, ' ').split('\n');
  for (const line of lines) {
    const m = /^\s*([A-Za-z]+)\s+(.*?)\s*$/.exec(line);
    if (!m) continue;
    const step = { op: m[1].toUpperCase(), rest: m[2] };
    if (step.op === 'FROM') out.push([]);
    out.at(-1)!.push(step);
  }
  return out;
}
const runtime = () => stages().at(-1)!;
const all = (steps: Step[], op: string) => steps.filter((s) => s.op === op).map((s) => s.rest);
/** The settings the image gives the server ("ENV NAME=value ..."). */
const imageEnv = (): Record<string, string> => Object.fromEntries(all(runtime(), 'ENV').flatMap((line) => line.split(/\s+/)).map((pair) => {
  const at = pair.indexOf('=');
  assert.ok(at > 0, `write ENV as NAME=value, not "${pair}"`);
  return [pair.slice(0, at), pair.slice(at + 1)];
}));

/** What .dockerignore keeps out. Covers the syntax that file uses: names, "*", "?" and "**\/". */
function ignored(path: string): boolean {
  const patterns = read('.dockerignore').split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith('#'));
  assert.ok(!patterns.some((p) => p.startsWith('!')), 'a "!" line would let an excluded file back in');
  const parts = path.split('/');
  return patterns.some((pattern) => {
    const source = pattern.split(/(\*\*\/|\*|\?)/).map((bit) => (bit === '**/' ? '(?:.*/)?' : bit === '*' ? '[^/]*' : bit === '?' ? '[^/]' : bit.replace(/[.+^${}()|[\]\\]/g, '\\$&'))).join('');
    const re = new RegExp(`^${source}$`);
    return parts.some((_, i) => re.test(parts.slice(0, i + 1).join('/'))); // a folder takes its contents with it
  });
}

/** Each COPY of the last stage, as paths inside the project folder and inside the image's /app. */
function runtimeCopies(): { source: string; dest: string }[] {
  return all(runtime(), 'COPY').flatMap((line) => {
    const words = line.split(/\s+/);
    const from = words.find((w) => w.startsWith('--from='));
    const paths = words.filter((w) => !w.startsWith('--'));
    const to = paths.pop()!;
    return paths.map((path) => {
      if (from) assert.ok(from === '--from=build' && path.startsWith('/app/'), `unexpected COPY ${line}`);
      const source = posix.normalize(from ? path.slice('/app/'.length) : path).replace(/\/$/, '');
      return { source, dest: posix.normalize(to) };
    });
  });
}

/** The packages that are left after "npm prune --omit=dev". */
function productionPackages(): string[] {
  const lock = JSON.parse(read('package-lock.json')) as { packages: Record<string, { dev?: boolean }> };
  return Object.entries(lock.packages).filter(([name, p]) => name.startsWith('node_modules/') && !p.dev).map(([name]) => name);
}

function folder(t: TestContext): string {
  const dir = mkdtempSync(join(tmpdir(), 'kaiju-docker-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/** The image's /app, made from the COPY lines and nothing else. */
function assemble(app: string) {
  for (const { source, dest } of runtimeCopies()) {
    const isFile = source !== 'node_modules' && source !== 'dist/web' && statSync(join(repo, source)).isFile();
    const target = join(app, isFile && (dest === '.' || dest.endsWith('/')) ? join(dest, basename(source)) : dest);
    mkdirSync(dirname(target), { recursive: true });
    if (source === 'node_modules') {
      for (const name of productionPackages()) {
        const inside = relative('node_modules', name);
        if (existsSync(join(repo, name))) cpSync(realpathSync(join(repo, name)), join(target, inside), { recursive: true });
      }
    } else if (source === 'dist/web') {
      // Made by "npm run build" in the image; a stand-in does when nothing was built here.
      if (existsSync(join(repo, 'dist/web/index.html'))) cpSync(join(repo, source), target, { recursive: true });
      else {
        mkdirSync(join(target, 'assets'), { recursive: true });
        writeFileSync(join(target, 'index.html'), '<!doctype html><title>Kaiju stand-in page</title>');
        writeFileSync(join(target, 'assets/app.js'), '// stand-in');
      }
    } else {
      assert.ok(!ignored(source), `.dockerignore keeps out ${source}, which the image copies`);
      cpSync(join(repo, source), target, { recursive: true, filter: (path) => !ignored(relative(repo, path).split(sep).join('/')) });
    }
  }
}

async function freePort(): Promise<number> {
  const server = createServer();
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address() as AddressInfo;
  await new Promise((done) => server.close(done));
  return port;
}

/** compose.yaml without comments and blank lines. */
const composeLines = (yaml: string) => yaml.split(/\r?\n/).map((l) => l.replace(/(^|\s)#.*$/, '').trimEnd()).filter(Boolean);
const indent = (line: string) => line.length - line.trimStart().length;
/** The entries listed under the line "key:", which must appear exactly once and as a plain list. */
function listUnder(yaml: string, key: string): string[] {
  const lines = composeLines(yaml);
  const at = lines.findIndex((l) => l.trim() === `${key}:` && indent(l) > 0);
  assert.ok(at >= 0, `compose.yaml needs a "${key}:" list`);
  const entries: string[] = [];
  for (const line of lines.slice(at + 1)) {
    if (indent(line) < indent(lines[at]) || (indent(line) === indent(lines[at]) && !line.trim().startsWith('-'))) break;
    const entry = /^-\s+(?:"([^"]*)"|'([^']*)'|(\S+))$/.exec(line.trim());
    assert.ok(entry, `write each "${key}" entry on one line: ${line.trim()}`);
    entries.push(entry[1] ?? entry[2] ?? entry[3]);
  }
  return entries;
}
/** What compose.yaml opens to the network. Throws on anything that could reach further than this computer. */
function publishedPorts(yaml: string): string[] {
  const lines = composeLines(yaml);
  assert.ok(!lines.some((l) => /network_mode|extends|include|<</.test(l)), 'compose.yaml must not take network settings from elsewhere');
  assert.equal(lines.filter((l) => /\bports\b/.test(l)).length, 1, 'one "ports:" list');
  const ports = listUnder(yaml, 'ports');
  assert.ok(ports.length > 0, 'one "ports:" list with entries');
  for (const port of ports) assert.match(port, /^127\.0\.0\.1:\d+:\d+$/, `"${port}" is not limited to this computer`);
  return ports;
}

test('compose publishes Kaiju on this computer only', () => {
  assert.deepEqual(publishedPorts(read('compose.yaml')), ['127.0.0.1:3210:3210']);
  for (const other of ['compose.yml', 'docker-compose.yml', 'docker-compose.yaml', 'compose.override.yaml', 'compose.override.yml', 'docker-compose.override.yml', 'docker-compose.override.yaml']) {
    assert.equal(existsSync(join(repo, other)), false, `${other} would change what compose.yaml says`);
  }
});

test('the port check refuses every wider way of publishing', () => {
  const service = (body: string) => `services:\n  kaiju:\n    build: .\n${body}\n`;
  const safe = '    ports:\n      - "127.0.0.1:3210:3210"';
  assert.deepEqual(publishedPorts(service(safe)), ['127.0.0.1:3210:3210']);
  for (const body of [
    '    ports:\n      - "3210:3210"',
    '    ports:\n      - 0.0.0.0:3210:3210',
    `${safe}\n      - "8080:3210"`,
    `${safe}\n    # a comment\n\n      - "192.168.1.5:3210:3210"`,
    '    ports:\n    - "127.0.0.1:3210:3210"\n    - "3211:3210"',
    '    ports: ["3210:3210"]',
    '    ports:\n      - target: 3210\n        published: 3210',
    `${safe}\n  other:\n    ports:\n      - "81:81"`,
    `${safe}\n    network_mode: host`,
  ]) assert.throws(() => publishedPorts(service(body)), assert.AssertionError, body);
});

test('compose keeps the data in a named volume, restarts Kaiju and keeps its name in any folder', () => {
  const yaml = read('compose.yaml'), lines = composeLines(yaml);
  assert.deepEqual(listUnder(yaml, 'volumes'), ['kaiju-data:/data']);
  assert.match(lines.join('\n'), /^volumes:\n {2}kaiju-data:$/m);
  assert.ok(lines.includes('name: kaiju'), 'without a fixed name, a new version in a new folder starts with no data');
  assert.ok(lines.some((l) => l.trim() === 'restart: unless-stopped'));
  assert.ok(lines.some((l) => l.trim() === 'build: .'));
  assert.ok(!lines.some((l) => /^\s*(HOST|KAIJU_DATA|user)\b/.test(l)), 'the image sets these');
});

test('the image is built on Node 24, runs as the node user and keeps its data in /data', () => {
  const [build, last, ...more] = stages();
  assert.equal(more.length, 0);
  for (const stage of [build, last]) assert.match(stage[0].rest, /^node:24[-\w.]*( AS \w+)?$/);
  const commands = all(build, 'RUN').join(' && ');
  assert.match(commands, /npm ci\b.*npm run build\b.*npm prune --omit=dev/, 'only production packages are left to copy');
  assert.deepEqual(all(last, 'USER'), ['node']);
  assert.equal(imageEnv().KAIJU_DATA, '/data');
  assert.equal(imageEnv().HOST, '0.0.0.0');
  assert.match(all(last, 'RUN').join(' && '), /mkdir \/data && chown node:node \/data/);
  assert.deepEqual(runtimeCopies().map((c) => c.source).sort(), ['dist/web', 'mcp', 'node_modules', 'package.json', 'server', 'shared']);
});

test('.dockerignore keeps data and secrets out, and nothing the build needs', () => {
  for (const path of [
    'data/kaiju.db', 'data/files/picture.png', 'data/pre-import-copies/kaiju-1.db', 'kaiju.db', 'server/old.db', 'kaiju.db-journal',
    'kaiju-backup/files/picture.png', 'kaiju-backup-2/kaiju.db', '.env', '.env.local', 'server/.env', 'kaiju-planner.env',
    '.mcp.json', '.claude/settings.local.json', '.git/config', 'node_modules/hono/package.json', 'web/node_modules/x', 'dist/web/index.html',
  ]) assert.equal(ignored(path), true, `${path} must stay out of the image`);
  const needed = ['package.json', 'package-lock.json', 'vite.config.ts', 'tsconfig.json'];
  for (const dir of ['server', 'shared', 'mcp', 'web']) {
    needed.push(...readdirSync(join(repo, dir), { recursive: true, encoding: 'utf8' }).map((f) => `${dir}/${f.split(sep).join('/')}`));
  }
  assert.deepEqual(needed.filter(ignored), []);
});

test('what the image copies starts, answers, takes a password and keeps it', { timeout: 60_000 }, async (t) => {
  const root = folder(t), app = join(root, 'app'), data = join(root, 'data');
  assemble(app);
  const port = await freePort(), url = `http://127.0.0.1:${port}`;
  // As in the image, except for the folder and port of this test, and listening on this computer only.
  const env = { PATH: process.env.PATH, ...imageEnv(), KAIJU_DATA: data, PORT: String(port), HOST: '127.0.0.1' };
  const [program, ...args] = JSON.parse(all(runtime(), 'CMD')[0]) as string[];
  assert.equal(program, 'node');

  const start = async () => {
    const child = spawn(process.execPath, args, { cwd: app, env, stdio: ['ignore', 'pipe', 'pipe'] });
    let output = '';
    child.stderr.on('data', (d) => { output += d; });
    const ended = new Promise<void>((done) => child.on('close', () => done()));
    const stop = async () => { child.kill('SIGTERM'); await ended; };
    t.after(stop);
    await new Promise<void>((done, fail) => {
      child.stdout.on('data', (d) => { output += d; if (output.includes('listening on')) done(); });
      void ended.then(() => fail(new Error(`the server did not start:\n${output}`)));
    });
    return stop;
  };
  const get = async (path: string) => {
    const res = await fetch(url + path);
    assert.equal(res.status, 200, path);
    return res.text();
  };
  const login = () => fetch(`${url}/api/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ password: PASSWORD }) });

  const stop = await start();
  assert.equal(JSON.parse(await get('/api/health')).ok, true);
  assert.equal(await get(CONNECTOR_PATH), read('mcp/server.ts'));
  const page = readFileSync(join(app, 'dist/web/index.html'), 'utf8');
  assert.equal(await get('/'), page);
  assert.equal(await get('/projects'), page);
  const asset = readdirSync(join(app, 'dist/web/assets')).find((f) => f.endsWith('.js'))!;
  assert.equal(await get(`/assets/${asset}`), readFileSync(join(app, 'dist/web/assets', asset), 'utf8'));

  // compose.yaml's health check, pointed at this test's port.
  const check = JSON.parse(/^\s*test: (\[.*\])$/m.exec(read('compose.yaml'))![1]) as string[];
  assert.deepEqual(check.slice(0, 3), ['CMD', 'node', '-e']);
  const health = async (at: number) => {
    const child = spawn(process.execPath, ['-e', check[3].replace(':3210/', `:${at}/`)], { env, stdio: 'ignore' });
    return (await once(child, 'close'))[0];
  };
  assert.equal(await health(port), 0);
  assert.equal(await health(await freePort()), 1);

  // The password command exactly as the README gives it, run where "docker compose exec" would run it.
  const command = /^\s*docker compose exec kaiju node (.+set-password)$/m.exec(read('README.md'));
  assert.ok(command, 'the README gives the password command');
  const set = spawnSync(process.execPath, command[1].split(' '), { cwd: app, env: { ...env, KAIJU_NEW_PASSWORD: PASSWORD }, encoding: 'utf8' });
  assert.equal(set.status, 0, set.stderr);
  assert.equal((await login()).status, 200);
  assert.ok(existsSync(join(data, 'kaiju.db')), 'the data is in KAIJU_DATA');
  assert.equal(existsSync(join(app, 'data')), false, 'and not beside the program');

  await stop();
  await start();
  assert.equal((await login()).status, 200, 'the password is still there after a restart');
});

test('the README gives the Docker steps and warns about the port line', () => {
  const readme = read('README.md');
  for (const text of ['docker compose up -d --build', 'docker compose cp kaiju:/data ./kaiju-backup', 'docker compose down -v', 'do not change the port line in `compose.yaml`']) {
    assert.ok(readme.includes(text), text);
  }
});
