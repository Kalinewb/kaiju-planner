// Kaiju Planner service worker: keeps the app's own files (the "shell") so the app opens without a
// connection. It never touches /api/: your data always comes straight from your planner.
//
// The build stamps the two lines below with this build's version and file list (web/sw-build.ts).
// Keep them exactly as they are, or the build stops with an error.
const BUILD = 'dev';
const BUILD_ASSETS = [];

const PREFIX = 'kaiju-shell-';
const CACHE = PREFIX + BUILD;
const SHELL = '/';

const isApi = (pathname) => pathname === '/api' || pathname.startsWith('/api/');
const PRECACHE = [SHELL, ...BUILD_ASSETS].filter((p) => !isApi(p));
const PRECACHED = new Set(PRECACHE);

// A new build has a new version, so the browser installs this worker, fetches the new shell and
// takes over at once.
self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(PRECACHE)).then(() => self.skipWaiting()));
});

// Old builds' caches are deleted, so an old shell can never come back.
self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

// "Send to Kaiju from other apps": a phone's Share button posts the shared words to /idea. The worker answers at once
// with a redirect, so the words are never in an address. It keeps them in memory only, for the page to ask for once;
// nothing is written to a cache or to storage. A newer share replaces an older one that nobody has picked up.
const SHARE_PATH = '/idea';
const SHARE_MAX = 20000; // characters, title, link and text together
const SHARE_WAIT = 60000; // how long the worker stays alive for the hand-over, in milliseconds
let pending = null;
let waiting = []; // the stay-alive promises still open; each is a function that settles it

const settleAll = () => { const open = waiting; waiting = []; open.forEach((settle) => settle()); };

/** Only the three strings, 20,000 characters together at most. */
function shareWords(form) {
  let room = SHARE_MAX;
  const words = {};
  for (const key of ['title', 'url', 'text']) {
    const value = form.get(key);
    const kept = typeof value === 'string' ? value.slice(0, room) : '';
    room -= kept.length;
    words[key] = kept;
  }
  return words;
}

let reading = null; // the share being read right now, so a page that asks early waits for it

async function keepShare(req) {
  const mine = (reading = req.formData().then(shareWords).catch(() => null)); // nothing readable: the page will say so
  const words = await mine;
  if (reading !== mine) return; // a newer share took over
  reading = null;
  if (!words || !(words.title || words.text || words.url)) return;
  settleAll(); // an older share nobody picked up is replaced
  pending = words;
  await new Promise((resolve) => {
    const timer = setTimeout(() => { if (pending === words) pending = null; settle(); }, SHARE_WAIT);
    const settle = () => { clearTimeout(timer); resolve(); };
    waiting.push(settle);
  });
}

self.addEventListener('message', (event) => { event.waitUntil?.(answerShareReady(event)); });

async function answerShareReady(event) {
  const data = event.data;
  if (!data || data.type !== 'share-ready' || !event.source) return;
  try { if (new URL(event.source.url).origin !== self.location.origin) return; } catch (err) { return; }
  if (event.origin && event.origin !== self.location.origin) return;
  if (reading) await reading;
  const words = pending;
  pending = null;
  event.source.postMessage(words ? { type: 'share', title: words.title, text: words.text, url: words.url } : { type: 'share', none: true });
  settleAll();
}

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method === 'POST' && req.mode === 'navigate') {
    const to = new URL(req.url);
    if (to.origin === self.location.origin && to.pathname === SHARE_PATH) {
      event.respondWith(Response.redirect(SHARE_PATH + '?from=share', 303));
      event.waitUntil(keepShare(req));
      return;
    }
  }
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin || isApi(url.pathname)) return; // the network answers, untouched
  if (req.mode === 'navigate') {
    event.respondWith(pageFromNetworkFirst(req));
    return;
  }
  if (PRECACHED.has(url.pathname)) event.respondWith(fromShellCache(req, url.pathname));
});

/** Pages: always ask the planner first, so a new deploy shows at once; the saved shell only when it cannot answer. */
async function pageFromNetworkFirst(req) {
  try {
    const res = await fetch(req);
    if (res.status < 500) return res;
    return (await caches.match(SHELL, { cacheName: CACHE })) || res;
  } catch (err) {
    const shell = await caches.match(SHELL, { cacheName: CACHE });
    if (shell) return shell;
    throw err;
  }
}

/** Built files have a fixed name per version, so this build's saved copy is the right one. */
async function fromShellCache(req, pathname) {
  return (await caches.match(pathname, { cacheName: CACHE })) || fetch(req);
}
