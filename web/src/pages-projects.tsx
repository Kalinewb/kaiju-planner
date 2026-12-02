import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { KINDS, hasUnapprovedChanges } from '../../shared/schema.ts';
import type { Entity } from '../../shared/schema.ts';
import { api } from './api.ts';
import type { AttentionItem, Summary } from './api.ts';
import { Button, Card, Empty, FeatureBar, LinkButton, LoadState, PageHeader, StatusBadge, cx, fmtDate, fmtDay, useAsync, useUnsaved } from './ui.tsx';
import { EntityEditor } from './EntityEditor.tsx';
import { useProject } from './App.tsx';
import { StatusControl } from './status.tsx';
import { buildTree, nodeStats, pathTo } from '../../shared/tree.ts';
import { progressText } from '../../shared/progress.ts';
import { TypeBadge } from './ui.tsx';
import { QuickAdd } from './quickadd.tsx';
import { historyEntries } from './history-view.ts';
import { openUrl } from './item-url.ts';
import { DecideRow, needsPath } from './needs.tsx';
import { ChatWaitingLine } from './chat.tsx';

function Stat({ label, value, hint }: { label: string; value: number | string; hint?: string }) {
  return <div><div className="text-xl font-semibold">{value}</div><div className="text-xs text-muted">{label}</div>{hint && <div className="mt-1 text-xs text-warn">{hint}</div>}</div>;
}

function ProjectCard({ p, s }: { p: Entity; s: Summary }) {
  return (
    <Link to={`/p/${p.id}`} className="block">
      <Card className="h-full transition-colors hover:border-accent">
        <div className="flex items-start justify-between gap-2"><h2 className="font-semibold">{p.title}</h2><StatusBadge status={p.status} /></div>
        <p className="mt-1 line-clamp-2 text-muted">{p.data.description || 'No description yet.'}</p>
        <div className="mt-3">{s.features > 0 && <FeatureBar stats={s} />}<div className="mt-1 text-xs text-muted">{progressText(s.featuresCompleted, s.features)}</div></div>
        <div className={cx('mt-3 grid gap-2', s.featuresAwaitingApproval > 0 ? 'grid-cols-4' : 'grid-cols-3')}>
          <Stat label="Features" value={s.features} />{s.featuresAwaitingApproval > 0 && <Stat label="Need your OK" value={s.featuresAwaitingApproval} />}<Stat label="Done" value={s.featuresCompleted} /><Stat label="Open issues" value={s.issuesOpen} />
        </div>
      </Card>
    </Link>
  );
}

export function Overview() {
  const ov = useAsync(() => api.overview(), []);
  const recent = useAsync(() => api.recent(), []);
  if (!ov.data) return <LoadState error={ov.error} onRetry={() => { ov.reload(); recent.reload(); }} />;
  return (
    <>
      <PageHeader title="Overview" help="Where every project stands. Everything here comes from what you entered." actions={<LinkButton to="/projects/new" variant="primary">New project</LinkButton>} />
      {ov.data.length === 0 ? <Empty>No projects yet. Create your first one. You can answer as much or as little as you like.</Empty> : (
        <>
          {(() => {
            const waiting = ov.data.reduce((n, x) => n + x.summary.featuresAwaitingApproval, 0); const building = ov.data.reduce((n, x) => n + x.summary.featuresInDevelopment, 0);
            return (
              <div className={cx('mb-6 grid gap-3', waiting > 0 ? 'grid-cols-2 md:grid-cols-4' : 'grid-cols-1 sm:grid-cols-3')}>
                {waiting > 0 && <Card><Stat label="Features waiting for your OK" value={waiting} hint="Approve them in each project's Needs you" /></Card>}
                <Card><Stat label="Features being built or tested" value={building} hint={!building && waiting ? 'Nothing can be marked as being built until you approve it' : undefined} /></Card>
                <Card><Stat label="Features done" value={ov.data.reduce((n, x) => n + x.summary.featuresCompleted, 0)} /></Card>
                <Card><Stat label="Open issues" value={ov.data.reduce((n, x) => n + x.summary.issuesOpen, 0)} /></Card>
              </div>);
          })()}
          <div className="grid gap-4 md:grid-cols-2">{ov.data.map(({ project, summary }) => <ProjectCard key={project.id} p={project} s={summary} />)}</div>
        </>
      )}
      <h2 className="mb-2 mt-8 font-semibold">Recent activity</h2>
      <Card>{recent.data?.length ? <ul className="divide-y divide-line">{historyEntries(recent.data).slice(0, 10).map((h) => <li key={h.id} className="flex justify-between gap-3 py-1.5"><span className="min-w-0 wrap-anywhere">{h.text}</span><span className="shrink-0 text-xs text-muted">{h.count > 1 ? 'latest ' : ''}{fmtDate(h.at)}</span></li>)}</ul> : <span className="text-muted">Nothing yet.</span>}</Card>
    </>
  );
}

