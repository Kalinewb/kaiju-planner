import { cloneElement, createContext, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { Link } from 'react-router-dom';
import { mutations } from './api.ts';
import { backCloses, isOnTop, openLayer, topLayer } from './layers.ts';
import { closesPanel, holdFocus, keepTabInside } from './panel.ts';
import { useScope } from './scope.tsx';
import { unsaved } from './unsaved.ts';
import type { Form, Panel, Words } from './unsaved.ts';
import type { ReactNode, ReactElement, ComponentProps, RefObject } from 'react';
import { CATEGORY_LABEL } from '../../shared/schema.ts';
import type { Category, Entity } from '../../shared/schema.ts';
import { NO_FEATURES, progressText } from '../../shared/progress.ts';
import type { FeatureProgress } from '../../shared/progress.ts';

export const cx = (...a: (string | false | undefined | null)[]) => a.filter(Boolean).join(' ');

/** Gives an icon-only button hover text that is its spoken name, so the two cannot differ. */
export const withHint = (button: ReactElement<{ 'aria-label': string; title?: string }>) => cloneElement(button, { title: button.props['aria-label'] });

/** The look of one option in a segmented control (a switch on a bg-sunken track): the chosen one is accent-coloured in light and dark. */
export const segmentClass = (selected: boolean) => selected ? 'bg-accent font-medium text-accent-fg' : 'text-muted hover:text-fg';

/**
 * Runs one save at a time, so a second press never makes a second record. A press while one is running does nothing,
 * even before the buttons have been redrawn as disabled; `busy` is for disabling them.
 */
export function useOnce(): [boolean, (job: () => Promise<void>) => Promise<void>] {
  const running = useRef(false);
  const [busy, setBusy] = useState(false);
  const run = useCallback(async (job: () => Promise<void>) => {
    if (running.current) return;
    running.current = true; setBusy(true);
    try { await job(); } finally { running.current = false; setBusy(false); }
  }, []);
  return [busy, run];
}

type Variant = 'default' | 'primary' | 'danger' | 'ghost';

/** How a button looks. Shared by Button and LinkButton, so the two cannot drift apart. */
export function buttonClass(variant: Variant = 'default', className?: string) {
  return cx(
    'inline-flex items-center justify-center gap-1.5 rounded-lg px-3 py-1.5 text-sm font-medium transition-colors disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer',
    variant === 'primary' && 'bg-accent text-accent-fg hover:opacity-90',
    variant === 'default' && 'border border-line bg-panel hover:bg-sunken',
    variant === 'danger' && 'border border-bad/40 text-bad hover:bg-bad-soft',
    variant === 'ghost' && 'hover:bg-sunken text-muted',
    className);
}

export function Button({ variant, className, ...p }: ComponentProps<'button'> & { variant?: Variant }) {
  return <button {...p} className={buttonClass(variant, className)} />;
}

/** A link to another page that looks like a button. Use it instead of a button inside a link: one action, one Tab stop. */
export function LinkButton({ variant, className, ...p }: ComponentProps<typeof Link> & { variant?: Variant }) {
  // styles.css makes every <button> finger sized on touch screens; a link has to ask for it.
  return <Link {...p} className={buttonClass(variant, cx('pointer-coarse:min-h-11', className))} />;
}

export function Logo() {
  return <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-accent text-accent-fg" aria-hidden><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round"><path d="M6 18V6l6 7 6-7v12" /></svg></div>;
}

export function Card({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cx('rounded-xl border border-line bg-panel p-4', className)}>{children}</div>;
}

/** What an experimental page shows while it is switched off: what is off, where to turn it on, and a button to get there. */
export function TurnedOff({ what, then }: { what: string; then: string }) {
  return (
    <Card>
      <p className="font-medium">{what}</p>
      <p className="mt-1 text-muted">{then}</p>
      <LinkButton variant="primary" className="mt-3 min-h-11" to="/settings">Open Settings</LinkButton>
    </Card>
  );
}

/** What went wrong. It scrolls into sight, because the button that failed can be far down the page on a phone. */
export function PageError({ text, className }: { text: string; className: string }) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => { box.current?.scrollIntoView({ block: 'center' }); }, [text]);
  return <div ref={box} role="alert" className={className}>{text}</div>;
}

