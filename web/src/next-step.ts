// The "Next step" guide: which first step a project is on. Pure, so it can be tested without a browser.
import type { Entity } from '../../shared/schema.ts';
import type { TokenInfo } from './api.ts';

export type StepAction = { to: string } | { quickAdd: true };
/** `to` is relative to /p/:pid/, except '/settings'. */
export interface Step { id: string; title: string; why: string; action: StepAction; done: boolean }
export interface NextSteps { steps: Step[]; next: Step | null; done: boolean; index: number | null }

export function nextSteps({ projectApproved, features, briefs, tokens }: {
  projectApproved: boolean;
  features: Pick<Entity, 'id' | 'status' | 'approved'>[];
  briefs: unknown[];
  tokens: Pick<TokenInfo, 'last_used'>[];
}): NextSteps {
  const live = features.filter((f) => f.status !== 'Rejected');
  const page = (f?: { id: string }) => ({ to: f ? `features/${f.id}` : 'features' });
  const steps: Step[] = [
    { id: 'approve-project', title: 'Approve what the project is', why: 'Check your answers and approve them, so Claude Code can rely on them.',
      action: { to: 'definition' }, done: projectApproved },
    { id: 'first-idea', title: 'Write down your first idea', why: 'Add one thing you want it to do. Only the name is needed.',
      action: { quickAdd: true }, done: live.length > 0 },
    { id: 'approve-feature', title: 'Approve a feature', why: 'Only approved features are given to Claude Code as instructions.',
      action: page(live.find((f) => !f.approved)), done: features.some((f) => !!f.approved) },
    { id: 'save-brief', title: 'Save a brief for Claude Code', why: 'Open a feature, press Generate brief, then Save draft or Approve this brief.',
      action: page(live.find((f) => f.approved)), done: briefs.length > 0 },
    { id: 'connect', title: 'Connect Claude Code', why: 'Connect Claude Code so it can read your plans, using Settings.',
      action: { to: '/settings' }, done: tokens.some((t) => !!t.last_used) },
  ];
  const at = steps.findIndex((s) => !s.done);
  return { steps, next: steps[at] ?? null, done: at < 0, index: at < 0 ? null : at + 1 };
}

/** The part of localStorage used here. */
type Flags = Pick<Storage, 'getItem' | 'setItem'>;

/** Whether the flag is set. Storage that cannot be read counts as not set. */
export function flagSet(storage: Flags, key: string): boolean {
  try { return storage.getItem(key) === '1'; } catch { return false; }
}

/** Sets the flag. False when it could not be written. */
export function setFlag(storage: Flags, key: string): boolean {
  try { storage.setItem(key, '1'); return true; } catch { return false; }
}

export const hiddenKey = (pid: string) => `kaiju-next-step-hidden:${pid}`;
export const doneKey = (pid: string) => `kaiju-next-step-done:${pid}`;
