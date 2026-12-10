// The Overview, in the first-screen script. The other project pages (pages-projects.tsx) load when first opened.
import { Link } from 'react-router-dom';
import type { Entity } from '../../shared/schema.ts';
import { api } from './api.ts';
import type { Summary } from './api.ts';
import { Card, FeatureBar, LinkButton, LoadState, PageHeader, StatusBadge, cx, useAsync } from './ui.tsx';
import { progressText } from '../../shared/progress.ts';
import { lazyPage } from './lazy-page.tsx';

function Stat({ label, value, hint }: { label: string; value: number | string; hint?: string }) {
  return <div><div className="text-xl font-semibold">{value}</div><div className="text-xs text-muted">{label}</div>{hint && <div className="mt-1 text-xs text-warn">{hint}</div>}</div>;
}

export function ProjectCard({ p, s }: { p: Entity; s: Summary }) {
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

/** Loaded apart from the first screen: it pages back past records Claude created until it has enough of your lines. */
export const RecentActivity = lazyPage(() => import('./recent-activity.tsx'), 'RecentActivity');

/** Only someone without a project sees it, so it stays out of the first screen's script. */
const FirstRun = lazyPage(() => import('./pages-projects.tsx'), 'FirstRun');

export function Overview() {
  const ov = useAsync(() => api.overview(), []);
  if (!ov.data) return <LoadState error={ov.error} onRetry={ov.reload} />;
  // With no project yet, the first steps are the whole page: one way to start, and no empty lists.
  if (ov.data.length === 0) return <><PageHeader title="Overview" /><FirstRun /></>;
  return (
    <>
      <PageHeader title="Overview" help="Where every project stands. Everything here comes from what you entered." actions={<LinkButton to="/projects/new" variant="primary">New project</LinkButton>} />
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
      <h2 className="mb-2 mt-8 font-semibold">Recent activity</h2>
      <Card><RecentActivity pid={null} want={10} /></Card>
    </>
  );
}
