import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom';
import { FEATURE_STATUSES, ISSUE_OPEN, KINDS, hasUnapprovedChanges } from '../../shared/schema.ts';
import { featureMode } from '../../shared/readView.ts';
import type { Entity } from '../../shared/schema.ts';
import { api, newerRecord } from './api.ts';
import { parseBrief } from './brief-page.ts';
import type { Item, Span } from './brief-page.ts';
import { briefState, briefSummary, openSavedBrief } from './saved-brief.ts';
import type { ShownBrief } from './saved-brief.ts';
import { Button, Card, Confirm, DeletedElsewhere, Empty, PageHeader, StatusBadge, fmtDate, useAsync, useOnce, useUnsaved, cx, LinkButton, LoadState } from './ui.tsx';
import { addBoxQuestion, hasChanges, rebase, unsaved } from './unsaved.ts';
import { offerStatusUndo } from './undo.ts';
import { buildNumbers } from './places.ts';
import { EntityEditor } from './EntityEditor.tsx';
import { useProject } from './App.tsx';
import { useScope } from './scope.tsx';
import { ReportIssueButton } from './issues.tsx';
import { QuickAdd } from './quickadd.tsx';
import { CopyButton } from './copy-button.tsx';
import { ApprovedVersions, FeatureHistory, ReadView, useFocusFlagged } from './read-view.tsx';
import { openUrl, OPENS } from './item-url.ts';
import { counted } from './plural.ts';
import { downloadFile, markdownFileName } from './export-file.ts';
import { NO_COMPONENT } from './no-component.ts';
import { POSSIBLE, relationWords } from './relationship-words.ts';
import { IdeaCard, IdeaCopy, IdeaLine, useIdeaAsk, useIdeas } from './idea-replies.tsx';

/** The note above the approval button. */
export function unclearSummary(n: number): string {
  return `${counted(n, 'thing')} ${n === 1 ? 'is' : 'are'} still unclear.`;
}

export function FeaturesPage() {
  const { project, expState } = useProject();
  const scope = useScope();
  const feats = useAsync(() => api.list({ project: project.id, kind: 'feature' }), [project.id]);
  const parts = useAsync(() => api.list({ project: project.id, kind: 'part' }), [project.id]);
  const [q, setQ] = useState(''); const [st, setSt] = useState(''); const [part, setPart] = useState('');
  // Settings → Experimental → "Answers to your ideas". Off, or not known, the page is as it always was.
  const ideas = useIdeas(project.id, typeof expState === 'object' && expState.idea_replies === true);
  if (!feats.data || !parts.data) return <LoadState error={feats.error ?? parts.error} onRetry={() => { for (const x of [feats, parts]) x.reload(); }} />;
  // Counted over the whole project, so a filtered list shows the same numbers as Progress.
  const numbers = typeof expState === 'object' && expState.build_order === true ? buildNumbers(feats.data) : null;
  const items = feats.data.filter((f) => (!scope.ids || scope.ids.has(f.data.part_id)) && (!st || f.status === st) && (!part || f.data.part_id === part) && (!q || (f.title + f.data.description).toLowerCase().includes(q.toLowerCase())));
  const inScope = feats.data.filter((f) => !scope.ids || scope.ids.has(f.data.part_id));
  const waiting = ideas ? inScope.filter((f) => ideas.get(f.id)?.state === 'waiting').length : 0;
  return (
    <>
      <PageHeader title="Features" help="Things you want the application to do. An idea only becomes a requirement when you approve it." />
      <div className="mb-3 flex flex-wrap items-center gap-x-4 gap-y-1">
        <QuickAdd kinds={['feature']} className="min-w-0 grow basis-96" />
        <Link className="tap-link text-sm text-accent underline" to={`${scope.base}/features/new`}>Describe it step by step</Link>
      </div>
      {waiting > 0 && <IdeaCopy />}
      <div className="mb-4 flex flex-col gap-2 sm:flex-row">
        <input aria-label="Search features" placeholder="Search…" className="w-full sm:min-w-0 sm:flex-1" value={q} onChange={(e) => setQ(e.target.value)} />
        <select aria-label="Filter by status" className="w-full sm:min-w-0 sm:flex-1" value={st} onChange={(e) => setSt(e.target.value)}><option value="">All statuses</option>{FEATURE_STATUSES.map((s) => <option key={s}>{s}</option>)}</select>
        {!scope.nodeId && <select aria-label="Filter by component" className="w-full sm:min-w-0 sm:flex-1" value={part} onChange={(e) => setPart(e.target.value)}><option value="">All components</option>{parts.data.map((p) => <option key={p.id} value={p.id}>{p.title}</option>)}</select>}
      </div>
      {items.length === 0 ? <Empty>{feats.data.length ? 'No features match.' : 'No features yet. Type your first idea above and press + Add idea. You can add more detail later.'}</Empty> : (
        <div className="overflow-hidden rounded-xl border border-line bg-panel">
          {items.map((f) => (
            <Link key={f.id} to={`${scope.base}/features/${f.id}`} className="flex flex-wrap items-center justify-between gap-2 border-b border-line px-4 py-3 last:border-0 hover:bg-sunken">
              <div className={ideas?.get(f.id) ? 'min-w-0 grow basis-48 break-words' : 'min-w-0 break-words'}><div className="font-medium">{f.title || 'Untitled'}</div>
                <div className="text-xs text-muted">{parts.data!.find((p) => p.id === f.data.part_id)?.title ?? NO_COMPONENT}{numbers?.has(f.id) ? ` · Build order: ${numbers.get(f.id)}` : ''} · Priority: {f.data.priority || 'Not set'}</div>
                {ideas?.get(f.id) && <IdeaLine row={ideas.get(f.id)!} rejected={f.status === 'Rejected'} />}</div>
              <div className="flex items-center gap-2">{hasUnapprovedChanges(f) && <span className="text-xs text-warn">edits not approved</span>}<StatusBadge status={f.status} /></div>
            </Link>))}
        </div>)}
    </>
  );
}

