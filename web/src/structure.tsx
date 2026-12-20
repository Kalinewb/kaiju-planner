import { useEffect, useId, useMemo, useRef, useState } from 'react';
import type { KeyboardEvent as ReactKeyEvent, ReactNode } from 'react';
import { Link, NavLink, Outlet, useLocation, useNavigate, useParams } from 'react-router-dom';
import { KINDS } from '../../shared/schema.ts';
import type { Entity } from '../../shared/schema.ts';
import { PART_TYPES } from '../../shared/schema.ts';
import { buildTree, descendantIds, nodeStats, pathTo } from '../../shared/tree.ts';
import { progressText } from '../../shared/progress.ts';
import type { TreeNode } from '../../shared/tree.ts';
import { api, ApiError } from './api.ts';
import { moveTargets } from './move-targets.ts';
import { mapExtras, mapLine } from './map-text.ts';
import { branchesOpenFor, isBranchOpen, openComponentId } from './sidebar-tree.ts';
import { Button, Card, Confirm, Drawer, Empty, FeatureBar, LoadState, PageError, PageHeader, StatusBadge, TypeBadge, cx, segmentClass, useAsync, useNewest, wasDeleted, DeletedElsewhere } from './ui.tsx';
import { EntityEditor } from './EntityEditor.tsx';
import { StatusControl } from './status.tsx';
import { offerPlaceUndo, removeWithUndo } from './undo.ts';
import { ReportIssueButton } from './issues.tsx';
import { QuickAdd } from './quickadd.tsx';
import { useProject } from './App.tsx';
import { ScopeContext } from './scope.tsx';
import { Tabs, tabId, tabPanelId } from './tabs.tsx';
import { unsaved } from './unsaved.ts';
import { UsedByList } from './delete-list.tsx';
import type { Reference } from './delete-list.ts';
import { pageName } from './page-title.ts';
import { componentTabs } from './component-tabs.ts';
import { componentCounts, featuresInsideNote } from './plural.ts';
import { foldImportNote } from '../../shared/import-note.ts';
import { EarlierImportNote } from './import-note.tsx';
import type { TabKey } from './component-tabs.ts';
import { POSSIBLE } from './relationship-words.ts';

function useStructureData(pid: string) {
  const parts = useAsync(() => api.list({ project: pid, kind: 'part' }), [pid]);
  const feats = useAsync(() => api.list({ project: pid, kind: 'feature' }), [pid]);
  const tasks = useAsync(() => api.list({ project: pid, kind: 'task' }), [pid]);
  const issues = useAsync(() => api.list({ project: pid, kind: 'issue' }), [pid]);
  const pages = useAsync(() => api.list({ project: pid, kind: 'page' }), [pid]);
  const qas = useAsync(() => api.list({ project: pid, kind: 'qa' }), [pid]);
  const shots = useAsync(() => api.list({ project: pid, kind: 'shot' }), [pid]);
  return { loaded: !!(parts.data && feats.data && tasks.data && issues.data), error: parts.error ?? feats.error ?? tasks.error ?? issues.error, P: parts.data ?? [], F: feats.data ?? [], T: tasks.data ?? [], I: issues.data ?? [], PG: pages.data ?? [], QA: qas.data ?? [], SH: shots.data ?? [], designLoaded: !!(pages.data && shots.data), qaLoaded: !!qas.data, designFailed: !(pages.data && shots.data) && !!(pages.error || shots.error), qaFailed: !qas.data && !!qas.error, reload: () => { parts.reload(); feats.reload(); tasks.reload(); issues.reload(); pages.reload(); qas.reload(); shots.reload(); } };
}

/** Add or edit a component in a side drawer. */
function ComponentDrawer({ pid, parts, target, onClose, onDone }: { pid: string; parts: Entity[]; target: Entity | { initial: Record<string, string> }; onClose: () => void; onDone: () => void }) {
  const existing = useNewest('id' in target ? target : undefined, parts);
  const initial = 'initial' in target ? target.initial : undefined;
  return (
    <Drawer title={existing ? existing.title || 'Component' : initial?.type ? `New ${initial.type.toLowerCase()}` : 'New component'} onClose={onClose}>
      {wasDeleted(existing, parts) && <DeletedElsewhere what="component" />}
      <EntityEditor key={existing?.id ?? 'new'} kind="part" entity={existing} initial={initial} projectId={pid} options={{ part: parts }} onSaved={onDone} onDeleted={onDone} />
    </Drawer>
  );
}

const DOT: Record<string, string> = { Completed: 'bg-ok', 'In development': 'bg-accent', Testing: 'bg-accent', 'On hold': 'bg-warn', Planned: 'bg-muted', 'Not started': 'bg-idle' };
export function Dot({ status }: { status: string }) {
  return <span className={cx('inline-block h-2.5 w-2.5 shrink-0 rounded-full', DOT[status] ?? 'bg-idle')} role="img" aria-label={status} title={status} />;
}
const STALE_DAYS = 30;
function checkedAge(date: string | undefined): { label: string; stale: boolean } {
  if (!date) return { label: 'never checked', stale: true };
  const d = Math.floor((Date.now() - new Date(date + 'T00:00:00').getTime()) / 86400000);
  if (d <= 0) return { label: 'checked today', stale: false };
  return { label: `checked ${d} day${d === 1 ? '' : 's'} ago`, stale: d > STALE_DAYS };
}
function draftsIn(parts: Entity[], features: Entity[], id: string) {
  const ids = new Set([id, ...descendantIds(parts, id)]);
  return features.filter((f) => !f.approved && f.status !== 'Rejected' && ids.has(f.data.part_id)).length;
}

/**
 * One "Actions" button for a row, holding that row's actions. It opens by tap, click, Enter or Space, and closes on Escape,
 * on a choice, or when you click or Tab elsewhere. Nothing waits on hovering. The list stays in the page, hidden while closed.
 */
