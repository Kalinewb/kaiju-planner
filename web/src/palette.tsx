import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { KINDS } from '../../shared/schema.ts';
import type { Entity } from '../../shared/schema.ts';
import { api } from './api.ts';
import { cx, useLayer, useTabInside } from './ui.tsx';
import { isOnTop } from './layers.ts';
import { holdFocus } from './panel.ts';
import { itemUrl, openUrl } from './item-url.ts';
import { searchNote } from './search-note.ts';

/** Where a search result leads: to the record itself. A project opens on its dashboard. */
export function searchPath(e: Entity): string {
  return e.kind === 'project' ? itemUrl(e) : openUrl(e);
}

/** Ctrl+K search across every project and record type. */
export function CommandPalette({ open, onClose }: { open: boolean; onClose: () => void }) {
  const nav = useNavigate();
  const [q, setQ] = useState(''); const [rows, setRows] = useState<Entity[]>([]); const [sel, setSel] = useState(0);
  // The last search that finished. Until it matches what is typed, the search is still running.
  const [done, setDone] = useState<{ text: string; failed: boolean } | null>(null);
  const [names, setNames] = useState<Record<string, string>>({});
  const input = useRef<HTMLInputElement>(null);
  const dialog = useRef<HTMLDivElement>(null);
  // Search can open over a question or a side panel: it is then on top and owns Tab and Escape until it closes.
  useLayer(dialog, null, open);
  useTabInside(dialog, open);
  // When it closes the keyboard goes back to where it was, so the question under it can be answered from the keyboard.
  useEffect(() => (open ? holdFocus<HTMLElement>({ contains: () => false, focus: () => input.current?.focus() }, document.activeElement as HTMLElement | null) : undefined), [open]);
  useEffect(() => { if (open) { setQ(''); setRows([]); setSel(0); setTimeout(() => input.current?.focus(), 0); api.list({ kind: 'project' }).then((ps) => setNames(Object.fromEntries(ps.map((p) => [p.id, p.title])))).catch(() => {}); } }, [open]);
  useEffect(() => {
    setDone(null);
    const text = q.trim();
    if (!open || text.length < 2) { setRows([]); return; }
    // An answer that arrives after the text has changed belongs to an older search, so it is ignored.
    let old = false;
    const finish = (found: Entity[], failed: boolean) => { if (old) return; setRows(found); setSel(0); setDone({ text, failed }); };
    const t = setTimeout(() => { api.list({ q: text }).then((r) => finish(r.filter((e) => e.kind !== 'brief').slice(0, 30), false)).catch(() => finish([], true)); }, 180);
    return () => { old = true; clearTimeout(t); };
  }, [q, open]);
  if (!open) return null;
  const go = (e: Entity) => { onClose(); nav(searchPath(e)); };
  const note = searchNote({ query: q, busy: done?.text !== q.trim(), failed: !!done?.failed, count: rows.length });
  return (
    <div ref={dialog} className="fixed inset-0 z-50 flex items-start justify-center bg-black/50 p-4 pt-[12vh] outline-none" onClick={onClose} role="dialog" aria-modal="true" aria-label="Search" tabIndex={-1}
      // Escape closes Search wherever in the box the keyboard is, unless a question opened over it: that one takes the key.
      onKeyDown={(e) => { if (e.nativeEvent.isComposing || !isOnTop(dialog.current)) return; if (e.key === 'Escape') { e.stopPropagation(); onClose(); } }}>
      <div className="w-full max-w-xl overflow-hidden rounded-xl border border-line bg-panel shadow-2xl" onClick={(e) => e.stopPropagation()}>
        <input ref={input} aria-label="Search everything" placeholder="Search components, features, decisions…" className="!rounded-none !border-0 !border-b !border-line !py-3" value={q} onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown') { e.preventDefault(); setSel((s) => Math.min(s + 1, rows.length - 1)); }
            else if (e.key === 'ArrowUp') { e.preventDefault(); setSel((s) => Math.max(s - 1, 0)); }
            // While newer text is being searched, the rows listed are for earlier text, so Enter waits for the answer.
            else if (done?.text === q.trim() && (e.key === 'Enter' || e.code === 'Enter' || e.key === 'Return') && rows[sel]) go(rows[sel]);
          }} />
        <ul className="max-h-[50vh] overflow-y-auto" role="listbox">
          {rows.map((e, i) => (
            <li key={e.id} role="option" aria-selected={i === sel}>
              <button className={cx('flex w-full flex-wrap items-center justify-between gap-x-3 px-4 py-2 text-left', i === sel ? 'bg-accent-soft' : 'hover:bg-sunken')} onMouseEnter={() => setSel(i)} onClick={() => go(e)}>
                <span className="min-w-0 break-words font-medium">{e.title || 'Untitled'}</span>
                <span className="min-w-0 break-words text-xs text-muted">{KINDS[e.kind]?.label ?? e.kind}{e.kind !== 'project' && names[e.project_id ?? ''] ? ` · ${names[e.project_id ?? '']}` : ''}</span>
              </button>
            </li>))}
          {/* Always on the page, so screen readers hear each change. */}
          <li role="status" className={cx(!!note && 'px-4 py-3 text-sm text-muted')}>{note}</li>
        </ul>
      </div>
    </div>
  );
}