/**
 * A page's title. On its own page it is the one top-level heading. Inside a component the component's
 * name is that heading (see NodeLayout), so the page title is a second-level heading instead. It is not
 * an <h2> tag, because other screens count the <h2> tags on a page as its sections.
 */
const ASSISTANT_NAME = 'Planning assistant';
/** Inside a project, the name of the Planning assistant in a page's line of help is a link to it. */
export function linkAssistant(help: string, projectBase: string): ReactNode {
  const at = help.indexOf(ASSISTANT_NAME);
  if (!projectBase || at < 0) return help;
  return <>{help.slice(0, at)}<Link className="text-accent underline" to={`${projectBase}/assistant`}>{ASSISTANT_NAME}</Link>{help.slice(at + ASSISTANT_NAME.length)}</>;
}

/** `headingId` makes the heading a place the keyboard can be sent to (focus() works, Tab does not stop on it). */
export function PageHeader({ title, help, actions, headingId }: { title: string; help?: string; actions?: ReactNode; headingId?: string }) {
  const scope = useScope();
  const inComponent = scope.nodeId !== null;
  return (
    <div className="mb-5 flex flex-wrap items-start justify-between gap-3">
      <div className="min-w-0">
        {inComponent
          ? <div id={headingId} tabIndex={headingId ? -1 : undefined} role="heading" aria-level={2} className="break-words text-xl font-semibold tracking-tight">{title}</div>
          : <h1 id={headingId} tabIndex={headingId ? -1 : undefined} className="break-words text-xl font-semibold tracking-tight">{title}</h1>}
        {help && <p className="mt-1 max-w-2xl text-muted">{linkAssistant(help, scope.projectBase)}</p>}
      </div>
      <div className="flex flex-wrap gap-2">{actions}</div>
    </div>
  );
}

const STATUS_TONE: Record<string, string> = {
  Completed: 'bg-ok-soft text-ok', Approved: 'border border-ok/50 text-ok', Live: 'bg-ok-soft text-ok', Resolved: 'bg-ok-soft text-ok', Verified: 'bg-ok-soft text-ok',
  'In development': 'bg-accent-soft text-accent', 'In progress': 'bg-accent-soft text-accent', Testing: 'bg-accent-soft text-accent', 'In review': 'bg-accent-soft text-accent',
  Rejected: 'bg-bad-soft text-bad', 'On hold': 'bg-warn-soft text-warn', 'Needs clarification': 'bg-warn-soft text-warn', 'Not decided': 'bg-warn-soft text-warn',
};
export function StatusBadge({ status }: { status: string }) {
  return <span className={cx('inline-block shrink-0 whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-medium', STATUS_TONE[status] ?? 'bg-sunken text-muted')}>{status === 'Completed' || status === 'Verified' ? '✓ ' : ''}{status || '—'}</span>;
}

const CAT_TONE: Record<Category, string> = {
  user: 'bg-sunken text-muted', approved: 'bg-ok-soft text-ok', ai: 'bg-ai-soft text-ai',
  clarify: 'bg-warn-soft text-warn', undecided: 'bg-warn-soft text-warn',
};
export function CategoryBadge({ cat }: { cat: Category }) {
  return <span className={cx('inline-block rounded px-1.5 py-0.5 text-xs font-medium', CAT_TONE[cat])}>{CATEGORY_LABEL[cat]}</span>;
}

export function Empty({ children }: { children: ReactNode }) {
  return <div className="rounded-xl border border-dashed border-line p-8 text-center text-muted">{children}</div>;
}

/** Shown while a page has nothing to show yet: first "Loading…", then, if that failed, what happened and what to do. */
export function LoadState({ error, onRetry, children }: { error: string | null; onRetry?: () => void; children?: ReactNode }) {
  if (!error) return <div role="status" className="text-muted">Loading…</div>;
  return (
    <div role="alert" className="rounded-xl border border-line bg-panel p-5">
      <p>{error}</p>
      {onRetry && <Button type="button" variant="primary" className="mt-3 min-h-11" onClick={onRetry}>Try again</Button>}
      {children}
    </div>
  );
}

/**
 * The record a side panel was opened with, kept as new as the list that is read again, so that the form in it
 * sees changes made elsewhere. A record that is deleted stays as it was last read.
 */
