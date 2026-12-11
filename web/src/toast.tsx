import { useSyncExternalStore } from 'react';

export interface ToastItem { id: number; text: string; action?: { label: string; run: () => void | Promise<void> }; tone: 'ok' | 'bad' }
let items: ToastItem[] = []; let seq = 0; const subs = new Set<() => void>();
const emit = () => subs.forEach((f) => f());

type Hold = 'pointer' | 'focus';
/** The clock of each message that closes by itself. It stands still while the pointer or the keyboard is on the message, and goes on with the time it had left (at least 3 s). */
const MIN_LEFT = 3000;
const clocks = new Map<number, { left: number; since: number; held: Set<Hold>; timer?: ReturnType<typeof setTimeout> }>();
function start(id: number) { const c = clocks.get(id); if (c) { c.since = Date.now(); c.timer = setTimeout(() => dismiss(id), c.left); } }
function stop(id: number) { const c = clocks.get(id); if (c?.timer !== undefined) { clearTimeout(c.timer); c.timer = undefined; c.left = Math.max(MIN_LEFT, c.left - (Date.now() - c.since)); } }
export function hold(id: number, by: Hold) { clocks.get(id)?.held.add(by); stop(id); }
/** Starts the clock again with the time that was left, once neither the pointer nor the keyboard is on the message any more. */
export function release(id: number, by: Hold) { const c = clocks.get(id); if (c?.held.delete(by) && !c.held.size) start(id); }
/** The pointer or the keyboard is on the message: its countdown waits. */
export const holdToast = (id: number, by: Hold = 'pointer') => hold(id, by);
/** Both have left: the countdown goes on with the time it had left. */
export const releaseToast = (id: number, by: Hold = 'pointer') => release(id, by);

/** A message at the corner, with an optional action such as Undo. An error stays until it is closed, unless `ms` says otherwise. */
export function toast(text: string, opts: { action?: ToastItem['action']; tone?: 'ok' | 'bad'; ms?: number } = {}) {
  const id = ++seq;
  items = [...items, { id, text, action: opts.action, tone: opts.tone ?? 'ok' }]; emit();
  const ms = opts.ms ?? (opts.tone === 'bad' ? undefined : opts.action ? 10000 : 4000);
  if (ms !== undefined) { clocks.set(id, { left: ms, since: 0, held: new Set() }); start(id); }
  return id;
}
export function dismiss(id: number) { stop(id); clocks.delete(id); items = items.filter((t) => t.id !== id); emit(); }

/** Height in px of the bar pinned to the bottom of the page (Needs you), or 0 while none is shown. Messages sit above it. */
let barHeight = 0; let barEl: HTMLElement | null = null; let barWatch: ResizeObserver | undefined;
/** Used when the browser cannot measure the bar: about two rows of buttons, enough to clear it on a phone. */
const BAR_GUESS = 128;
/** From md up the messages are in the sidebar's column, beside the page, so there is no bar under them to clear. */
const besidePage = () => typeof matchMedia === 'function' && matchMedia('(min-width: 48rem)').matches;
function measureBar() { const h = barEl && !besidePage() ? (barEl.offsetHeight || BAR_GUESS) : 0; if (h !== barHeight) { barHeight = h; emit(); } }
/** Give this as `ref` to a bar that is pinned to the bottom of the page: on a phone, while it is on screen, messages are placed above it and follow it when it changes height. Elsewhere they stay in the corner. */
export function aboveBar(el: HTMLElement | null) {
  barWatch?.disconnect(); barWatch = undefined; barEl = el;
  if (el && typeof ResizeObserver !== 'undefined') { barWatch = new ResizeObserver(measureBar); barWatch.observe(el); }
  measureBar();
}

export function ToastHost() {
  const list = useSyncExternalStore((cb) => { subs.add(cb); return () => { subs.delete(cb); }; }, () => items);
  const lift = useSyncExternalStore((cb) => { subs.add(cb); return () => { subs.delete(cb); }; }, () => barHeight);
  // From md up the stack stays inside the sidebar (w-64 in App.tsx), so it never lies over the page or a side panel,
  // and takes at most part of the height, so most of the menu stays usable.
  // Reversed around one list: when errors pile up past the top of the screen, it scrolls and starts at the newest.
  return (
    <div className="pointer-events-none fixed bottom-3 left-3 z-[60] mb-[var(--places-bar,0px)] flex max-h-[calc(100dvh-1.5rem)] max-w-[min(24.5rem,calc(100vw-1.5rem))] flex-col-reverse overflow-y-auto p-1 md:max-h-[40dvh] md:max-w-[14.5rem]" aria-live="polite"
      style={lift ? { bottom: `calc(${lift}px + 1.5rem)`, maxHeight: `calc(100dvh - ${lift}px - 3rem)` } : undefined}>
      <div className="flex flex-col gap-2">
      {list.map((t) => (
        <div key={t.id} role={t.tone === 'bad' ? 'alert' : 'status'}
          onPointerEnter={() => holdToast(t.id, 'pointer')} onPointerLeave={() => releaseToast(t.id, 'pointer')}
          onFocus={() => holdToast(t.id, 'focus')} onBlur={(e) => { if (!e.relatedTarget || !e.currentTarget.contains(e.relatedTarget)) releaseToast(t.id, 'focus'); }}
          className={`enter-toast pointer-events-auto flex items-center gap-3 rounded-lg px-3 py-2 text-sm shadow-lg ${t.action ? 'md:flex-wrap md:justify-end md:gap-y-2' : ''} ${t.tone === 'bad' ? 'bg-bad-soft text-bad' : 'border border-line bg-panel'}`}>
          <span className={`max-h-[50vh] min-w-0 flex-1 overflow-y-auto [overflow-wrap:anywhere] ${t.action ? 'md:basis-full' : ''}`}>{t.text}</span>
          {t.action && <button className="shrink-0 font-medium text-accent underline pointer-coarse:min-w-11" onClick={async () => { dismiss(t.id); await t.action!.run(); }}>{t.action.label}</button>}
          <button className="-my-2 -mr-3 flex h-11 w-11 shrink-0 cursor-pointer items-center justify-center text-lg text-muted hover:text-fg pointer-coarse:min-w-11" aria-label="Dismiss" onClick={() => dismiss(t.id)}>×</button>
        </div>))}
      </div>
    </div>
  );
}