function RowMenu({ name, children }: { name: string; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const toggle = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const items = () => Array.from((list.current?.childNodes ?? []) as ArrayLike<HTMLElement>);
  const shut = () => { setOpen(false); toggle.current?.focus(); };
  useEffect(() => {
    if (!open) return;
    items()[0]?.focus();
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); shut(); } };
    const away = (e: Event) => { if (box.current && e.target && !box.current.contains(e.target as Node)) setOpen(false); };
    window.addEventListener('keydown', key, true); window.addEventListener('pointerdown', away); window.addEventListener('focusin', away);
    return () => { window.removeEventListener('keydown', key, true); window.removeEventListener('pointerdown', away); window.removeEventListener('focusin', away); };
  }, [open]);
  function arrows(e: ReactKeyEvent<HTMLElement>) {
    const all = items(); const at = all.indexOf(document.activeElement as HTMLElement);
    const to = e.key === 'ArrowDown' ? (at + 1) % all.length : e.key === 'ArrowUp' ? (at - 1 + all.length) % all.length : e.key === 'Home' ? 0 : e.key === 'End' ? all.length - 1 : -1;
    if (to < 0) return;
    e.preventDefault(); all[to]?.focus();
  }
  return (
    <div ref={box} className="relative">
      <Button ref={toggle} variant="default" aria-haspopup="menu" aria-expanded={open} aria-label={`Actions for ${name}`} onClick={() => setOpen((o) => !o)}>Actions ▾</Button>
      {/* A choice closes the list first (focus goes back to the Actions button, so the window that opens gives it back there), then its own action runs. */}
      <div ref={list} role="menu" aria-label={`Actions for ${name}`} hidden={!open} onKeyDown={arrows} onClickCapture={shut}
        className="absolute right-0 top-full z-20 mt-1 min-w-40 rounded-lg border border-line bg-panel p-1 shadow-lg [&_button]:w-full [&_button]:justify-start [&_button]:text-fg">
        {children}
      </div>
    </div>
  );
}

export function Row({ n, stats, drafts, toggle, collapsed, onAdd, onEdit, onMove, base, dnd }: { n: TreeNode; stats: ReturnType<typeof nodeStats>; drafts: number; toggle: () => void; collapsed: boolean; onAdd: () => void; onEdit: () => void; onMove: () => void; base: string; dnd: { start: (id: string) => void; drop: (id: string) => void; end: () => void } }) {
  const p = n.part;
  const [over, setOver] = useState(false);
  const age = checkedAge(p.data.facts_verified_on);
  return (
    <div className={cx('flex min-w-0 flex-wrap items-center gap-2 border-b border-line py-2 last:border-0', over && 'bg-accent-soft')} style={{ paddingLeft: n.depth * 22 }}
      draggable onDragStart={(e) => { e.dataTransfer.setData('text/plain', p.id); dnd.start(p.id); }} onDragEnd={dnd.end}
      onDragOver={(e) => { e.preventDefault(); setOver(true); }} onDragLeave={() => setOver(false)} onDrop={(e) => { e.preventDefault(); setOver(false); dnd.drop(p.id); }}>
      <button className={cx('h-6 w-6 shrink-0 rounded text-muted hover:bg-sunken pointer-coarse:min-w-11', !n.children.length && 'invisible')} onClick={toggle} aria-label={collapsed ? `Expand ${p.title}` : `Collapse ${p.title}`} aria-expanded={!collapsed}>{collapsed ? '▸' : '▾'}</button>
      {/* Everything after the fold arrow sits in one block, so a line that wraps starts under the dot, where the name starts, and not under the arrow. */}
      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
        {/* The words beside the name say the status, so the dot is not read out as well. */}
        <span aria-hidden="true" className="flex"><Dot status={p.status} /></span>
        <TypeBadge type={p.data.type} />
        {/* One very long word wraps inside the row: a flex item is as wide as its longest word unless it may shrink. */}
        <Link to={`${base}/n/${p.id}`} className="tap-link min-w-0 break-words font-medium hover:text-accent">{p.title || 'Untitled'}</Link>
        <StatusBadge status={p.status} />
        {p.data.version && <span className="rounded bg-sunken px-1.5 py-0.5 text-xs text-muted">v{p.data.version.replace(/^v/i, '')}</span>}
        {p.data.install_state && p.data.install_state !== 'Not set' && <span className="text-xs text-muted">{p.data.install_state}</span>}
        {(p.data.version || p.data.install_state) && age.stale && <span className="min-w-0 text-xs text-warn">{age.label}: version and install info may be out of date</span>}
        {drafts > 0 && <span className="rounded-full bg-warn-soft px-2 py-0.5 text-xs text-warn" title="Features not approved yet">{drafts} draft{drafts === 1 ? '' : 's'}</span>}
        <span className="text-xs text-muted">{stats.features} feature{stats.features === 1 ? '' : 's'} · {stats.tasksOpen} open task{stats.tasksOpen === 1 ? '' : 's'}</span>
        <div className="ml-auto flex items-center gap-2">
          <div className="hidden w-24 sm:block"><FeatureBar stats={stats} /></div>
          <RowMenu name={p.title || 'Untitled'}>
            <Button variant="ghost" onClick={onAdd} aria-label={`Add something inside ${p.title}`}>+ Inside</Button>
            <Button variant="ghost" onClick={onEdit} aria-label={`Edit ${p.title}`}>Edit</Button>
            <Button variant="ghost" onClick={onMove} aria-label={`Move ${p.title}`}>Move</Button>
          </RowMenu>
        </div>
      </div>
    </div>
  );
}