export function useNewest(opened: Entity | undefined, list: Entity[] | null): Entity | undefined {
  const [kept, setKept] = useState(opened);
  const base = kept && opened && kept.id === opened.id && kept.updated_at >= opened.updated_at ? kept : opened;
  const read = base && list?.find((e) => e.id === base.id);
  const newest = read && read.updated_at > base.updated_at ? read : base;
  if (newest !== kept) setKept(newest);
  return newest;
}

/**
 * Whether the record a side panel was opened with is gone from the list that was read again, so it was deleted
 * somewhere else. Pass the list of every record of that kind in the project: a list narrowed to one component
 * would also lose a record that was only moved to another one. Nothing is gone before the list has arrived.
 */
export function wasDeleted(opened: Entity | undefined, fullList: Entity[] | null | undefined): boolean {
  return !!opened && !!fullList && !fullList.some((e) => e.id === opened.id);
}

/** Shown above a form that is kept because it holds typed text, after its record was deleted somewhere else. */
export function DeletedElsewhere({ what }: { what: string }) {
  return <div role="alert" className="mb-4 rounded-lg bg-warn-soft px-3 py-2 text-sm text-warn">This {what} was deleted somewhere else, so it cannot be saved now. Copy any text you want to keep, or restore the {what} from the Trash page and then save.</div>;
}

export function Progress({ value, label }: { value: number; label?: string }) {
  return (
    <div className="h-1.5 w-full overflow-hidden rounded-full bg-track" role="progressbar" aria-label="Progress" aria-valuetext={label} aria-valuenow={value} aria-valuemin={0} aria-valuemax={100}>
      <div className="h-full rounded-full bg-accent" style={{ width: `${value}%` }} />
    </div>
  );
}

/** The progress bar of a project or component. With no features it says so instead of showing an empty bar. */
export function FeatureBar({ stats }: { stats: FeatureProgress }) {
  if (!stats.features) return <div className="text-xs text-muted">{NO_FEATURES}</div>;
  return <Progress value={stats.progress} label={progressText(stats.featuresCompleted, stats.features)} />;
}

export function Explain({ term, children }: { term: string; children: ReactNode }) {
  return <details className="my-2 rounded-lg bg-sunken px-3 py-2 text-sm"><summary className="cursor-pointer font-medium">What is {term}?</summary><div className="mt-1 text-muted">{children}</div></details>;
}

/** What Tab can reach in a dialog: not what is switched off, hidden or folded away. */
export const tabStops = (dialog: HTMLElement) => [...dialog.querySelectorAll<HTMLElement>('button, a[href], input, select, textarea, summary, [tabindex]:not([tabindex=\'-1\'])')]
  .filter((el) => !el.matches(':disabled') && el.tabIndex !== -1 && (el.checkVisibility?.({ visibilityProperty: true }) ?? el.getClientRects().length > 0));

/**
 * Records a dialog as the one on top while it is open (layers.ts): it owns Tab and Escape, and it is drawn above every dialog
 * that opened before it. `before` is the control the keyboard was on when it opened.
 */
export function useLayer(dialog: RefObject<HTMLElement | null>, before: HTMLElement | null = null, open = true, raise?: RefObject<HTMLElement | null>) {
  useLayoutEffect(() => (open && dialog.current ? openLayer(dialog.current, before, raise?.current ?? dialog.current) : undefined), [dialog, before, open, raise]);
}

/** Has the browser's Back button close this dialog while it is on top, instead of changing the page under it (leave-guard.tsx). */
export function useBackCloses(dialog: RefObject<HTMLElement | null>, close: () => void, open = true) {
  // Under the login screen the dialogs are out of sight, so Back leaves them alone.
  const hidden = useContext(OutOfSight);
  useLayoutEffect(() => (open && !hidden && dialog.current ? backCloses(dialog.current, close) : undefined), [dialog, close, open, hidden]);
}

/** Tab stays inside this dialog while it is the one on top. */
export function useTabInside(dialog: RefObject<HTMLElement | null>, open = true) {
  useEffect(() => {
    if (!open) return;
    const h = (e: KeyboardEvent) => {
      if (!isOnTop(dialog.current)) return;
      const next = keepTabInside(e, tabStops(dialog.current!), document.activeElement);
      if (next) { e.preventDefault(); next.focus(); }
    };
    window.addEventListener('keydown', h, true); return () => window.removeEventListener('keydown', h, true);
  }, [dialog, open]);
}

