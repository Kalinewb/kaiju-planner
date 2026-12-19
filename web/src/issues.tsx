import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { ISSUE_CLOSED, ISSUE_OPEN, ISSUE_RETEST, KINDS, SEVERITIES } from '../../shared/schema.ts';
import type { Entity } from '../../shared/schema.ts';
import { api } from './api.ts';
import type { IssueRow } from './api.ts';
import { Button, Card, Drawer, Empty, LoadState, PageHeader, StatusBadge, cx, segmentClass, useAsync, useNewest, wasDeleted, DeletedElsewhere } from './ui.tsx';
import { EntityEditor } from './EntityEditor.tsx';
import { IssuePictures, PictureViewer } from './issue-pictures.tsx';
import { useProject } from './App.tsx';
import { useScope } from './scope.tsx';
import { CopyButton } from './copy-button.tsx';
import { QuickAdd } from './quickadd.tsx';
import { openLinked, useLinkedRead, useReloadForLink } from './linked-item.ts';
import { LinkedNotice } from './linked-notice.tsx';
import { counted } from './plural.ts';
import type { ExpState } from './places.ts';

const SEV_TONE: Record<string, string> = { Blocker: 'bg-bad-soft text-bad', High: 'bg-bad-soft text-bad', Medium: 'bg-warn-soft text-warn', Low: 'bg-sunken text-muted', 'Not set': 'bg-sunken text-muted' };
/** Pictures on issues (Settings → Experimental): off while the setting is unknown or still loading. */
const picturesOn = (exp: ExpState | undefined) => typeof exp === 'object' && exp.issue_pictures === true;

function SeverityBadge({ s }: { s?: string }) {
  return <span className={cx('inline-block whitespace-nowrap rounded px-1.5 py-0.5 text-xs font-medium', SEV_TONE[s || 'Not set'])}>{s && s !== 'Not set' ? s : 'No severity'}</span>;
}

/** Opens the "report an issue" form with where it happened already filled in. */
export function ReportIssueButton({ partId = '', featureId = '', label = 'Report an issue', onDone }: { partId?: string; featureId?: string; label?: string; onDone?: () => void }) {
  const { project, expState } = useProject();
  const [open, setOpen] = useState(false);
  const parts = useAsync(() => (open ? api.list({ project: project.id, kind: 'part' }) : Promise.resolve([] as Entity[])), [open, project.id]);
  const feats = useAsync(() => (open ? api.list({ project: project.id, kind: 'feature' }) : Promise.resolve([] as Entity[])), [open, project.id]);
  return (
    <>
      <Button onClick={() => setOpen(true)}>{label}</Button>
      {open && (
        <Drawer title="Report an issue" onClose={() => setOpen(false)}>
          <p className="mb-3 text-sm text-muted">Say what is wrong and, if you have an idea, a suggested fix. You can leave the fix empty and ask Claude to suggest one.</p>
          <IssuePictures pictures={picturesOn(expState)}>{(pictures) => (
            <EntityEditor kind="issue" projectId={project.id} initial={{ part_id: partId, feature_id: featureId, type: 'Bug', severity: 'Not set' }} options={{ part: parts.data ?? [], feature: feats.data ?? [] }}
              beforeActions={pictures.part} onSaved={pictures.saved(() => { setOpen(false); onDone?.(); })} />)}
          </IssuePictures>
        </Drawer>)}
    </>
  );
}

const TABS: { key: 'open' | 'retest' | 'closed' | 'all'; label: string }[] = [
  { key: 'open', label: 'Open' }, { key: 'retest', label: 'Needs retest' }, { key: 'closed', label: 'Closed' }, { key: 'all', label: 'All' },
];

// What an empty tab says about itself, and how it tells you what another tab holds.
const EMPTY_TAB = { open: 'No open issues.', retest: 'No issues need a retest.', closed: 'No closed issues.' };
const TAB_HOLDS = { open: ['is open', 'are open'], retest: ['needs a retest', 'need a retest'], closed: ['is closed', 'are closed'] };

