import { useState } from 'react';
import { Navigate } from 'react-router-dom';
import type { Entity } from '../../shared/schema.ts';
import { api } from './api.ts';
import { useProject } from './App.tsx';
import { planDocument } from './plan-document.ts';
import { Button, LoadState, useAsync } from './ui.tsx';

/** iPhones and iPads, including an iPad that calls itself a Mac: the ones where Print can sit behind Share. */
export function isAppleTouch(platform: string, userAgent: string, maxTouchPoints: number): boolean {
  return /iPhone|iPad|iPod/.test(`${platform} ${userAgent}`) || (/Mac/.test(platform) && maxTouchPoints > 1);
}

const CANNOT_PRINT = 'Your browser cannot print from here. Open your planner in Safari, Chrome, Edge or Firefox and try again.';
const Mark = ({ on }: { on: boolean }) => (on ? <span className="text-sm text-ai"> (suggested by Claude, not approved yet)</span> : null);

/** The whole plan on one page, ready for the device's own print window. Only while 'Print your plan' is on. */
export function PlanPrintPage() {
  const { project, expState } = useProject();
  if (expState === 'loading') return <LoadState error={null} />;
  if (expState === 'failed' || expState.print_plan !== true) return <Navigate to=".." replace />;
  return <Plan project={project} />;
}

function Plan({ project }: { project: Entity }) {
  const feats = useAsync(() => api.list({ project: project.id, kind: 'feature' }), [project.id]);
  const tasks = useAsync(() => api.list({ project: project.id, kind: 'task' }), [project.id]);
  const issues = useAsync(() => api.list({ project: project.id, kind: 'issue' }), [project.id]);
  const phases = useAsync(() => api.list({ project: project.id, kind: 'phase' }), [project.id]);
  const [failed, setFailed] = useState(false);
  // Never a half-built plan: nothing shows, and nothing can be printed, until every list is here.
  if (!feats.data || !tasks.data || !issues.data || !phases.data) return <LoadState error={feats.error ?? tasks.error ?? issues.error ?? phases.error} onRetry={() => { for (const x of [feats, tasks, issues, phases]) x.reload(); }} />;
  const plan = planDocument({ project, features: feats.data, tasks: tasks.data, issues: issues.data, phases: phases.data, now: new Date() });
  const print = () => { setFailed(false); try { window.print(); } catch { setFailed(true); } };
  return (
    <div className="mx-auto max-w-3xl break-words">
      <h1 className="text-2xl font-semibold tracking-tight">{plan.title}</h1>
      <p className="mt-1 text-muted">{plan.dateLine} · {plan.approved ? 'Project definition approved' : 'Project definition not approved yet'}</p>
      <Button variant="primary" className="mt-3 min-h-11 print:hidden" onClick={print}>Print or save as PDF</Button>
      {isAppleTouch(navigator.platform, navigator.userAgent, navigator.maxTouchPoints) && <p className="mt-2 text-sm text-muted print:hidden">If nothing opens, tap Share, then Print.</p>}
      <p role="status" className="mt-2 text-sm text-bad print:hidden">{failed && CANNOT_PRINT}</p>

      <h2 className="mb-2 mt-6 text-lg font-semibold">Project definition</h2>
      {plan.definition.length === 0 && <p className="text-muted">Nothing is written in the project definition yet.</p>}
      <dl className="space-y-3">
        {plan.definition.map((d) => (
          <div key={d.label}>
            <dt className="font-medium">{d.label}<Mark on={d.byClaude} /></dt>
            <dd className="whitespace-pre-wrap">{d.text}</dd>
          </div>
        ))}
      </dl>

      {plan.groups.length === 0 && <><h2 className="mb-2 mt-6 text-lg font-semibold">Features</h2><p className="text-muted">No features yet.</p></>}
      {plan.groups.map((g) => (
        <section key={g.title}>
          <h2 className="mb-2 mt-6 text-lg font-semibold">{g.title} <span className="font-normal text-muted">({g.count})</span></h2>
          <ul className="space-y-3">
            {g.rows.map((r, i) => (
              <li key={i} className="plan-row">
                <p className="font-medium">{r.name}<Mark on={r.byClaude} /></p>
                <p className="text-sm text-muted">{r.statusLine}</p>
                {r.description && <p className="whitespace-pre-wrap">{r.description}</p>}
              </li>
            ))}
          </ul>
        </section>
      ))}

      <h2 className="mb-2 mt-6 text-lg font-semibold">Roadmap</h2>
      {plan.phases.length === 0 && <p className="text-muted">No roadmap phases yet.</p>}
      <ol className="list-decimal space-y-2 pl-5">
        {plan.phases.map((p, i) => (
          <li key={i} className="plan-row">
            <p className="font-medium">{p.name}<Mark on={p.byClaude} /></p>
            <p className="text-sm text-muted">{p.status}{p.dates && ` · ${p.dates}`}</p>
          </li>
        ))}
      </ol>
    </div>
  );
}