/** Choose where a component lives, without dragging. It moves it the same way a drop does. */
function MoveDialog({ part, parts, onMove, onCancel }: { part: Entity; parts: Entity[]; onMove: (parent: string) => void; onCancel: () => void }) {
  const targets = useMemo(() => moveTargets(parts, part.id), [parts, part.id]);
  const [to, setTo] = useState(() => targets.find((t) => t.here)?.id ?? '');
  const name = part.title || 'Untitled';
  const pick = useRef<HTMLSelectElement>(null);
  // The question puts the keyboard on its button; the choice comes first.
  useEffect(() => { pick.current?.focus(); }, []);
  return (
    <Confirm title={`Move “${name}”`} confirmLabel="Move" onCancel={onCancel} onConfirm={() => (to === (targets.find((t) => t.here)?.id ?? '') ? onCancel() : onMove(to))}
      body={(
        <label className="block text-sm">
          <span className="mb-1 block">Move it inside:</span>
          <select ref={pick} value={to} onChange={(e) => setTo(e.target.value)}>
            {targets.map((t) => <option key={t.id} value={t.id}>{t.label}{t.here ? ' (where it is now)' : ''}</option>)}
          </select>
          <span className="mt-1 block text-xs text-muted">Everything inside “{name}” moves with it.</span>
        </label>
      )} />
  );
}

type TableRow = { p: Entity; trail: Entity[]; st: ReturnType<typeof nodeStats>; drafts: number; age: ReturnType<typeof checkedAge> };

