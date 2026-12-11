import { useState } from 'react';
import { Link } from 'react-router-dom';
import { statusLine } from '../../shared/readView.ts';
import { progressText } from '../../shared/progress.ts';
import { api } from './api.ts';
import { useProject } from './App.tsx';
import { Card, Empty, FeatureBar, LoadState, PageHeader, Button, useAsync } from './ui.tsx';
import { QuickAdd } from './quickadd.tsx';
import { MoreLinks } from './place-links.tsx';
import { NextStepCard } from './next-step-card.tsx';
import { PLACE_LINKS, openIssuesByFeature, progressGroups, showAllLabel, visibleRows } from './places.ts';
import type { ProgressGroup } from './places.ts';

/** One group of features: a heading with its count, 20 rows, then a button for the rest. Done and Not going ahead start folded. */
function GroupSection({ pid, group, parts, openIssues }: { pid: string; group: ProgressGroup; parts: Map<string, string>; openIssues: Map<string, number> }) {
  const [all, setAll] = useState(false);
  const more = showAllLabel(group);
  const body = (
    <>
      <ul className="divide-y divide-line rounded-xl border border-line bg-panel">
        {visibleRows(group, all).map(({ feature: f, working }) => {
          const component = parts.get(f.data.part_id ?? '');
          return (
            <li key={f.id} className="px-4 py-2">
              <Link className="tap-link break-words font-medium text-accent" to={`/p/${pid}/features/${f.id}`}>{f.title || 'Untitled'}</Link>
              <p className="break-words text-sm text-muted">{component ? `${component} · ` : ''}{statusLine(f, openIssues.get(f.id) ?? 0)}</p>
              {working.map((w, i) => <p key={i} className="break-words text-sm">Working on: {w}</p>)}
            </li>
          );
        })}
      </ul>
      {more && !all && <Button className="mt-2 min-h-11" onClick={() => setAll(true)}>{more}</Button>}
    </>
  );
  const heading = <>{group.title} <span className="font-normal text-muted">({group.rows.length})</span></>;
  return group.folded
    ? <details className="mb-4"><summary className="min-h-11 cursor-pointer py-2.5 font-semibold"><h2 className="inline">{heading}</h2></summary><div className="mt-1">{body}</div></details>
    : <section className="mb-4"><h2 className="mb-1 flex min-h-11 items-center font-semibold">{heading}</h2>{body}</section>;
}

/** What is being built, what is next and what is done, one plain line for each feature. */
export function ProgressPage() {
  const { project, expState } = useProject();
  const sum = useAsync(() => api.summary(project.id), [project.id]);
  const feats = useAsync(() => api.list({ project: project.id, kind: 'feature' }), [project.id]);
  const tasks = useAsync(() => api.list({ project: project.id, kind: 'task' }), [project.id]);
  const issues = useAsync(() => api.list({ project: project.id, kind: 'issue' }), [project.id]);
  const parts = useAsync(() => api.list({ project: project.id, kind: 'part' }), [project.id]);
  if (!sum.data || !feats.data || !tasks.data || !issues.data || !parts.data) return <LoadState error={sum.error ?? feats.error ?? tasks.error ?? issues.error ?? parts.error} onRetry={() => { for (const x of [sum, feats, tasks, issues, parts]) x.reload(); }} />;
  const s = sum.data;
  const groups = progressGroups(feats.data, tasks.data);
  const partNames = new Map(parts.data.map((p) => [p.id, p.title]));
  const openIssues = openIssuesByFeature(issues.data);
  return (
    <>
      <PageHeader title="Progress" help="What is being built, what is next and what is done." />
      <Card className="mb-4">
        <p className="mb-1"><span className="font-medium">{progressText(s.featuresCompleted, s.features)}</span> · <Link className="tap-link text-accent" to={`/p/${project.id}/issues`}>{s.issuesOpen} open issue{s.issuesOpen === 1 ? '' : 's'}</Link></p>
        {s.features > 0 && <FeatureBar stats={s} />}
      </Card>
      {groups.length === 0
        ? <><Empty>Nothing planned yet. Add your first idea below.</Empty><QuickAdd className="mt-4" /></>
        : groups.map((g) => <GroupSection key={g.id} pid={project.id} group={g} parts={partNames} openIssues={openIssues} />)}
      {typeof expState === 'object' && expState.next_step && <NextStepCard pid={project.id} approved={!!project.approved} />}
      <h2 className="mb-1 mt-6 font-semibold">More about progress</h2>
      <MoreLinks pid={project.id} links={PLACE_LINKS.progress} />
    </>
  );
}