/** Bold, italic and line breaks. Everything else in the brief is drawn as plain text. */
const spanText = (spans: Span[], breaks = false) => spans.map((s, i) => {
  let out: ReactNode = breaks ? s.text.split('\n').map((line, n) => <Fragment key={n}>{n > 0 && <br />}{line}</Fragment>) : s.text;
  if (s.italic) out = <em>{out}</em>;
  if (s.bold) out = <strong>{out}</strong>;
  return <Fragment key={i}>{out}</Fragment>;
});

const briefItems = (items: Item[]) => items.map((item, i) => (
  <li key={i} className={item.done === undefined ? undefined : 'list-none'}>
    {item.done !== undefined && <><span aria-hidden="true">{item.done ? '✓' : '☐'} </span><span className="sr-only">{item.done ? 'done' : 'not done'} </span></>}
    {spanText(item.spans, true)}
    {item.children.length > 0 && <ul className="list-disc space-y-1 pl-5">{briefItems(item.children)}</ul>}
  </li>));

/** The brief as a page to read. The text itself is not changed, and nothing in it becomes a link or markup. */
export function BriefPage({ markdown }: { markdown: string }) {
  return (
    <article className="space-y-3 break-words">
      {parseBrief(markdown).map((block, i) => {
        switch (block.type) {
          case 'heading': return block.level === 1
            ? <h3 key={i} className="text-lg font-semibold">{spanText(block.spans)}</h3>
            : <h4 key={i} className="pt-2 font-semibold">{spanText(block.spans)}</h4>;
          case 'note': return <div key={i} className="whitespace-pre-wrap rounded-lg border border-line bg-panel px-3 py-2 text-muted">{spanText(block.spans)}</div>;
          // Spaces are kept, so tables and fenced text stay lined up.
          case 'paragraph': return <p key={i} className="whitespace-pre-wrap">{spanText(block.spans)}</p>;
          case 'list': return block.ordered
            ? <ol key={i} start={block.start} className="list-decimal space-y-1 pl-6">{briefItems(block.items)}</ol>
            : <ul key={i} className="list-disc space-y-1 pl-5">{briefItems(block.items)}</ul>;
          case 'divider': return <hr key={i} className="border-line" />;
        }
      })}
    </article>
  );
}

