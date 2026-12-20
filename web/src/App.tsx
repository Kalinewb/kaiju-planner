import { Fragment, Suspense, lazy, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { flushSync } from 'react-dom';
import { Link, NavLink, Navigate, Outlet, Route, Routes, UNSAFE_NavigationContext, useLocation, useOutletContext, useParams } from 'react-router-dom';
import type { Entity } from '../../shared/schema.ts';
import { api, readAgain, setUnauthorizedHandler } from './api.ts';
import { connection, retryWhileLost, startState } from './connection.ts';
import { afterUnauthorized, keysOnlyForLogin } from './login-expiry.ts';
import type { AppState } from './login-expiry.ts';
import { KeepUnderLogin } from './keep-under-login.tsx';
import { Button, DeletedElsewhere, Empty, LinkButton, LoadState, Logo, cx, tabStops, useAsync, useTabTitle } from './ui.tsx';
import { topLayer } from './layers.ts';
import { Overview } from './overview.tsx';
import { chatBadge } from '../../shared/chatView.ts';
import { placeLinks, projectHome } from './places.ts';
import type { ExpState } from './places.ts';
import { ProjectNav } from './project-nav.tsx';
import { PlacesBar } from './places-bar.tsx';
import { AttentionContext } from './place-links.tsx';
import { CommandPalette } from './palette.tsx';
import { ScopeContext } from './scope.tsx';
import { pageSaves, qaSaves } from './page-saves.ts';
import { qaKept } from './qa-kept.ts';
import { ToastHost, toast } from './toast.tsx';
import { finishLogOut } from './log-out.ts';
import { LeaveGuard } from './leave-guard.tsx';
import { unsaved, warnBeforeUnload } from './unsaved.ts';
import { onAttentionChanged } from './attention-events.ts';
import { headerTitle, searchShortcut } from './phone-header.ts';
import { PHONE_QUERY, menuAttrs, menuTab } from './phone-menu.ts';
import { LOGIN_TITLE, OFFLINE_TITLE, pageTitle, recordName, routeParts } from './page-title.ts';
import { QuickAddDialog } from './quickadd.tsx';
import { PASSWORD_ASK, PASSWORD_STEPS } from '../../shared/passwordHelp.ts';
import { paintBar } from './bar-colour.ts';
import { notifyTheme, subscribeTheme, themeShown } from './theme.ts';
import { KeepLinkedItem } from './linked-item.ts';
import { addNote, clearForgotten, deviceSwitchOn, forgetNotes, forgottenCount, readNotes, restoreForgotten, syncDeviceSwitch } from './held-notes.ts';
import { lazyPage } from './lazy-page.tsx';
import { HeldNotesBar } from './held-notes-bar.tsx';
import { TipsLine } from './tips-line.tsx';
import { COPIES, KEEPING, drop, stored } from './plan-keys.ts';
import type { SharedWords } from './share-slot.ts';
import { clearShare, readShare, shareNotKept, sharePending, watchShare } from './share-slot.ts';
import { ideaFromShared } from '../../shared/shared-words.ts';

// Pages the first screen does not need are fetched when they open (see lazy-page.tsx).
const Projects = lazyPage(() => import('./pages-projects.tsx'), 'Projects');
const NewProject = lazyPage(() => import('./pages-projects.tsx'), 'NewProject');
const IdeaPage = lazyPage(() => import('./idea-page.tsx'), 'IdeaPage');
const ProjectDashboard = lazyPage(() => import('./pages-projects.tsx'), 'ProjectDashboard');
const Definition = lazyPage(() => import('./pages-projects.tsx'), 'Definition');
const ProjectPage = lazyPage(() => import('./project-page.tsx'), 'ProjectPage');
const ProgressPage = lazyPage(() => import('./progress-page.tsx'), 'ProgressPage');
const PlanPrintPage = lazyPage(() => import('./plan-print.tsx'), 'PlanPrintPage');
const FeaturesPage = lazyPage(() => import('./features.tsx'), 'FeaturesPage');
const FeatureDetail = lazyPage(() => import('./features.tsx'), 'FeatureDetail');
const FeatureWizard = lazyPage(() => import('./features.tsx'), 'FeatureWizard');
const Kanban = lazyPage(() => import('./planning.tsx'), 'Kanban');
const Roadmap = lazyPage(() => import('./planning.tsx'), 'Roadmap');
const Dependencies = lazyPage(() => import('./planning.tsx'), 'Dependencies');
/** Chat is loaded when it is first opened. The Overview's chat (overview-chat.tsx) shares its script. */
const ChatPage = lazyPage(() => import('./chat.tsx'), 'ChatPage');
const Assistant = lazyPage(() => import('./assistant.tsx'), 'Assistant');
const NeedsYou = lazyPage(() => import('./needs.tsx'), 'NeedsYou');
const IssuesPage = lazyPage(() => import('./issues.tsx'), 'IssuesPage');
const DesignTab = lazyPage(() => import('./design-tab.tsx'), 'DesignTab');
const QaPage = lazyPage(() => import('./qa.tsx'), 'QaPage');
const LooksPage = lazyPage(() => import('./looks.tsx'), 'LooksPage');
const TeamPage = lazyPage(() => import('./team.tsx'), 'TeamPage');
const Collection = lazyPage(() => import('./pages-misc.tsx'), 'Collection');
const TrashPage = lazyPage(() => import('./pages-misc.tsx'), 'TrashPage');
const HistoryPage = lazyPage(() => import('./pages-misc.tsx'), 'HistoryPage');
const SettingsPage = lazyPage(() => import('./pages-misc.tsx'), 'SettingsPage');
const Structure = lazyPage(() => import('./structure.tsx'), 'Structure');
const NodeLayout = lazyPage(() => import('./structure.tsx'), 'NodeLayout');
const NodeOverview = lazyPage(() => import('./structure.tsx'), 'NodeOverview');
const SidebarTree = lazyPage(() => import('./structure.tsx'), 'SidebarTree', null);

/** What every page of a project can use. `expState` is the experimental switches, read once by the Shell. */
export interface ProjectCtx { project: Entity; reload: () => void; error: string | null; errorStatus?: number; expState: ExpState }
export const useProject = () => useOutletContext<ProjectCtx>();

/** A command to type. It wraps only between words, so a narrow phone never splits one at a hyphen. */
const Command = ({ children }: { children: string }) => (
  <code className="block font-semibold">{children.split(' ').map((word, i) => <Fragment key={i}>{i > 0 && ' '}<span className="whitespace-nowrap">{word}</span></Fragment>)}</code>
);

/** How to choose a new password, for each way of installing Kaiju. */
const PasswordSteps = () => (
  <>
    <ul className="list-disc space-y-2 pl-5">
      {PASSWORD_STEPS.map((step) => <li key={step.command}>{step.when} <Command>{step.command}</Command></li>)}
    </ul>
    <p>{PASSWORD_ASK}</p>
  </>
);

/** What the login screen says when the login ran out during use. `typed`: something typed was not saved yet. */
export const RAN_OUT = 'Your login has run out, so your plans are hidden until you log in again. Then you are back where you were.';
export const TYPED_KEPT = 'What you typed is still there, not saved yet. After logging in, save it as usual.';

export function Login({ onDone, ranOut }: { onDone: () => void; ranOut?: { typed: boolean } }) {
  const [pw, setPw] = useState(''); const [err, setErr] = useState(''); const [busy, setBusy] = useState(false);
  const st = useAsync(() => api.authStatus(), []);
  // The answer on screen when "I have chosen a password" was last pressed; a different one means the new check came back.
  const [asked, setAsked] = useState<typeof st.data>(null);
  useTabTitle(LOGIN_TITLE);
  const noPassword = st.data?.passwordSet === false;
  // Until the planner answers, and when it cannot be asked, the usual form stays so nobody is locked out.
  const showForm = !noPassword || !!st.error;
  return (
    <div className="flex min-h-full flex-col items-center justify-center gap-4 p-4">
      <form className="w-full max-w-sm space-y-4 rounded-2xl border border-line bg-panel p-6 shadow-sm"
        // Notes removed from this device can no longer be put back once someone has logged in (not read when the login ran out).
        onSubmit={async (e) => { e.preventDefault(); setBusy(true); setErr(''); try { await api.login(pw); if (!ranOut) clearForgotten(); onDone(); } catch (x) { setErr((x as Error).message); } finally { setBusy(false); } }}>
        <div className="flex items-center gap-3"><Logo /><div><h1 className="text-lg font-semibold">Kaiju Planner</h1><div className="text-sm text-muted">Log in to continue</div></div></div>
        {ranOut && <div id="ran-out" className="space-y-1 rounded-lg bg-warn-soft px-3 py-2 text-sm text-warn"><p>{RAN_OUT}</p>{ranOut.typed && <p>{TYPED_KEPT}</p>}</div>}
        {st.data && !st.data.passwordSet && <div className="space-y-2 rounded-lg bg-warn-soft px-3 py-2 text-sm text-warn"><p>No password has been set yet. To choose one:</p><PasswordSteps /><p>Then log in with the new password.</p></div>}
        {noPassword && (
          <>
            <Button type="button" variant={st.error ? undefined : 'primary'} className="min-h-11 w-full" onClick={() => { setAsked(st.data); st.reload(); }}>I have chosen a password</Button>
            <p role="status" className="text-sm text-muted">{st.error ? 'Could not check for your password. Check that Kaiju is running, then press the button again.' : asked && asked !== st.data && 'Still no password. Run the line that matches how Kaiju was installed, then press the button again.'}</p>
          </>
        )}
        {showForm && (
          <>
            <div><label htmlFor="pw" className="mb-1 block font-medium">Password</label><input id="pw" type="password" autoFocus aria-describedby={ranOut ? 'ran-out' : undefined} autoComplete="current-password" value={pw} onChange={(e) => setPw(e.target.value)} /></div>
            {err && <div role="alert" className="rounded-lg bg-bad-soft px-3 py-2 text-sm text-bad">{err}</div>}
            <Button variant="primary" className="w-full" disabled={busy || !pw}>{busy ? 'Logging in…' : 'Log in'}</Button>
          </>
        )}
        {st.data?.passwordSet !== false && (
          <details>
            <summary className="min-h-11 cursor-pointer select-none content-center rounded-lg text-center text-sm text-muted">Forgot your password?</summary>
            <div className="space-y-2 pt-1 text-sm"><p>You can choose a new one. Use the line that matches how Kaiju was installed:</p><PasswordSteps /><p>Then log in with the new password.</p></div>
          </details>
        )}
      </form>
      {/* Outside the form, so its buttons never send the password. When the login ran out, device storage is not read at all. */}
      {!ranOut && <KeptOnLogin />}
    </div>
  );
}

const notesWord = (n: number) => (n === 1 ? '1 note' : `${n} notes`);

/** After logging out: notes still kept on this device can be removed, with Undo, so the next person cannot read them. */
function KeptOnLogin() {
  const [count, setCount] = useState(() => ({ kept: readNotes().notes.length, removed: forgottenCount() }));
  const [err, setErr] = useState('');
  const remove = () => {
    const r = forgetNotes();
    setErr(r.ok ? '' : 'They could not be removed from this device. Try again.');
    setCount({ kept: readNotes().notes.length, removed: forgottenCount() });
  };
  const undo = () => {
    const r = restoreForgotten();
    setErr(r.ok ? '' : 'They could not be put back. Try again.');
    setCount({ kept: readNotes().notes.length, removed: forgottenCount() });
  };
  if (!count.kept && !count.removed) return null;
  return (
    <section aria-label="Notes kept on this device" className="w-full max-w-sm space-y-3 rounded-2xl border border-line bg-panel p-4 text-sm">
      {count.kept > 0
        ? <>
            <p role="status">{count.kept === 1 ? '1 note you wrote is' : `${count.kept} notes you wrote are`} still kept on this device. Anyone using it can see {count.kept === 1 ? 'it' : 'them'}.</p>
            <Button type="button" className="min-h-11 w-full" onClick={remove}>{count.kept === 1 ? 'Remove it from this device' : 'Remove them from this device'}</Button>
          </>
        : <div className="flex flex-wrap items-center gap-2">
            <p role="status" className="min-w-0 flex-1">{notesWord(count.removed)} {count.removed === 1 ? 'was' : 'were'} removed from this device.</p>
            <Button type="button" variant="ghost" className="min-h-11" onClick={undo}>Undo</Button>
          </div>}
      {err && <p className="text-bad">{err}</p>}
    </section>
  );
}

// The plans kept on this device, read without a connection. A script that can't be loaded says so, and never reaches the crash screen.
const SavedPlansMissing = () => <p role="status" className="border-t border-line pt-4 text-sm text-muted">Your saved plans can't be opened right now. Reload the page when you're connected.</p>;
const SavedPlans = lazy(() => import('./saved-plans.tsx').then((m) => ({ default: m.SavedPlans }), () => ({ default: SavedPlansMissing })));

export function Offline({ onRetry }: { onRetry: () => Promise<void> }) {
  const [busy, setBusy] = useState(false); const [failed, setFailed] = useState(false);
  const retry = async () => { setBusy(true); setFailed(false); await onRetry(); setBusy(false); setFailed(true); };
  useTabTitle(OFFLINE_TITLE);
  // This device's copy of "Write ideas without a connection". Notes already kept are listed even with it off.
  const [on] = useState(() => deviceSwitchOn());
  const [kept, setKept] = useState(() => readNotes().notes);
  // This device keeps copies of plans: they are listed, and the sentence that no project can be shown goes.
  const [plans] = useState(() => stored(COPIES));
  return (
    <main className="flex min-h-full items-center justify-center p-4">
      <div className="w-full max-w-sm space-y-4 rounded-2xl border border-line bg-panel p-6 shadow-sm">
        <div className="flex items-center gap-3"><Logo /><div className="text-lg font-semibold">Kaiju Planner</div></div>
        <h1 className="text-xl font-semibold tracking-tight">Can't reach your planner</h1>
        {!plans && <p className="text-muted">Your projects can't be shown until this device can connect to it.</p>}
        <ul className="list-disc space-y-1 pl-5">
          <li>Check that this device is online.</li>
          <li>If your planner only works on your home network or a VPN, connect to that first.</li>
          <li>Check that the computer or server running your planner is on. After an update or restart, wait a minute.</li>
        </ul>
        {plans && <Suspense fallback={<p>Opening your saved plans…</p>}><SavedPlans /></Suspense>}
        <KeepIdea on={on} onKept={() => setKept(readNotes().notes)} />
        <Button variant="primary" className="min-h-11 w-full" disabled={busy} onClick={retry}>{busy ? 'Trying…' : 'Try again'}</Button>
        <p role="status" className="text-sm text-muted">{failed && 'Still no connection. Check the points above, then try again.'}</p>
        {kept.length > 0 && (
          <section aria-labelledby="kept-here" className="space-y-2 border-t border-line pt-4">
            <h2 id="kept-here" className="font-semibold">Kept on this device ({kept.length})</h2>
            <ul className="space-y-2 text-sm">{kept.map((n) => <li key={n.id} className="whitespace-pre-wrap rounded-lg bg-sunken px-3 py-2 [overflow-wrap:anywhere]">{n.text}{n.details && <p className="mt-1 text-muted">{n.details}</p>}</li>)}</ul>
          </section>
        )}
      </div>
    </main>
  );
}

/** True when the address says words were shared to Kaiju (picked up, or on their way). Never true while drawing on a server. */
const sharedAddress = () => {
  if (typeof window === 'undefined') return false;
  try { return ['share', 'share-kept'].includes(new URLSearchParams(window.location?.search ?? '').get('from') ?? ''); } catch { return false; }
};
const noWatch = () => () => {};
/** One string that changes whenever the shared words, or waiting for them, do. */
const shareStamp = () => JSON.stringify([sharePending(), readShare(), shareNotKept()]);
const noShare = () => 'null';
const LOST_HERE = 'The words you shared did not reach this screen. When you are connected again, open Kaiju, then share them again.';
const NOT_ON_DEVICE ='This device could not store these words. They are only on this screen until you press Keep, so copy them before you leave.';

/**
 * The Offline screen's box: an idea written here stays on this device until it is added to a project.
 * Words shared from another app fill it, with their details under it, also when "Write ideas without a connection" is off.
 */
function KeepIdea({ on, onKept }: { on: boolean; onKept: () => void }) {
  // The router has to be told when the address changes, or it keeps showing the old one. Outside a router there is none.
  const navigator = useContext(UNSAFE_NavigationContext)?.navigator;
  const [fromShare] = useState(sharedAddress);
  const stamp = useSyncExternalStore(fromShare ? watchShare : noWatch, fromShare ? shareStamp : noShare, noShare);
  const [pending, words, notKept] = (JSON.parse(stamp) ?? [false, null, false]) as [boolean, SharedWords | null, boolean];
  const made = useMemo(() => ideaFromShared(words ?? {}), [words?.at, words?.title, words?.text, words?.url]); // eslint-disable-line react-hooks/exhaustive-deps
  const key = words?.at ?? 0;
  // What was typed over the shared words, remembered with the words it was typed over.
  const [typed, setTyped] = useState<{ for: number; name?: string; details?: string } | null>(null);
  const mine = typed?.for === key ? typed : null;
  const text = mine?.name ?? made.name; const details = mine?.details ?? made.details;
  const [said, setSaid] = useState<{ ok: boolean; text: string } | null>(null);
  /** The shared words were kept here: the address no longer says something was shared, so nothing is missing. */
  const [keptShare, setKeptShare] = useState(false);
  const edit =(change: { name?: string; details?: string }) => { setTyped({ for: key, name: text, details, ...change }); setSaid(null); };
  const keep = () => {
    const r = addNote({ text, kind: 'feature', ...(details ? { details } : {}) });
    if (!r.ok) { setSaid({ ok: false, text: r.message }); return; }
    // The words are a note now: the slot is emptied and the address stops saying something was shared.
    setTyped(null); setSaid({ ok: true, text: "Kept. Add it when you're connected again." });
    if (words) { setKeptShare(true); clearShare(); if (navigator) navigator.replace('/idea'); else try { history.replaceState(history.state, '', '/idea'); } catch { /* the address stays as it is */ } }
    onKept();
  };
  const waiting = fromShare && pending && !words;
  // Words were shared, picking them up has ended, and none are here: say so, whatever the switch says.
  const lost = fromShare && !pending && !words && !keptShare;
  const lostLine = lost && <p role="alert" className="text-sm text-bad">{LOST_HERE}</p>;
  // With the switch off the box is only for shared words: once they are kept, only what happened stays.
  if (!on && !words) {
    if (!waiting && !lost && !said) return null;
    return (
      <section className="space-y-2 border-t border-line pt-4" aria-label="What you shared">
        {lostLine}
        <p role="status" className={cx('text-sm', said && !said.ok ? 'text-bad' : 'text-muted')}>{said?.text ?? (waiting ? 'Picking up what you shared…' : '')}</p>
      </section>
    );
  }
  return (
    <form className="space-y-2 border-t border-line pt-4" aria-labelledby="write-idea" onSubmit={(e) => { e.preventDefault(); keep(); }}>
      <h2 id="write-idea" className="font-semibold">{words ? 'Keep what you shared' : 'Write down an idea'}</h2>
      <input aria-label="Your idea" aria-describedby="keep-note" value={text} onChange={(e) => edit({ name: e.target.value })} />
      {made.details && <textarea aria-label="Details" className="min-h-24 w-full [overflow-wrap:anywhere]" value={details} onChange={(e) => edit({ details: e.target.value })} />}
      <Button className="min-h-11 w-full">Keep on this device</Button>
      <p id="keep-note" className="text-sm text-muted">It stays on this phone or computer until you add it to a project. Nothing is sent until then. Anyone using this device can see it.</p>
      {words && notKept && <p className="text-sm text-bad">{NOT_ON_DEVICE}</p>}
      {lostLine}
      <p role="status" className={cx('text-sm', said && !said.ok ? 'text-bad' : 'text-muted')}>{said?.text ?? (waiting ? 'Picking up what you shared…' : '')}</p>
    </form>
  );
}

/** Shown during use while the planner cannot be reached. It stays in view and goes away by itself. */
export function OfflineBanner() {
  const lost = useSyncExternalStore(connection.subscribe, connection.lost);
  useEffect(() => {
    const check = () => { api.authStatus().catch(() => {}); };
    window.addEventListener('offline', check); window.addEventListener('online', check);
    const stop = retryWhileLost(() => api.authStatus());
    return () => { stop(); window.removeEventListener('offline', check); window.removeEventListener('online', check); };
  }, []);
  return (
    <div role="status" className="sticky top-0 z-20">
      {lost && <p className="border-b border-line bg-warn-soft px-4 py-2 text-sm text-warn">Connection to your planner lost. Changes may not be saved. Check your connection; this message goes away when it is back.</p>}
    </div>
  );
}

/** Whether the screen is narrower than md, where the sidebar is the phone menu. */
const isPhone = () => typeof matchMedia === 'function' && matchMedia(PHONE_QUERY).matches;
const onPhoneChange = (cb: () => void) => {
  if (typeof matchMedia !== 'function') return () => {};
  const q = matchMedia(PHONE_QUERY); q.addEventListener('change', cb); return () => q.removeEventListener('change', cb);
};

/** One shared state, so the button in the top bar and the one in the phone menu always agree. */
export function useTheme() {
  // The button follows the device until a choice is made, and a choice made anywhere in the app.
  const t = useSyncExternalStore(subscribeTheme, themeShown, themeShown);
  const [, redraw] = useState(0);
  const flip = () => { const n = t === 'dark' ? 'light' : 'dark'; document.documentElement.dataset.theme = n; paintBar(document, n); try { localStorage.setItem('kaiju-theme', n); } catch { /* ignore */ } redraw((c) => c + 1); notifyTheme(); };
  // One name for both buttons, the word they show. The symbol is only decoration, so screen readers and voice control skip it.
  const label = <><span aria-hidden="true">{t === 'dark' ? '☀' : '☾'}</span> {t === 'dark' ? 'Light' : 'Dark'}</>;
  return { label, flip };
}

/** Set by App: takes the signed-in screens off the page at once and shows the login screen. */
let showLogin = () => {};
const logOut = () => unsaved.leave({ by: 'leaving the app' }, () => finishLogOut({
  logout: api.logout,
  discard: unsaved.discardAll,
  forget: () => { qaKept.clear(); showLogin(); drop(COPIES); },
  leave: () => { location.href = '/'; },
  fail: (message) => { toast(message, { tone: 'bad', ms: 10_000 }); },
}));
const quickAdd = () => window.dispatchEvent(new Event('kaiju-quick-add'));

const linkCls = ({ isActive }: { isActive: boolean }) => cx('block rounded-lg px-3 py-1.5 text-sm', isActive ? 'bg-accent-soft font-medium text-accent' : 'text-fg hover:bg-sunken');

/**
 * Whether the page asks for a project the planner says is not there. Typed text stays on screen even if the project
 * was deleted somewhere else (DeletedElsewhere), so that case is not "gone". A failed read that is not a 404, such as
 * the planner being out of reach, is never "gone".
 */
function projectGone(errorStatus: number | undefined, project: Entity | undefined, pid: string | undefined): boolean {
  return errorStatus === 404 && !(project?.id === pid && unsaved.mustAsk({ by: 'leaving the app' }));
}

export function Shell() {
  const [open, setOpen] = useState(false);
  const loc = useLocation();
  useEffect(() => setOpen(false), [loc.pathname]);
  // A new page always starts at the top, not where the last page was scrolled to.
  useEffect(() => { window.scrollTo(0, 0); }, [loc.pathname]);
  const { pid, nid, fid } = routeParts(loc.pathname);
  const read = useAsync(() => (pid ? api.get(pid) : Promise.resolve(null)), [pid]);
  // On "This project is not here any more" nothing of the project shows: not its name, and no Quick add, which has nowhere to add to.
  const gone = !!pid && projectGone(read.errorStatus, read.data?.entity, pid);
  const project = gone ? { ...read, data: null } : read;
  const attn = useAsync(() => (pid ? api.attention(pid) : Promise.resolve(null)), [pid, loc.pathname]);
  const experimental = useAsync(() => api.experimental(), [pid, loc.pathname]);
  const expState: ExpState = experimental.data ?? (experimental.error ? 'failed' : 'loading');
  // This device's copy of "Write ideas without a connection", for when the planner cannot be asked.
  useEffect(() => syncDeviceSwitch(experimental.data ? experimental.data.offline_notes === true : null), [experimental.data]);
  // "Read your plans without a connection": while this device keeps plans, the open one is saved. Not known yet: nothing changes.
  const planCopies = experimental.data?.plan_copies;
  useEffect(() => {
    if (planCopies === false) drop(COPIES, KEEPING);
    if (!planCopies || !stored(KEEPING)) return;
    let stop = () => {}; let left = false;
    import('./plan-saver.ts').then((m) => { if (!left) stop = m.keepPlans(pid); }).catch(() => {});
    return () => { left = true; stop(); };
  }, [pid, planCopies]);
  // The number in the Chat menu item: questions waiting plus new messages. Only read while Chat is on.
  const chatOn = experimental.data?.chat === true;
  const chat = useAsync(() => (pid && chatOn ? api.chat(pid) : Promise.resolve(null)), [pid, chatOn, loc.pathname]);
  const chatCount = chatBadge(chat.data);
  // Four places (Settings → Experimental): the sidebar and the bar on a phone show the four places and nothing else of the project.
  const fourPlaces = experimental.data?.four_places === true;
  const places = placeLinks(pid ?? '', experimental.data, attn.data, chat.data ? { unread: chat.data.unread } : null);
  // An answer given in a panel changes neither the project nor the page, so the menu numbers are read again on this signal.
  const readAgain = useRef<() => void>(() => {});
  readAgain.current = () => { attn.reload(); if (chatOn) chat.reload(); };
  useEffect(() => onAttentionChanged(() => readAgain.current()), []);
  const [searchOpen, setSearchOpen] = useState(false);
  const theme = useTheme();
  const menuButton = useRef<HTMLButtonElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const sidebar = useRef<HTMLElement>(null);
  const phone = useSyncExternalStore(onPhoneChange, isPhone, () => false);
  // Closing by hand puts the keyboard back on the button that opened the menu.
  const closeMenu = () => { setOpen(false); menuButton.current?.focus(); };
  useEffect(() => {
    if (!open) return;
    closeButton.current?.focus();
    const h = (e: KeyboardEvent) => { if (e.key === 'Escape') closeMenu(); };
    // Tab stays in the menu, unless a question, panel or search box is open above it: that one owns Tab.
    const tab = (e: KeyboardEvent) => {
      const covered = topLayer() !== null || document.querySelector('[aria-modal="true"]:not([data-menu])') !== null;
      const next = menuTab(e, { open, phone, covered }, tabStops(sidebar.current!), document.activeElement);
      if (next) { e.preventDefault(); next.focus(); }
    };
    window.addEventListener('keydown', h); window.addEventListener('keydown', tab, true);
    return () => { window.removeEventListener('keydown', h); window.removeEventListener('keydown', tab, true); };
  }, [open, phone]);
  const loaded = project.data?.entity.id === pid ? project.data?.entity : undefined;
  const title = headerTitle(loc.pathname, loaded?.title);
  // The browser tab names the page, and the component or feature on it.
  const component = useAsync(() => (nid ? api.get(nid) : Promise.resolve(null)), [nid]);
  const feature = useAsync(() => (fid ? api.get(fid) : Promise.resolve(null)), [fid]);
  useTabTitle(pageTitle(loc.pathname, {
    project: recordName(project, { id: pid, kind: 'project' }),
    component: recordName(component, { id: nid, kind: 'part', projectId: pid }),
    feature: recordName(feature, { id: fid, kind: 'feature', projectId: pid }),
  }));
  useEffect(() => { const h = (e: KeyboardEvent) => { if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); setSearchOpen((o) => !o); } }; window.addEventListener('keydown', h); return () => window.removeEventListener('keydown', h); }, []);
  return (
    <div className="flex min-h-full print:block">
      {/* First Tab stop on every page: jumps over the sidebar. A plain focus() keeps the address and the router out of it. */}
      <a href="#main" className="sr-only print:hidden focus:not-sr-only focus:fixed focus:left-2 focus:top-2 focus:z-50 focus:flex focus:min-h-11 focus:items-center focus:rounded-lg focus:bg-accent focus:px-4 focus:font-semibold focus:text-accent-fg" onClick={(e) => { e.preventDefault(); const main = document.getElementById('main'); main?.focus(); main?.scrollIntoView?.(); }}>Skip to content</a>
      <aside ref={sidebar} data-menu={open && phone ? '' : undefined} {...menuAttrs(open, phone)} className={cx('fixed inset-y-0 left-0 z-40 w-64 shrink-0 flex-col overflow-y-auto border-r border-line bg-panel p-3 md:sticky md:top-0 md:flex md:h-screen print:hidden', open ? 'enter-menu flex' : 'hidden')}>
        <div className="mb-4 flex items-center gap-2 px-1"><Logo /><span className="font-semibold">Kaiju Planner</span>
          <Button ref={closeButton} variant="ghost" className="ml-auto h-11 w-11 md:hidden" onClick={closeMenu} aria-label="Close menu"><span aria-hidden>✕</span></Button>
        </div>
        {pid && !gone && <Button variant="primary" className="mb-3 min-h-11 shrink-0 sm:hidden" onClick={() => { closeMenu(); quickAdd(); }} aria-label="Quick add an idea, issue or task">＋ Quick add</Button>}
        <nav className="space-y-0.5" aria-label="Main">
          <NavLink to="/" end className={linkCls}>Overview</NavLink>
          {/* One project list (Settings → Experimental) keeps the projects on the Overview only. */}
          {experimental.data?.one_project_list === true ? null : <NavLink to="/projects" className={linkCls}>My projects</NavLink>}
          <NavLink to="/trash" className={linkCls}>Trash</NavLink>
          <NavLink to="/settings" className={linkCls}>Settings</NavLink>
        </nav>
        {pid && project.data && (fourPlaces ? <ProjectNav title={project.data.entity.title} items={places} pathname={loc.pathname} /> : (
          <nav className="mt-5 space-y-0.5 border-t border-line pt-4" aria-label="Project">
            <div className="mb-1 break-words px-3 text-sm font-semibold text-muted">{project.data.entity.title}</div>
            {chatOn && <NavLink to={`/p/${pid}/chat`} className={linkCls}><span className="flex items-center justify-between">Chat{chatCount && <span className="rounded-full bg-accent-soft px-2 text-xs text-accent">{chatCount}</span>}</span></NavLink>}
            <NavLink to={`/p/${pid}`} end className={linkCls}>Dashboard</NavLink>
            <NavLink to={`/p/${pid}/needs`} className={linkCls}><span className="flex items-center justify-between">Needs you{(attn.data?.count ?? 0) > 0 && <span className="rounded-full bg-warn-soft px-2 text-xs text-warn">{attn.data!.count}</span>}</span></NavLink>
            {experimental.data?.team_page && <NavLink to={`/p/${pid}/team`} className={linkCls}>AI team</NavLink>}
            <NavLink to={`/p/${pid}/issues`} className={linkCls}><span className="flex items-center justify-between">Issues{(attn.data?.issues_open ?? 0) > 0 && <span className="rounded-full bg-bad-soft px-2 text-xs text-bad">{attn.data!.issues_open}</span>}</span></NavLink>
            <NavLink to={`/p/${pid}/looks`} className={linkCls}>Screenshots</NavLink>
            <NavLink to={`/p/${pid}/qa`} className={linkCls}>Test checklists</NavLink>
            <NavLink to={`/p/${pid}/structure`} className={linkCls}>Structure</NavLink>
            {/* One scroll area: the whole sidebar. Branches without the open component start folded, so the links below stay near. */}
            <div className="mb-1 ml-1 py-1 pr-1"><SidebarTree pid={pid} menuOpen={open} /></div>
            <NavLink to={`/p/${pid}/definition`} className={linkCls}>Project definition</NavLink>
            <details className="border-t border-line pt-2" open={/^\/p\/[^/]+\/(features|roadmap|tasks|decisions|docs)/.test(loc.pathname)}>
              <summary className="cursor-pointer select-none px-3 py-1 text-xs font-semibold text-muted">Whole project</summary>
              {[['features', 'Features'], ['roadmap', 'Roadmap'], ['tasks', 'Tasks'], ['decisions', 'Decisions'], ['docs', 'Documentation']].map(([to, label]) => (
                <NavLink key={to} to={`/p/${pid}/${to}`} className={linkCls}>{label}</NavLink>
              ))}
            </details>
            <details className="pt-1" open={/^\/p\/[^/]+\/(dependencies|debt|history|assistant)/.test(loc.pathname)}>
              <summary className="cursor-pointer select-none px-3 py-1 text-xs font-semibold text-muted">More</summary>
              {[['dependencies', 'Dependencies'], ['debt', 'Technical debt'], ['history', 'Change history'], ['assistant', 'Planning assistant']].map(([to, label]) => (
                <NavLink key={to} to={`/p/${pid}/${to}`} className={linkCls}>{label}</NavLink>
              ))}
            </details>
          </nav>
        ))}
        <div className="mt-auto flex shrink-0 flex-col gap-1 border-t border-line pt-2 sm:hidden">
          <Button variant="ghost" className="min-h-11 !justify-start" onClick={theme.flip}>{theme.label}</Button>
          <Button variant="ghost" className="min-h-11 !justify-start" onClick={logOut}>Log out</Button>
        </div>
      </aside>
      {open && <div className="fixed inset-0 z-30 bg-black/40 enter-layer md:hidden print:hidden" onClick={closeMenu} />}
      {/* `contents` leaves the screen's layout as it was; print:hidden keeps these off paper. */}
      <div className="contents print:hidden">
        <CommandPalette open={searchOpen} onClose={() => setSearchOpen(false)} />
        <ToastHost />
      </div>
      <div className="min-w-0 flex-1">
        <div className="contents print:hidden">
          <OfflineBanner />
          <HeldNotesBar />
        </div>
        <header className="flex items-center gap-2 whitespace-nowrap border-b border-line bg-panel px-2 py-1 sm:justify-between sm:px-4 sm:py-2 print:hidden">
          <Button ref={menuButton} variant="ghost" className="shrink-0 max-sm:h-11 max-sm:w-11 md:hidden" onClick={() => setOpen(true)} aria-label="Open menu" aria-expanded={open}><span aria-hidden>☰</span><span className="max-sm:hidden">Menu</span></Button>
          {pid
            ? <Link to={`/p/${pid}`} className="flex min-h-11 min-w-0 flex-1 items-center font-semibold md:hidden"><span className="truncate" title={title}>{title}</span></Link>
            : <span className="min-w-0 flex-1 truncate font-semibold md:hidden" title={title}>{title}</span>}
          {!gone && <>
            {pid && <Button variant="primary" className="h-11 w-11 shrink-0 sm:hidden" onClick={quickAdd} aria-label="Quick add an idea, issue or task"><span aria-hidden>＋</span></Button>}
            {pid && <Button variant="primary" className="max-sm:hidden" onClick={quickAdd} aria-label="Quick add an idea, issue or task">＋ Quick add</Button>}
          </>}
          <Button variant="ghost" className="shrink-0 max-sm:h-11 max-sm:w-11" onClick={() => setSearchOpen(true)} aria-label="Search everything">
            <svg aria-hidden width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round"><circle cx="11" cy="11" r="7" /><path d="m20 20-4-4" /></svg>
            <span className="max-sm:hidden">Search</span>
            <kbd className="ml-1 rounded border border-line px-1 text-xs text-muted max-sm:hidden pointer-coarse:hidden">{searchShortcut(navigator.platform, navigator.userAgent)}</kbd>
          </Button>
          <div className="flex items-center gap-1 max-sm:hidden">
            <Button variant="ghost" onClick={theme.flip}>{theme.label}</Button>
            <Button variant="ghost" onClick={logOut}>Log out</Button></div>
        </header>
        <main id="main" tabIndex={-1} className="mx-auto max-w-6xl p-4 pb-[calc(1rem+var(--places-bar,0px))] outline-none md:p-8 print:max-w-none print:p-0">
          {pid && project.data && <TipsLine pid={pid} />}
          <AttentionContext.Provider value={attn.data}>
            <Outlet context={{ project: project.data?.entity, reload: project.reload, error: project.error, errorStatus: project.errorStatus, expState }} />
          </AttentionContext.Provider>
        </main>
        {pid && project.data && fourPlaces && <PlacesBar items={places} pathname={loc.pathname} />}
      </div>
      {/* Last on the page: Tab goes to the question that comes last, so this one keeps it over Quick add or a picture. */}
      {/* The phone menu gets out of the way, so that "Keep editing" shows the form again. */}
      <LeaveGuard onAsk={() => { if (open) closeMenu(); }} />
    </div>
  );
}

