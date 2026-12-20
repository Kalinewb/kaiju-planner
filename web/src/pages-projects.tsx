import { useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { KINDS, hasUnapprovedChanges } from '../../shared/schema.ts';
import type { Entity } from '../../shared/schema.ts';
import { api } from './api.ts';
import type { AttentionItem, Summary } from './api.ts';
import { Button, Card, Empty, FeatureBar, LinkButton, LoadState, PageHeader, cx, fmtDate, fmtDay, useAsync, useOnce, useUnsaved } from './ui.tsx';
import { newProjectQuestion } from './unsaved.ts';
import { EntityEditor } from './EntityEditor.tsx';
import { useProject } from './App.tsx';
import { StatusControl } from './status.tsx';
import { buildTree, nodeStats, pathTo } from '../../shared/tree.ts';
import { progressText } from '../../shared/progress.ts';
import { TypeBadge } from './ui.tsx';
import { QuickAdd } from './quickadd.tsx';
import { ProjectCard, RecentActivity, Stat } from './overview.tsx';
import { openUrl } from './item-url.ts';
import { DecideRow, needsPath } from './needs.tsx';
import { ChatWaitingLine } from './chat.tsx';
import { componentCounts } from './plural.ts';
import { localDay, milestones } from '../../shared/milestones.ts';
import { NextStepCard } from './next-step-card.tsx';

export { Overview } from './overview.tsx';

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
  const box = useRef<HTMLInputElement>(null);
  const items = matchProjects(ov.data ?? [], q);
  // A typed search keeps the box, so it never vanishes under the typing.
  const search = (ov.data?.length ?? 0) >= SEARCH_FROM || q !== '';
  return (
    <>
      <PageHeader title="My projects" actions={<LinkButton to="/projects/new" variant="primary">New project</LinkButton>} />
      {search && <input ref={box} aria-label="Search projects" placeholder="Search projects…" value={q} onChange={(e) => setQ(e.target.value)} className="mb-4 min-h-11 max-w-sm" />}
      {!ov.data ? <LoadState error={ov.error} onRetry={ov.reload} />
        : ov.data.length === 0 && !q ? <Empty><p className="mb-3">You have no projects yet. Start one for the thing you want to build.</p><Button variant="primary" className="min-h-11" onClick={() => nav('/projects/new')}>New project</Button></Empty>
        : items.length === 0 ? <Empty><p className="mb-3 wrap-anywhere">No projects match “{q}”.</p><Button className="min-h-11" onClick={() => { setQ(''); box.current?.focus(); }}>Clear search</Button></Empty>
        : <div className="grid gap-4 md:grid-cols-2">{items.map(({ project, summary }) => <ProjectCard key={project.id} p={project} s={summary} />)}</div>}
    </>
  );
}

/**
 * Everything under the Overview's heading. With `oneList` on and enough projects, a search box narrows the cards.
 * The totals always count every project.
 */
export function OverviewBody({ items, recent, oneList, q, setQ }: { items: { project: Entity; summary: Summary }[]; recent: ReactNode; oneList: boolean; q: string; setQ: (q: string) => void }) {
  const box = useRef<HTMLInputElement>(null);
  const search = oneList && items.length >= SEARCH_FROM;
  const shown = search ? matchProjects(items, q) : items;
  const waiting = items.reduce((n, x) => n + x.summary.featuresAwaitingApproval, 0);
  const building = items.reduce((n, x) => n + x.summary.featuresInDevelopment, 0);
  return (
    <>
      <div className={cx('mb-6 grid gap-3', waiting > 0 ? 'grid-cols-2 md:grid-cols-4' : 'grid-cols-1 sm:grid-cols-3')}>
        {waiting > 0 && <Card><Stat label="Features waiting for your OK" value={waiting} hint="Approve them in each project's Needs you" /></Card>}
        <Card><Stat label="Features being built or tested" value={building} hint={!building && waiting ? 'Nothing can be marked as being built until you approve it' : undefined} /></Card>
        <Card><Stat label="Features done" value={items.reduce((n, x) => n + x.summary.featuresCompleted, 0)} /></Card>
        <Card><Stat label="Open issues" value={items.reduce((n, x) => n + x.summary.issuesOpen, 0)} /></Card>
      </div>
      {search && <input ref={box} aria-label="Search projects" placeholder="Search projects…" value={q} onChange={(e) => setQ(e.target.value)} className="mb-4 min-h-11 max-w-sm" />}
      {shown.length === 0
        ? <Empty><p className="mb-3 wrap-anywhere">No projects match "{q}".</p><Button className="min-h-11" onClick={() => { setQ(''); box.current?.focus(); }}>Clear search</Button></Empty>
        : <div className="grid gap-4 md:grid-cols-2">{shown.map(({ project, summary }) => <ProjectCard key={project.id} p={project} s={summary} />)}</div>}
      <h2 className="mb-2 mt-8 font-semibold">Recent activity</h2>
      <Card>{recent}</Card>
    </>
  );
}