function BriefPanel({ target, projectId }: { target: Entity; projectId: string }) {
  const [brief, setBrief] = useState<ShownBrief | null>(null);
  const [text, setText] = useState('');
  const [msg, setMsg] = useState(''); const [err, setErr] = useState('');
  const [kept, setKept] = useState(''); // the text as it was generated, opened or saved
  const form = useUnsaved(!!brief && text !== kept);
  const [busy, once] = useOnce();
  const [editing, setEditing] = useState(false);
  // Settings → Experimental → "Brief as a page". Off, or not known, the brief is the text box, as it always was.
  const exp = useAsync(() => api.experimental(), []);
  const asPage = exp.data?.brief_page === true;
  const show = (b: ShownBrief) => { setBrief(b); setText(b.markdown); setKept(b.markdown); setEditing(false); };
  const replacing = (go: () => void) => unsaved.leave({ by: 'replacing a form', form }, go);
  const saved = useAsync(() => api.list({ project: projectId, kind: 'brief' }), [projectId, msg]);
  const mine = (saved.data ?? []).filter((b) => b.data.source_id === target.id);
  const gen = () => once(async () => { setErr(''); setMsg(''); try { show(await api.brief(target.id)); } catch (x) { setErr((x as Error).message); } });
  const save = (approve: boolean) => once(async () => {
    setErr(''); setMsg('');
    try {
      const b = await api.create({ kind: 'brief', project_id: projectId, data: { name: `Brief: ${target.title} (${new Date().toLocaleDateString()})`, text, source_id: target.id, ...briefState(brief!) } });
      setKept(text);
      if (approve) await api.approve(b.id);
      setMsg(approve ? 'Brief approved and saved.' : 'Draft saved.');
    } catch (x) { setErr((x as Error).message); }
  });
  const download = () => downloadFile(new Blob([text], { type: 'text/markdown' }), markdownFileName('brief', target.title));
  return (
    <Card>
      <h2 className="font-semibold">Instructions for Claude Code</h2>
      <p className="mb-3 text-sm text-muted">Builds a brief from approved information only. Missing information is listed as questions. Nothing is filled in for you.</p>
      {!brief && <Button variant="primary" onClick={gen} disabled={busy}>{busy ? 'Making the brief…' : 'Generate brief'}</Button>}
      {brief && (
        <>
          <div className={cx('mb-2 rounded-lg px-3 py-2 text-sm', brief.complete ? 'bg-ok-soft text-ok' : 'bg-warn-soft text-warn')}>{briefSummary(brief)}</div>
          {brief.questions.length > 0 && <ul className="mb-2 list-disc break-words pl-5 text-sm">{brief.questions.map((q, i) => <li key={i}>{q}</li>)}</ul>}
          {asPage && !editing ? <BriefPage markdown={text} /> : (
            <>
              <label htmlFor="brief-text" className="mb-1 block text-sm font-medium">Preview (you can edit it before approving)</label>
              {/* On the page view the box appears because "Edit the text" was pressed, so the cursor goes there. */}
              <textarea id="brief-text" autoFocus={asPage} value={text} onChange={(e) => setText(e.target.value)} className="min-h-96 font-mono text-xs" />
            </>
          )}
          {asPage ? (
            <>
              {!editing && <div className="mt-4"><Button variant="primary" className="min-h-11 w-full sm:w-auto" onClick={() => save(true)} disabled={busy}>Approve this brief</Button></div>}
              <div className="mt-3 flex flex-wrap gap-2">
                <Button className="min-h-11" onClick={() => replacing(gen)} disabled={busy}>Regenerate (discards edits)</Button><CopyButton className="min-h-11" load={() => text}>Copy for Claude Code</CopyButton><Button className="min-h-11" onClick={download}>Download as a file</Button>
                <Button className="min-h-11" onClick={() => save(false)} disabled={busy}>Save draft</Button><Button className="min-h-11" onClick={() => setEditing(!editing)}>{editing ? 'Done editing' : 'Edit the text'}</Button>
              </div>
            </>
          ) : (
            <div className="mt-3 flex flex-wrap gap-2">
              <Button onClick={() => replacing(gen)} disabled={busy}>Regenerate (discards edits)</Button><CopyButton load={() => text}>Copy for Claude Code</CopyButton><Button onClick={download}>Download as a file</Button>
              <Button onClick={() => save(false)} disabled={busy}>Save draft</Button><Button variant="primary" onClick={() => save(true)} disabled={busy}>Approve this brief</Button>
            </div>
          )}
          {msg && <div className="mt-2 text-sm text-ok" role="status">{msg}</div>}
        </>
      )}
      {/* After the buttons of whichever step failed, not above a long preview. */}
      {err && <div role="alert" className="mt-2 text-bad">{err}</div>}
      {mine.length > 0 && (
        <div className="mt-4 border-t border-line pt-3"><div className="mb-1 text-sm font-medium">Saved briefs</div>
          <ul className="space-y-1 text-sm">{mine.map((b) => <li key={b.id} className="flex items-center justify-between gap-2"><span>{b.title} <StatusBadge status={b.status} /></span><Button variant="ghost" onClick={() => replacing(() => { show(openSavedBrief(b.data)); setMsg(''); setErr(''); })}>Open</Button></li>)}</ul></div>)}
    </Card>
  );
}

