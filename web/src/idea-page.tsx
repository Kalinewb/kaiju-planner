// "New idea" (Settings → Experimental → Send to Kaiju from other apps): the page that opens when words are shared to Kaiju
// from another app, or from the Kaiju icon's "New idea" shortcut. The words are filled in and nothing is sent until
// "Save idea" is pressed. Until then they stay on this device (share-slot.ts). Loaded apart from the first screen.
import { useId, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { useLocation, useNavigate, useOutletContext } from 'react-router-dom';
import { ideaFromShared } from '../../shared/shared-words.ts';
import { api } from './api.ts';
import { Button, Card, LinkButton, LoadState, PageHeader, useAsync, useUnsaved } from './ui.tsx';
import { NotFound } from './App.tsx';
import type { ProjectCtx } from './App.tsx';
import { CopyButton } from './copy-button.tsx';
import { lastProject, pickProject, rememberProject } from './idea-box.ts';
import { keepFailedSaid, keptSaid, saveIdea } from './save-idea.ts';
import { clearShare, readShare, shareNotKept, sharePending, watchShare } from './share-slot.ts';
import type { SharedWords } from './share-slot.ts';

export const LOST_SHARE = 'Kaiju could not pick up what you shared. Open Kaiju once while connected, then share again.';
const PURPOSE = 'Write down an idea. It is saved in the project you choose, and you can turn it into a feature later.';
const STAYS = 'Until you save or discard it, this stays on this device, and anyone using it can see it.';
const NOT_KEPT = 'This device could not keep these words. They are only on this screen, so copy them before you leave.';
const SWITCH_OFF = '“Send to Kaiju from other apps” is turned off in Settings, so nothing new will arrive from other apps. You can still save, copy or discard these words.';

/** The addresses the share steps leave behind: a share on its way, picked up, or lost on the way. */
const SHARE_ADDRESS = ['share', 'share-kept', 'share-lost'];

/** What the page says it did: a saved idea (with where to read it), or a kept one. */
type Done = { text: string; open?: string };

/** A change to the boxes, remembered with the words it was typed over, so new words never wear old typing. */
type Typed = { for: number; name?: string; details?: string };

/** One string that changes whenever the shared words, or waiting for them, do: what the page redraws on. */
const shareState = () => JSON.stringify([sharePending(), readShare(), shareNotKept()]);

export function IdeaPage() {
  const ctx = useOutletContext<Pick<ProjectCtx, 'expState'> | undefined>();
  const expState = ctx?.expState ?? 'loading';
  const loc = useLocation(); const navigate = useNavigate();
  const [pending, words, notKept] = JSON.parse(useSyncExternalStore(watchShare, shareState, shareState)) as [boolean, SharedWords | null, boolean];
  const made = useMemo(() => ideaFromShared(words ?? {}), [words?.at, words?.title, words?.text, words?.url]); // eslint-disable-line react-hooks/exhaustive-deps
  const key = words?.at ?? 0;
  const [typed, setTyped] = useState<Typed | null>(null);
  const mine = typed?.for === key ? typed : null;
  const name = mine?.name ?? made.name;
  const details = mine?.details ?? made.details;
  const [done, setDone] = useState<Done | null>(null);
  const [said, setSaid] = useState<{ text: string; bad?: boolean } | null>(null);
  /** The person pressed Discard or Write another: the empty page stays, whatever the switch says. */
  const [fresh, setFresh] = useState(false);
  const [busy, setBusy] = useState(false); const sending = useRef(false);
  const [picked, setPicked] = useState<string>();
  const [changing, setChanging] = useState(false);
  const [last, setLast] = useState(() => lastProject());
  const projectsRead = useAsync(() => api.overview(), []);
  const nameField = useRef<HTMLInputElement>(null);
  const id = useId();
  const typedAnything = !done && (name !== made.name || details !== made.details);
  useUnsaved(typedAnything || (notKept && !!words && !done), () => setTyped(null));

  const projects = projectsRead.data?.map((x) => x.project);
  const projectId = projects ? pickProject(projects, picked, undefined, last) : undefined;
  const project = projects?.find((p) => p.id === projectId);

  const lostAddress = SHARE_ADDRESS.includes(new URLSearchParams(loc.search).get('from') ?? '');
  const known = typeof expState === 'object';
  const off = known && expState.share_to !== true;

  // While the words or the switches are on their way, say so: never a page that does not exist.
  if (pending || (!words && !done && expState === 'loading')) return <LoadState error={null} />;
  if (!words && !done && !fresh && lostAddress) {
    return (
      <>
        <PageHeader title="New idea" />
        <Card>
          <p role="alert">{LOST_SHARE}</p>
          {off
            ? <LinkButton to="/settings#experimental" variant="primary" className="mt-3 min-h-11">Go to Settings</LinkButton>
            : <LinkButton to="/idea" replace variant="primary" className="mt-3 min-h-11">Write an idea here</LinkButton>}
        </Card>
      </>
    );
  }
  if (!words && !done && !fresh && off) return <NotFound />;

  function edit(change: Partial<Pick<Typed, 'name' | 'details'>>) { setTyped({ for: key, name, details, ...change }); setSaid(null); }

  function leave() { if (loc.search) navigate('/idea', { replace: true }); }

  function choose(to: string) {
    if (!projects?.some((p) => p.id === to)) return;
    setPicked(to); rememberProject(to); setLast(to); setChanging(false); setSaid(null);
  }

  async function save() {
    if (!name.trim() || sending.current) return;
    if (!project) { setChanging(true); setSaid({ bad: true, text: 'Choose which project this idea is for, then press Save idea again. Your words are still here.' }); return; }
    sending.current = true; setBusy(true); setSaid(null);
    try {
      const r = await saveIdea(project, name, details);
      if (r.how === 'failed') {
        setSaid({ bad: true, text: r.keepFailed ? keepFailedSaid(r.message) : `Not saved. ${r.message} Your words are still here: press Save idea to try again.` });
        return;
      }
      setLast(project.id);
      setDone(r.how === 'saved' ? { text: `Saved in ${project.title}.`, open: `/p/${project.id}/features/${r.entity.id}` } : { text: keptSaid(project.title) });
      setTyped(null);
      clearShare(); // the words are saved (or kept as a note): a reload must not save them again
      leave();
    } finally { sending.current = false; setBusy(false); }
  }

  function discard() {
    setTyped(null); setDone(null); setFresh(true); setSaid({ text: 'Discarded. Nothing was saved.' });
    clearShare(); leave();
  }

  function another() {
    setTyped(null); setDone(null); setFresh(true); setSaid(null);
    setTimeout(() => nameField.current?.focus(), 0);
  }

  if (done) {
    return (
      <>
        <PageHeader title="New idea" />
        <Card>
          <div role="status">
            <p className="text-ok [overflow-wrap:anywhere]">{done.text}</p>
          </div>
          <div className="mt-3 flex flex-wrap gap-2">
            {done.open && <LinkButton to={done.open} variant="primary" className="min-h-11">Open</LinkButton>}
            <Button type="button" className="min-h-11" onClick={another}>Write another</Button>
          </div>
        </Card>
      </>
    );
  }

  // What Copy copies: both boxes as they are now. Untouched, that is everything shared, since the details begin with the name.
  const everything = !details.trim() ? name : details.trimStart().startsWith(name.trim()) ? details : `${name}\n\n${details}`;
  const noProjects = !!projects && projects.length === 0;
  /** The words could be lost on leaving (not kept on this device), or the note promises a copy (switch off): Copy is offered. */
  const offerCopy = !!words && (notKept || off);
  return (
    <>
      <PageHeader title="New idea" />
      {!words && <p className="mb-3 text-sm text-muted">{PURPOSE}</p>}
      {words && off && <p className="mb-3 text-sm text-muted">{SWITCH_OFF}</p>}
      <Card>
        <form onSubmit={(e) => { e.preventDefault(); save(); }} aria-label="New idea" className="space-y-3">
          <div>
            <label htmlFor={`${id}-name`} className="mb-1 block font-semibold">Name</label>
            <input ref={nameField} id={`${id}-name`} className="min-h-11 w-full" value={name} readOnly={busy} onChange={(e) => edit({ name: e.target.value })} />
          </div>
          {made.details && (
            <div>
              <label htmlFor={`${id}-details`} className="mb-1 block font-semibold">Details</label>
              <textarea id={`${id}-details`} className="min-h-32 w-full [overflow-wrap:anywhere]" value={details} readOnly={busy} onChange={(e) => edit({ details: e.target.value })} />
            </div>
          )}
          {noProjects ? (
            <div className="space-y-2">
              <p>You have no projects yet, so there is nowhere to save this idea. Make a project first. Your words stay here.</p>
              <div className="flex flex-wrap gap-2">
                <LinkButton to="/projects/new" variant="primary" className="min-h-11">New project</LinkButton>
                <CopyButton load={() => everything} className="min-h-11">Copy</CopyButton>
                <Button type="button" className="min-h-11" onClick={discard}>Discard</Button>
              </div>
            </div>
          ) : projectsRead.error && !projects ? (
            <div className="space-y-2">
              <p role="alert">Your projects could not be loaded: {projectsRead.error} Your words are still here.</p>
              <div className="flex flex-wrap gap-2">
                <Button type="button" variant="primary" className="min-h-11" onClick={projectsRead.reload}>Try again</Button>
                <CopyButton load={() => everything} className="min-h-11">Copy</CopyButton>
                <Button type="button" className="min-h-11" onClick={discard}>Discard</Button>
              </div>
            </div>
          ) : (
            <>
              <p className="text-sm text-muted">
                {!projects ? 'Looking for your projects…' : project ? <>It goes to <strong>{project.title}</strong>. </> : <>Choose a project for this idea. You only need to do this once. </>}
                {projects && projects.length > 1 && !changing && project && <button type="button" className="min-h-11 min-w-11 px-3 underline" onClick={() => setChanging(true)}>Change</button>}
              </p>
              {projects && (changing || !project) && projects.length > 1 && (
                <label className="block text-sm text-muted">Project for your ideas
                  <select className="mt-1 min-h-11 text-fg" value={project?.id ?? ''} onChange={(e) => choose(e.target.value)}>
                    <option value="">Choose a project</option>
                    {projects.map((p) => <option key={p.id} value={p.id}>{p.title}</option>)}
                  </select>
                </label>
              )}
              <div className="flex flex-wrap items-center gap-2">
                <Button variant="primary" className="min-h-11" disabled={busy || !projects || !name.trim()}>{busy ? 'Saving…' : 'Save idea'}</Button>
                {offerCopy && <CopyButton load={() => everything} className="min-h-11">Copy</CopyButton>}
                <Button type="button" className="min-h-11" disabled={busy} onClick={discard}>Discard</Button>
              </div>
            </>
          )}
          {words && <p className="text-sm text-muted">{notKept ? NOT_KEPT : STAYS}</p>}
        </form>
        <div role="status" className="empty:hidden">{said && !said.bad && <p className="mt-2 text-sm text-muted">{said.text}</p>}</div>
        {said?.bad && <p role="alert" className="mt-2 text-sm text-bad [overflow-wrap:anywhere]">{said.text}</p>}
      </Card>
    </>
  );
}