/** `focusCancel` starts the keyboard on the cancel button, for a question where Enter must not be the risky answer. */
export function Confirm({ title, body, confirmLabel, cancelLabel = 'Cancel', focusCancel, danger, raise, onConfirm, onCancel }: { raise?: RefObject<HTMLElement | null>; title: string; body: ReactNode; confirmLabel: string; cancelLabel?: string; focusCancel?: boolean; danger?: boolean; onConfirm: () => void; onCancel: () => void }) {
  const dialog = useRef<HTMLDivElement>(null);
  // Escape answers only the question on top: one open under search or another question stays open.
  useEffect(() => { const h = (e: KeyboardEvent) => e.key === 'Escape' && isOnTop(dialog.current) && onCancel(); window.addEventListener('keydown', h); return () => window.removeEventListener('keydown', h); }, [onCancel]);
  const answer = useRef<HTMLButtonElement>(null);
  // Read while drawing: by the time effects run, autoFocus has already moved the keyboard into the question.
  const [before] = useState(() => document.activeElement as HTMLElement | null);
  // Never "already inside": the starting button takes the keyboard again if this effect is run a second time.
  useLayer(dialog, before, true, raise);
  useBackCloses(dialog, onCancel);
  useEffect(() => holdFocus<HTMLElement>({ contains: () => false, focus: () => answer.current?.focus() }, before), [before]);
  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      // The dialog opened last owns Tab, wherever it comes in the page (layers.ts). Page order only stands in until it is recorded.
      if (topLayer() ? !isOnTop(dialog.current) : [...document.querySelectorAll('[aria-modal="true"]:not([data-panel])')].at(-1) !== dialog.current) return;
      const next = keepTabInside(e, tabStops(dialog.current!), document.activeElement);
      if (next) { e.preventDefault(); next.focus(); }
    };
    window.addEventListener('keydown', h, true); return () => window.removeEventListener('keydown', h, true);
  }, []);
  return (
    <div ref={dialog} className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 enter-layer" role="dialog" aria-modal="true" aria-label={title}>
      <div className="enter-question max-h-full w-full max-w-md overflow-y-auto rounded-xl border border-line bg-panel p-5 shadow-xl">
        <h2 className="break-words text-lg font-semibold">{title}</h2>
        <div className="mt-2 text-muted">{body}</div>
        <div className="mt-5 flex flex-wrap justify-end gap-2">
          {/* type="button": a question can sit inside a form, and answering it must not also save that form. */}
          <Button type="button" ref={focusCancel ? answer : undefined} onClick={onCancel} autoFocus={focusCancel}>{cancelLabel}</Button>
          <Button type="button" ref={focusCancel ? undefined : answer} variant={danger ? 'danger' : 'primary'} onClick={onConfirm} autoFocus={!focusCancel}>{confirmLabel}</Button>
        </div>
      </div>
    </div>
  );
}

export function useAsync<T>(fn: () => Promise<T>, deps: unknown[]) {
  const [data, setData] = useState<T | null>(null);
  const [failure, setFailure] = useState<{ message: string; status?: number } | null>(null);
  const [tick, setTick] = useState(0);
  // `reads` counts the reads that succeeded and `busy` says one is under way, so a page can tell "read again and not there" from "not read yet".
  const [reads, setReads] = useState(0);
  const [busy, setBusy] = useState(false);
  const version = useSyncExternalStore((cb) => { mutations.subs.add(cb); return () => { mutations.subs.delete(cb); }; }, () => mutations.n);
  // An old failure says nothing about what is being asked for now.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => setFailure(null), deps);
  useEffect(() => {
    let live = true;
    setBusy(true);
    fn().then((d) => { if (live) { setData(d); setFailure(null); setReads((n) => n + 1); setBusy(false); } }).catch((e) => { if (live) { setFailure({ message: e.message, status: e.status }); setBusy(false); } });
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...deps, tick, version]);
  // Clearing the failure first shows "Loading…" again, so "Try again" visibly does something even if it fails again.
  // `refresh` is for checks that run by themselves: it reads again but keeps a failure on screen until a read succeeds.
  const refresh = () => setTick((t) => t + 1);
  return { data, error: failure?.message ?? null, errorStatus: failure?.status, reads, busy, reload: () => { setFailure(null); refresh(); }, refresh };
}