export function FeatureDetail() {
  const { project } = useProject();
  const scope = useScope();
  const { fid } = useParams();
  const nav = useNavigate();
  const f = useAsync(() => api.get(fid!), [fid]);
  const parts = useAsync(() => api.list({ project: project.id, kind: 'part' }), [project.id]);
  const tasks = useAsync(() => api.list({ project: project.id, kind: 'task' }), [project.id, f.data?.entity.updated_at]);
  const links = useAsync(() => api.links(project.id), [project.id, f.data?.entity.updated_at]);
  const all = useAsync(() => api.list({ project: project.id, kind: 'feature' }), [project.id]);
  const phases = useAsync(() => api.list({ project: project.id, kind: 'phase' }), [project.id]);
  // Read first (Settings → Experimental). Off, or not known, the page is the form, as it always was.
  const exp = useAsync(() => api.experimental(), []);
  // "Answers to your ideas": one request for the page, only while it is on.
  const ideas = useIdeas(project.id, exp.data?.idea_replies === true);
  const ideaAsk = useIdeaAsk(fid ?? '');
  const loc = useLocation();
  const reading = featureMode(exp.data?.read_first === true, loc.search) === 'read';
  const editingFirst = exp.data?.read_first === true && !reading;
  // Only the read page needs these two lists.
  const issues = useAsync(() => reading ? api.list({ project: project.id, kind: 'issue' }) : Promise.resolve(null), [project.id, reading, f.data?.entity.updated_at]);
  const pages = useAsync(() => reading ? api.list({ project: project.id, kind: 'page' }) : Promise.resolve(null), [project.id, reading]);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [newTask, setNewTask] = useState('');
  const [adding, addOnce] = useOnce();
  const [taskErr, setTaskErr] = useState('');
  const e = f.data?.entity;
  useUnsaved(!!newTask.trim(), undefined, undefined, addBoxQuestion('Add'));
  useEffect(() => { setNewTask(''); setTaskErr(''); }, [fid]); // a task name typed for one feature does not follow to the next
  useEffect(() => setHistoryOpen(false), [fid]);
  useFocusFlagged(editingFirst && !!e);
  const rel = useMemo(() => {
    if (!e) return { confirmed: [] as any[], possible: [] as any[] };
    const mk = (l: any) => ({ l, other: (all.data ?? []).find((x) => x.id === (l.from_id === e.id ? l.to_id : l.from_id)), dir: l.from_id === e.id ? 'out' : 'in' });
    const mine = (links.data ?? []).filter((l) => (l.from_id === e.id || l.to_id === e.id) && l.type !== 'phase_feature').map(mk).filter((x) => x.other);
    return { confirmed: mine.filter((x) => x.l.confirmed), possible: mine.filter((x) => !x.l.confirmed) };
  }, [e, links.data, all.data]);
  const deleted = f.errorStatus === 404;
  // Typed text stays on screen even if the feature was deleted somewhere else.
  if (deleted && !(e?.id === fid && unsaved.mustAsk({ by: 'leaving the app' }))) return (
    <LoadState error="This feature is not here any more. It may be in the Trash.">
      <div className="mt-2 flex flex-wrap gap-x-5">
        <Link className="inline-flex min-h-11 items-center text-accent underline" to={`${scope.base}/features`}>All features</Link>
        <Link className="inline-flex min-h-11 items-center text-accent underline" to="/trash">Trash</Link>
      </div>
    </LoadState>);
  // A failed refresh keeps the feature (and anything being typed) on screen.
  if (!e || e.id !== fid) return <LoadState error={f.error} onRetry={() => { for (const x of [f, parts, tasks, links, all, phases]) x.reload(); }} />;
  // Not known yet: drawing the form first would flash it and then replace it.
  if (!exp.data && !exp.error) return <LoadState error={null} />;
  // A card says "none" only once what it lists has arrived; until then it says Loading, or what went wrong.
  const waiting = (...ls: { data: unknown; error: string | null }[]) => ls.find((l) => !l.data);
  const cardState = (name: string, ls: { data: unknown; error: string | null; reload: () => void }[]) => {
    const w = waiting(...ls);
    if (!w) return null;
    return <LoadState error={w.error ? `Could not load the ${name}. Check your connection, then press Try again.` : null} onRetry={() => { for (const l of ls) l.reload(); }} />;
  };
  const tasksState = cardState('tasks', [tasks]);
  const relState = cardState('relationships', [links, all]);
  const roadmapState = cardState('roadmap', [links, phases]);
  const issuesState = cardState('issues', [issues]);
  const myTasks = (tasks.data ?? []).filter((t) => t.data.feature_id === e.id);
  const inPhases = (links.data ?? []).filter((l) => l.type === 'phase_feature' && l.from_id === e.id).map((l) => (phases.data ?? []).find((p) => p.id === l.to_id)).filter(Boolean) as Entity[];
  const addTask = () => addOnce(async () => {
    const name = newTask.trim();
    if (!name) return;
    setTaskErr('');
    try { await api.create({ kind: 'task', project_id: project.id, data: { name: newTask, feature_id: e.id, part_id: e.data.part_id ?? '' } }); setNewTask(''); tasks.reload(); }
    catch (x) {
      const why = (x as Error).message.replace(/([^.!?])$/, '$1.'); // some of the planner's reasons have no full stop
      setTaskErr(`Could not add the task “${name}”. ${why} The name is still in the box, so you can press Add again.`);
    }
  });
  const tasksCard = (
    <Card><h2 className="mb-2 font-semibold">Tasks</h2>
      {!e.approved ? <p className="text-sm text-muted">Tasks can be added after you approve this feature.</p> : (
        <>
          {tasksState ?? <ul className="mb-3 space-y-1">{myTasks.map((t) => <li key={t.id} className="flex items-center justify-between gap-2"><Link className="tap-link min-w-0 flex-1 wrap-anywhere text-accent underline" to={`${scope.base}/tasks?${OPENS.task}=${t.id}`}>{t.title || 'Untitled task'}</Link><StatusBadge status={t.status} /></li>)}{!myTasks.length && <li className="text-sm text-muted">No tasks yet.</li>}</ul>}
          <form className="flex gap-2" onSubmit={(ev) => { ev.preventDefault(); addTask(); }}>
            <input aria-label="New task name" placeholder="New task…" value={newTask} onChange={(ev) => setNewTask(ev.target.value)} /><Button disabled={adding}>Add</Button>
          </form>
          {taskErr && <div role="alert" className="mt-2 text-sm text-bad wrap-anywhere">{taskErr}</div>}
        </>)}
    </Card>);
  // Every row says how the two features relate and links the other one, whichever feature started it.
  const relationRow = (x: { l: { id: string; type: string }; other: Entity; dir: string }) => {
    const words = relationWords(x.l.type, x.dir === 'out' ? 'out' : 'in');
    return <li key={x.l.id} className="wrap-anywhere">{words.before} <Link className="text-accent underline" to={`${scope.base}/features/${x.other.id}`}>{x.other.title}</Link> {words.after}</li>;
  };
  // The read page lists only the confirmed relationships; the form page also lists the possible ones.
  const relationshipsCard = (
    <Card><h2 className="mb-2 font-semibold">Relationships</h2>
      {relState ?? <>
      <div className="text-xs font-medium text-muted">Confirmed</div>
      <ul className="mb-2 text-sm">{rel.confirmed.map((x) => relationRow(x))}{!rel.confirmed.length && <li className="text-muted">None confirmed.</li>}</ul>
      {!reading && <>
        <div className="text-xs font-medium text-muted">{POSSIBLE}</div>
        <ul className="text-sm">{rel.possible.map((x) => relationRow(x))}{!rel.possible.length && <li className="text-muted">None.</li>}</ul>
      </>}
      </>}
      <Link className="tap-link mt-2 block text-sm text-accent" to={`${scope.projectBase}/dependencies`}>Manage relationships</Link>
    </Card>);
  // Words typed there stay on screen until they are sent or dropped, even if the switch is turned off meanwhile.
  const ideaCard = (exp.data?.idea_replies === true || ideaAsk.text !== null) && <IdeaCard key={e.id} entity={e} row={ideas?.get(e.id)} ask={ideaAsk} onChanged={() => f.reload()} />;
  const heading = <PageHeader title={e.title || 'Untitled feature'}
    actions={<><ReportIssueButton partId={e.data.part_id ?? ''} featureId={e.id} label="Report an issue with this" />
      {reading && <LinkButton to={{ pathname: loc.pathname, search: '?edit=1' }} variant="primary">Edit</LinkButton>}
      {editingFirst && <LinkButton to={{ pathname: loc.pathname, search: '' }} variant="primary">Done</LinkButton>}
      <LinkButton to={`${scope.base}/features`} variant="ghost">← All features</LinkButton></>} />;

  if (reading) {
    const openIssues = (issues.data ?? []).filter((i) => i.data.feature_id === e.id && ISSUE_OPEN.includes(i.status));
    const hasDesign = !!e.data.part_id && (pages.data ?? []).some((p) => p.data.part_id === e.data.part_id);
    return (
      <>
        {heading}
        {deleted && <DeletedElsewhere what="feature" />}
        <div className="max-w-3xl space-y-4">
          {ideaCard}
          <ReadView entity={e} openIssues={openIssues.length} onChanged={() => f.reload()} compare={exp.data?.what_changed === true} parts={parts.data ?? undefined} />
          {tasksCard}
          <Card><h2 className="mb-2 font-semibold">Open issues</h2>
            {issuesState ?? (openIssues.length
              ? <ul className="space-y-1 text-sm">{openIssues.map((i) => <li key={i.id} className="flex flex-wrap items-center justify-between gap-2"><Link className="tap-link min-w-0 break-words text-accent underline" to={openUrl(i)}>{i.title || 'Untitled issue'}</Link><StatusBadge status={i.status} /></li>)}</ul>
              : <p className="text-sm text-muted">No open issues.</p>)}
          </Card>
          {hasDesign && <Link className="tap-link block text-sm text-accent underline" to={`${scope.projectBase}/n/${e.data.part_id}/design`}>Design</Link>}
          {relationshipsCard}
          <details className="rounded-xl border border-line bg-panel p-4" onToggle={(ev) => setHistoryOpen(ev.currentTarget.open)}>
            <summary className="cursor-pointer select-none font-semibold pointer-coarse:min-h-11">History</summary>
            {historyOpen && <FeatureHistory entity={e} projectId={project.id} revisions={f.data!.revisions} parts={parts} />}
          </details>
        </div>
      </>
    );
  }
  return (
    <>
      {heading}
      {deleted && <DeletedElsewhere what="feature" />}
      <div className="grid gap-4 lg:grid-cols-3">
        <div className="space-y-4 lg:col-span-2">
          {ideaCard}
          <Card>
            {!e.approved && <p className="mb-3 text-sm text-warn">Not approved yet. Press Approve below when the details are right.</p>}
            <EntityEditor key={e.id} entity={e} kind="feature" options={{ part: parts.data ?? [] }} onSaved={() => f.reload()} onDeleted={() => nav(`${scope.base}/features`)} />
          </Card>
          <BriefPanel target={e} projectId={project.id} />
        </div>
        <div className="space-y-4">
          {tasksCard}
          {relationshipsCard}
          <Card><h2 className="mb-2 font-semibold">Roadmap</h2>
            {roadmapState ?? (inPhases.length ? <ul>{inPhases.map((p) => <li key={p.id}>{p.title}</li>)}</ul> : <p className="text-sm text-muted">Not on the roadmap. Add it from the Roadmap page when you decide.</p>)}</Card>
          <Card><h2 className="mb-2 font-semibold">Approved versions</h2>
            <ApprovedVersions entity={e} revisions={f.data!.revisions} parts={parts} />
          </Card>
        </div>
      </div>
    </>
  );
}

