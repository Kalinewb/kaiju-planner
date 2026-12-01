import { useSyncExternalStore } from 'react';

export interface ToastItem { id: number; text: string; action?: { label: string; run: () => void | Promise<void> }; tone: 'ok' | 'bad' }
let items: ToastItem[] = []; let seq = 0; const subs = new Set<() => void>();
const emit = () => subs.forEach((f) => f());

type Hold = 'pointer' | 'focus';
/** The clock of each message that closes by itself. It stands still while the pointer or the keyboard is on the message. */
const clocks = new Map<number, { ms: number; held: Set<Hold>; timer?: ReturnType<typeof setTimeout> }>();
function start(id: number) { const c = clocks.get(id); if (c) c.timer = setTimeout(() => dismiss(id), c.ms); }
function stop(id: number) { const c = clocks.get(id); if (c?.timer !== undefined) { clearTimeout(c.timer); c.timer = undefined; } }
export function hold(id: number, by: Hold) { clocks.get(id)?.held.add(by); stop(id); }
/** Starts the full time again, once neither the pointer nor the keyboard is on the message any more. */
export function release(id: number, by: Hold) { const c = clocks.get(id); if (c?.held.delete(by) && !c.held.size) start(id); }

/** A message at the corner, with an optional action such as Undo. An error stays until it is closed, unless `ms` says otherwise. */
export function toast(text: string, opts: { action?: ToastItem['action']; tone?: 'ok' | 'bad'; ms?: number } = {}) {
  const id = ++seq;
  items = [...items, { id, text, action: opts.action, tone: opts.tone ?? 'ok' }]; emit();
  const ms = opts.ms ?? (opts.tone === 'bad' ? undefined : opts.action ? 10000 : 4000);
  if (ms !== undefined) { clocks.set(id, { ms, held: new Set() }); start(id); }
  return id;
}
export function dismiss(id: number) { stop(id); clocks.delete(id); items = items.filter((t) => t.id !== id); emit(); }

export function ToastHost() {
  const list = useSyncExternalStore((cb) => { subs.add(cb); return () => { subs.delete(cb); }; }, () => items);
  // Reversed around one list: when errors pile up past the top of the screen, it scrolls and starts at the newest.
  return (
    <div className="pointer-events-none fixed bottom-3 left-3 z-[60] flex max-h-[calc(100dvh-1.5rem)] max-w-[min(24.5rem,calc(100vw-1.5rem))] flex-col-reverse overflow-y-auto p-1" aria-live="polite">
      <div className="flex flex-col gap-2">
      {list.map((t) => (
        <div key={t.id} role={t.tone === 'bad' ? 'alert' : 'status'}
          onPointerEnter={() => hold(t.id, 'pointer')} onPointerLeave={() => release(t.id, 'pointer')}
          onFocus={() => hold(t.id, 'focus')} onBlur={(e) => { if (!e.relatedTarget || !e.currentTarget.contains(e.relatedTarget)) release(t.id, 'focus'); }}
          className={`pointer-events-auto flex items-center gap-3 rounded-lg px-3 py-2 text-sm shadow-lg ${t.tone === 'bad' ? 'bg-bad-soft text-bad' : 'border border-line bg-panel'}`}>
          <span className="max-h-[50vh] min-w-0 flex-1 overflow-y-auto [overflow-wrap:anywhere]">{t.text}</span>
          {t.action && <button className="font-medium text-accent underline" onClick={async () => { dismiss(t.id); await t.action!.run(); }}>{t.action.label}</button>}
          <button className="-my-2 -mr-3 flex h-11 w-11 shrink-0 cursor-pointer items-center justify-center text-lg text-muted" aria-label="Dismiss" onClick={() => dismiss(t.id)}>×</button>
        </div>))}
      </div>
    </div>
  );
}
