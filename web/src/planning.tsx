import { useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { PHASE_STATUSES, TASK_STATUSES } from '../../shared/schema.ts';
import type { Entity } from '../../shared/schema.ts';
import { api, ApiError } from './api.ts';
import { Button, Card, Confirm, Drawer, Empty, Explain, LoadState, PageError, PageHeader, FeatureBar, StatusBadge, cx, useAsync, useUnsaved, useNewest, wasDeleted, DeletedElsewhere, withHint } from './ui.tsx';
import { EntityEditor } from './EntityEditor.tsx';
import { phaseDates } from './dates.ts';
import { useProject } from './App.tsx';
import { useScope } from './scope.tsx';
import { QuickAdd } from './quickadd.tsx';
import { toast } from './toast.tsx';
import { saveMessage } from './save-feedback.ts';
import { offerOrderUndo, offerStatusUndo, offerUndo } from './undo.ts';
import { useLinkedItem, useLinkedRead } from './linked-item.ts';
import { ADD_POSSIBLE, POSSIBLE, linkVerb } from './relationship-words.ts';
import { LinkedNotice } from './linked-notice.tsx';
import { OPENS } from './item-url.ts';
import { taskPart } from '../../shared/tree.ts';
import { phaseProgress } from '../../shared/progress.ts';
import { NO_COMPONENT } from './no-component.ts';

export function Kanban() {
  const { project } = useProject();
  const scope = useScope();
  const tasks = useAsync(() => api.list({ project: project.id, kind: 'task' }), [project.id]);
  const feats = useAsync(() => api.list({ project: project.id, kind: 'feature' }), [project.id]);
  const parts = useAsync(() => api.list({ project: project.id, kind: 'part' }), [project.id]);
  const phases = useAsync(() => api.list({ project: project.id, kind: 'phase' }), [project.id]);
  const [open, setOpen] = useState<Entity | 'new' | null>(null);
  useLinkedItem(tasks.data, open, setOpen, tasks.reload);
  const linkedTask = useLinkedRead(tasks, (t) => t.id);
  const opened = useNewest(open && open !== 'new' ? open : undefined, tasks.data);
  const [filter, setFilter] = useState('');
  const [pending, setPending] = useState<{ t: Entity; to: string } | null>(null);
  const [err, setErr] = useState('');
  const approved = (feats.data ?? []).filter((f) => f.status !== 'Rejected' && (!scope.ids || scope.ids.has(f.data.part_id)));
  async function move(t: Entity, to: string, confirmed = false) {
    setErr('');
    try { await api.setStatus(t.id, to, confirmed); offerStatusUndo(t, to); setPending(null); tasks.reload(); }
    catch (x) { if (x instanceof ApiError && x.body?.needsConfirmation) setPending({ t, to }); else { setPending(null); setErr((x as Error).message); } }
  }
  const items = (tasks.data ?? []).filter((t) => (!scope.ids || scope.ids.has(taskPart(t, feats.data ?? []))) && (!filter || t.data.feature_id === filter));
  if (!tasks.data || !feats.data || !parts.data) return <LoadState error={tasks.error ?? feats.error ?? parts.error} onRetry={() => { for (const x of [tasks, feats, parts, phases]) x.reload(); }} />;
  if (!phases.data) return <LoadState error={phases.error} onRetry={phases.reload} />;
  return (
    <>
      <PageHeader title="Tasks" help="Small pieces of development work for approved features. Move cards yourself. Nothing is completed automatically."
        actions={<Button onClick={() => setOpen('new')}>New task (with details)</Button>} />
      <LinkedNotice state={linkedTask} what="task" onRetry={tasks.reload} />
      <QuickAdd kinds={['task']} className="mb-3" />
      {err && <PageError className="mb-3 text-bad" text={err} />}
      {tasks.data.length === 0 ? <Empty>No tasks yet. To add one, type it in the box above and press “+ Add task”, or press “New task (with details)”.</Empty> : (
        <>
          <select aria-label="Filter by feature" className="mb-4 max-w-xs" value={filter} onChange={(e) => setFilter(e.target.value)}><option value="">All features</option>{approved.map((f) => <option key={f.id} value={f.id}>{f.title}</option>)}</select>
          <div className="grid grid-cols-[repeat(auto-fill,minmax(11rem,1fr))] gap-3 overflow-x-auto pb-2">
            {TASK_STATUSES.map((col) => (
              <div key={col} className="min-w-44 rounded-xl bg-sunken p-2" onDragOver={(e) => e.preventDefault()}
                onDrop={(e) => { const t = items.find((x) => x.id === e.dataTransfer.getData('text/plain')); if (t && t.status !== col) move(t, col); }}>
                <div className="mb-2 flex justify-between px-1 text-sm font-medium"><span>{col}</span><span className="text-muted">{items.filter((t) => t.status === col).length}</span></div>
                <div className="space-y-2">
                  {items.filter((t) => t.status === col).map((t) => (
                    <div key={t.id} draggable onDragStart={(e) => e.dataTransfer.setData('text/plain', t.id)} className="break-words rounded-lg border border-line bg-panel p-2.5 shadow-sm">
                      <button className="block w-full text-left font-medium hover:text-accent" onClick={() => setOpen(t)}>{t.title}</button>
                      <div className="mt-0.5 text-xs text-muted">{(feats.data ?? []).find((f) => f.id === t.data.feature_id)?.title ?? 'No feature'}</div>
                      <select aria-label={`Move ${t.title}`} className="mt-2 !py-0.5 text-xs" value={t.status} onChange={(e) => move(t, e.target.value)}>{TASK_STATUSES.map((s) => <option key={s}>{s}</option>)}</select>
                    </div>))}
                </div>
              </div>))}
          </div>
        </>)}
      {open && (
        <Drawer key={open === 'new' ? 'new' : open.id} title={open === 'new' ? 'New task' : open.title || 'Task'} onClose={() => setOpen(null)}>
          {wasDeleted(opened, tasks.data) && <DeletedElsewhere what="task" />}
          <EntityEditor key={open === 'new' ? 'new' : open.id} kind="task" entity={opened} initial={scope.nodeId ? { part_id: scope.nodeId } : undefined} projectId={project.id} options={{ feature: feats.data ?? [], part: parts.data ?? [], phase: phases.data ?? [] }}
            onSaved={() => { setOpen(null); tasks.reload(); }} onDeleted={() => { setOpen(null); tasks.reload(); }} />
        </Drawer>)}
      {pending && <Confirm title="Mark task as completed?" confirmLabel="Yes, completed" body={`Please confirm that "${pending.t.title}" is really finished. Nothing is marked completed on assumption.`} onConfirm={() => move(pending.t, pending.to, true)} onCancel={() => setPending(null)} />}
    </>
  );
}

/**
 * One request at a time for each button or list, so that a second tap cannot send the change again and report a false failure.
 * `send` answers true when the change was made: the control then also stays off until `list`, which it is drawn from, has been read again.
 * If that read fails the control comes back on, so that a weak connection never leaves it off for good.
 */
function useOnce() {
  // The ref refuses a second press at once; the count only draws it.
  const held = useRef(new Map<string, unknown>());
  const [, setDrawn] = useState(0);
  const draw = () => setDrawn((n) => n + 1);
  const off = (key: string, list?: List | null) => held.current.has(key) && (held.current.get(key) === SENDING || (!!list && !list.error && held.current.get(key) === list.data));
  async function once(key: string, list: List | null, send: () => Promise<boolean>) {
    if (off(key, list)) return;
    held.current.set(key, SENDING); draw();
    let made = false;
    try { made = await send(); }
    finally { if (made && list) held.current.set(key, list.data); else held.current.delete(key); draw(); }
  }
  return { off, once };
}
const SENDING = Symbol('sending');
type List = { data: unknown; error: string | null };

export function Roadmap() {
  const { project } = useProject();
  const scope = useScope();
  const allParts = useAsync(() => api.list({ project: project.id, kind: 'part' }), [project.id]);
  const phases = useAsync(() => api.list({ project: project.id, kind: 'phase' }), [project.id]);
  const feats = useAsync(() => api.list({ project: project.id, kind: 'feature' }), [project.id]);
  const tasks = useAsync(() => api.list({ project: project.id, kind: 'task' }), [project.id]);
  const links = useAsync(() => api.links(project.id), [project.id]);
  const docs = useAsync(() => api.list({ project: project.id, kind: 'doc' }), [project.id]);
  const [edit, setEdit] = useState<Entity | 'new' | null>(null);
  useLinkedItem(phases.data, edit, setEdit, phases.reload);
  const edited = useNewest(edit && edit !== 'new' ? edit : undefined, phases.data);
  const [newTask, setNewTask] = useState<Record<string, string>>({});
  useUnsaved(Object.values(newTask).some((v) => v.trim()));
  const [err, setErr] = useState('');
  const [askPhase, setAskPhase] = useState<{ p: Entity; to: string } | null>(null);
  const reload = () => { phases.reload(); links.reload(); };
  // Keyed by the control: 'task:<phase>' and 'feature:<phase>' add to a phase, 'link:<id>' is a feature's row, 'status:<phase>' and 'order' move phases on.
  const { off, once } = useOnce();
  const [addErr, setAddErr] = useState<Record<string, string>>({});
  // Every action starts by taking away what an earlier one said.
  const clearErrors = () => { setErr(''); setAddErr({}); };
  async function addOnce(key: string, failed: string, add: () => Promise<void>, readAgain: () => void) {
    await once(key, null, async () => {
      clearErrors();
      try { await add(); }
      // The list is read again: the addition may have reached the planner although its answer did not reach us.
      catch (x) { setAddErr((m) => ({ ...m, [key]: `${failed} ${x instanceof ApiError && x.status === 400 ? x.message : 'Check your connection and try again.'}` })); readAgain(); }
      return false;
    });
  }
  async function addTask(phaseId: string) {
    const name = (newTask[phaseId] ?? '').trim();
    if (!name) return;
    await addOnce(`task:${phaseId}`, 'Could not add the task.', async () => {
      // Creating it makes every list on screen read again, so the task and the phase's count follow by themselves.
      const task = await api.create({ kind: 'task', project_id: project.id, data: { name, phase_id: phaseId, part_id: scope.nodeId ?? '' } });
      // Anything typed since the press is the next task: keep it.
      setNewTask((typed) => (typed[phaseId]?.trim() === name ? { ...typed, [phaseId]: '' } : typed));
      toast(saveMessage('create', task));
    }, tasks.reload);
  }
  // In a component: its own phases, plus project-wide phases that hold some of its features or tasks.
  const phaseHasScoped = (pid: string) => (links.data ?? []).some((l) => l.type === 'phase_feature' && l.to_id === pid && scope.ids!.has((feats.data ?? []).find((f) => f.id === l.from_id)?.data.part_id ?? ''))
    || (tasks.data ?? []).some((t) => t.data.phase_id === pid && scope.ids!.has(t.data.part_id || (feats.data ?? []).find((f) => f.id === t.data.feature_id)?.data.part_id || ''));
  const list = (phases.data ?? []).filter((p) => !scope.ids || scope.ids.has(p.data.part_id) || (!p.data.part_id && phaseHasScoped(p.id)));
  const projectWide = (phases.data ?? []).filter((p) => !p.data.part_id).length;
  async function swap(i: number, d: number) {
    // The two phases trade places in the whole project's order. A component lists only some phases, so numbering just those would move the others.
    const before = (phases.data ?? []).map((p) => p.id), ids = [...before];
    const a = ids.indexOf(list[i].id), b = ids.indexOf(list[i + d].id); [ids[a], ids[b]] = [ids[b], ids[a]];
    await once('order', phases, async () => {
      clearErrors();
      try { await api.reorder(ids); } catch (x) { setErr(`Could not move the phase "${list[i].title}". ${x instanceof ApiError && x.status === 400 ? x.message : 'Check your connection and try again.'}`); phases.reload(); return false; }
      offerOrderUndo(project.id, 'phase', list[i].title, before, ids);
      phases.reload();
      return true;
    });
  }
  // After a failure the list is read again: the change may have reached the planner although its answer did not reach us.
  async function confirmFeature(linkId: string) {
    await once(`link:${linkId}`, links, async () => {
      clearErrors();
      let made = false;
      try { await api.confirmLink(linkId); made = true; } catch { setErr('Could not confirm it. Check your connection and try again.'); }
      links.reload();
      return made;
    });
  }
  async function takeOut(linkId: string) {
    await once(`link:${linkId}`, links, async () => {
      clearErrors();
      let made = false;
      try { const r = await api.removeLink(linkId); made = true; offerUndo('Feature taken out of this phase.', r.trash_id, 'Feature put back in this phase.'); }
      catch { setErr('Could not take the feature out of this phase. Check your connection and try again.'); }
      links.reload();
      return made;
    });
  }
  async function changeStatus(p: Entity, to: string) {
    await once(`status:${p.id}`, phases, async () => {
      clearErrors();
      try { await api.setStatus(p.id, to); } catch (x) { if (x instanceof ApiError && x.body?.needsConfirmation) setAskPhase({ p, to }); else setErr(`Could not change the status of "${p.title}". ${x instanceof ApiError && x.status === 400 ? x.message : 'Check your connection and try again.'}`); return false; }
      offerStatusUndo(p, to); phases.reload();
      return true;
    });
  }
  async function completePhase({ p, to }: { p: Entity; to: string }) {
    await once(`status:${p.id}`, phases, async () => {
      clearErrors();
      let made = false;
      try { await api.setStatus(p.id, to, true); made = true; offerStatusUndo(p, to); } catch { setErr(`Could not mark "${p.title}" as completed. Check your connection and try again.`); }
      setAskPhase(null); phases.reload();
      return made;
    });
  }
  const planned = new Set((links.data ?? []).filter((l) => l.type === 'phase_feature').map((l) => l.from_id));
  const candidates = (feats.data ?? []).filter((f) => f.status !== 'Rejected' && !planned.has(f.id) && (!scope.ids || scope.ids.has(f.data.part_id)));
  if (!phases.data || !feats.data || !tasks.data || !links.data || !allParts.data || !docs.data) return <LoadState error={phases.error ?? feats.error ?? tasks.error ?? links.error ?? allParts.error ?? docs.error} onRetry={() => { for (const x of [phases, feats, tasks, links, allParts, docs]) x.reload(); }} />;
  return (
    <>
      <PageHeader title="Roadmap" help="Your phases, in the order you choose. Dates appear only if you enter them." actions={<Button variant="primary" onClick={() => setEdit('new')}>Add phase</Button>} />
      {err && <PageError className="mb-3 text-bad" text={err} />}
      {list.length === 0 && (scope.ids && projectWide
        ? <Empty>Nothing from this component is on the roadmap yet. The project has {projectWide} phase{projectWide === 1 ? '' : 's'} on its <Link className="text-accent underline" to={`${scope.projectBase}/roadmap`}>whole-project roadmap</Link>: add this component's features to one there, or add a phase just for this component.</Empty>
        : <Empty>No phases yet. Create your own, for example "Foundation" or "First version". They are not preset.</Empty>)}
      <div className="space-y-4">
        {list.map((p, i) => {
          // On a component's page, a project-wide phase shows only that component's part of it.
          const mine = (partId: string) => !scope.ids || !!p.data.part_id || scope.ids.has(partId);
          const fs = (links.data ?? []).filter((l) => l.type === 'phase_feature' && l.to_id === p.id).map((l) => ({ l, f: (feats.data ?? []).find((f) => f.id === l.from_id) })).filter((x) => x.f && mine(x.f.data.part_id));
          const pTasks = (tasks.data ?? []).filter((t) => t.data.phase_id === p.id && mine(t.data.part_id || (feats.data ?? []).find((f) => f.id === t.data.feature_id)?.data.part_id || ''));
          const pDocs = (docs.data ?? []).filter((d) => d.data.phase_id === p.id);
          const stats = phaseProgress(fs.map((x) => x.f!), pTasks);
          // A phase with no name is told apart by the number on its card.
          const moveName = p.title.trim() || `phase ${i + 1}`;
          return (
            <Card key={p.id}>
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0 break-words"><h2 className="text-lg font-semibold">{i + 1}. {p.title}</h2>
                  {p.data.part_id && !scope.nodeId && <p className="text-xs text-muted">Belongs to: {allParts.data?.find((x) => x.id === p.data.part_id)?.title ?? 'a component that was deleted'}</p>}
                  <p className="text-muted">{p.data.description}</p>
                  {p.data.goals && <p className="mt-1 whitespace-pre-wrap text-sm"><span className="text-muted">Goals:</span> {p.data.goals}</p>}
                  {phaseDates(p.data) && <p className="mt-1 text-sm text-muted">{phaseDates(p.data)}</p>}</div>
                <div className="flex items-center gap-1">
                  <select aria-label={`Status of ${p.title}`} className="!w-auto" disabled={off(`status:${p.id}`, phases)} value={p.status} onChange={(e) => changeStatus(p, e.target.value)}>{PHASE_STATUSES.map((s) => <option key={s}>{s}</option>)}</select>
                  {withHint(<Button variant="ghost" className="pointer-coarse:min-w-11" disabled={i === 0 || off('order', phases)} onClick={() => swap(i, -1)} aria-label={`Move ${moveName} up`}>↑</Button>)}
                  {withHint(<Button variant="ghost" className="pointer-coarse:min-w-11" disabled={i === list.length - 1 || off('order', phases)} onClick={() => swap(i, 1)} aria-label={`Move ${moveName} down`}>↓</Button>)}
                  <Button onClick={() => setEdit(p)}>Edit</Button>
                </div>
              </div>
              <div className="mt-3">{stats.features > 0 && <FeatureBar stats={stats} />}<div className="mt-1 text-xs text-muted">{stats.text}</div></div>
              <ul className="mt-3 space-y-1">{fs.map(({ l, f }) => (
                <li key={l.id} className={`flex flex-wrap items-center justify-between gap-2 rounded-lg px-3 py-1.5 ${l.confirmed ? 'bg-sunken' : 'border border-dashed border-ai bg-ai-soft'}`}>
                  <span className="min-w-0 break-words"><Link className="tap-link hover:text-accent" to={`${scope.base}/features/${f!.id}`}>{f!.title}</Link>{!l.confirmed && <span className="ml-2 text-xs text-ai">{POSSIBLE}</span>}</span>
                  <span className="ml-auto flex flex-wrap items-center justify-end gap-1"><span className="text-xs text-muted">{tasks.data?.filter((t) => t.data.feature_id === f!.id).length ?? 0} tasks</span><StatusBadge status={f!.status} />{!l.confirmed && <Button disabled={off(`link:${l.id}`, links)} onClick={() => confirmFeature(l.id)}>Confirm</Button>}<Button variant="ghost" disabled={off(`link:${l.id}`, links)} aria-label={`Remove ${f!.title} from phase`} onClick={() => takeOut(l.id)}>✕</Button></span>
                </li>))}</ul>
              {pTasks.length > 0 && (
                <div className="mt-3"><div className="mb-1 text-xs font-semibold uppercase text-muted">Tasks in this phase</div>
                  <ul className="space-y-1">{pTasks.slice(0, 12).map((t) => <li key={t.id} className="flex items-center justify-between gap-2 rounded-lg bg-sunken px-3 py-1 text-sm"><Link className="tap-link min-w-0 text-accent hover:underline" to={`${scope.base || `/p/${project.id}`}/tasks?${OPENS.task}=${t.id}`}><span className="min-w-0 break-words">{t.title}</span></Link><StatusBadge status={t.status} /></li>)}{pTasks.length > 12 && <li className="px-3 text-xs text-muted">+ {pTasks.length - 12} more on the Tasks board</li>}</ul></div>)}
              {pDocs.length > 0 && (
                <div className="mt-3"><div className="mb-1 text-xs font-semibold uppercase text-muted">Plans and documents</div>
                  <ul className="space-y-1">{pDocs.map((d) => <li key={d.id} className="break-words"><Link className="tap-link text-sm text-accent hover:underline" to={`${scope.base || `/p/${project.id}`}/docs?${OPENS.doc}=${d.id}`}>📄 {d.title}</Link></li>)}</ul></div>)}
              <form className="mt-3 flex gap-2" onSubmit={(e) => { e.preventDefault(); void addTask(p.id); }}>
                <input aria-label={`Add a task to ${p.title}`} placeholder="+ Add a task to this phase…" value={newTask[p.id] ?? ''} onChange={(e) => setNewTask({ ...newTask, [p.id]: e.target.value })} /><Button disabled={off(`task:${p.id}`)}>Add</Button></form>
              {addErr[`task:${p.id}`] && <PageError className="mt-1 break-words text-sm text-bad" text={addErr[`task:${p.id}`]} />}
              {candidates.length > 0 && (
                <select aria-label={`Add feature to ${p.title}`} className="mt-3 max-w-xs" disabled={off(`feature:${p.id}`)} value="" onChange={(e) => { const from_id = e.target.value; if (from_id) void addOnce(`feature:${p.id}`, 'Could not add the feature to this phase.', async () => { await api.addLink({ project_id: project.id, from_id, to_id: p.id, type: 'phase_feature' }); links.reload(); }, links.reload); }}>
                  <option value="">+ Add a feature to this phase…</option>{candidates.map((f) => <option key={f.id} value={f.id}>{f.title} ({f.status})</option>)}</select>)}
              {addErr[`feature:${p.id}`] && <PageError className="mt-1 break-words text-sm text-bad" text={addErr[`feature:${p.id}`]} />}
            </Card>);
        })}
      </div>
      {askPhase && <Confirm title="Mark phase as completed?" confirmLabel="Yes, completed" body={`Please confirm that "${askPhase.p.title}" is really finished.`} onConfirm={() => completePhase(askPhase)} onCancel={() => setAskPhase(null)} />}
      {edit && (
        <Drawer title={edit === 'new' ? 'New phase' : edit.title || 'Phase'} onClose={() => setEdit(null)}>
          {wasDeleted(edited, phases.data) && <DeletedElsewhere what="phase" />}
          <EntityEditor key={edit === 'new' ? 'new' : edit.id} kind="phase" entity={edited} initial={scope.nodeId ? { part_id: scope.nodeId } : undefined} options={{ part: allParts.data ?? [] }} projectId={project.id} onSaved={() => { setEdit(null); reload(); }} onDeleted={() => { setEdit(null); reload(); }} />
        </Drawer>)}
    </>
  );
}

export function Dependencies() {
  const { project } = useProject();
  const feats = useAsync(() => api.list({ project: project.id, kind: 'feature' }), [project.id]);
  const parts = useAsync(() => api.list({ project: project.id, kind: 'part' }), [project.id]);
  const tasks = useAsync(() => api.list({ project: project.id, kind: 'task' }), [project.id]);
  const decisions = useAsync(() => api.list({ project: project.id, kind: 'decision' }), [project.id]);
  const links = useAsync(() => api.links(project.id), [project.id]);
  const [from, setFrom] = useState(''); const [to, setTo] = useState(''); const [type, setType] = useState('depends_on'); const [confirmed, setConfirmed] = useState(false);
  const [target, setTarget] = useState(''); const [err, setErr] = useState('');
  const ai = useAsync(() => api.aiStatus(), []);
  const [sugg, setSugg] = useState<{ suggestions: import('./api.ts').LinkSuggestion[]; note: string } | null>(null);
  const [asking, setAsking] = useState(false);
  const F = feats.data ?? [];
  const name = (id: string) => { const f = F.find((x) => x.id === id); return f ? `"${f.title}"` : 'a feature that was deleted'; };
  const rel = (links.data ?? []).filter((l) => l.type !== 'phase_feature');
  const sentence = (l: { from_id: string; to_id: string; type: string }) => `${name(l.from_id)} ${linkVerb(l.type)} ${name(l.to_id)}`.replace(/^a/, 'A');
  const tf = F.find((f) => f.id === target);
  const mine = tf ? rel.filter((l) => l.from_id === tf.id || l.to_id === tf.id) : [];
  const other = (l: { from_id: string; to_id: string }) => name(l.from_id === tf!.id ? l.to_id : l.from_id);
  const part = tf ? (parts.data ?? []).find((p) => p.id === tf.data.part_id) : undefined;
  const samePart = tf && part ? F.filter((f) => f.id !== tf.id && f.data.part_id === part.id) : [];
  const unrelated = samePart.filter((f) => !mine.some((l) => l.from_id === f.id || l.to_id === f.id));
  const claudeNote = <span className="inline-block rounded bg-ai-soft px-1.5 py-0.5 text-xs text-ai">Made by Claude. Check it.</span>;
  // Keyed by the control: 'link:<id>' is a relationship's row, 'add' the form, 'suggestion:…' one of Claude's.
  const { off, once } = useOnce();
  async function confirmRelation(id: string) {
    await once(`link:${id}`, links, async () => {
      setErr('');
      let made = false;
      try { await api.confirmLink(id); made = true; } catch { setErr('Could not confirm it. Check your connection and try again.'); }
      links.reload();
      return made;
    });
  }
  async function removeRelation(id: string) {
    await once(`link:${id}`, links, async () => {
      setErr('');
      let made = false;
      try { const r = await api.removeLink(id); made = true; offerUndo('Relationship moved to the trash.', r.trash_id, 'Relationship restored.'); }
      catch { setErr('Could not remove it. Check your connection and try again.'); }
      links.reload();
      return made;
    });
  }
  // A change that worked takes its own control away (the form empties, the suggestion goes), so neither waits for the list.
  async function addRelation() {
    await once('add', null, async () => {
      setErr('');
      try { await api.addLink({ project_id: project.id, from_id: from, to_id: to, type, confirmed }); links.reload(); setTo(''); } catch (x) { setErr((x as Error).message); }
      return false;
    });
  }
  const suggestionKey = (s: import('./api.ts').LinkSuggestion) => `suggestion:${s.from_id}:${s.to_id}:${s.type}`;
  // Works from what is listed now, not at the press: another suggestion may have left while this one was being added.
  const drop = (s: import('./api.ts').LinkSuggestion) => setSugg((now) => now && { ...now, suggestions: now.suggestions.filter((x) => x !== s) });
  async function addSuggestion(s: import('./api.ts').LinkSuggestion) {
    await once(suggestionKey(s), null, async () => {
      setErr('');
      try { await api.addAiLink({ project_id: project.id, from_id: s.from_id, to_id: s.to_id, type: s.type, note: s.reason }); drop(s); links.reload(); } catch (x) { setErr((x as Error).message); }
      return false;
    });
  }
  if (!links.data || !feats.data || !parts.data || !tasks.data || !decisions.data) return <LoadState error={links.error ?? feats.error ?? parts.error ?? tasks.error ?? decisions.error} onRetry={() => { for (const x of [links, feats, parts, tasks, decisions]) x.reload(); }} />;
  return (
    <>
      <PageHeader title="Dependencies and impact" help="How features relate to each other. Only relationships you confirm count as facts." />
      <Explain term="a dependency">If feature A <em>needs</em> feature B, then B should exist (or at least be designed) before A is built. For example: sending a notification needs to know who the user is.</Explain>
      <div className="grid gap-4 lg:grid-cols-2">
        <Card>
          <h2 className="mb-2 font-semibold">Add a relationship</h2>
          <form className="space-y-2" onSubmit={(e) => { e.preventDefault(); void addRelation(); }}>
            <select aria-label="First feature" value={from} onChange={(e) => setFrom(e.target.value)}><option value="">Choose a feature…</option>{F.map((f) => <option key={f.id} value={f.id}>{f.title}</option>)}</select>
            <select aria-label="Relationship" value={type} onChange={(e) => setType(e.target.value)}><option value="depends_on">needs</option><option value="related">is related to</option></select>
            <select aria-label="Second feature" value={to} onChange={(e) => setTo(e.target.value)}><option value="">Choose a feature…</option>{F.filter((f) => f.id !== from).map((f) => <option key={f.id} value={f.id}>{f.title}</option>)}</select>
            <label className="flex items-center gap-2 text-sm"><input type="checkbox" className="!w-auto" checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} /> I am sure about this (confirmed). Otherwise it is saved as {POSSIBLE}.</label>
            {err && <PageError className="text-bad" text={err} />}
            <Button variant="primary" disabled={!from || !to || off('add')}>Add</Button>
          </form>
        </Card>
        <Card>
          <h2 className="mb-2 font-semibold">Impact check</h2>
          <p className="mb-2 text-sm text-muted">Thinking of changing a feature? Pick it to see what is connected. This only lists what is recorded. It cannot know what will break.</p>
          <select aria-label="Feature to check" value={target} onChange={(e) => setTarget(e.target.value)}><option value="">Choose a feature…</option>{F.map((f) => <option key={f.id} value={f.id}>{f.title}</option>)}</select>
          {tf && (
            <div className="mt-3 space-y-3 text-sm">
              <div><div className="font-medium">Known (confirmed)</div>{mine.filter((l) => l.confirmed).map((l) => <div key={l.id}>{sentence(l)}. A change here <em>may</em> affect {other(l)}. {l.made_by_claude && claudeNote}</div>)}{!mine.some((l) => l.confirmed) && <div className="text-muted">None recorded.</div>}</div>
              <div><div className="font-medium">{POSSIBLE}</div>{mine.filter((l) => !l.confirmed).map((l) => <div key={l.id}>{sentence(l)}</div>)}{!mine.some((l) => !l.confirmed) && <div className="text-muted">None.</div>}</div>
              <div><div className="font-medium">Component</div>{part ? <div>{part.title}{unrelated.length ? `. Other features in this component with no recorded link: ${unrelated.map((f) => f.title).join(', ')}. They may or may not be affected. That is worth a look.` : '.'}</div> : <div className="text-muted">{NO_COMPONENT}</div>}</div>
              <div><div className="font-medium">Tasks</div>{(tasks.data ?? []).filter((t) => t.data.feature_id === tf.id).map((t) => <div key={t.id}>{t.title} ({t.status})</div>)}{!(tasks.data ?? []).some((t) => t.data.feature_id === tf.id) && <div className="text-muted">None.</div>}</div>
              {(decisions.data ?? []).some((d) => d.status === 'Not decided' || d.status === 'Proposed') && <div><div className="font-medium">Open decisions in this project</div>{(decisions.data ?? []).filter((d) => d.status === 'Not decided' || d.status === 'Proposed').map((d) => <div key={d.id}>{d.title}</div>)}</div>}
              <div className="text-muted">Information needed to judge a change: what exactly would change, and whether the confirmed neighbours above rely on today's behaviour.</div>
            </div>)}
        </Card>
      </div>
      {ai.data?.enabled && (
        <Card className="mt-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div><h2 className="font-semibold">Ask Claude for possible relationships</h2><p className="text-sm text-muted">Claude only suggests. Each suggestion stays "{POSSIBLE}" until you confirm it. Feature descriptions are sent to Anthropic.</p></div>
            <Button disabled={asking} onClick={async () => { setAsking(true); setErr(''); try { setSugg(await api.aiSuggestLinks(project.id)); } catch (x) { setErr((x as Error).message); } finally { setAsking(false); } }}>{asking ? 'Asking…' : 'Suggest relationships'}</Button>
          </div>
          {sugg && (
            <div className="mt-3 space-y-2">
              {sugg.note && <p className="rounded-lg bg-ai-soft px-3 py-2 text-sm text-ai">{sugg.note}</p>}
              {sugg.suggestions.length === 0 && <p className="text-sm text-muted">No new suggestions.</p>}
              {sugg.suggestions.map((s, i) => (
                <div key={i} className="ai-suggestion rounded-lg p-3 text-sm">
                  <div className="font-medium">{sentence(s)}</div>
                  <div className="text-muted">Why Claude thinks so: {s.reason}</div>
                  <div className="mt-2 flex gap-2">
                    <Button disabled={off(suggestionKey(s))} onClick={() => addSuggestion(s)}>{ADD_POSSIBLE}</Button>
                    <Button variant="ghost" disabled={off(suggestionKey(s))} onClick={() => drop(s)}>Dismiss</Button>
                  </div>
                </div>))}
            </div>)}
        </Card>)}
      <h2 className="mb-2 mt-6 font-semibold">All relationships</h2>
      <Card>
        {rel.length === 0 ? <p className="text-muted">No relationships recorded yet.</p> : (
          <ul className="divide-y divide-line">{rel.map((l) => (
            <li key={l.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
              <span className={cx(!l.confirmed && 'italic text-muted')}>{sentence(l)}</span>
              <span className="flex flex-wrap items-center gap-2"><span className={cx('rounded px-1.5 py-0.5 text-xs', l.confirmed ? 'bg-ok-soft text-ok' : l.source === 'ai' ? 'bg-ai-soft text-ai' : 'bg-warn-soft text-warn')}>{l.confirmed ? 'Confirmed' : POSSIBLE}</span>
                {l.confirmed && l.made_by_claude && claudeNote}
                {!l.confirmed && <Button disabled={off(`link:${l.id}`, links)} onClick={() => confirmRelation(l.id)}>Confirm</Button>}
                <Button variant="ghost" disabled={off(`link:${l.id}`, links)} onClick={() => removeRelation(l.id)}>Remove</Button></span>
            </li>))}</ul>)}
      </Card>
    </>
  );
}