/** With this many projects or more, a search box is worth showing. */
export const SEARCH_FROM = 5;

/** The projects whose title or description contains `q`, ignoring capitals. An empty `q` keeps them all. */
export function matchProjects<T extends { project: { title: string; data: Record<string, string> } }>(list: T[], q: string): T[] {
  return list.filter((x) => !q || (x.project.title + x.project.data.description).toLowerCase().includes(q.toLowerCase()));
}

export function Projects() {
  const ov = useAsync(() => api.overview(), []);
  const nav = useNavigate();
  const [q, setQ] = useState('');
  const items = matchProjects(ov.data ?? [], q);
  return (
    <>
      <PageHeader title="My projects" actions={<LinkButton to="/projects/new" variant="primary">New project</LinkButton>} />
      <input aria-label="Search projects" placeholder="Search projects…" value={q} onChange={(e) => setQ(e.target.value)} className="mb-4 max-w-sm" />
      {!ov.data ? <LoadState error={ov.error} onRetry={ov.reload} />
        : ov.data.length === 0 && !q ? <Empty><p className="mb-3">You have no projects yet. Start one for the thing you want to build.</p><Button variant="primary" className="min-h-11" onClick={() => nav('/projects/new')}>New project</Button></Empty>
        : items.length === 0 ? <Empty>No projects found.</Empty>
        : <div className="grid gap-4 md:grid-cols-2">{items.map(({ project, summary }) => <ProjectCard key={project.id} p={project} s={summary} />)}</div>}
    </>
  );
}

const STEPS: { q: string; help: string; keys: string[] }[] = [
  { q: 'What is the name of the project?', help: 'A working name is fine. You can change it later.', keys: ['name'] },
  { q: 'What do you want to build?', help: 'Describe it in your own words.', keys: ['description'] },
  { q: 'What problem should it solve?', help: 'Skip this if you are not sure yet.', keys: ['problem'] },
  { q: 'Who is it intended for?', help: 'Yourself, customers, a team, anyone?', keys: ['users'] },
  { q: 'What do you want the application to accomplish?', help: 'One goal per line.', keys: ['objectives'] },
  { q: 'Do you have any specific ideas about functionality?', help: 'Anything it should be able to do. Rough is fine.', keys: ['core_functionality'] },
  { q: 'Are there any known limitations?', help: 'Budget, time, devices, rules, skills. Anything that limits the project.', keys: ['constraints'] },
];

export function NewProject() {
  const nav = useNavigate();
  const [step, setStep] = useState(0);
  const [data, setData] = useState<Record<string, string>>({});
  const [err, setErr] = useState('');
  const form = useUnsaved(Object.values(data).some((v) => v.trim()));
  const s = STEPS[step];
  const field = (k: string) => KINDS.project.fields.find((f) => f.key === k)!;
  async function finish() {
    try { const p = await api.create({ kind: 'project', data }); form.dirty = false; nav(`/p/${p.id}/definition`); } catch (x) { setErr((x as Error).message); }
  }
  return (
    <div className="mx-auto max-w-2xl">
      <PageHeader title="New project" help="Answer what you can. Every question except the name can be skipped, and you can finish any time. Nothing is approved until you approve it." />
      <Card>
        <div className="mb-1 text-xs text-muted">Question {step + 1} of {STEPS.length}</div>
        <label htmlFor="q" className="text-lg font-semibold">{s.q}</label>
        <p className="mb-3 text-muted">{s.help}</p>
        {field(s.keys[0]).type === 'text'
          ? <input id="q" autoFocus value={data[s.keys[0]] ?? ''} onChange={(e) => setData({ ...data, [s.keys[0]]: e.target.value })} />
          : <textarea id="q" autoFocus value={data[s.keys[0]] ?? ''} onChange={(e) => setData({ ...data, [s.keys[0]]: e.target.value })} />}
        {err && <div role="alert" className="mt-3 text-bad">{err}</div>}
        <div className="mt-5 flex flex-wrap gap-2">
          {step > 0 && <Button onClick={() => setStep(step - 1)}>Back</Button>}
          {step < STEPS.length - 1 && <Button variant="primary" onClick={() => setStep(step + 1)} disabled={step === 0 && !data.name?.trim()}>{(data[s.keys[0]] ?? '').trim() ? 'Next' : 'Skip for now'}</Button>}
          {step === STEPS.length - 1 && <Button variant="primary" onClick={finish} disabled={!data.name?.trim()}>Finish and review</Button>}
          {step > 0 && step < STEPS.length - 1 && <Button variant="ghost" onClick={finish} disabled={!data.name?.trim()}>Save and finish later</Button>}
        </div>
      </Card>
    </div>
  );
}