export const fmtDate = (iso: string | null | undefined) => iso ? new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : '';

export { fmtDay } from './dates.ts';

/** The words on the browser tab (page-title.ts). Only the screen as a whole calls this, never a part of it. */
/** True for screens kept out of sight under the login screen (keep-under-login.tsx). */
export const OutOfSight = createContext(false);

/** Names the browser tab. A screen kept out of sight leaves the name alone, so no plan shows in the tab while logged out. */
export function useTabTitle(title: string) {
  const hidden = useContext(OutOfSight);
  useEffect(() => { if (!hidden) document.title = title; }, [title, hidden]);
}

/** The side panel a form is in, if any. */
const PanelContext = createContext<Panel | null>(null);

/**
 * A form says here whether it holds unsaved changes, so that closing or leaving it asks first (unsaved.ts).
 * Set `dirty` on the returned form to false when its content is saved or deleted, before moving on.
 */
export function useUnsaved(dirty: boolean, discard?: () => void, words?: Words, question?: Words): Form {
  const panel = useContext(PanelContext);
  const [form] = useState<Form>(() => ({ panel, dirty: false }));
  useLayoutEffect(() => { form.dirty = dirty; form.discard = discard; form.words = words; form.question = question; });
  useLayoutEffect(() => unsaved.add(form), [form]);
  return form;
}

/** The one side panel: every page that adds or edits something beside the list uses it. */
export function Drawer({ title, onClose, actions, children }: { title: string; onClose: () => void; actions?: ReactNode; children: ReactNode }) {
  const panel = useRef<HTMLDivElement>(null);
  const shell = useRef<HTMLDivElement>(null);
  const [id] = useState<Panel>(() => ({ close: onClose }));
  useLayoutEffect(() => { id.close = onClose; });
  // Close, Escape and a click outside all come here, so unsaved changes in the panel are asked about first.
  const close = useCallback(() => unsaved.leave({ by: 'closing a panel', panel: id }, onClose), [id, onClose]);
  const [before] = useState(() => document.activeElement as HTMLElement | null);
  useLayer(shell, before);
  useBackCloses(shell, close);
  useEffect(() => holdFocus<HTMLElement>(panel.current!, before), [before]);
  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      // The phone menu is a dialog too (App.tsx), but it never takes Tab or Escape from a panel opened over it.
      const modals = document.querySelectorAll('[aria-modal="true"]:not([data-menu])');
      // Tab stays in the panel, unless a question or search box is open over it.
      if ([...modals].every((m) => m === panel.current)) {
        const next = keepTabInside(e, tabStops(panel.current!), document.activeElement);
        if (next) { e.preventDefault(); next.focus(); }
      }
      if (!closesPanel(e, panel.current, modals)) return;
      // The key stops here: a question that closing brings up must not take the same press as its answer.
      e.stopPropagation(); close();
    };
    // Capture: look for a question on top of the panel before its own Escape handler removes it.
    window.addEventListener('keydown', h, true); return () => window.removeEventListener('keydown', h, true);
  }, [close]);
  const closeButton = <Button variant="ghost" onClick={close}>Close</Button>;
  return (
    <div ref={shell} className="fixed inset-0 z-40 flex justify-end bg-black/40 enter-layer" onClick={close}>
      <div ref={panel} data-panel role="dialog" aria-modal="true" aria-label={title} tabIndex={-1} className="enter-panel h-full w-full max-w-lg overflow-y-auto bg-panel p-5 outline-none" onClick={(e) => e.stopPropagation()}>
        <div className="mb-3 flex items-start justify-between gap-2"><h2 className="min-w-0 break-words text-lg font-semibold">{title}</h2>{actions ? <div className="flex shrink-0 gap-2">{actions}{closeButton}</div> : closeButton}</div>
        <PanelContext.Provider value={id}>{children}</PanelContext.Provider>
      </div>
    </div>
  );
}

export function TypeBadge({ type }: { type?: string }) {
  return <span className="inline-block whitespace-nowrap rounded bg-accent-soft px-1.5 py-0.5 text-xs font-medium text-accent">{type || 'Component'}</span>;
}