/** What the Overview shows before there is a project. */
export function FirstRun() {
  return (
    <Card className="max-w-2xl">
      <p className="mb-4">Kaiju Planner is where you plan what you build with Claude Code, and nothing is used as instructions until you approve it.</p>
      <ol className="list-decimal space-y-4 pl-5">
        <li>
          <p className="mb-2">Say what you want to build; only the name is required.</p>
          <LinkButton to="/projects/new" variant="primary" className="min-h-11">Start your first project</LinkButton>
        </li>
        <li>Once you have a project, add ideas, issues and tasks whenever they come to you with Quick add.</li>
        <li>Connect Claude Code so it can read your plans, using <Link className="tap-link text-accent underline" to="/settings">Settings</Link>.</li>
      </ol>
    </Card>
  );
}

/** The guided questions. The Project definition page counts the same ones; the project's other fields are optional. */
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
  const box = useRef<HTMLInputElement & HTMLTextAreaElement>(null);
  const [busy, once] = useOnce();
  const s = STEPS[step];
  const last = step === STEPS.length - 1;
  const form = useUnsaved(Object.values(data).some((v) => v.trim()), undefined, undefined, newProjectQuestion(step, last, !!data.name?.trim()));
  const field = (k: string) => KINDS.project.fields.find((f) => f.key === k)!;
  const finish = () => once(async () => {
    setErr('');
    try { const p = await api.create({ kind: 'project', data }); form.dirty = false; nav(`/p/${p.id}/definition`); } catch (x) { setErr((x as Error).message); }
  });
  function next() {
    if (step === 0 && !data.name?.trim()) { setErr('Give it a short name first. You can change it later.'); box.current?.focus(); return; }
    setErr(''); setStep(step + 1);
  }
  return (
    <div className="mx-auto max-w-2xl">
      <PageHeader title="New project" help="Answer what you can. Every question except the name can be skipped, and you can finish any time. Nothing is approved until you approve it." />
      <Card>
        {/* Enter in a one-line box does what the main button does. That works because no button here submits the form
            and no step has a second one-line box; in a bigger box Enter still starts a new line. */}
        <form onSubmit={(e) => { e.preventDefault(); if (last) finish(); else next(); }}>
          <div className="mb-1 text-xs text-muted">Question {step + 1} of {STEPS.length}</div>
          <label htmlFor="q" className="text-lg font-semibold">{s.q}</label>
          <p className="mb-3 text-muted">{s.help}</p>
          {field(s.keys[0]).type === 'text'
            ? <input id="q" ref={box} autoFocus value={data[s.keys[0]] ?? ''} onChange={(e) => { setErr(''); setData({ ...data, [s.keys[0]]: e.target.value }); }} />
            : <textarea id="q" autoFocus value={data[s.keys[0]] ?? ''} onChange={(e) => setData({ ...data, [s.keys[0]]: e.target.value })} />}
          {err && <div role="alert" className="mt-3 text-bad">{err}</div>}
          <div className="mt-5 flex flex-wrap gap-2">
            {step > 0 && <Button type="button" disabled={busy} onClick={() => { setErr(''); setStep(step - 1); }}>Back</Button>}
            {!last && <Button type="button" variant="primary" onClick={next} disabled={busy} aria-disabled={step === 0 && !data.name?.trim()} className={step === 0 && !data.name?.trim() ? 'opacity-50' : undefined}>{step === 0 || (data[s.keys[0]] ?? '').trim() ? 'Next' : 'Skip for now'}</Button>}
            {last && <Button type="button" variant="primary" onClick={finish} disabled={busy || !data.name?.trim()}>Finish and review</Button>}
            {step > 0 && !last && <Button type="button" variant="ghost" onClick={finish} disabled={busy || !data.name?.trim()}>Save and finish later</Button>}
          </div>
        </form>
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
            <div className="mt-1 text-xs text-muted">{componentCounts(st.features, st.tasksOpen)}{n.children.length ? ` · ${n.children.length} inside` : ''}</div>
            <div className="mt-2"><FeatureBar stats={st} /></div>
          </Link>); })}
      </div>
    </Card>
  );
}