function QuickAddHost() {
  const [open, setOpen] = useState(false);
  useEffect(() => { const h = () => setOpen(true); window.addEventListener('kaiju-quick-add', h); return () => window.removeEventListener('kaiju-quick-add', h); }, []);
  return <QuickAddDialog open={open} onClose={() => setOpen(false)} />;
}

/** A project's first address: wait for the setting, then the Dashboard as before, or Progress with Four places on. */
export function ProjectIndex() {
  const { expState } = useProject();
  const home = projectHome(expState);
  if (home === 'wait') return <LoadState error={null} />;
  if (home === 'progress') return <Navigate to="progress" replace />;
  return <ProjectDashboard />;
}

/** Whether the old projects address waits for the setting, shows the list, or goes to the Overview. */
export function projectsRoute(expState: ExpState): 'wait' | 'list' | 'overview' {
  if (expState === 'loading') return 'wait';
  if (expState === 'failed') return 'list';
  return expState.one_project_list === true ? 'overview' : 'list';
}

export function ProjectsPage() {
  const { expState } = useOutletContext<Pick<ProjectCtx, 'expState'>>();
  const route = projectsRoute(expState);
  if (route === 'wait') return <LoadState error={null} />;
  if (route === 'overview') return <Navigate to="/" replace />;
  return <Projects />;
}