export function IssuesPage() {
  const { project, expState } = useProject();
  const scope = useScope();
  const params = useMemo<Record<string, string>>(() => (scope.nodeId ? { part: scope.nodeId, ...(scope.includeInside ? { inside: '1' } : {}) } : {}), [scope.nodeId, scope.includeInside]);
  const rows = useAsync(() => api.issues(project.id, params), [project.id, params.part, params.inside]);
  const parts = useAsync(() => api.list({ project: project.id, kind: 'part' }), [project.id]);
  const feats = useAsync(() => api.list({ project: project.id, kind: 'feature' }), [project.id]);
  // Every issue of the project, because the list above is narrowed to a component and an issue moved out of it is not deleted.
  const every = useAsync(() => api.list({ project: project.id, kind: 'issue' }), [project.id]);
  const [tab, setTab] = useState<'open' | 'retest' | 'closed' | 'all'>('open');
  const [sev, setSev] = useState(''); const [q, setQ] = useState('');
  const [drawer, setDrawer] = useState<null | IssueRow | 'new'>(null);
  // The picture open in the viewer, over the open issue. It closes with the issue.
  const [viewing, setViewing] = useState<Entity | null>(null);
  const drawerId = drawer === 'new' ? 'new' : drawer?.issue.id;
  useEffect(() => setViewing(null), [drawerId]);
  const chosenTab = useRef<HTMLButtonElement>(null);
  const all = rows.data ?? [];
  const opened = useNewest(drawer && drawer !== 'new' ? drawer.issue : undefined, all.map((r) => r.issue));
  // Gone only when neither list has it: the two are read together, but one can arrive before the other.
  const known = every.data && [...every.data, ...all.map((r) => r.issue)];
  // A link such as the ones in Search or on Needs you (?issue=…) opens that issue. The address is then cleared, so closing stays closed.
  const [search, setSearch] = useSearchParams();
  const linked = search.get('issue');
  const found = linked ? all.find((r) => r.issue.id === linked) : undefined;
  useReloadForLink(linked, !!rows.data && !found, rows.reload);
  const linkedState = useLinkedRead(rows, (r) => r.issue.id, 'issue');
  useEffect(() => {
    if (!found) return;
    setSearch({}, { replace: true });
    openLinked(drawer === 'new' ? 'new' : drawer?.issue.id ?? null, found.issue.id, () => { setDrawer(found); setTab(ISSUE_RETEST.includes(found.issue.status) ? 'retest' : 'all'); });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [found, setSearch]);
  const inTab = (r: IssueRow, t: string) => t === 'all' || (t === 'open' ? ISSUE_OPEN : t === 'retest' ? ISSUE_RETEST : ISSUE_CLOSED).includes(r.issue.status);
  const shown = all.filter((r) => inTab(r, tab) && (!sev || (r.issue.data.severity || 'Not set') === sev) && (!q || (r.issue.title + ' ' + (r.issue.data.problem ?? '')).toLowerCase().includes(q.toLowerCase())))
    .sort((a, b) => SEVERITIES.length - SEVERITIES.indexOf(a.issue.data.severity || 'Not set') - (SEVERITIES.length - SEVERITIES.indexOf(b.issue.data.severity || 'Not set')));
  // The copy asks for the same issues as the list shows, so every filter above goes with it.
  const briefParams = { ...params, status: tab, ...(sev ? { severity: sev } : {}), ...(q ? { q } : {}) };
  // The button goes away once pressed, so the keyboard moves on to the chosen tab.
  const clearFilters = () => { setSev(''); setQ(''); chosenTab.current?.focus(); };
  const elsewhere = (['open', 'retest', 'closed'] as const).filter((t) => t !== tab)
    .map((t) => ({ n: all.filter((r) => inTab(r, t)).length, words: TAB_HOLDS[t] })).filter((x) => x.n > 0)
    .map((x) => counted(x.n, x.words[0], x.words[1])).join(' and ');
  const done = () => { setDrawer(null); rows.reload(); every.reload(); };
  if (!rows.data || !parts.data || !feats.data) return <LoadState error={rows.error ?? parts.error ?? feats.error} onRetry={() => { for (const x of [rows, parts, feats]) x.reload(); }} />;
  return (
    <>
      <PageHeader title="Issues" help="Something wrong, with what happened and a suggested fix. Claude can read these when you ask it to, and can report issues it finds. A fix marked Fixed (needs retest) is not checked yet. Anyone who has tried it can set the issue to Verified if it works now, or back to Open if it does not. Nothing else waits on this."
        actions={<><CopyButton load={async () => (await api.issuesBrief(project.id, briefParams)).markdown}>Copy for Claude Code</CopyButton><Button variant="primary" onClick={() => setDrawer('new')}>Report an issue</Button></>} />
      <LinkedNotice state={linkedState} what="issue" onRetry={rows.reload} />
      <QuickAdd kinds={['issue']} className="mb-3" />
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <div className="flex w-full flex-wrap gap-1 rounded-lg bg-sunken p-1 sm:w-auto" role="group" aria-label="Show issues that are">
          {TABS.map((t) => <button key={t.key} ref={tab === t.key ? chosenTab : undefined} aria-pressed={tab === t.key} onClick={() => setTab(t.key)} className={cx('flex-auto rounded-md px-3 py-1 text-sm sm:flex-none', segmentClass(tab === t.key))}>{t.label} <span className={cx('text-xs', tab !== t.key && 'text-muted')}>{all.filter((r) => inTab(r, t.key)).length}</span></button>)}
        </div>
        <select aria-label="Severity" className="max-w-full sm:!w-auto" value={sev} onChange={(e) => setSev(e.target.value)}><option value="">Any severity</option>{SEVERITIES.map((s) => <option key={s} value={s}>{s === 'Not set' ? 'No severity' : s}</option>)}</select>
        <input aria-label="Search issues" placeholder="Search…" className="sm:!w-48" value={q} onChange={(e) => setQ(e.target.value)} />
      </div>
      {shown.length === 0 && (
        <Empty>
          {!all.length ? 'No issues yet. Report one when you find something wrong.'
            : sev || q ? <><p>No issues match these filters.</p><Button className="mt-3 min-h-11" onClick={clearFilters}>Clear filters</Button></>
              // The All tab holds every issue, so with no filter it is never the empty one.
              : tab !== 'all' && <><p>{EMPTY_TAB[tab]}</p>{elsewhere && <p className="mt-1 text-sm">{elsewhere}.</p>}</>}
        </Empty>)}
      {shown.length > 0 && (
        <Card className="!p-0">
          <ul className="divide-y divide-line">{shown.map((r) => (
            <li key={r.issue.id}>
              <button className="flex w-full min-w-0 flex-wrap items-center gap-2 px-4 py-3 text-left hover:bg-sunken" onClick={() => setDrawer(r)}>
                <SeverityBadge s={r.issue.data.severity} />
                <span className="order-first min-w-0 basis-full break-words font-medium sm:order-none sm:basis-auto">{r.issue.title || 'Untitled'}</span>
                <span className="text-xs text-muted">{r.issue.data.type || 'Bug'}{r.where ? ` · ${r.where}` : ''}</span>
                <span className="ml-auto flex items-center gap-2">{r.comment_count > 0 && <span className="text-xs text-muted" title="Comments"><span aria-hidden="true">💬 {r.comment_count}</span><span className="sr-only">{r.comment_count === 1 ? '1 comment' : `${r.comment_count} comments`}</span></span>}<StatusBadge status={r.issue.status} /></span>
              </button>
            </li>))}</ul>
        </Card>)}
      {drawer && (
        <Drawer key={drawer === 'new' ? 'new' : drawer.issue.id} title={drawer === 'new' ? 'Report an issue' : drawer.issue.title || 'Issue'} onClose={() => setDrawer(null)}>
          {wasDeleted(opened, known) && <DeletedElsewhere what="issue" />}
          <IssuePictures key={drawer === 'new' ? 'new' : drawer.issue.id} pictures={picturesOn(expState)} entity={opened} onView={setViewing}>{(pictures) => (
          <EntityEditor key={drawer === 'new' ? 'new' : drawer.issue.id} kind="issue" projectId={project.id} entity={opened}
            initial={drawer === 'new' ? { part_id: scope.nodeId ?? '', type: 'Bug', severity: 'Not set' } : undefined} options={{ part: parts.data ?? [], feature: feats.data ?? [] }}
            extraActions={drawer !== 'new' ? <CopyButton load={async () => (await api.issueBrief(drawer.issue.id)).markdown}>Copy for Claude Code</CopyButton> : undefined} beforeActions={pictures.part}
            onSaved={pictures.saved((e) => { if (drawer === 'new') done(); else { rows.reload(); every.reload(); setDrawer({ ...drawer, issue: e }); } })} onDeleted={done} />)}
          </IssuePictures>
        </Drawer>)}
      {/* After the side panel, outside the issue's form: inside it, the viewer's Save, Close and Delete would also save the issue. */}
      {drawer && drawer !== 'new' && viewing && <PictureViewer shot={viewing} parts={parts.data} onClose={() => setViewing(null)} />}
      <p className="mt-3 text-xs text-muted">{KINDS.issue.help}</p>
    </>
  );
}