/** The Dashboard's copy of "Decisions and questions": the same rows and count as Needs you. */
export function QuestionsCard({ pid, items, where, chatWaiting = 0 }: { pid: string; items: AttentionItem[]; where: (partId: string) => string; chatWaiting?: number }) {
  return (
    <Card className="min-w-0 !p-0">
      <div className="flex flex-wrap items-center justify-between gap-x-2 px-4 pt-3">
        <h2 className="font-semibold">Decisions and questions <span className="text-muted">({items.length})</span></h2>
        <Link className="tap-link text-sm text-accent" to={`/p/${pid}/needs`}>Open Needs you</Link>
      </div>
      {chatWaiting > 0 && <div className="px-4 pt-2"><ChatWaitingLine pid={pid} count={chatWaiting} /></div>}
      {items.length === 0 ? <p className="px-4 pb-4 pt-2 text-muted">Nothing is waiting on a decision.</p>
        : <ul className="divide-y divide-line">{items.map((d) => <DecideRow key={d.id + d.why} d={d} to={needsPath(pid, d)} where={where} />)}</ul>}
    </Card>
  );
}

/** A card for each top-level part of a project, with what is inside it. The Dashboard and the Project page both show it. */
export function StructureCards({ pid, parts, feats, tasks, title = 'Structure', emptyText }: { pid: string; parts: Entity[]; feats: Entity[]; tasks: Entity[]; title?: string; emptyText?: string }) {
  if (!parts.length) return emptyText ? <Card className="mb-4"><h2 className="mb-1 font-semibold">{title}</h2><p className="text-muted">{emptyText}</p></Card> : null;
  return (
    <Card className="mb-4">
      <div className="mb-2 flex items-center justify-between"><h2 className="font-semibold">{title}</h2><Link className="tap-link text-sm text-accent" to={`/p/${pid}/structure`}>Open full structure</Link></div>
      <div className="grid gap-2 md:grid-cols-2">
        {buildTree(parts).map((n) => { const st = nodeStats(parts, feats, tasks, n.part.id, true); return (
          <Link key={n.part.id} to={`/p/${pid}/n/${n.part.id}`} className="rounded-lg border border-line p-3 hover:border-accent">
            <div className="flex items-center gap-2"><TypeBadge type={n.part.data.type} /><span className="font-medium">{n.part.title}</span></div>
            <div className="mt-1 text-xs text-muted">{st.features} features · {st.tasksOpen} open tasks{n.children.length ? ` · ${n.children.length} inside` : ''}</div>
            <div className="mt-2"><FeatureBar stats={st} /></div>
          </Link>); })}
      </div>
    </Card>
  );
}