/** `capped` is the table: one line, a long name cut with an ellipsis (the full name is the title), so it cannot squeeze the other columns. */
function NameCell({ row: { p, trail }, base, capped }: { row: TableRow; base: string; capped?: boolean }) {
  const path = trail.slice(0, -1).map((x) => x.title).join(' › ');
  return (
    <>
      <Link to={`${base}/n/${p.id}`} title={p.title} className={cx('tap-link font-medium hover:text-accent', capped && 'block truncate')}>{p.title}</Link>{trail.length > 1 && <div title={path} className={cx('text-xs text-muted', capped && 'truncate')}>{path}</div>}
      {p.data.repo && /^https?:\/\//.test(p.data.repo) && <a className="tap-link text-xs text-accent" href={p.data.repo} target="_blank" rel="noopener noreferrer" aria-label={`Open code for ${p.title}`}>Code ↗</a>}
    </>
  );
}

const dot = <span className="text-muted">—<span className="sr-only">Not set</span></span>;
/** The columns after the name; the table shows them as cells and the phone list as label and value pairs. */
const columns: [label: string, cell: (r: TableRow) => ReactNode][] = [
  ['Type', ({ p }) => <TypeBadge type={p.data.type} />],
  ['Status', ({ p }) => <span className="inline-flex items-center gap-1.5"><Dot status={p.status} />{p.status}</span>],
  ['Version', ({ p }) => (p.data.version ? `v${p.data.version.replace(/^v/i, '')}` : dot)],
  ['Installed?', ({ p }) => (p.data.install_state && p.data.install_state !== 'Not set' ? p.data.install_state : dot)],
  ['Last checked', ({ age }) => <span className={cx(age.stale && 'text-warn')}>{age.label}</span>],
  ['Features', ({ st }) => st.features],
  ['Open tasks', ({ st }) => st.tasksOpen],
  ['Drafts', ({ drafts }) => drafts || dot],
  ['Progress', ({ st }) => <div className="w-20"><FeatureBar stats={st} /></div>],
];

function TableView({ parts, features, tasks, base }: { parts: Entity[]; features: Entity[]; tasks: Entity[]; base: string }) {
  const [type, setType] = useState(''); const [q, setQ] = useState(''); const [stale, setStale] = useState(false);
  const types = [...new Set(parts.map((p) => p.data.type || 'Component'))];
  const rows = parts.filter((p) => (!type || (p.data.type || 'Component') === type) && (!q || p.title.toLowerCase().includes(q.toLowerCase())) && (!stale || checkedAge(p.data.facts_verified_on).stale))
    .map((p) => ({ p, trail: pathTo(parts, p.id), st: nodeStats(parts, features, tasks, p.id, true), drafts: draftsIn(parts, features, p.id), age: checkedAge(p.data.facts_verified_on) }))
    .sort((a, b) => a.trail.map((x) => x.title).join('›').localeCompare(b.trail.map((x) => x.title).join('›')));
  return (
    <>
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <input aria-label="Search components" placeholder="Search…" className="!w-48" value={q} onChange={(e) => setQ(e.target.value)} />
        <select aria-label="Type" className="!w-auto" value={type} onChange={(e) => setType(e.target.value)}><option value="">All types</option>{types.map((t) => <option key={t}>{t}</option>)}</select>
        <label className="flex items-center gap-1.5 text-sm"><input type="checkbox" className="!w-auto" checked={stale} onChange={(e) => setStale(e.target.checked)} /> Only not checked in the last 30 days</label>
      </div>
      <ul className="space-y-2 sm:hidden">{rows.map((r) => (
        <li key={r.p.id} className="rounded-xl border border-line bg-panel p-3">
          <NameCell row={r} base={base} />
          <dl className="mt-2">{columns.map(([label, cell]) => (
            <div key={label} className="flex items-center justify-between gap-3 py-0.5"><dt className="text-muted">{label}</dt><dd className="min-w-0 text-right">{cell(r)}</dd></div>))}</dl>
        </li>))}</ul>
      <div className="hidden overflow-x-auto rounded-xl border border-line bg-panel sm:block">
        <table className="w-full min-w-[820px] text-sm">
          <thead className="bg-sunken text-left text-xs text-muted"><tr>{['Component', ...columns.map(([label]) => label)].map((h) => <th key={h} className="px-3 py-2 font-medium">{h}</th>)}</tr></thead>
          <tbody>{rows.map((r) => (
            <tr key={r.p.id} className="border-t border-line hover:bg-sunken/60">
              <td className="max-w-[16rem] px-3 py-2"><NameCell row={r} base={base} capped /></td>
              {columns.map(([label, cell]) => <td key={label} className={cx('whitespace-nowrap px-3 py-2', label === 'Last checked' && r.age.stale && 'text-warn')}>{cell(r)}</td>)}
            </tr>))}</tbody>
        </table>
      </div>
      {rows.length === 0 && <p className="rounded-xl border border-line bg-panel p-4 text-muted">No components match.</p>}
    </>
  );
}

const DOT_FILL: Record<string, string> = { Completed: 'var(--ok)', 'In development': 'var(--accent)', Testing: 'var(--accent)', 'On hold': 'var(--warn)', Planned: 'var(--muted)', 'Not started': 'var(--idle)' };

function MapView({ parts, features, links, base }: { parts: Entity[]; features: Entity[]; links: import('../../shared/schema.ts').Link[]; base: string }) {
  const nav = useNavigate();
  const [showDeps, setShowDeps] = useState(true);
  const tree = useMemo(() => buildTree(parts), [parts]);
  const BW = 196, BH = 36, GX = 64, GY = 14;
  const layout = useMemo(() => {
    const pos = new Map<string, { x: number; y: number; n: TreeNode }>();
    let row = 0; let maxDepth = 0;
    const place = (n: TreeNode): number => {
      maxDepth = Math.max(maxDepth, n.depth);
      let y: number;
      if (!n.children.length) y = row++ * (BH + GY);
      else { const ys = n.children.map(place); y = (ys[0] + ys[ys.length - 1]) / 2; }
      pos.set(n.part.id, { x: n.depth * (BW + GX), y, n });
      return y;
    };
    tree.forEach(place);
    return { pos, maxDepth, rows: row };
  }, [tree]);
  const compOf = (fid: string) => features.find((f) => f.id === fid)?.data.part_id;
  const deps = useMemo(() => {
    const m = new Map<string, { a: string; b: string; confirmed: boolean; type: string }>();
    for (const l of links) {
      if (l.type === 'phase_feature') continue;
      const a = compOf(l.from_id); const b = compOf(l.to_id);
      if (!a || !b || a === b || !layout.pos.has(a) || !layout.pos.has(b)) continue;
      const k = `${a}>${b}>${l.type}`; const ex = m.get(k);
      m.set(k, { a, b, type: l.type, confirmed: (ex?.confirmed ?? false) || l.confirmed });
    }
    return [...m.values()];
  }, [links, features, layout]);
  // With no components the page itself says so (once); there is no map to draw.
  if (!parts.length) return null;
  const W = (layout.maxDepth + 1) * (BW + GX) + 80; const H = Math.max(1, layout.rows) * (BH + GY) + 10;
  return (
    <>
      <div className="mb-2 flex items-center gap-3 text-sm">
        <label className="flex items-center gap-1.5"><input type="checkbox" className="!w-auto" checked={showDeps} onChange={(e) => setShowDeps(e.target.checked)} /> Show relationships between components</label>
        <span className="text-xs text-muted">Solid = confirmed, dashed = {POSSIBLE}.</span>
      </div>
      <div className="overflow-auto rounded-xl border border-line bg-panel p-3">
        <svg width={W} height={H} role="img" aria-label="Map of components" style={{ minWidth: W }}>
          {[...layout.pos.values()].flatMap(({ n }) => n.children.map((c) => {
            const a = layout.pos.get(n.part.id)!; const b = layout.pos.get(c.part.id)!;
            const x1 = a.x + BW, y1 = a.y + BH / 2, x2 = b.x, y2 = b.y + BH / 2, mx = (x1 + x2) / 2;
            return <path key={n.part.id + c.part.id} d={`M${x1},${y1} C${mx},${y1} ${mx},${y2} ${x2},${y2}`} fill="none" stroke="var(--map-line)" strokeWidth="1.5" />;
          }))}
          {showDeps && deps.map((d, i) => {
            const a = layout.pos.get(d.a)!; const b = layout.pos.get(d.b)!;
            const x1 = a.x + BW, y1 = a.y + BH / 2, x2 = b.x + BW, y2 = b.y + BH / 2; const bulge = 30 + Math.abs(y2 - y1) / 4;
            return <path key={i} d={`M${x1},${y1} C${x1 + bulge},${y1} ${x2 + bulge},${y2} ${x2},${y2}`} fill="none" stroke={d.confirmed ? 'var(--accent)' : 'var(--muted)'} strokeWidth="1.5" strokeDasharray={d.confirmed ? undefined : '5 4'} markerEnd="url(#arr)"><title>{`${layout.pos.get(d.a)!.n.part.title} ${d.type === 'depends_on' ? 'needs' : 'relates to'} ${layout.pos.get(d.b)!.n.part.title}${d.confirmed ? '' : ` — ${POSSIBLE}`}`}</title></path>;
          })}
          <defs><clipPath id="map-clip"><rect width={BW - 10} height={BH} /></clipPath><marker id="arr" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0,0 L8,4 L0,8 z" fill="var(--muted)" /></marker></defs>
          {[...layout.pos.entries()].map(([id, { x, y, n }]) => {
            const p = n.part; const drafts = draftsIn(parts, features, id);
            const full = `${p.title || 'Untitled'}, ${p.data.type || 'component'}, ${p.status}${mapExtras(p.data.version, drafts)}`;
            return (
              <g key={id} transform={`translate(${x},${y})`} tabIndex={0} role="link" aria-label={full} style={{ cursor: 'pointer' }}
                onClick={() => nav(`${base}/n/${id}`)} onKeyDown={(e) => { if (e.key === 'Enter') nav(`${base}/n/${id}`); }}>
                <title>{full}</title>
                <rect width={BW} height={BH} rx="8" fill="var(--panel)" stroke="var(--map-line)" />
                <rect width="5" height={BH} rx="2" fill={DOT_FILL[p.status] ?? 'var(--idle)'} />
                <text x="14" y="15" fontSize="12.5" fontWeight="600" fill="var(--fg)" clipPath="url(#map-clip)">{p.title.length > 24 ? p.title.slice(0, 23) + '…' : p.title}</text>
                <text x="14" y="29" fontSize="10.5" fill="var(--muted)" clipPath="url(#map-clip)">{mapLine(p.data.type, p.data.version, drafts)}</text>
              </g>);
          })}
        </svg>
      </div>
    </>
  );
}

export function Structure() {
  const { project } = useProject();
  const d = useStructureData(project.id);
  const links = useAsync(() => api.links(project.id), [project.id]);
  const [view, setView] = useState<'tree' | 'table' | 'map'>(() => { try { return (localStorage.getItem('kaiju-structure-view') as 'tree' | 'table' | 'map') || 'tree'; } catch { return 'tree'; } });
  const setViewP = (v: 'tree' | 'table' | 'map') => { setView(v); try { localStorage.setItem('kaiju-structure-view', v); } catch { /* ignore */ } };
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const [drawer, setDrawer] = useState<null | Entity | { initial: Record<string, string> }>(null);
  const [dragId, setDragId] = useState<string | null>(null); const [err, setErr] = useState('');
  const [moving, setMoving] = useState<Entity | null>(null);
  const tree = useMemo(() => buildTree(d.P), [d.P]);
  const base = `/p/${project.id}`;
  const flat = (nodes: TreeNode[]): TreeNode[] => nodes.flatMap((n) => [n, ...(collapsed.has(n.part.id) ? [] : flat(n.children))]);
  /** Dragging a row and the Move button both come here. The planner decides whether the move is allowed. */
  async function move(id: string, parent: string) {
    setErr('');
    if (id === parent) return;
    const part = d.P.find((p) => p.id === id);
    const name = part?.title || 'Untitled';
    try { await api.update(id, { data: { parent_id: parent } }); if (part) offerPlaceUndo(part, part.data.parent_id || '', parent); d.reload(); } catch (x) { setErr(`Could not move “${name}”. ${(x as Error).message}`); d.reload(); }
  }
  const viewId = useId();
  if (!d.loaded || !links.data) return <LoadState error={d.error ?? links.error} onRetry={() => { d.reload(); links.reload(); }} />;
  return (
    <>
      <PageHeader title="Structure" help="The building blocks of your project, nested as deeply as you need: for example an app, its screens, and the services it talks to. Open one to see only its own features, tasks and roadmap."
        actions={<Button variant="primary" onClick={() => setDrawer({ initial: {} })}>Add top-level component</Button>} />
      <Tabs label="View" idBase={viewId} value={view} onChange={setViewP} items={[{ value: 'tree', label: 'Tree' }, { value: 'table', label: 'Table' }, { value: 'map', label: 'Map' }]}
        className="mb-3 flex items-center gap-1 rounded-lg bg-sunken p-1 w-fit"
        tabClass={(on) => cx('rounded-md px-3 py-1 text-sm', segmentClass(on))} />
      <div role="tabpanel" id={tabPanelId(viewId)} aria-labelledby={tabId(viewId, view)}>
      {err && <PageError text={err} className="mb-3 rounded-lg bg-bad-soft px-3 py-2 text-sm text-bad" />}
      {d.P.length === 0 && <Empty>Nothing here yet. Add your first component, for example an app. You can then add screens, services or libraries inside it.</Empty>}
      {d.P.length > 0 && view === 'tree' && (
        <>
          <Card className="!p-2">
            {dragId && <div className="mb-1 rounded-lg border border-dashed border-line p-2 text-center text-xs text-muted" onDragOver={(e) => e.preventDefault()} onDrop={(e) => { e.preventDefault(); if (dragId) move(dragId, ''); setDragId(null); }}>Drop here to make it top-level</div>}
            {flat(tree).map((n) => (
              <Row key={n.part.id} n={n} base={base} stats={nodeStats(d.P, d.F, d.T, n.part.id, true)} drafts={draftsIn(d.P, d.F, n.part.id)} collapsed={collapsed.has(n.part.id)}
                toggle={() => setCollapsed((s) => { const x = new Set(s); if (x.has(n.part.id)) x.delete(n.part.id); else x.add(n.part.id); return x; })}
                onAdd={() => setDrawer({ initial: { parent_id: n.part.id } })} onEdit={() => setDrawer(n.part)} onMove={() => setMoving(n.part)}
                dnd={{ start: setDragId, end: () => setDragId(null), drop: (target) => { if (dragId) move(dragId, target); setDragId(null); } }} />))}
          </Card>
          <p className="mt-3 text-xs text-muted">Counts include everything inside each component. Drag a row onto another to move it inside that one, or choose Actions, then Move.</p>
        </>)}
      {d.P.length > 0 && view === 'table' && <TableView parts={d.P} features={d.F} tasks={d.T} base={base} />}
      {d.P.length > 0 && view === 'map' && <MapView parts={d.P} features={d.F} links={links.data} base={base} />}
      </div>
      {drawer && <ComponentDrawer pid={project.id} parts={d.P} target={drawer} onClose={() => setDrawer(null)} onDone={() => { setDrawer(null); d.reload(); }} />}
      {moving && <MoveDialog part={moving} parts={d.P} onCancel={() => setMoving(null)} onMove={(parent) => { move(moving.id, parent); setMoving(null); }} />}
    </>
  );
}

const readInside = () => { try { return localStorage.getItem('kaiju-include-inside') === '1'; } catch { return false; } };

/** Where to go from a component that is gone: back to the structure, or to the Trash to bring it back. */
function GoneLinks({ base, className }: { base: string; className: string }) {
  return (
    <div className={cx('flex flex-wrap gap-x-5', className)}>
      <Link className="tap-link text-accent underline" to={`${base}/structure`}>Back to Structure</Link>
      <Link className="tap-link text-accent underline" to="/trash">Trash</Link>
    </div>
  );
}

export function NodeLayout() {
  const ctx = useProject();
  const { project } = ctx;
  const { nid } = useParams();
  const d = useStructureData(project.id);
  const [inside, setInside] = useState(readInside);
  const [editing, setEditing] = useState(false);
  const loc = useLocation();
  const [moreOpen, setMoreOpen] = useState(() => { try { return localStorage.getItem('kaiju-more-tabs') === '1'; } catch { return false; } });
  const setInsidePersist = (v: boolean) => { setInside(v); try { localStorage.setItem('kaiju-include-inside', v ? '1' : '0'); } catch { /* ignore */ } };
  const found = d.P.find((p) => p.id === nid);
  // The component as last read, so that it can stay on screen if it is deleted somewhere else while something is typed.
  const [seen, setSeen] = useState(found);
  if (found && found !== seen) setSeen(found);
  const keep = !found && d.loaded && seen?.id === nid && (editing || unsaved.mustAsk({ by: 'leaving the app' }));
  const node = found ?? (keep ? seen : undefined);
  const deleted = !found && !!node;
  const base = `/p/${project.id}`;
  const scope = useMemo(() => {
    const ids = new Set<string>([nid!]); if (inside) for (const x of descendantIds(d.P, nid!)) ids.add(x);
    return { nodeId: nid!, includeInside: inside, ids, base: `${base}/n/${nid}`, projectBase: base };
  }, [nid, inside, d.P, base]);

  if (!d.loaded) return <LoadState error={d.error} onRetry={d.reload} />;
  if (!node) return (
    <Card>
      <p>This component is not here any more. It may be in the Trash.</p>
      <GoneLinks base={base} className="mt-2" />
    </Card>);

  const trail = pathTo(d.P, node.id);
  const inScope = (partId: string) => scope.ids.has(partId);
  const nF = d.F.filter((f) => f.status !== 'Rejected' && inScope(f.data.part_id)).length;
  const nT = d.T.filter((t) => inScope(t.data.part_id || d.F.find((f) => f.id === t.data.feature_id)?.data.part_id || '')).length;
  const nI = d.I.filter((i) => ['Open', 'Confirmed', 'In progress'].includes(i.status) && inScope(i.data.part_id || d.F.find((f) => f.id === i.data.feature_id)?.data.part_id || '')).length;
  const quiet = typeof ctx.expState === 'object' && ctx.expState.four_places === true;
  const nD = d.PG.filter((p) => p.data.part_id === node.id).length + d.SH.filter((p) => p.data.part_id === node.id).length;
  const nQ = d.QA.filter((p) => scope.ids.has(p.data.part_id)).length;
  const lastSeg = loc.pathname.replace(/\/+$/, '').split('/').pop() ?? '';
  const current = (['features', 'issues', 'design', 'qa', 'roadmap', 'tasks', 'decisions', 'docs', 'debt'].includes(lastSeg) && loc.pathname.includes(`/n/${nid}/`) ? `/${lastSeg}` : '') as TabKey;
  const layout = componentTabs({ quiet, counts: { design: d.designLoaded ? nD : d.designFailed ? 'failed' : 'loading', qa: d.qaLoaded ? nQ : d.qaFailed ? 'failed' : 'loading' }, current, moreOpen });
  const showMore = moreOpen || layout.more.length > 0;
  const tab = (to: string, label: string, count?: number) => (
    <NavLink key={to} to={`${scope.base}${to}`} end={to === ''} className={({ isActive }) => cx('whitespace-nowrap border-b-2 px-3 py-2 text-sm', isActive ? 'border-accent font-medium text-accent' : 'border-transparent text-muted hover:text-fg')}>
      {label}{count !== undefined && <span className="ml-1 text-xs text-muted">{count}</span>}
    </NavLink>);
  // Each tab goes by its page's own name. The component's first page has none of its own, so it is "Overview".
  // Design and Test checklists are written out because tests read those two lines; component-tabs-screen checks they match.
  const page = (to: Exclude<TabKey, ''>, count?: number) => tab(to, pageName(to.slice(1)), count);
  const byKey = (k: TabKey) => ({
    '': () => tab('', 'Overview'), '/features': () => page('/features', nF), '/issues': () => page('/issues', nI),
    '/design': () => tab('/design', 'Design', d.designLoaded ? nD : undefined), '/qa': () => tab('/qa', 'Test checklists', d.qaLoaded ? nQ : undefined), '/roadmap': () => page('/roadmap'),
    '/tasks': () => page('/tasks', nT), '/decisions': () => page('/decisions'), '/docs': () => page('/docs'), '/debt': () => page('/debt'),
  })[k]();
  return (
    <ScopeContext.Provider value={scope}>
      <nav aria-label="Where you are" className="mb-2 flex flex-wrap items-center gap-1 text-sm text-muted wrap-anywhere">
        <Link className="tap-link hover:text-accent" to={`${base}/structure`}>{project.title}</Link>
        {trail.map((p) => <span key={p.id} className="flex items-center gap-1 pointer-coarse:min-w-0">›{p.id === node.id ? <span className="text-fg">{p.title}</span> : <Link className="tap-link hover:text-accent" to={`${base}/n/${p.id}`}>{p.title}</Link>}</span>)}
      </nav>
      <div className="mb-3 flex flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 flex-wrap items-center gap-2"><h1 className="min-w-0 break-words text-xl font-semibold tracking-tight">{node.title}</h1><TypeBadge type={node.data.type} /></div>
        <div className="flex flex-wrap items-center gap-3">
          {!deleted && <Button variant="primary" onClick={() => setEditing(true)}>✎ Edit</Button>}
          {!deleted && <ReportIssueButton partId={node.id} onDone={() => d.reload()} />}
          <label className="flex items-center gap-1.5 text-sm"><input type="checkbox" className="!w-auto" checked={inside} onChange={(e) => setInsidePersist(e.target.checked)} /> Also show what is in the components inside this one</label>
          {!deleted && <StatusControl entity={node} label={false} onChanged={() => d.reload()} />}
        </div>
      </div>
      {deleted && !editing && (
        <>
          <DeletedElsewhere what="component" />
          <GoneLinks base={base} className="-mt-2 mb-4" />
        </>)}
      {/* The tabs wrap onto more lines on a narrow screen, so none of them, nor More, is ever off the side. */}
      <nav aria-label="Pages in this component" className="mb-5 flex flex-wrap border-b border-line">
        {layout.row.map(byKey)}
        {/* The working records (mostly kept for Claude) sit behind More, so the everyday tabs stay few. */}
        <button className={cx('ml-auto whitespace-nowrap border-b-2 border-transparent px-3 py-2 text-sm pointer-coarse:min-h-11', showMore ? 'text-fg' : 'text-muted hover:text-fg')} aria-expanded={showMore} aria-label={quiet && layout.hiddenCount > 0 ? `More (${layout.hiddenCount}), ${layout.hiddenCount} ${layout.hiddenCount === 1 ? 'page' : 'pages'} in this component not shown` : undefined} onClick={() => setMoreOpen((o) => { try { localStorage.setItem('kaiju-more-tabs', o ? '0' : '1'); } catch { /* ignore */ } return !o; })}>{quiet && layout.hiddenCount > 0 ? `More (${layout.hiddenCount})` : 'More'} {showMore ? '▴' : '▾'}</button>
        {layout.more.map(byKey)}
      </nav>
      {/* Each component's pages start afresh: text typed for one component never stays on screen for the next, or is filed under it. */}
      <Outlet key={node.id} context={{ ...ctx, node, parts: d.P, features: d.F, tasks: d.T, reloadStructure: d.reload }} />
      {editing && <ComponentDrawer pid={project.id} parts={d.P} target={node} onClose={() => setEditing(false)} onDone={() => { setEditing(false); d.reload(); }} />}
    </ScopeContext.Provider>
  );
}

/** A visible way to delete something inside a component, with the usual confirmation. */
function RemoveChild({ part, onDone }: { part: Entity; onDone: () => void }) {
  const [ask, setAsk] = useState<null | { references: Reference[] }>(null); const [err, setErr] = useState('');
  async function del(force: boolean) {
    try { await removeWithUndo(part.id, part.title, force); setAsk(null); onDone(); }
    catch (x) { if (x instanceof ApiError && x.status === 409 && x.body?.references) setAsk({ references: x.body.references }); else { setErr((x as Error).message); setAsk(null); } }
  }
  return (
    <>
      <Button variant="ghost" aria-label={`Delete ${part.title}`} onClick={() => setAsk({ references: [] })}>Delete</Button>
      {err && <span role="alert" className="text-xs text-bad">{err}</span>}
      {ask && <Confirm danger title={`Delete “${part.title}”?`} confirmLabel={ask.references.length ? 'Delete anyway' : 'Delete'}
        body={ask.references.length ? <div><p>These records use it. They stay, but lose the connection:</p><UsedByList references={ask.references} /></div> : <p>It moves to the trash and you can undo it. Anything inside it moves to the top level meanwhile.</p>}
        onConfirm={() => del(ask.references.length > 0)} onCancel={() => setAsk(null)} />}
    </>
  );
}

export function NodeOverview() {
  const { project, node, parts, features, tasks, reloadStructure } = useProjectNode();
  const [drawer, setDrawer] = useState<null | Entity | { initial: Record<string, string> }>(null);
  const base = `/p/${project.id}`;
  const inside = readInside();
  const st = nodeStats(parts, features, tasks, node.id, inside);
  // Without the box ticked, a component whose features are all in what is inside it would read as having lost them.
  const inner = inside || st.features ? 0 : nodeStats(parts, features, tasks, node.id, true).features;
  const kids = parts.filter((p) => p.data.parent_id === node.id);
  const ids = new Set([node.id, ...(inside ? descendantIds(parts, node.id) : [])]);
  const feats = features.filter((f) => f.status !== 'Rejected' && ids.has(f.data.part_id)).slice(0, 6);
  // Once a status is set, the import's status note is history: folded away under its own heading.
  const shown = (key: string) => (key === 'notes' ? foldImportNote('part', node.status, node.data[key]) : { kept: node.data[key] ?? '', notes: [] as string[] });
  const details = KINDS.part.fields.filter((f) => ['description', 'purpose', 'responsibilities', 'notes'].includes(f.key) && (shown(f.key).kept.trim() || shown(f.key).notes.length));
  const quick = ['Module', 'Screen', 'Service', 'Library'].filter((x) => PART_TYPES.includes(x));
  return (
    <>
      <QuickAdd className="mb-4" partId={node.id} />
      <div className="mb-3 grid grid-cols-2 gap-3">
        {[['Features', st.features], ['Open tasks', st.tasksOpen]].map(([l, v]) => <Card key={l as string}><div className="text-xl font-semibold">{v}</div><div className="text-xs text-muted">{l}</div></Card>)}
      </div>
      {/* The one progress measure, worded as on the Dashboard. test/component-progress.test.ts reads it as the next element after the figures. */}
      <div className="mb-5">{st.features > 0 && <FeatureBar stats={st} />}<div className="mt-1 text-xs text-muted">{progressText(st.featuresCompleted, st.features)}</div></div>
      {inner > 0 && <p className="-mt-3 mb-5 min-w-0 break-words text-sm text-muted">{featuresInsideNote(node.title, inner)}</p>}
      {/* min-w-0 on each card: a grid card is as wide as its longest word unless it may shrink. */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <Card className="min-w-0">
          <div className="mb-2 flex items-center justify-between gap-2"><h2 className="min-w-0 break-words font-semibold">Inside {node.title}</h2></div>
          {/* One row per part: name and counts take the free width (the counts never split; on a phone they drop under the name); the bar and Delete stay together on the right. test/inside-list.test.ts */}
          {kids.length === 0 ? <p className="mb-3 text-sm text-muted">Nothing inside yet.</p> : (
            <ul className="mb-3 divide-y divide-line">{kids.map((k) => { const s = nodeStats(parts, features, tasks, k.id, true); return (
              <li key={k.id} className="flex min-w-0 items-center gap-2 py-2"><div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2"><TypeBadge type={k.data.type} /><Link className="tap-link min-w-0 break-words font-medium hover:text-accent" to={`${base}/n/${k.id}`}>{k.title}</Link>
                <span className="whitespace-nowrap text-xs text-muted">{componentCounts(s.features, s.tasksOpen)}</span></div><div className="flex shrink-0 items-center gap-2"><div className="w-16 sm:w-20"><FeatureBar stats={s} /></div><RemoveChild part={k} onDone={reloadStructure} /></div></li>); })}</ul>)}
          <div className="flex flex-wrap gap-2">{quick.map((t) => <Button key={t} onClick={() => setDrawer({ initial: { parent_id: node.id, type: t } })}>+ {t}</Button>)}<Button variant="ghost" onClick={() => setDrawer({ initial: { parent_id: node.id } })}>+ Other</Button></div>
        </Card>
        <Card className="min-w-0">
          <div className="mb-2 flex items-center justify-between gap-2"><h2 className="min-w-0 break-words font-semibold">About</h2><Button className="shrink-0" onClick={() => setDrawer(node)}>✎ Edit details</Button></div>
          {details.length === 0 ? <p className="text-sm text-muted">Not described yet.</p> : <dl className="min-w-0 space-y-2 text-sm">{details.map((f) => <div key={f.key} className="min-w-0"><dt className="text-xs font-medium text-muted">{f.label}</dt>{shown(f.key).kept.trim() && <dd className="min-w-0 whitespace-pre-wrap break-words">{shown(f.key).kept}</dd>}{shown(f.key).notes.length > 0 && <EarlierImportNote notes={shown(f.key).notes} on={node.created_at} />}</div>)}</dl>}
        </Card>
        <Card className="min-w-0 lg:col-span-2">
          <div className="mb-2 flex items-center justify-between gap-2"><h2 className="min-w-0 break-words font-semibold">Features {inside ? 'in here and inside it' : 'in here'}</h2><Link className="tap-link text-sm text-accent" to={`${base}/n/${node.id}/features`}>See all</Link></div>
          {feats.length === 0 ? <p className="text-sm text-muted">No features yet.</p> : <ul className="divide-y divide-line">{feats.map((f) => <li key={f.id} className="flex min-w-0 items-center justify-between gap-2 py-2"><Link className="tap-link min-w-0 break-words hover:text-accent" to={`${base}/n/${node.id}/features/${f.id}`}>{f.title}</Link><StatusBadge status={f.status} /></li>)}</ul>}
        </Card>
      </div>
      {drawer && <ComponentDrawer pid={project.id} parts={parts} target={drawer} onClose={() => setDrawer(null)} onDone={() => { setDrawer(null); reloadStructure(); }} />}
    </>
  );
}

import { useOutletContext } from 'react-router-dom';
import type { ProjectCtx } from './App.tsx';
function useProjectNode() { return useOutletContext<ProjectCtx & { node: Entity; parts: Entity[]; features: Entity[]; tasks: Entity[]; reloadStructure: () => void }>(); }

/** Compact tree for the sidebar. It has no scroll area of its own: the whole sidebar scrolls. */
export function SidebarTree({ pid, menuOpen = false }: { pid: string; menuOpen?: boolean }) {
  const loc = useLocation();
  const parts = useAsync(() => api.list({ project: pid, kind: 'part' }), [pid, loc.pathname]);
  const openId = openComponentId(loc.pathname);
  // What the person folded or unfolded by hand holds only until they open another component.
  const [picked, setPicked] = useState<{ at: string | undefined; map: Map<string, boolean> }>({ at: undefined, map: new Map() });
  const chosen = picked.at === openId ? picked.map : new Map<string, boolean>();
  const tree = useMemo(() => buildTree(parts.data ?? []), [parts.data]);
  const startOpen = useMemo(() => branchesOpenFor(parts.data ?? [], openId), [parts.data, openId]);
  const box = useRef<HTMLUListElement>(null);
  // Keep the open component in view in the sidebar. A closed phone menu is not drawn, so look again when it opens (`menuOpen`).
  useEffect(() => { box.current?.querySelector('[aria-current="page"]')?.scrollIntoView({ block: 'nearest' }); }, [loc.pathname, parts.data, menuOpen]);
  // Without the list, say so: an empty message is for a list that came and was empty.
  if (!parts.data) return <div className="px-3 py-1 text-xs"><LoadState error={parts.error} onRetry={parts.reload} /></div>;
  if (!parts.data.length) return <p className="px-3 py-1 text-xs text-muted">No components yet</p>;
  const flip = (id: string, nowOpen: boolean) => setPicked({ at: openId, map: new Map(chosen).set(id, !nowOpen) });
  const render = (n: TreeNode): React.ReactNode => {
    const shut = !isBranchOpen(n.part.id, chosen, startOpen);
    return (
      <li key={n.part.id}>
        <div className="flex items-center" style={{ paddingLeft: n.depth * 12 }}>
          <button className={cx('h-7 w-6 shrink-0 rounded text-xs text-muted hover:bg-sunken pointer-coarse:min-h-11 pointer-coarse:min-w-11', !n.children.length && 'invisible')} onClick={() => flip(n.part.id, !shut)} aria-label={shut ? `Expand ${n.part.title}` : `Collapse ${n.part.title}`} aria-expanded={!shut}>{shut ? '▸' : '▾'}</button>
          <NavLink to={`/p/${pid}/n/${n.part.id}`} className={({ isActive }) => cx('flex min-w-0 flex-1 items-center gap-1.5 rounded-md px-2 py-1 text-sm', isActive ? 'bg-accent-soft font-medium text-accent' : 'hover:bg-sunken')} title={`${n.part.data.type || 'Component'}: ${n.part.title}, ${n.part.status}`}><Dot status={n.part.status} /><span className="min-w-0 break-words">{n.part.title}</span></NavLink>
        </div>
        {!shut && n.children.length > 0 && <ul>{n.children.map(render)}</ul>}
      </li>
    );
  };
  return <ul ref={box}>{tree.map(render)}</ul>;
}