export function ProjectGate() {
  const { pid } = useParams();
  const ctx = useOutletContext<Omit<ProjectCtx, 'project'> & { project?: Entity }>();
  const deleted = ctx.errorStatus === 404;
  // Typed text stays on screen even if the project was deleted somewhere else.
  if (projectGone(ctx.errorStatus, ctx.project, pid)) return (
    <LoadState error="This project is not here any more. It may be in the Trash.">
      <div className="mt-2 flex flex-wrap gap-x-5">
        {projectsRoute(ctx.expState) === 'overview'
          ? <Link className="inline-flex min-h-11 items-center text-accent underline" to="/">Overview</Link>
          : <Link className="inline-flex min-h-11 items-center text-accent underline" to="/projects">My projects</Link>}
        <Link className="inline-flex min-h-11 items-center text-accent underline" to="/trash">Trash</Link>
      </div>
    </LoadState>);
  if (!ctx.project || ctx.project.id !== pid) return <LoadState error={ctx.error} onRetry={ctx.reload} />;
  const base = `/p/${pid}`;
  return <ScopeContext.Provider value={{ nodeId: null, includeInside: false, ids: null, base, projectBase: base }}>{deleted && <DeletedElsewhere what="project" />}<Outlet context={ctx} /><QuickAddHost /></ScopeContext.Provider>;
}