export function ProjectDashboard() {
  const { project, reload, expState } = useProject();
  const sum = useAsync(() => api.summary(project.id), [project.id]);
  const phases = useAsync(() => api.list({ project: project.id, kind: 'phase' }), [project.id]);
  const feats = useAsync(() => api.list({ project: project.id, kind: 'feature' }), [project.id]);
  const tasks = useAsync(() => api.list({ project: project.id, kind: 'task' }), [project.id]);
  const parts = useAsync(() => api.list({ project: project.id, kind: 'part' }), [project.id]);
  if (!sum.data || !phases.data || !feats.data || !tasks.data || !parts.data) return <LoadState error={sum.error ?? phases.error ?? feats.error ?? tasks.error ?? parts.error} onRetry={() => { for (const x of [sum, phases, feats, tasks, parts]) x.reload(); }} />;
  const s = sum.data;
  const issuesOpen = s.issuesOpen;
  const upcoming = milestones(phases.data, localDay());
  const attention = {
    inDev: (feats.data ?? []).filter((f) => f.status === 'In development'),
    noTasks: (feats.data ?? []).filter((f) => f.approved && !['Completed', 'Rejected', 'On hold'].includes(f.status) && !(tasks.data ?? []).some((t) => t.data.feature_id === f.id)),
    inProgress: (tasks.data ?? []).filter((t) => t.status === 'In progress'),
  };
  return (
    <>
      <PageHeader title={project.title} help={project.data.vision || project.data.description || 'No description yet. Add one in Project definition.'}
        actions={<>
          {typeof expState === 'object' && expState.print_plan && !expState.four_places && <LinkButton className="min-h-11" to={`/p/${project.id}/plan`}>Print or save as PDF</LinkButton>}
          <StatusControl entity={project} label={false} onChanged={() => reload()} />
        </>} />
      {!project.approved && <div className="mb-4 rounded-lg bg-warn-soft px-3 py-2 text-warn">The project definition has not been approved yet. <Link className="underline" to={`/p/${project.id}/definition`}>Review it</Link></div>}
      {project.approved && hasUnapprovedChanges(project) && <div className="mb-4 rounded-lg bg-warn-soft px-3 py-2 text-warn">The project definition has edits you have not approved. <Link className="underline" to={`/p/${project.id}/definition`}>Review them</Link></div>}
      <QuickAdd className="mb-4" />
      <Card className="mb-4">
        <p className="mb-1"><span className="font-medium">{progressText(s.featuresCompleted, s.features)}</span> · <Link className="text-accent" to={`/p/${project.id}/issues`}>{issuesOpen} open issue{issuesOpen === 1 ? '' : 's'}</Link></p>
        {s.features > 0 && <FeatureBar stats={s} />}
      </Card>
      {typeof expState === 'object' && expState.next_step && <NextStepCard pid={project.id} approved={!!project.approved} />}
      <p className="mb-4 text-sm text-muted">{s.parts} component{s.parts === 1 ? '' : 's'} · <Link className="tap-link text-accent" to={`/p/${project.id}/features`}>{s.features} feature{s.features === 1 ? '' : 's'}</Link> ({s.featuresCompleted} completed, {s.featuresInDevelopment} in development, {s.featuresPlanned} approved or planned, <Link className="tap-link text-accent" to={`/p/${project.id}/features`}>{s.featuresIdeas === 1 ? '1 still an idea' : `${s.featuresIdeas} still ideas`}</Link>) · {s.tasksOpen} open task{s.tasksOpen === 1 ? '' : 's'}</p>
      <StructureCards pid={project.id} parts={parts.data} feats={feats.data ?? []} tasks={tasks.data ?? []} />
      <div className="grid gap-4 md:grid-cols-2">
        <QuestionsCard pid={project.id} items={s.questions} chatWaiting={s.chat_waiting?.length ?? 0} where={(id) => (id ? pathTo(parts.data ?? [], id).map((x) => x.title).join(' › ') : '')} />
        <Card><h2 className="mb-2 font-semibold">Work in progress</h2>
          <p className="mb-2 text-xs text-muted">Taken from your own data. Nothing here is a recommendation.</p>
          {typeof expState === 'object' && expState.build_order && !expState.four_places && <LinkButton className="mb-2 min-h-11" to={`/p/${project.id}/progress`}>Choose what to build next</LinkButton>}
          <ul className="space-y-1">
            {attention.inDev.map((f) => <li key={f.id}>In development: <Link className="tap-link text-accent" to={`/p/${project.id}/features/${f.id}`}>{f.title}</Link></li>)}
            {attention.inProgress.map((t) => <li key={t.id}>Task in progress: <Link className="tap-link text-accent" to={openUrl(t)}>{t.title}</Link></li>)}
            {attention.noTasks.map((f) => <li key={f.id}>Approved, no tasks yet: <Link className="tap-link text-accent" to={`/p/${project.id}/features/${f.id}`}>{f.title}</Link></li>)}
            {!attention.inDev.length && !attention.inProgress.length && !attention.noTasks.length && <li className="text-muted">Nothing right now.</li>}
          </ul>
        </Card>
        <Card><h2 className="mb-2 font-semibold">Upcoming milestones</h2>
          {upcoming.list.length ? <ul>{upcoming.list.map(({ phase: p, overdue }) => <li key={p.id} className="wrap-anywhere"><Link className="tap-link text-accent" to={openUrl(p)}>{p.title}</Link>: {overdue ? <span className="text-warn">past its planned end of {fmtDay(p.data.end)}</span> : <>ends {fmtDay(p.data.end)}</>}</li>)}</ul>
            : <p className="text-muted">{upcoming.dated ? 'Every roadmap phase with a planned end is completed.' : 'No dates entered. Dates only appear when you add them to a roadmap phase.'}</p>}
        </Card>
        <Card><h2 className="mb-2 font-semibold">Recent activity</h2>
          <RecentActivity pid={project.id} want={8} newest={s.recent} />
        </Card>
      </div>
    </>
  );
}

