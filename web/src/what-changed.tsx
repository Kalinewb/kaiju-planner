// "What changed since you approved it" (experimental, what_changed). It only reads: approving works as before.
import { Component, useId, useState } from 'react';
import type { ReactNode } from 'react';
import { KINDS } from '../../shared/schema.ts';
import { detailValue } from '../../shared/needsPage.ts';
import { pathTo } from '../../shared/tree.ts';
import type { Entity } from '../../shared/schema.ts';
import { approvedChanges } from '../../shared/word-diff.ts';
import type { Change } from '../../shared/word-diff.ts';
import { Button } from './ui.tsx';

export const CHANGES_FAILED = 'The changes could not be shown, so here is the whole text.';

interface Props {
  kind: string;
  /** Both from the same answer of the server, so the text compared is the text on screen. */
  approved: Record<string, string>;
  data: Record<string, string>;
  /** How a choice or a link reads: a name, never an id. */
  describe: (key: string, value: string) => string;
  /** The whole text, as shown without this comparison. */
  whole: ReactNode;
}

/** If the comparison fails for any reason, one plain line and the whole text take its place. */
class Safely extends Component<{ whole: ReactNode; children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  render() {
    return this.state.failed ? <><p role="alert" className="mt-2 text-sm text-warn">{CHANGES_FAILED}</p>{this.props.whole}</> : this.props.children;
  }
}

export function WhatChanged(props: Props) {
  return <Safely whole={props.whole}><Comparison {...props} /></Safely>;
}

export const TYPING_NOT_SHOWN = 'Text you typed since the last save is not shown here.';

/** How a choice or a link reads, from the records a screen already has. */
export function describeFrom(records: Entity[], partsLoaded: boolean): Props['describe'] {
  const parts = records.filter((r) => r.kind === 'part');
  const where = (id: string) => pathTo(parts, id).map((x) => x.title).join(' › ');
  return (key, value) => records.find((r) => r.kind !== 'part' && r.id === value)?.title || detailValue(key, value, where, partsLoaded);
}

/** A button on a record's own page (its form, or the read view) that opens the comparison in place, and closes it. */
export function ChangesToggle({ children, entity, describe, typing = false }: {
  /** The words on the button while the comparison is closed. */
  children: ReactNode;
  /** The saved record, which is what is compared. */
  entity: Entity;
  describe: Props['describe'];
  /** The form holds text that is not saved yet, so it is not in the comparison. */
  typing?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const whole = (
    <dl className="mt-2 space-y-1 break-words rounded-lg bg-sunken p-3 text-sm">
      {(KINDS[entity.kind]?.fields ?? []).filter((f) => !f.hidden && f.key !== 'origin' && entity.data[f.key]).map((f) => (
        <div key={f.key}><dt className="inline text-muted">{f.label}: </dt><dd className="inline whitespace-pre-wrap">{describe(f.key, entity.data[f.key])}</dd></div>))}
    </dl>);
  return (
    <div className="mt-2 min-w-0">
      <Button type="button" className="min-h-11" aria-expanded={open} aria-controls={open ? id : undefined} onClick={() => setOpen((v) => !v)}>{open ? 'Hide what changed' : children}</Button>
      {open && (
        <div id={id}>
          {typing && <p className="mt-2 text-sm text-warn">{TYPING_NOT_SHOWN}</p>}
          <WhatChanged key={entity.updated_at} kind={entity.kind} approved={entity.approved!} data={entity.data} describe={describe} whole={whole} />
        </div>)}
    </div>
  );
}

function Comparison({ kind, approved, data, describe, whole }: Props) {
  const [showWhole, setShowWhole] = useState(false);
  const changes = approvedChanges(kind, approved, data);
  // Nothing to compare in the fields that are shown.
  if (!changes.length) return <>{whole}</>;
  const filled = (KINDS[kind]?.fields ?? []).filter((f) => f.key !== 'origin' && (approved[f.key] || data[f.key])).length;
  return (
    <>
      <div className="mt-2 min-w-0 space-y-3 break-words rounded-lg bg-sunken p-3 text-sm">
        <div>
          <h3 className="font-semibold">What changed since you approved it</h3>
          <p className="text-muted">{changes.length} field{changes.length === 1 ? '' : 's'} changed, {filled - changes.length} unchanged</p>
        </div>
        {changes.map((c) => <Changed key={c.key} change={c} describe={describe} />)}
      </div>
      <Button type="button" variant="ghost" className="mt-1 min-h-11" aria-expanded={showWhole} onClick={() => setShowWhole((v) => !v)}>{showWhole ? 'Hide the whole text' : 'Show the whole text'}</Button>
      {showWhole && whole}
    </>
  );
}

function Changed({ change: c, describe }: { change: Change; describe: Props['describe'] }) {
  if (c.type === 'hidden') return <p className="font-medium">{c.label} changed</p>;
  if (c.type === 'value') {
    const name = (v: string) => (v ? describe(c.key, v) : 'nothing');
    const was = name(c.before); const now = name(c.after);
    // Two links can read the same, such as two features. Say that it is another one.
    return <p><span className="font-medium">{c.label}:</span> Was: {was}. Now: {was === now ? 'a different one' : now}.</p>;
  }
  return (
    <div>
      <h4 className="font-medium">{c.label}</h4>
      {c.parts ? (
        // Struck through or underlined, so colour is never the only sign. The words in sr-only are for screen readers.
        <p className="whitespace-pre-wrap">{c.parts.map((p, i) => (p.op === 'same' ? <span key={i}>{p.text}</span>
          : p.op === 'del' ? <del key={i} className="bg-bad-soft text-fg line-through"><span className="sr-only">removed: </span>{p.text}</del>
            : <ins key={i} className="bg-ok-soft text-fg underline"><span className="sr-only">added: </span>{p.text}</ins>))}</p>
      ) : (
        <>
          <p className="text-muted">Before:</p>
          <p className="whitespace-pre-wrap border-l-2 border-line pl-2">{c.before || 'nothing'}</p>
          <p className="mt-2 text-muted">Now:</p>
          <p className="whitespace-pre-wrap border-l-2 border-accent pl-2">{c.after || 'nothing'}</p>
        </>
      )}
    </div>
  );
}
