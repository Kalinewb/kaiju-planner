import type { PlanDocument } from './plan-document.ts';

const Mark = ({ on }: { on: boolean }) => (on ? <span className="text-sm text-ai"> (suggested by Claude, not approved yet)</span> : null);

/** A plan from its definition to its roadmap, for the printed page and for the copies kept on a device. */
export function PlanBody({ plan }: { plan: PlanDocument }) {
  return (
    <>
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
    </>
  );
}