type Step = { title: string; q: string; help: string; fields: string[] } | { review: true } | { approve: true };

const NOW_STEPS: Step[] = [
  { title: 'What do you want?', q: 'Describe the idea in your own words.', help: 'No technical terms needed. Your words are kept exactly as you write them.', fields: ['name', 'description'] },
  { title: 'Why do you want it?', q: 'What problem does it solve, or what would be better with it?', help: 'Skip it if you are not sure.', fields: ['problem'] },
  { title: 'Who should use it?', q: 'Who should be able to use this?', help: 'For example: only you, any visitor, logged-in customers.', fields: ['users'] },
  { title: 'How do you imagine it working?', q: 'Explain how you picture it behaving. Walk through it step by step if that helps.', help: 'There are no wrong answers. Rough is fine.', fields: ['behavior'] },
  { title: 'What should happen?', q: 'What result do you expect? Are there special situations to think about?', help: 'For example: what if nothing is found, what if two people do it at once.', fields: ['expected_result'] },
  { review: true }, { approve: true },
];
const FUTURE_STEPS: Step[] = [
  { title: 'What is the proposed functionality?', q: 'Describe the new idea in your own words.', help: 'Your words are kept exactly as written.', fields: ['name', 'description'] },
  { title: 'Why should it exist?', q: 'Why should it exist, and what problem does it solve?', help: '', fields: ['problem'] },
  { title: 'What might be affected?', q: 'Which existing parts of the application might be affected?', help: 'Say "not sure" if you do not know. That is a valid answer.', fields: ['affected'] },
  { title: 'Does it need something new?', q: 'Does it require something that does not currently exist?', help: '', fields: ['needs_new'] },
  { title: 'Could it change existing behaviour?', q: 'Could it change how existing functionality works?', help: '', fields: ['may_change'] },
  { title: 'Other decisions', q: 'What other decisions would need to be made first?', help: '', fields: ['decisions_needed'] },
  { title: 'Testing', q: 'How should it be tested?', help: 'How would you check that it works?', fields: ['testing_plan'] },
  { review: true }, { approve: true },
];

