// Usage: npm run local — gets Kaiju ready and runs it on this computer (Windows, macOS, Linux).
// Only Node's own modules are imported here: this runs before any package is installed, and it must be able to
// explain itself on an old Node. The server's own files are imported after the version check.
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { connect, createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = fileURLToPath(new URL('..', import.meta.url));
const MIN_NODE = 24;
const AGAIN = 'npm run local';
/** Ctrl+C, a stop request and a closed window. */
const SIGNALS = ['SIGINT', 'SIGTERM', 'SIGHUP'];

/** A step that failed, in words for the person running it. */
class Problem extends Error {}

/** Saves what went wrong to a file, so the screen can stay plain. Returns its path, if it could be written. */
function saveDetails(text) {
  try {
    const log = join(mkdtempSync(join(tmpdir(), 'kaiju-')), 'run-local.log');
    writeFileSync(log, `${text}\n`);
    return log;
  } catch { return undefined; } // the advice still helps without the file
}
const where = (log) => (log ? ` Full details are in ${log}` : '');

const checkData = (dataDir) =>
  `Check that ${dataDir} is a folder (not a file), that your user may read and change it, that the disk is not full and that no other Kaiju is using it, then run ${AGAIN} again.`;

/** Where Kaiju listens and keeps its data. Anything you set yourself wins; otherwise only this computer can open it. */
export function settingsFrom(env, root = REPO) {
  const port = Number(env.PORT || 3210);
  if (!Number.isInteger(port) || port < 1 || port > 65535)
    throw new Problem(`PORT is set to "${env.PORT}", which is not a port number. Set PORT to a number from 1 to 65535, or remove it, then run ${AGAIN} again.`);
  return { host: env.HOST || '127.0.0.1', port, dataDir: resolve(env.KAIJU_DATA || join(root, 'data')) };
}

function readText(path) {
  try { return readFileSync(path, 'utf8'); } catch { return undefined; }
}

function readJson(path) {
  try { return JSON.parse(readText(path)); } catch { return undefined; }
}

/** True when packages are missing, half installed, or not the versions package-lock.json asks for. */
export function needsInstall(root) {
  // npm writes this file last, so without it an install never finished.
  if (!existsSync(join(root, 'node_modules', '.package-lock.json'))) return true;
  const wanted = readJson(join(root, 'package-lock.json'))?.packages;
  if (!wanted) return true;
  // Packages made for one kind of computer are skipped on the others, so they are not looked for.
  return Object.entries(wanted).some(([path, p]) => path !== '' && !p.optional && !p.devOptional && !p.os && !p.cpu
    && readJson(join(root, path, 'package.json'))?.version !== p.version);
}

const cannotOpen = (file, dataDir, e) =>
  new Problem(`Kaiju could not open its data file ${file}. Nothing was changed. If that file is damaged, put back your latest copy of the folder. ${checkData(dataDir)}${where(saveDetails(e.stack))}`);

async function needsPassword(dataDir) {
  const file = join(dataDir, 'kaiju.db');
  if (!existsSync(file)) return true;
  try {
    const { openDb } = await import('../server/db.ts');
    const { Auth } = await import('../server/auth.ts');
    const db = openDb(file);
    try { return !new Auth(db).hasPassword(); } finally { db.close(); }
  } catch (e) {
    throw cannotOpen(file, dataDir, e);
  }
}

/** Changes whenever the code that reads the data does. A ZIP download has no git, and the version number stays. */
function codeFingerprint(root) {
  const hash = createHash('sha256');
  const add = (folder) => {
    const path = join(root, folder);
    if (!existsSync(path)) return;
    for (const entry of readdirSync(path, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
      const name = `${folder}/${entry.name}`;
      if (entry.isDirectory()) add(name);
      else if (entry.isFile()) {
        const content = readFileSync(join(root, name));
        hash.update(`${name}\0${content.length}\0`).update(content);
      }
    }
  };
  add('server');
  add('shared');
  return hash.digest('hex');
}

/** In the data folder: the fingerprint of the code that last had a copy made for it, or that created the data. */
const FINGERPRINT = 'code-fingerprint';

function saveFingerprint(dataDir, fingerprint) {
  // If it cannot be saved, the next start only makes one more copy.
  try { writeFileSync(join(dataDir, FINGERPRINT), `${fingerprint}\n`); } catch { /* nothing is lost */ }
}

/**
 * Before code that has not seen this data opens it (and may change it), writes
 * `pre-update-copies/kaiju-<time>.db`. Never overwrites an earlier copy. Without the copy, nothing goes on.
 */
async function keepCopyBeforeUpdate(dataDir, fingerprint, say) {
  const file = join(dataDir, 'kaiju.db');
  if (readText(join(dataDir, FINGERPRINT))?.trim() === fingerprint) return;
  const { DatabaseSync } = await import('node:sqlite');
  let db;
  try {
    db = new DatabaseSync(file); // not openDb, which changes older data
    db.prepare('SELECT count(*) FROM sqlite_master').get();
  } catch (e) {
    db?.close();
    throw cannotOpen(file, dataDir, e);
  }
  const folder = join(dataDir, 'pre-update-copies');
  let partial;
  try {
    mkdirSync(folder, { recursive: true });
    const base = join(folder, `kaiju-${new Date().toISOString().replace(/[:.]/g, '-')}`);
    // lstat, so that a link counts as taken even when it points nowhere.
    const taken = (path) => lstatSync(path, { throwIfNoEntry: false }) !== undefined;
    let copy = `${base}.db`;
    for (let i = 2; taken(copy) || taken(`${copy}.incomplete`); i++) copy = `${base}-${i}.db`;
    partial = `${copy}.incomplete`;
    db.prepare('VACUUM INTO ?').run(partial);
    renameSync(partial, copy);
    saveFingerprint(dataDir, fingerprint);
    say(`Kaiju saved a safety copy of your data in ${copy} before opening it, so keep that file until you have seen that your projects are all there.`);
  } catch (e) {
    // Only what this attempt made; it also gives its disk space back.
    if (partial) for (const left of [partial, `${partial}-journal`]) try { rmSync(left, { force: true }); } catch { /* the message below still helps */ }
    // 11 and 26 are SQLite's "damaged" and "not a database".
    if ([11, 26].includes(e.errcode & 0xff)) throw cannotOpen(file, dataDir, e);
    throw new Problem(`Kaiju did not start and nothing was changed, because it could not make a safety copy of your data: free up disk space, check that ${folder} is a folder (not a file) that your user may change, then run ${AGAIN} again.${where(saveDetails(e.stack))}`);
  } finally {
    db.close();
  }
}

/** The steps this folder needs, in order. */
export async function chooseSteps({ root, dataDir }) {
  return [
    ...(needsInstall(root) ? ['install'] : []),
    'build',
    ...(await needsPassword(dataDir) ? ['password'] : []),
    'start',
  ];
}

/**
 * How to start npm. Under "npm run", npm says where its own program is, and running that with this Node works
 * everywhere. Windows cannot start "npm" directly (it is a .cmd file), so without that it goes through the shell.
 */
export function npmCommand(args, env = process.env, platform = process.platform) {
  const own = env.npm_execpath;
  if (own && /^npm(-cli)?\.[cm]?js$/.test(basename(own))) return { file: process.execPath, args: [own, ...args], shell: false };
  if (platform === 'win32') return { file: ['npm', ...args].join(' '), args: [], shell: true };
  return { file: 'npm', args, shell: false };
}

/** Runs npm without showing its output; if it fails, the output is saved to a file and the problem says where. */
function npm(args, { root, env }, failed) {
  const command = npmCommand(args, env);
  return new Promise((done, fail) => {
    let output = '';
    const stop = (reason) => fail(new Problem(failed + where(saveDetails(`${output}\n${reason}`))));
    const child = spawn(command.file, command.args, { cwd: root, env, shell: command.shell, stdio: ['ignore', 'pipe', 'pipe'] });
    child.stdout.on('data', (d) => { output += d; });
    child.stderr.on('data', (d) => { output += d; });
    child.on('error', (e) => stop(e.message));
    child.on('close', (code) => (code === 0 ? done() : stop(`npm ${args.join(' ')} ended with code ${code}`)));
  });
}

const installPackages = (context) => npm(['ci', '--include=dev'], context,
  `Kaiju could not download the parts it needs. Check that this computer is connected to the internet and has free disk space, then run ${AGAIN} again.`);

const buildWebApp = (context) => npm(['run', 'build'], context,
  `Kaiju could not build its web page. Check that the disk is not full, delete the "node_modules" folder inside the Kaiju folder, then run ${AGAIN} again.`);

/** Why the server cannot listen, and what to do about it. */
function listenProblem(code, { host, port }, platform = process.platform) {
  const other = port === 65535 ? port - 1 : port + 1;
  const withPort = platform === 'win32'
    ? `in Command Prompt, type "set PORT=${other}", press Enter, then type "${AGAIN}" (in PowerShell: $env:PORT=${other}; ${AGAIN})`
    : `run: PORT=${other} ${AGAIN}`;
  if (code === 'EADDRINUSE')
    return new Problem(`Port ${port} is already in use on this computer, so Kaiju did not start. Kaiju may already be running: try opening ${address(host, port)} in your browser. Otherwise close the program that uses the port, or choose another one: ${withPort}`);
  if (code === 'EACCES')
    return new Problem(`This computer does not let Kaiju use port ${port}. Choose another one: ${withPort}`);
  if (code === 'EADDRNOTAVAIL' || code === 'ENOTFOUND' || code === 'EAI_AGAIN')
    return new Problem(`HOST is set to "${host}", which is not an address of this computer. Remove HOST, then run ${AGAIN} again.`);
  return new Problem(`Kaiju could not start (${code}). Restart the computer, then run ${AGAIN} again.`);
}

const everywhere = (host) => host === '0.0.0.0' || host === '::';

/** The address to type in a browser on this computer. */
function address(host, port) {
  const name = everywhere(host) ? 'localhost' : host.includes(':') ? `[${host}]` : host;
  return `http://${name}:${port}`;
}

/** Finds a taken port before anything is installed or rebuilt under a Kaiju that may be running. */
async function checkPort(settings) {
  const { host, port } = settings;
  const code = await new Promise((done) => {
    const probe = createServer();
    probe.once('error', (e) => done(e.code));
    probe.listen(port, host, () => probe.close(() => done(undefined)));
  });
  if (code) throw listenProblem(code, settings);
  // macOS and Windows can let two programs listen on one port, so also see whether something answers.
  const answers = await new Promise((done) => {
    const socket = connect({ port, host: everywhere(host) ? 'localhost' : host });
    const end = (yes) => { socket.destroy(); done(yes); };
    socket.setTimeout(1000, () => end(false));
    socket.once('connect', () => end(true));
    socket.once('error', () => end(false));
  });
  if (answers) throw listenProblem('EADDRINUSE', settings);
}

/** Asks for a password with the server's own prompt, again for as long as the answer is refused. */
async function choosePassword({ root, env }, { dataDir }, say) {
  const { MIN_PASSWORD } = await import('../server/auth.ts');
  say(`\nChoose a password for Kaiju, at least ${MIN_PASSWORD} characters. You will use it to log in.`);
  if (!existsSync(join(dataDir, 'kaiju.db')))
    say(`(No saved Kaiju data was found in ${dataDir}. If you are updating and want your old projects, press Ctrl+C now and copy your old "data" folder there first.)`);
  const childEnv = { ...env };
  for (;;) {
    const { code, signal, errors } = await new Promise((done) => {
      let errors = '';
      const child = spawn(process.execPath, [join(root, 'server', 'cli.ts'), 'set-password'], { cwd: root, env: childEnv, stdio: ['inherit', 'inherit', 'pipe'] });
      child.stderr.on('data', (d) => { errors += d; });
      child.on('error', (e) => done({ code: 1, errors: e.message }));
      child.on('close', (code, signal) => done({ code, signal, errors }));
    });
    if (code === 0) return;
    // You left the prompt: set-password ends with 130 for Ctrl+C or Ctrl+D in a terminal, and Node ends with 13
    // when piped input just stops (ABORT_ERR is Node's own name for a left prompt).
    if (SIGNALS.includes(signal) || code === 130 || code === 13 || errors.includes('ABORT_ERR'))
      throw new Problem(`\nNo password was saved, so Kaiju did not start. Run ${AGAIN} again to choose one.`);
    if (!errors.includes('Password must '))
      throw new Problem(`\nKaiju could not save your password, so it did not start. ${checkData(dataDir)}${where(saveDetails(errors || `The password step ended with ${signal ?? `code ${code}`}`))}`);
    say(`That password is too short: it needs at least ${MIN_PASSWORD} characters. Please try a longer one.`);
    delete childEnv.KAIJU_NEW_PASSWORD; // a refused password given this way would be refused for ever: ask instead
  }
}

/** Runs the server until you stop it. */
function startServer({ root, env }, settings, say) {
  const { host, port, dataDir } = settings;
  return new Promise((done, fail) => {
    const child = spawn(process.execPath, [join(root, 'server', 'index.ts')], { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'] });
    let running = false, stopping = false, output = '', errors = '', log;
    child.stdout.on('data', (d) => {
      if (running) return void process.stdout.write(d);
      output += d;
      if (!output.includes('listening on ')) return;
      running = true;
      say([
        '',
        'Kaiju is running.',
        `  Open this address in your browser: ${address(host, port)}`,
        everywhere(host) ? '  Other devices on your network can reach it too.'
          : host === '127.0.0.1' ? '  Only this computer can open it.' : '',
        `  Your projects are saved in: ${dataDir}`,
        `  To stop Kaiju, press Ctrl+C in this window (Control+C on a Mac). To start it again: ${AGAIN}`,
      ].filter((line, i) => i === 0 || line).join('\n'));
    });
    // The server's error output never goes to the screen. Before it runs it is kept and explained below; afterwards
    // it goes to a file as it arrives, so it is there even if the window is closed.
    child.stderr.on('data', (d) => {
      if (!running) return void (errors += d);
      if (log) { try { appendFileSync(log, d); } catch { /* a full disk must not stop Kaiju */ } return; }
      log = saveDetails(`${errors}${d}`);
      if (log) say(`Kaiju reported a problem and is still running.${where(log)}`);
    });
    const stop = (signal) => { stopping = true; child.kill(signal); };
    const leave = () => child.kill();
    for (const s of SIGNALS) process.on(s, stop);
    process.on('exit', leave);
    const tidy = () => { for (const s of SIGNALS) process.off(s, stop); process.off('exit', leave); };
    child.on('error', (e) => { tidy(); fail(new Problem(`Kaiju could not start. Restart the computer, then run ${AGAIN} again.${where(saveDetails(e.stack))}`)); });
    child.on('close', (_code, signal) => {
      tidy();
      if (stopping || SIGNALS.includes(signal)) { say(`\nKaiju has stopped. Your projects are saved in ${dataDir}`); return done(); }
      if (running) return fail(new Problem(`Kaiju stopped unexpectedly. Your saved projects are in ${dataDir}. Run ${AGAIN} to start it again.${where(log)}`));
      const listen = /(?:listen|getaddrinfo) (E[A-Z_]+)/.exec(errors);
      if (listen) return fail(listenProblem(listen[1], settings));
      fail(new Problem(`Kaiju could not start. ${checkData(dataDir)}${where(saveDetails(errors || 'The server ended without saying why.'))}`));
    });
  });
}

/** The whole command. Returns the exit code. Tests replace `install` and `build`. */
export async function runLocal({
  root = REPO, env = process.env, nodeVersion = process.versions.node,
  install = installPackages, build = buildWebApp, say = console.log, complain = console.error,
} = {}) {
  try {
    if (!(Number(nodeVersion.split('.')[0]) >= MIN_NODE))
      throw new Problem(`Kaiju needs Node.js ${MIN_NODE} or newer, and this computer has ${nodeVersion}. Install the current version from https://nodejs.org, close this window, open a new one and run ${AGAIN} again.`);
    const settings = settingsFrom(env, root);
    await checkPort(settings);
    const context = { root, env: { ...env, HOST: settings.host, PORT: String(settings.port), KAIJU_DATA: settings.dataDir } };
    const fingerprint = codeFingerprint(root);
    const newData = !existsSync(join(settings.dataDir, 'kaiju.db'));
    // Before chooseSteps, which opens the data and may change it.
    if (!newData) await keepCopyBeforeUpdate(settings.dataDir, fingerprint, say);
    const steps = await chooseSteps({ root, dataDir: settings.dataDir });
    if (steps.includes('install')) {
      say('Downloading the parts Kaiju needs. This can take a few minutes…');
      // npm gets your own settings only: Kaiju's are for the server.
      await install({ root, env });
    }
    say('Preparing the web page…');
    await build({ root, env });
    if (steps.includes('password')) await choosePassword(context, settings, say);
    // New data was made by this code, so there is nothing older to keep.
    if (newData) saveFingerprint(settings.dataDir, fingerprint);
    say('Starting Kaiju…');
    await startServer(context, settings, say);
    return 0;
  } catch (e) {
    complain(e instanceof Problem ? e.message : `Something went wrong, so Kaiju did not start. Run ${AGAIN} again. If it happens again, give the details file to the person who helps you.${where(saveDetails(e.stack))}`);
    return 1;
  }
}

function startedDirectly() {
  try { return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)); } catch { return false; }
}
if (startedDirectly()) process.exitCode = await runLocal();