export function Definition() {
  const { project, reload, expState } = useProject();
  const nav = useNavigate();
  const asked = STEPS.flatMap((s) => s.keys);
  const filled = (key: string) => !!(project.data[key] ?? '').trim();
  const answered = asked.filter(filled).length;
  const optional = KINDS.project.fields.filter((f) => !asked.includes(f.key));
  return (
    <>
      <PageHeader title="Project definition" help="The foundation of the project. Leave anything you do not know yet empty. An empty box says 'Not answered yet'." />
      <Card className="mb-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div><span className="font-medium">{answered} of {asked.length} questions answered.</span>{' '}
            <span className="text-muted">{optional.filter((f) => filled(f.key)).length} of {optional.length} optional ones answered.</span>{' '}
            {project.approved ? <span className="text-ok">Approved {fmtDate(project.approved_at)}.</span> : <span className="text-warn">Not approved yet.</span>}</div>
        </div>
        <p className="mt-1 text-sm text-muted">Review your answers below, then press Approve when they are right. Only approved information is passed to Claude Code as instructions.</p>
      </Card>
      {typeof expState === 'object' && expState.next_step && <NextStepCard pid={project.id} approved={!!project.approved} />}
      <Card><EntityEditor key={project.id} entity={project} kind="project" onSaved={() => reload()} onDeleted={() => nav('/projects')} /></Card>
    </>
  );
}