export function FeatureWizard({ future }: { future?: boolean }) {
  const { project } = useProject();
  const scope = useScope();
  const nav = useNavigate();
  const steps = future ? FUTURE_STEPS : NOW_STEPS;
  const parts = useAsync(() => api.list({ project: project.id, kind: 'part' }), [project.id]);
  const phases = useAsync(() => api.list({ project: project.id, kind: 'phase' }), [project.id]);
  const [step, setStep] = useState(0);
  const [entity, setEntity] = useState<Entity | null>(null);
  const [data, setData] = useState<Record<string, string>>(future ? { origin: 'Future feature planning' } : { origin: 'Guided creation' });
  const [flags, setFlags] = useState<Record<string, string>>({});
  const [part, setPart] = useState(scope.nodeId ?? ''); const [phase, setPhase] = useState('');
  const nameBox = useRef<HTMLInputElement>(null);
  const [busy, once] = useOnce();
  const [err, setErr] = useState(''); const [askReject, setAskReject] = useState(false);
  const [kept, setKept] = useState(false); // a Reject failed: the idea is saved, but not rejected
  // Set when the idea was changed somewhere else, until the next save works: what is newer, and what did not happen.
  const [moved, setMoved] = useState<{ nothing: string; lines: [string, string][]; clash: boolean } | null>(null);
  // What the planner already has, so leaving only asks when something here is not saved.
  const [stored, setStored] = useState(() => ({ data, flags, part }));
  const form = useUnsaved(hasChanges(stored.data, data) || hasChanges(stored.flags, flags) || part !== stored.part || !!phase);
  const leaveFor = (to: string) => { form.dirty = false; nav(to); };
  const s = steps[step];
  const F = KINDS.feature.fields;
  const label = (k: string) => F.find((f) => f.key === k)!.label;

  /**
   * The idea is not the version this screen last saved. Answers not saved yet stay; the others take the newer text, so
   * the next press cannot put the old text back. The newer text is listed beside the buttons.
   */
  function showNewer(shown: Entity, newer: Entity, nothing: string) {
    const d = rebase(shown.data, { ...shown.data, ...data, part_id: part }, newer.data);
    const fl = rebase(shown.flags, flags, newer.flags);
    const { part_id: newPart, ...answers } = d.values;
    const { part_id: savedPart = '', ...savedData } = newer.data;
    setData(answers); setPart(newPart); setFlags(fl.values); setEntity(newer);
    setStored({ data: savedData, flags: newer.flags, part: savedPart });
    const differs = (a: Record<string, string>, b: Record<string, string>) => F.filter((f) => (a[f.key] ?? '') !== (b[f.key] ?? ''));
    const text = (k: string) => {
      const v = newer.data[k] ?? '';
      if (k !== 'part_id') return v || '(now empty)';
      return v ? (parts.data ?? []).find((p) => p.id === v)?.title ?? 'a different component' : 'The whole project';
    };
    const lines: [string, string][] = differs(shown.data, newer.data).filter((f) => f.key !== 'original_input').map((f) => [f.label, text(f.key)]);
    for (const f of differs(shown.flags, newer.flags)) lines.push([f.label, newer.flags[f.key] ? 'now marked as unclear' : 'no longer marked as unclear']);
    if (shown.status !== newer.status) lines.push(['Status', newer.status]);
    if (shown.approved_at !== newer.approved_at) lines.push(['Approval', 'it was approved somewhere else']);
    setMoved({ nothing, lines, clash: d.clashed.length + fl.clashed.length > 0 });
  }

  async function persist(): Promise<Entity | null> {
    setErr('');
    try {
      const payload = { ...data, part_id: part };
      const fl = Object.fromEntries(F.map((f) => [f.key, flags[f.key] ?? null]).filter(([k, v]) => v || entity?.flags[k as string]));
      const e = entity ? await api.update(entity.id, { data: payload, flags: fl, if_updated_at: entity.updated_at }) : await api.create({ kind: 'feature', project_id: project.id, data: payload, flags: Object.fromEntries(Object.entries(flags).filter(([, v]) => v)) });
      setEntity(e); setStored({ data, flags, part }); setMoved(null); return e;
    } catch (x) {
      const newer = newerRecord(x);
      if (newer && entity) showNewer(entity, newer, 'nothing was saved, approved or rejected');
      else setErr((x as Error).message);
      return null;
    }
  }
  const next = () => once(async () => { if ('fields' in s && s.fields.includes('name') && !data.name?.trim()) { setErr('Give it a short name first. You can change it later.'); nameBox.current?.focus(); return; } if (await persist()) setStep(step + 1); });
  const keep = () => once(async () => { const e = await persist(); if (e) leaveFor(`${scope.base}/features/${e.id}`); });
  const approve = () => once(async () => {
    const e = await persist(); if (!e) return;
    try { const a = await api.approve(e.id, e.updated_at); if (phase) await api.addLink({ project_id: project.id, from_id: a.id, to_id: phase, type: 'phase_feature' }); leaveFor(`${scope.base}/features/${a.id}`); } catch (x) {
      const newer = newerRecord(x); // changed between the save above and the approval
      if (newer) showNewer(e, newer, 'nothing was approved'); else setErr((x as Error).message);
    }
  });
  const reject = () => once(async () => {
    setAskReject(false); setKept(false); // whatever happens next is said on the step behind the question
    const e = await persist(); if (!e) return;
    try { await api.setStatus(e.id, 'Rejected'); offerStatusUndo(e, 'Rejected'); leaveFor(`${scope.base}/features`); } catch (x) { setErr((x as Error).message); setKept(true); }
  });

  const answered = F.filter((f) => !f.hidden && (data[f.key] ?? '').trim());
  const asked = steps.flatMap((x) => ('fields' in x ? x.fields : []));
  const unclear = asked.filter((k) => !(data[k] ?? '').trim() || flags[k]);
  // The name of an idea already saved, then erased: "Save and finish later" is greyed out, so say why.
  const nameErased = !!entity && !data.name?.trim();
  const newerNotice = moved && (
    <div role="alert" className="mb-3 break-words rounded-lg bg-warn-soft px-3 py-2 text-sm text-warn">
      <p>This idea was changed somewhere else, so {moved.nothing}. What you typed and had not saved is still here.</p>
      {moved.lines.length > 0 && (<>
        <p className="mt-2 font-semibold">What is new:</p>
        <ul className="list-disc pl-5">{moved.lines.map(([name, value], i) => <li key={i} className="whitespace-pre-wrap">{name}: {value}</li>)}</ul>
      </>)}
      <p className="mt-2">{moved.clash ? 'You changed some of the same answers. Pressing the button again puts yours in place of the newer text.' : 'Read it, then press the button again.'}</p>
    </div>
  );

  return (
    <div className="mx-auto max-w-3xl">
      <PageHeader title={future ? 'Plan a future feature' : 'Describe a new feature'} help="Answer in your own words. You can save and stop at any time. Nothing becomes a requirement until you approve it at the end." />
      <div className="mb-3 flex gap-1" role="progressbar" aria-label="Progress" aria-valuemin={1} aria-valuemax={steps.length} aria-valuenow={step + 1} aria-valuetext={`Step ${step + 1} of ${steps.length}`}>{steps.map((_, i) => <div key={i} className={cx('h-1.5 flex-1 rounded-full', i <= step ? 'bg-accent' : 'bg-sunken')} />)}</div>
      <Card>
        {'fields' in s && (
          /* Enter in the one-line name box does what Next does. That works because no button here submits the form and
             no step has a second one-line box; in a bigger box Enter still starts a new line. */
          <form onSubmit={(e) => { e.preventDefault(); next(); }}>
            <div className="text-xs text-muted">Step {step + 1} of {steps.length}</div>
            <h2 className="text-lg font-semibold">{s.title}</h2>
            <p className="mb-1">{s.q}</p><p className="mb-3 text-sm text-muted">{s.help}</p>
            {s.fields.map((k) => (
              <div key={k} className="mb-3">
                {s.fields.length > 1 && <label htmlFor={k} className="mb-1 block font-medium">{k === 'name' ? 'Short name' : 'Your description'}</label>}
                {F.find((f) => f.key === k)!.type === 'text'
                  ? <input id={k} ref={k === 'name' ? nameBox : undefined} autoFocus value={data[k] ?? ''} aria-invalid={(k === 'name' && nameErased) || undefined} aria-describedby={k === 'name' && nameErased ? 'name-need' : undefined} onChange={(e) => { if (k === 'name') setErr(''); setData({ ...data, [k]: e.target.value }); }} />
                  : <textarea id={k} value={data[k] ?? ''} onChange={(e) => setData({ ...data, [k]: e.target.value })} />}
                {k === 'name' && nameErased && <p id="name-need" className="mt-1 text-sm text-bad">Give the feature a name.</p>}
                {k !== 'name' && <label className="mt-1 flex items-center gap-1 text-xs text-muted"><input type="checkbox" className="!w-auto" checked={flags[k] === 'clarify'} onChange={(e) => setFlags({ ...flags, [k]: e.target.checked ? 'clarify' : '' })} /> I am not sure about this yet</label>}
              </div>))}
            {step === 0 && !future && (
              <div className="mb-3"><label htmlFor="part" className="mb-1 block font-medium">Which component is it for? (optional)</label>
                <select id="part" value={part} onChange={(e) => setPart(e.target.value)}><option value="">{NO_COMPONENT}</option>{(parts.data ?? []).map((p) => <option key={p.id} value={p.id}>{p.title}</option>)}</select></div>)}
            {err && <div role="alert" className="mb-2 text-bad">{err}</div>}
            {newerNotice}
            <div className="flex flex-wrap gap-2">
              {step > 0 && <Button type="button" disabled={busy} onClick={() => setStep(step - 1)}>Back</Button>}
              <Button type="button" variant="primary" onClick={next} disabled={busy}>{step === 0 || (data[s.fields[s.fields.length - 1]] ?? '').trim() ? 'Next' : 'Skip for now'}</Button>
              <Button type="button" variant="ghost" disabled={busy || !data.name?.trim()} aria-describedby={nameErased && s.fields.includes('name') ? 'name-need' : undefined} onClick={keep}>Save and finish later</Button>
            </div>
          </form>
        )}
        {'review' in s && (
          <>
            <h2 className="text-lg font-semibold">Review</h2>
            <p className="mb-3 text-sm text-muted">Here is everything you told me, sorted. Nothing has been added by the planner.</p>
            <div className="grid gap-3 md:grid-cols-2">
              <div className="rounded-lg bg-sunken p-3"><div className="mb-1 text-xs font-semibold text-muted">What you requested (your words)</div><p className="whitespace-pre-wrap">{entity?.data.original_input || data.description || <em className="text-muted">Nothing yet</em>}</p></div>
              <div className="rounded-lg bg-sunken p-3"><div className="mb-1 text-xs font-semibold text-muted">What is understood (your answers, organised)</div>
                <ul className="space-y-1">{answered.filter((f) => !['original_input', 'name'].includes(f.key)).map((f) => <li key={f.key}><span className="text-muted">{f.label}:</span> <span className="whitespace-pre-wrap">{data[f.key]}</span></li>)}{!answered.length && <li className="text-muted">Nothing yet.</li>}</ul></div>
              <div className="rounded-lg bg-warn-soft p-3 text-warn"><div className="mb-1 text-xs font-semibold">What is still unclear</div>
                <ul>{unclear.map((k) => <li key={k}>{label(k)}{flags[k] ? ' (you marked it unsure)' : ' (not answered)'}</li>)}{!unclear.length && <li>Nothing marked as unclear.</li>}</ul></div>
            </div>
            <div className="mt-4 flex gap-2"><Button onClick={() => setStep(0)}>Edit my answers</Button><Button variant="primary" onClick={() => setStep(step + 1)}>Continue to approval</Button></div>
          </>
        )}
        {'approve' in s && (
          <>
            <h2 className="text-lg font-semibold">Approval</h2>
            <p className="mb-3">If you approve, this becomes an <strong>approved feature</strong> and its text can be used as instructions for Claude Code. If you do not, it stays an idea.</p>
            {unclear.length > 0 && <p className="mb-3 rounded-lg bg-warn-soft px-3 py-2 text-sm text-warn">{unclearSummary(unclear.length)} You can still approve. They will appear as "Questions Before Implementation" in any brief.</p>}
            {future && (
              <div className="mb-3"><label htmlFor="phase" className="mb-1 block font-medium">Add it to the roadmap? (only if you want to)</label>
                <select id="phase" value={phase} onChange={(e) => setPhase(e.target.value)}><option value="">No. Keep it off the roadmap for now</option>{(phases.data ?? []).map((p) => <option key={p.id} value={p.id}>{p.title}</option>)}</select></div>)}
            {err && <div role="alert" className="mb-2 text-bad">{err}</div>}
            {kept && <p className="mb-2 text-sm text-bad">Your idea is saved, but it was not rejected. Press Reject to try again.</p>}
            {newerNotice}
            <div className="flex flex-wrap gap-2">
              <Button variant="primary" onClick={approve} disabled={busy}>Approve</Button>
              <Button onClick={() => setStep(0)}>Edit</Button>
              <Button onClick={keep} disabled={busy}>Save as an idea for later</Button>
              <Button variant="danger" onClick={() => setAskReject(true)} disabled={busy}>Reject</Button>
            </div>
          </>
        )}
      </Card>
      {askReject && <Confirm danger title="Reject this idea?" confirmLabel="Reject" body="It is kept and marked Rejected, so you can still see it later. Nothing is deleted."
        onConfirm={reject} onCancel={() => setAskReject(false)} />}
    </div>
  );
}
