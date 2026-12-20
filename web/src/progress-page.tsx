import { Suspense, lazy, useLayoutEffect, useRef, useState } from 'react';
import type { ComponentType } from 'react';
import { Link } from 'react-router-dom';
import { statusLine } from '../../shared/readView.ts';
import { progressText } from '../../shared/progress.ts';
import { api } from './api.ts';
import type { IdeaRow } from './api.ts';
import { useProject } from './App.tsx';
import { Card, Empty, FeatureBar, LoadState, PageHeader, Button, PageError, useAsync } from './ui.tsx';
import { QuickAdd } from './quickadd.tsx';
import { MoreLinks } from './place-links.tsx';
import { NextStepCard } from './next-step-card.tsx';
import { IdeaLine, useIdeas } from './idea-replies.tsx';
import { GROUP_LIMIT, PLACE_LINKS, buildNumbers, moveInBuildOrder, openIssuesByFeature, progressGroups, showAllLabel, visibleRows } from './places.ts';
import type { ProgressGroup, ProgressRow } from './places.ts';
import { offerOrderUndo } from './undo.ts';
import type { Entity } from '../../shared/schema.ts';

type Direction = -1 | 1;

// "Try it" (Settings → Experimental): the line "5 things are ready to try" comes with the cards' code, loaded only while it is on.
// It draws nothing while it loads, and nothing if it cannot be loaded.
const ReadyToTry = lazy<ComponentType<{ pid: string; issues: Entity[]; features: Entity[] }>>(() => import('./try-it.tsx').then((m) => ({ default: m.ReadyToTry }), () => ({ default: () => null })));

/** Build order: the numbers of the rows, what a press does, which button should have the keyboard, and why a move failed. */
interface Ordering { numbers: Map<string, number>; move: (feature: Entity, dir: Direction) => void; focus: { id: string; dir: Direction } | null; error: string }

/**
 * One group of features: a heading with its count, 20 rows, then a button for the rest. Done and Not going ahead start
 * folded. With `ordered` (Next, with Build order on) the rows are numbered and can be moved.
 */
