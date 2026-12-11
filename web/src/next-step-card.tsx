// The "Next step" card (experimental, next_step): what to do next in this project. The rules are in next-step.ts.
import { useEffect, useState } from 'react';
import { api } from './api.ts';
import { Button, Card, LinkButton, useAsync } from './ui.tsx';
import { doneKey, flagSet, hiddenKey, nextSteps, setFlag } from './next-step.ts';
import type { NextSteps } from './next-step.ts';

// localStorage is looked up inside each call, so a browser that refuses it throws where flagSet and setFlag catch it.
const storage = {
  getItem: (key: string) => localStorage.getItem(key),
  setItem: (key: string, value: string) => localStorage.setItem(key, value),
};

export function NextStepView({ pid, result, onHide, onQuickAdd }: { pid: string; result: NextSteps; onHide: () => void; onQuickAdd: () => void }) {
  const { next, index, steps } = result;
  const hide = <Button variant="ghost" className="min-h-11" onClick={onHide}>Hide this guide</Button>;
  if (!next) return <Card className="my-4"><p className="mb-2">You have done every first step.</p>{hide}</Card>;
  const action = next.action;
  return (
    <Card className="my-4 min-w-0">
      <h2 className="mb-1 font-semibold">Your next step</h2>
      <p className="mb-3">{next.why}</p>
      {'to' in action
        ? <LinkButton to={action.to.startsWith('/') ? action.to : `/p/${pid}/${action.to}`} variant="primary" className="min-h-11">{next.title}</LinkButton>
        : <Button variant="primary" className="min-h-11" onClick={onQuickAdd}>{next.title}</Button>}
      <p className="mt-3 text-sm text-muted">Step {index} of {steps.length}</p>
      <details>
        <summary className="min-h-11 cursor-pointer py-2.5 text-sm">See all steps</summary>
        <ol className="mb-2 list-decimal space-y-1 pl-5">
          {steps.map((s) => <li key={s.id}>{s.title}: <span className="text-muted">{s.done ? 'done' : 'not done yet'}</span></li>)}
        </ol>
      </details>
      {hide}
    </Card>
  );
}

function LoadedNextStep({ pid, onHide }: { pid: string; onHide: () => void }) {
  const features = useAsync(() => api.list({ project: pid, kind: 'feature' }), [pid]);
  const briefs = useAsync(() => api.list({ project: pid, kind: 'brief' }), [pid]);
  const tokens = useAsync(() => api.tokens(), [pid]);
  // The card is a guide, not part of the page: if it cannot be worked out, it stays out of the way.
  const failed = features.error || briefs.error || tokens.error;
  const result = !failed && features.data && briefs.data && tokens.data
    ? nextSteps({ projectApproved: true, features: features.data, briefs: briefs.data, tokens: tokens.data })
    : null;
  const finished = !!result?.done;
  useEffect(() => { if (finished) setFlag(storage, doneKey(pid)); }, [finished, pid]);
  if (!result) return null;
  return <NextStepView pid={pid} result={result} onHide={onHide} onQuickAdd={() => window.dispatchEvent(new Event('kaiju-quick-add'))} />;
}

function ProjectNextStep({ pid, approved }: { pid: string; approved: boolean }) {
  // Read once, so the all-done message stays on screen after it has marked itself as seen.
  const [hidden, setHidden] = useState(() => flagSet(storage, hiddenKey(pid)) || flagSet(storage, doneKey(pid)));
  // An unapproved project is already told to review its definition.
  if (!approved || hidden) return null;
  return <LoadedNextStep pid={pid} onHide={() => { setFlag(storage, hiddenKey(pid)); setHidden(true); }} />;
}

export function NextStepCard({ pid, approved }: { pid: string; approved: boolean }) {
  // Keyed, so moving to another project starts afresh.
  return <ProjectNextStep key={pid} pid={pid} approved={approved} />;
}