/** An address no page answers: say so, rather than quietly showing something else. */
export function NotFound() {
  const { pid, nid } = useParams();
  // A component's page already has the component's name as its main heading.
  const Heading = nid ? 'h2' : 'h1';
  return (
    <Empty>
      <Heading className="text-xl font-semibold tracking-tight text-fg">This page does not exist</Heading>
      <p className="mb-4 mt-2">The link may be old or mistyped.</p>
      <LinkButton variant="primary" className="min-h-11" to={pid ? `/p/${pid}/dashboard` : '/'}>{pid ? "Open the project's dashboard" : 'Go to Overview'}</LinkButton>
    </Empty>
  );
}

export function App() {
  const [state, setState] = useState<AppState>('loading');
  const check = async () => {
    const s = await startState(api.authStatus);
    // The planner says this browser is logged out, so the plans kept on this device go.
    if (s === 'out') drop(COPIES);
    setState(s);
  };
  const loggedOut = useRef(false);
  loggedOut.current = state === 'expired';
  useEffect(() => {
    setUnauthorizedHandler(() => setState(afterUnauthorized));
    // After a log out nothing signed-in stays, so a late "please log in" cannot say that the login ran out.
    showLogin = () => {
      // The screens that warn about changes still being saved go with the rest, so the warning is set up again here.
      warnBeforeUnload(window, pageSaves); warnBeforeUnload(window, qaSaves);
      flushSync(() => setState('out'));
    };
    // Set up before any screen is drawn, so it runs before every screen's own keys.
    const stop = keysOnlyForLogin(window, () => loggedOut.current);
    check();
    return stop;
  }, []);
  if (state === 'loading') return <div className="p-8"><LoadState error={null} /></div>;
  if (state === 'offline') return <Offline onRetry={check} />;
  if (state === 'out') return <Login onDone={() => setState('in')} />;
  // The login ran out during use: the screens stay, hidden, with what was typed (keep-under-login.tsx).
  const expired = state === 'expired';
  const login = <Login ranOut={{ typed: unsaved.typed() }} onDone={() => { setState('in'); readAgain(); }} />;
  return (
    <KeepUnderLogin out={expired} login={login}>
      <Routes>
        <Route element={<Shell />}>
          <Route index element={<Overview />} />
          <Route path="projects" element={<ProjectsPage />} />
          <Route path="projects/new" element={<NewProject />} />
          <Route element={<IdeaPage />} path="idea" />
          <Route path="settings" element={<SettingsPage />} />
          <Route path="trash" element={<TrashPage />} />
          <Route path="p/:pid" element={<ProjectGate />}>
            <Route index element={<ProjectIndex />} />
            <Route path="progress" element={<ProgressPage />} />
            <Route path="project" element={<ProjectPage />} />
            <Route path="plan" element={<PlanPrintPage />} />
            <Route path="dashboard" element={<ProjectDashboard />} />
            <Route path="definition" element={<Definition />} />
            <Route path="structure" element={<Structure />} />
            <Route path="chat" element={<ChatPage />} />
            <Route path="needs" element={<NeedsYou />} />
            <Route path="team" element={<TeamPage />} />
            <Route path="issues" element={<IssuesPage />} />
            <Route path="qa" element={<QaPage />} />
            <Route path="looks" element={<LooksPage />} />
            <Route path="parts" element={<Navigate to="../structure" replace />} />
            <Route path="n/:nid" element={<NodeLayout />}>
              <Route index element={<NodeOverview />} />
              <Route path="features" element={<FeaturesPage />} />
              <Route path="features/new" element={<FeatureWizard />} />
              <Route path="features/future" element={<FeatureWizard future />} />
              <Route path="features/:fid" element={<FeatureDetail />} />
              <Route path="tasks" element={<Kanban />} />
              <Route path="roadmap" element={<Roadmap />} />
              <Route path="decisions" element={<Collection key="decision" kind="decision" />} />
              <Route path="docs" element={<Collection key="doc" kind="doc" />} />
              <Route path="debt" element={<Collection key="debt" kind="debt" />} />
              <Route path="issues" element={<IssuesPage />} />
              <Route path="design" element={<DesignTab />} />
              <Route path="qa" element={<QaPage />} />
              <Route path="looks" element={<KeepLinkedItem><Navigate to="../design?view=real" replace /></KeepLinkedItem>} />
              <Route path="*" element={<NotFound />} />
            </Route>
            <Route path="features" element={<FeaturesPage />} />
            <Route path="features/new" element={<FeatureWizard />} />
            <Route path="features/future" element={<FeatureWizard future />} />
            <Route path="features/:fid" element={<FeatureDetail />} />
            <Route path="assistant" element={<Assistant />} />
            <Route path="roadmap" element={<Roadmap />} />
            <Route path="tasks" element={<Kanban />} />
            <Route path="dependencies" element={<Dependencies />} />
            <Route path="docs" element={<Collection key="doc" kind="doc" />} />
            <Route path="decisions" element={<Collection key="decision" kind="decision" />} />
            <Route path="debt" element={<Collection key="debt" kind="debt" />} />
            <Route path="history" element={<HistoryPage />} />
            <Route path="*" element={<NotFound />} />
          </Route>
          <Route path="*" element={<NotFound />} />
        </Route>
      </Routes>
    </KeepUnderLogin>
  );
}