function GroupSection({ pid, group, parts, openIssues, ordered, ideas }: { pid: string; group: ProgressGroup; parts: Map<string, string>; openIssues: Map<string, number>; ordered: Ordering | null; ideas: Map<string, IdeaRow> | null }) {
  const [all, setAll] = useState(false);
  const more = showAllLabel(group);
  const buttons = useRef(new Map<string, HTMLButtonElement>());
  const focus = ordered?.focus;
  // Moving a row takes the keyboard off its button, so put it back; at the top or bottom, on the button that is left.
  useLayoutEffect(() => {
    if (focus) (buttons.current.get(`${focus.id} ${focus.dir}`) ?? buttons.current.get(`${focus.id} ${-focus.dir}`))?.focus();
  }, [focus]);
  const details = ({ feature: f, working }: ProgressRow) => {
    const component = parts.get(f.data.part_id ?? '');
    return (
      <>
        <Link className="tap-link break-words font-medium text-accent" to={`/p/${pid}/features/${f.id}`}>{f.title || 'Untitled'}</Link>
        <p className="break-words text-sm text-muted">{component ? `${component} · ` : ''}{statusLine(f, openIssues.get(f.id) ?? 0)}</p>
        {ideas?.get(f.id) && <IdeaLine row={ideas.get(f.id)!} rejected={f.status === 'Rejected'} linked />}
        {working.map((w, i) => <p key={i} className="break-words text-sm">Working on: {w}</p>)}
      </>
    );
  };
  const moveButton = (f: Entity, index: number, dir: Direction) => (
    <Button type="button" className="min-h-11" aria-label={`Move “${f.title || 'Untitled'}” ${dir < 0 ? 'up' : 'down'}`}
      ref={(el: HTMLButtonElement | null) => { const key = `${f.id} ${dir}`; if (el) buttons.current.set(key, el); else buttons.current.delete(key); }}
      onClick={() => {
        // A row moved below the first 20 must stay on screen.
        if (index + dir >= GROUP_LIMIT) setAll(true);
        ordered!.move(f, dir);
      }}>{dir < 0 ? 'Move up' : 'Move down'}</Button>
  );
  const list = 'divide-y divide-line rounded-xl border border-line bg-panel';
  const body = (
    <>
      {ordered?.error && <PageError className="mb-2 break-words text-bad" text={ordered.error} />}
      {ordered
        ? <ol className={list}>
          {visibleRows(group, all).map((row, i) => (
            <li key={row.feature.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-2">
              <span className="min-w-6 font-semibold tabular-nums">{ordered.numbers.get(row.feature.id)}.</span>
              <div className="min-w-0 flex-1 basis-48">{details(row)}</div>
              <div className="ml-auto flex gap-2">
                {i > 0 && moveButton(row.feature, i, -1)}
                {i < group.rows.length - 1 && moveButton(row.feature, i, 1)}
              </div>
            </li>
          ))}
        </ol>
        : <ul className={list}>
          {visibleRows(group, all).map((row) => <li key={row.feature.id} className="px-4 py-2">{details(row)}</li>)}
        </ul>}
      {more && !all && <Button className="mt-2 min-h-11" onClick={() => setAll(true)}>{more}</Button>}
    </>
  );
  const heading = <>{ordered ? 'Next, in the order to build them' : group.title} <span className="font-normal text-muted">({group.rows.length})</span></>;
  return group.folded
    ? <details className="mb-4"><summary className="min-h-11 cursor-pointer py-2.5 font-semibold"><h2 className="inline">{heading}</h2></summary><div className="mt-1">{body}</div></details>
    : <section className="mb-4"><h2 className="mb-1 flex min-h-11 items-center gap-x-1 font-semibold">{heading}</h2>{body}</section>;
}

/** The records in the order of `ids`; one that is not in `ids` keeps to the end. */
const inOrder = (records: Entity[], ids: string[]) => {
  const at = new Map(ids.map((id, i) => [id, i]));
  return [...records].sort((a, b) => (at.get(a.id) ?? ids.length) - (at.get(b.id) ?? ids.length));
};

/** What is being built, what is next and what is done, one plain line for each feature. */
export function ProgressPage() {
  const { project, expState } = useProject();
  const sum = useAsync(() => api.summary(project.id), [project.id]);
  const feats = useAsync(() => api.list({ project: project.id, kind: 'feature' }), [project.id]);
  const tasks = useAsync(() => api.list({ project: project.id, kind: 'task' }), [project.id]);
  const issues = useAsync(() => api.list({ project: project.id, kind: 'issue' }), [project.id]);
  const parts = useAsync(() => api.list({ project: project.id, kind: 'part' }), [project.id]);
  // A move shows at once: its order stands in until the list it was made on has been read again.
  const [moved, setMoved] = useState<{ on: Entity[]; ids: string[] } | null>(null);
  const [focus, setFocus] = useState<Ordering['focus']>(null);
  const [moveError, setMoveError] = useState('');
  const sending = useRef(false);
  // Settings → Experimental → "Answers to your ideas". Off, or not known, the page is as it always was.
  const ideas = useIdeas(project.id, typeof expState === 'object' && expState.idea_replies === true);
  if (!sum.data || !feats.data || !tasks.data || !issues.data || !parts.data) return <LoadState error={sum.error ?? feats.error ?? tasks.error ?? issues.error ?? parts.error} onRetry={() => { for (const x of [sum, feats, tasks, issues, parts]) x.reload(); }} />;
  const s = sum.data;
  const read = feats.data;
  const features = moved?.on === read ? inOrder(read, moved.ids) : read;
  const groups = progressGroups(features, tasks.data);
  const buildOrder = typeof expState === 'object' && expState.build_order === true;
  async function move(feature: Entity, dir: Direction) {
    if (sending.current) return; // one move at a time, so that they reach the planner in order
    const before = features.map((f) => f.id);
    const next = groups.find((g) => g.id === 'next')?.rows.map((r) => r.feature.id) ?? [];
    const after = moveInBuildOrder(before, next, feature.id, dir);
    if (after === before) return;
    sending.current = true;
    setMoveError('');
    setMoved({ on: read, ids: after });
    setFocus({ id: feature.id, dir });
    try {
      await api.reorder(after);
      offerOrderUndo(project.id, 'feature', feature.title, before, after);
    } catch {
      setMoved(null);
      setFocus({ id: feature.id, dir });
      setMoveError(`Could not move “${feature.title || 'Untitled'}”. Check your connection, then try again.`);
      feats.reload(); // the move may have reached the planner although its answer did not reach us
    } finally { sending.current = false; }
  }
  const ordering: Ordering | null = buildOrder ? { numbers: buildNumbers(features), move: (f, d) => void move(f, d), focus, error: moveError } : null;
  const partNames = new Map(parts.data.map((p) => [p.id, p.title]));
  const openIssues = openIssuesByFeature(issues.data);
  return (
    <>
      <PageHeader title="Progress" help="What is being built, what is next and what is done." />
      <Card className="mb-4">
        <p className="mb-1"><span className="font-medium">{progressText(s.featuresCompleted, s.features)}</span> · <Link className="tap-link text-accent" to={`/p/${project.id}/issues`}>{s.issuesOpen} open issue{s.issuesOpen === 1 ? '' : 's'}</Link></p>
        {s.features > 0 && <FeatureBar stats={s} />}
      </Card>
      {typeof expState === 'object' && expState.try_it === true && <Suspense fallback={null}><ReadyToTry pid={project.id} issues={issues.data} features={read} /></Suspense>}
      {groups.length === 0
        ? <><Empty>Nothing planned yet. Add your first idea below.</Empty><QuickAdd className="mt-4" /></>
        : groups.map((g) => <GroupSection key={g.id} pid={project.id} group={g} parts={partNames} openIssues={openIssues} ordered={g.id === 'next' ? ordering : null} ideas={ideas} />)}
      {typeof expState === 'object' && expState.next_step && <NextStepCard pid={project.id} approved={!!project.approved} />}
      <h2 className="mb-1 mt-6 font-semibold">More about progress</h2>
      <MoreLinks pid={project.id} links={PLACE_LINKS.progress} />
    </>
  );
}
