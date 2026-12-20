// "Send to Kaiju from other apps": the words a phone's Share button sent, kept on this device until they are saved or
// discarded. The service worker (web/public/sw.js) holds them in memory and hands them over once; this file keeps them
// in one place, localStorage 'kaiju-share', for at most 24 hours. Every function catches its own storage errors.
// Nothing here reads the words aloud, logs them or puts them in an address.

export interface SharedWords { title: string; text: string; url: string; /** When they arrived (milliseconds). */ at: number }
type SlotStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
type Clock = () => number;

const SLOT = 'kaiju-share';
const MAX_AGE = 24 * 60 * 60_000;
/** How long the page waits for the worker to answer. */
const WAIT = 5000;
const KEPT_ADDRESS = '/idea?from=share-kept';

const watchers = new Set<() => void>();
const changed = () => watchers.forEach((f) => f());

/** Words that arrived but could not be written to storage: shown from memory, so they are not lost while the page is open. */
let memory: SharedWords | null = null;
let waiting = false;

/** Calls `f` when the shared words change, here or in another tab, and when picking them up ends. Returns a stop function. */
export function watchShare(f: () => void): () => void {
  const other = (e: StorageEvent) => { if (e.key === SLOT || e.key === null) f(); };
  watchers.add(f); window.addEventListener('storage', other);
  return () => { watchers.delete(f); window.removeEventListener('storage', other); };
}

const shaped = (v: unknown): v is SharedWords => {
  if (!v || typeof v !== 'object') return false;
  const o = v as Record<string, unknown>;
  return typeof o.title === 'string' && typeof o.text === 'string' && typeof o.url === 'string' && typeof o.at === 'number' && Number.isFinite(o.at);
};

/** The shared words, or null. A slot older than 24 hours, or one that is not ours, is deleted and ignored. */
export function readShare(storage?: SlotStorage, now: Clock = Date.now): SharedWords | null {
  try {
    const s = storage ?? localStorage;
    const raw = s.getItem(SLOT);
    if (raw === null) return fresh(memory, now);
    let slot: unknown;
    try { slot = JSON.parse(raw); } catch { /* not ours */ }
    if (shaped(slot) && now() - slot.at <= MAX_AGE) return slot;
    s.removeItem(SLOT);
    return null;
  } catch { return fresh(memory, now); }
}
const fresh = (w: SharedWords | null, now: Clock) => (w && now() - w.at <= MAX_AGE ? w : null);

/** True when the words are on this screen only (storage refused them), so the page can say they were not kept. */
export const shareNotKept = (): boolean => memory !== null;
/** True while the page is still waiting for the worker's answer. */
export const sharePending = (): boolean => waiting;

/** Deletes the shared words. */
export function clearShare(storage?: SlotStorage): void {
  memory = null;
  try { (storage ?? localStorage).removeItem(SLOT); } catch { /* nothing more can be done */ }
  changed();
}

export interface PickUpDeps {
  worker?: Pick<ServiceWorkerContainer, 'ready' | 'controller' | 'addEventListener' | 'removeEventListener'>;
  storage?: SlotStorage;
  now?: Clock;
  /** Replaces the address in the bar without a page load. */
  replace?: (address: string) => void;
  /** Runs `fn` after `ms`; returns a function that cancels it. */
  later?: (fn: () => void, ms: number) => () => void;
}

/**
 * Asks the worker for what was shared. 'kept': the words are in the slot and the address is /idea?from=share-kept.
 * 'unkept': they arrived but this device would not store them; readShare still returns them until the page closes.
 * 'lost': no worker, no answer in 5 seconds, or nothing was shared; nothing is written.
 */
export async function pickUp(deps: PickUpDeps = {}): Promise<'kept' | 'unkept' | 'lost'> {
  const now = deps.now ?? Date.now;
  const later = deps.later ?? ((fn, ms) => { const t = setTimeout(fn, ms); return () => clearTimeout(t); });
  waiting = true;
  try {
    const worker = deps.worker ?? (typeof navigator !== 'undefined' ? navigator.serviceWorker : undefined);
    if (!worker) return 'lost';
    return await new Promise<'kept' | 'unkept' | 'lost'>((resolve) => {
      let done = false;
      const stopTimer = later(() => finish('lost'), WAIT);
      const onMessage = (e: MessageEvent) => {
        const m = e.data as { type?: unknown; none?: unknown; title?: unknown; text?: unknown; url?: unknown } | null;
        if (!m || m.type !== 'share') return;
        const [title, text, url] = [m.title, m.text, m.url].map((v) => (typeof v === 'string' ? v : ''));
        if (m.none || !(title.trim() || text.trim() || url.trim())) return finish('lost');
        finish(store({ title, text, url, at: now() }, deps));
      };
      function finish(result: 'kept' | 'unkept' | 'lost') {
        if (done) return;
        done = true; stopTimer();
        worker!.removeEventListener('message', onMessage as EventListener);
        resolve(result);
      }
      worker.addEventListener('message', onMessage as EventListener);
      // Asking needs the worker to be running and in charge of this page.
      Promise.resolve(worker.ready).then(() => {
        if (done) return;
        if (worker.controller) worker.controller.postMessage({ type: 'share-ready' });
        else finish('lost');
      }, () => finish('lost'));
    });
  } catch { return 'lost'; } finally {
    waiting = false;
    changed();
  }
}

function store(words: SharedWords, deps: PickUpDeps): 'kept' | 'unkept' {
  try {
    (deps.storage ?? localStorage).setItem(SLOT, JSON.stringify(words));
    memory = null;
    try { (deps.replace ?? ((a) => history.replaceState(history.state, '', a)))(KEPT_ADDRESS); } catch { /* the address stays as it is */ }
    return 'kept';
  } catch {
    memory = words;
    return 'unkept';
  }
}