export function ProjectDashboard() {
  const { project, reload } = useProject();
  const sum = useAsync(() => api.summary(project.id), [project.id]);
  const phases = useAsync(() => api.list({ project: project.id, kind: 'phase' }), [project.id]);
  const feats = useAsync(() => api.list({ project: project.id, kind: 'feature' }), [project.id]);
  const tasks = useAsync(() => api.list({ project: project.id, kind: 'task' }), [project.id]);
  const parts = useAsync(() => api.list({ project: project.id, kind: 'part' }), [project.id]);
  if (!sum.data || !phases.data || !feats.data || !tasks.data || !parts.data) return <LoadState error={sum.error ?? phases.error ?? feats.error ?? tasks.error ?? parts.error} onRetry={() => { for (const x of [sum, phases, feats, tasks, parts]) x.reload(); }} />;
  const s = sum.data;
  const issuesOpen = s.issuesOpen;
  const today = new Date().toISOString().slice(0, 10);
  const upcoming = (phases.data ?? []).filter((p) => p.data.end && p.data.end >= today && p.status !== 'Completed');
  const attention = {
    inDev: (feats.data ?? []).filter((f) => f.status === 'In development'),
    noTasks: (feats.data ?? []).filter((f) => f.approved && !['Completed', 'Rejected', 'On hold'].includes(f.status) && !(tasks.data ?? []).some((t) => t.data.feature_id === f.id)),
    inProgress: (tasks.data ?? []).filter((t) => t.status === 'In progress'),
  };
  return (
    <>
      <PageHeader title={project.title} help={project.data.vision || project.data.description || 'No description yet. Add one in Project definition.'}
        actions={<StatusControl entity={project} label={false} onChanged={() => reload()} />} />
      {!project.approved && <div className="mb-4 rounded-lg bg-warn-soft px-3 py-2 text-warn">The project definition has not been approved yet. <Link className="underline" to={`/p/${project.id}/definition`}>Review it</Link></div>}
      {project.approved && hasUnapprovedChanges(project) && <div className="mb-4 rounded-lg bg-warn-soft px-3 py-2 text-warn">The project definition has edits you have not approved. <Link className="underline" to={`/p/${project.id}/definition`}>Review them</Link></div>}
      <QuickAdd className="mb-4" />
      <Card className="mb-4">
        <p className="mb-1"><span className="font-medium">{progressText(s.featuresCompleted, s.features)}</span> · <Link className="text-accent" to={`/p/${project.id}/issues`}>{issuesOpen} open issue{issuesOpen === 1 ? '' : 's'}</Link></p>
        {s.features > 0 && <FeatureBar stats={s} />}
      </Card>
      <p className="mb-4 text-sm text-muted">{s.parts} component{s.parts === 1 ? '' : 's'} · {s.features} feature{s.features === 1 ? '' : 's'} ({s.featuresCompleted} completed, {s.featuresInDevelopment} in development, {s.featuresPlanned} approved or planned, {s.featuresIdeas} still ideas) · {s.tasksOpen} open task{s.tasksOpen === 1 ? '' : 's'}</p>
      <StructureCards pid={project.id} parts={parts.data} feats={feats.data ?? []} tasks={tasks.data ?? []} />
      <div className="grid gap-4 md:grid-cols-2">
        <QuestionsCard pid={project.id} items={s.questions} chatWaiting={s.chat_waiting?.length ?? 0} where={(id) => (id ? pathTo(parts.data ?? [], id).map((x) => x.title).join(' › ') : '')} />
        <Card><h2 className="mb-2 font-semibold">Work in progress</h2>
          <p className="mb-2 text-xs text-muted">Taken from your own data. Nothing here is a recommendation.</p>
          <ul className="space-y-1">
            {attention.inDev.map((f) => <li key={f.id}>In development: <Link className="tap-link text-accent" to={`/p/${project.id}/features/${f.id}`}>{f.title}</Link></li>)}
            {attention.inProgress.map((t) => <li key={t.id}>Task in progress: <Link className="tap-link text-accent" to={openUrl(t)}>{t.title}</Link></li>)}
            {attention.noTasks.map((f) => <li key={f.id}>Approved, no tasks yet: <Link className="tap-link text-accent" to={`/p/${project.id}/features/${f.id}`}>{f.title}</Link></li>)}
            {!attention.inDev.length && !attention.inProgress.length && !attention.noTasks.length && <li className="text-muted">Nothing right now.</li>}
          </ul>
        </Card>
        <Card><h2 className="mb-2 font-semibold">Upcoming milestones</h2>
          {upcoming.length ? <ul>{upcoming.map((p) => <li key={p.id} className="wrap-anywhere"><Link className="tap-link text-accent" to={openUrl(p)}>{p.title}</Link>: ends {fmtDay(p.data.end)}</li>)}</ul> : <p className="text-muted">No dates entered. Dates only appear when you add them to a roadmap phase.</p>}
        </Card>
        <Card><h2 className="mb-2 font-semibold">Recent activity</h2>
          {s.recent.length ? <ul className="space-y-1">{historyEntries(s.recent).map((h) => <li key={h.id} className="wrap-anywhere">{h.text} <span className="text-xs text-muted">{h.count > 1 ? 'latest ' : ''}{fmtDate(h.at)}</span></li>)}</ul> : <p className="text-muted">Nothing yet.</p>}
        </Card>
      </div>
    </>
  );
}

export function Definition() {
  const { project, reload } = useProject();
  const answered = KINDS.project.fields.filter((f) => (project.data[f.key] ?? '').trim()).length;
  return (
    <>
      <PageHeader title="Project definition" help="The foundation of the project. Leave anything you do not know yet empty. It will show as 'Not answered yet'." />
      <Card className="mb-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div><span className="font-medium">{answered} of {KINDS.project.fields.length} questions answered.</span>{' '}
            {project.approved ? <span className="text-ok">Approved {fmtDate(project.approved_at)}.</span> : <span className="text-warn">Not approved yet.</span>}</div>
        </div>
        <p className="mt-1 text-sm text-muted">Review your answers below, then press Approve when they are right. Only approved information is passed to Claude Code as instructions.</p>
      </Card>
      <Card><EntityEditor key={project.id} entity={project} kind="project" onSaved={() => reload()} onDeleted={() => { location.href = '/projects'; }} /></Card>
    </>
  );
}
