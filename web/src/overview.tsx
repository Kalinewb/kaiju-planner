// The Overview, in the first-screen script. The other project pages (pages-projects.tsx) load when first opened.
import { useState } from 'react';
import { Link, useOutletContext } from 'react-router-dom';
import { needsApproval } from '../../shared/schema.ts';
import type { Entity } from '../../shared/schema.ts';
import { api } from './api.ts';
import type { Summary } from './api.ts';
import type { ProjectCtx } from './App.tsx';
import { Card, FeatureBar, LinkButton, LoadState, PageHeader, StatusBadge, cx, useAsync } from './ui.tsx';
import { progressText } from '../../shared/progress.ts';
import { lazyPage } from './lazy-page.tsx';

export function Stat({ label, value, hint }: { label: string; value: number | string; hint?: string }) {
  return <div><div className="text-xl font-semibold">{value}</div><div className="text-xs text-muted">{label}</div>{hint && <div className="mt-1 text-xs text-warn">{hint}</div>}</div>;
}

export function ProjectCard({ p, s }: { p: Entity; s: Summary }) {
  return (
    <Link to={`/p/${p.id}`} className="block min-w-0">
      <Card className="h-full transition-colors hover:border-accent">
        <div className="flex items-start justify-between gap-2"><h2 className="min-w-0 font-semibold wrap-anywhere">{p.title}</h2><StatusBadge status={p.status} /></div>
        <p className="mt-1 line-clamp-2 text-muted">{p.data.description || 'No description yet.'}</p>
        <div className="mt-3">{s.features > 0 && <FeatureBar stats={s} />}<div className="mt-1 text-xs text-muted">{progressText(s.featuresCompleted, s.features)}</div></div>
        <div className={cx('mt-3 grid gap-2', s.featuresAwaitingApproval > 0 ? 'grid-cols-4' : 'grid-cols-3')}>
          <Stat label="Features" value={s.features} />{s.featuresAwaitingApproval > 0 && <Stat label="Need your OK" value={s.featuresAwaitingApproval} />}<Stat label="Done" value={s.featuresCompleted} /><Stat label="Open issues" value={s.issuesOpen} />
        </div>
        {needsApproval(p) && <p className="mt-2 text-xs text-warn">The project definition {s.featuresAwaitingApproval > 0 && 'also '}needs your OK</p>}
      </Card>
    </Link>
  );
}

/** Loaded apart from the first screen: it pages back past records Claude created until it has enough of your lines. */
export const RecentActivity = lazyPage(() => import('./recent-activity.tsx'), 'RecentActivity');

/** Only someone without a project sees it, so it stays out of the first screen's script. */
const FirstRun = lazyPage(() => import('./pages-projects.tsx'), 'FirstRun');

/** Loaded apart from the first screen, like the first steps, so the entry script stays small. */
const OverviewBody = lazyPage(() => import('./pages-projects.tsx'), 'OverviewBody');

/** "While you were away" (experimental). It reads its own setting, and stays quiet while its script loads. */
const AwayCard = lazyPage(() => import('./away-card.tsx'), 'AwayCard', null);

/** The chat with a tab for each project (Settings → Experimental → Chat). Loaded apart from the first screen. */
const OverviewChat = lazyPage(() => import('./overview-chat.tsx'), 'OverviewChat', null);

/** The idea box (Settings → Experimental → Idea box). Loaded apart from the first screen. */
const IdeaBox = lazyPage(() => import('./idea-box.tsx'), 'IdeaBox', null);

/** "Your planner is running out of room" (Settings → Experimental → Room on your planner). Loaded apart from the first screen, and only while the switch is on. */
const RoomLine = lazyPage(() => import('./room-card.tsx'), 'RoomLine', null);

export function Overview() {
  const ov = useAsync(() => api.overview(), []);
  const [q, setQ] = useState('');
  // The search box belongs to the "One project list" switch, which counts as off until it has been read.
  const ctx = useOutletContext<Pick<ProjectCtx, 'expState'> | undefined>();
  const oneList = typeof ctx?.expState === 'object' && ctx.expState.one_project_list === true;
  const oneChat = typeof ctx?.expState === 'object' && ctx.expState.chat === true;
  const ideaBox = typeof ctx?.expState === 'object' && ctx.expState.idea_box === true;
  const roomOn = typeof ctx?.expState === 'object' && ctx.expState.planner_room === true;
  if (!ov.data) return <LoadState error={ov.error} onRetry={ov.reload} />;
  // With no project yet, the first steps are the whole page: one way to start, and no empty lists.
  if (ov.data.length === 0) return <><PageHeader title="Overview" />{roomOn && <RoomLine />}<FirstRun /></>;
  return (
    <>
      <PageHeader title="Overview" help="Where every project stands. Everything here comes from what you entered." actions={<LinkButton to="/projects/new" variant="primary">New project</LinkButton>} />
      {roomOn && <RoomLine />}
      <AwayCard projects={ov.data.map((x) => ({ id: x.project.id, name: x.project.title, waiting: x.summary.featuresAwaitingApproval }))} />
      {ideaBox && <IdeaBox projects={ov.data.map((x) => x.project)} />}
      {oneChat && <OverviewChat projects={ov.data.map((x) => x.project)} />}
      <OverviewBody items={ov.data} recent={<RecentActivity pid={null} want={10} />} oneList={oneList} q={q} setQ={setQ} />
    </>
  );
}
