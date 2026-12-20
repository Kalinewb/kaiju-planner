import { Link } from 'react-router-dom';
import { api } from './api.ts';
import { useProject } from './App.tsx';
import { Card, LinkButton, LoadState, PageHeader, useAsync } from './ui.tsx';
import { StructureCards } from './pages-projects.tsx';
import { MoreLinks } from './place-links.tsx';
import { PLACE_LINKS } from './places.ts';

/** What the project is, its components, and one list of everything else in it. */
export function ProjectPage() {
  const { project, expState } = useProject();
  const parts = useAsync(() => api.list({ project: project.id, kind: 'part' }), [project.id]);
  const feats = useAsync(() => api.list({ project: project.id, kind: 'feature' }), [project.id]);
  const tasks = useAsync(() => api.list({ project: project.id, kind: 'task' }), [project.id]);
  if (!parts.data || !feats.data || !tasks.data) return <LoadState error={parts.error ?? feats.error ?? tasks.error} onRetry={() => { for (const x of [parts, feats, tasks]) x.reload(); }} />;
  const about = project.data.vision || project.data.description;
  return (
    <>
      <PageHeader title="Project" help="What it is, its components, and everything else in this project." />
      <Card className="mb-4">
        <h2 className="mb-1 font-semibold">What it is</h2>
        {about
          ? <p className="whitespace-pre-wrap break-words">{about}</p>
          : <p className="text-muted">No description yet. <Link className="tap-link text-accent" to={`/p/${project.id}/definition`}>Add one in Project definition</Link></p>}
      </Card>
      {typeof expState === 'object' && expState.print_plan && <LinkButton className="mb-4 min-h-11" to={`/p/${project.id}/plan`}>Print or save as PDF</LinkButton>}
      <StructureCards pid={project.id} parts={parts.data} feats={feats.data} tasks={tasks.data} title="Its components" emptyText="No components yet. Open Structure to add the first one." />
      <h2 className="mb-1 mt-6 font-semibold">More in this project</h2>
      <MoreLinks pid={project.id} links={PLACE_LINKS.project} />
    </>
  );
}
