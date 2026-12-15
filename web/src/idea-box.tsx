// The idea box on the Overview (Settings → Experimental → Idea box): type a sentence, press Enter, and it is saved as a new
// idea in a project. No other choices. Without a connection the words are kept on this device (held-notes.ts), where the
// bar under the header offers to add them once the planner can be reached again.
// It loads apart from the first screen (overview.tsx), so the entry script stays small.
import { useEffect, useId, useRef, useState, useSyncExternalStore } from 'react';
import { Link } from 'react-router-dom';
import type { Entity } from '../../shared/schema.ts';
import { Button, Card, useUnsaved } from './ui.tsx';
import { connection } from './connection.ts';
import { addNote, notesStamp, readNotes, watchNotes } from './held-notes.ts';
import { createQuick } from './quickadd.tsx';
import { lastProject, openProject, pickProject, rememberProject, watchOpenProject } from './idea-box.ts';

/** The key that moves the keyboard into the box from anywhere on the Overview (when nothing is being typed). */
export const IDEA_KEY = 'i';

/** What the box says after a try. `open` is where the saved idea can be read. */
type Said = { text: string; bad?: boolean; open?: string };

const isTyping = (el: Element | null) => !!el && (['INPUT', 'TEXTAREA', 'SELECT'].includes(el.nodeName) || (el as HTMLElement).isContentEditable === true);

/** Whether a key press is the shortcut: the plain key, not while typing in something, and not while a window is open over the page. */
export function isIdeaShortcut(e: Pick<KeyboardEvent, 'key' | 'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey' | 'defaultPrevented' | 'isComposing'>, active: Element | null, windowOpen: boolean): boolean {
  return e.key.toLowerCase() === IDEA_KEY && !e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey && !e.defaultPrevented && !e.isComposing && !isTyping(active) && !windowOpen;
}

export function IdeaBox({ projects }: { projects: Pick<Entity, 'id' | 'title'>[] }) {
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false); const sending = useRef(false);
  const [said, setSaid] = useState<Said | null>(null);
  const [picked, setPicked] = useState<string>();
  const [changing, setChanging] = useState(false);
  const [last, setLast] = useState(() => lastProject());
  const open = useSyncExternalStore(watchOpenProject, openProject, () => undefined);
  const lost = useSyncExternalStore(connection.subscribe, connection.lost, connection.lost);
  useSyncExternalStore(watchNotes, notesStamp, () => '');
  const waiting = readNotes().notes.length;
  const field = useRef<HTMLInputElement>(null);
  const help = useId();
  useUnsaved(!!text.trim());

  const id = pickProject(projects, picked, open, last);
  const project = projects.find((p) => p.id === id);

  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      const dialog = typeof document.querySelector === 'function' && !!document.querySelector('[aria-modal="true"]');
      if (!isIdeaShortcut(e, document.activeElement, dialog)) return;
      e.preventDefault(); field.current?.focus();
    };
    window.addEventListener('keydown', h);
    return () => window.removeEventListener('keydown', h);
  }, []);

  function choose(to: string) {
    if (!projects.some((p) => p.id === to)) return;
    setPicked(to); rememberProject(to); setLast(to); setChanging(false); setSaid(null);
    field.current?.focus();
  }

  async function save() {
    if (!text.trim() || sending.current) return;
    if (!project) { setChanging(true); setSaid({ bad: true, text: 'Choose which project this idea is for, then press Enter again. Your words are still here.' }); return; }
    sending.current = true; setBusy(true); setSaid(null);
    try {
      const e = await createQuick(project.id, 'feature', text, '');
      rememberProject(project.id); setLast(project.id);
      setText('');
      setSaid({ text: `Saved in ${project.title}: “${e.title}”. Status: ${e.status}.`, open: `/p/${project.id}/features/${e.id}` });
    } catch (x) {
      const status = (x as { status?: unknown } | null)?.status;
      if (status === 0 || connection.lost()) {
        const kept = addNote({ text, kind: 'feature', project_id: project.id, project_title: project.title, tried: new Date().toISOString() });
        if (kept.ok) { setText(''); setSaid({ text: `There is no connection to your planner. Your idea is kept on this device and is waiting to be added to ${project.title}. It is added when you press Add on the bar at the top, once you are connected again.` }); }
        else setSaid({ bad: true, text: `Not saved: there is no connection to your planner. ${kept.message}` });
      } else setSaid({ bad: true, text: `Not saved. ${(x as Error).message} Your words are still in the box: press Enter to try again.` });
    } finally { sending.current = false; setBusy(false); }
  }

  const where = project
    ? <>It goes to <strong>{project.title}</strong>. </>
    : <>Choose a project for your ideas. You only need to do this once. </>;
  return (
    <Card className="mb-4">
      <form onSubmit={(e) => { e.preventDefault(); save(); }} aria-label="Idea box">
        <label htmlFor={`${help}-idea`} className="mb-1 block font-semibold">Got an idea?</label>
        <div className="flex flex-wrap items-center gap-2">
          <input ref={field} id={`${help}-idea`} className="min-h-11 min-w-0 flex-1 basis-48" aria-describedby={help} placeholder="Type it here and press Enter" value={text} readOnly={busy} onChange={(e) => setText(e.target.value)} />
          <Button variant="primary" className="min-h-11" disabled={busy || !text.trim()}>{busy ? 'Saving…' : 'Save idea'}</Button>
        </div>
        <p id={help} className="mt-1 text-sm text-muted">
          {where}
          {projects.length > 1 && !changing && project && <button type="button" className="min-h-11 px-1 underline" onClick={() => setChanging(true)}>Change</button>}
          {' '}Press {IDEA_KEY.toUpperCase()} anywhere on this page to come here.
        </p>
        {(changing || !project) && projects.length > 1 && (
          <label className="mt-1 block text-sm text-muted">Project for your ideas
            <select className="mt-1 min-h-11 text-fg" value={project?.id ?? ''} onChange={(e) => choose(e.target.value)}>
              <option value="">Choose a project</option>
              {projects.map((p) => <option key={p.id} value={p.id}>{p.title}</option>)}
            </select>
          </label>
        )}
      </form>
      <div role="status" className="empty:hidden">
        {said && !said.bad && (
          <p className="mt-2 text-sm text-ok [overflow-wrap:anywhere]">{said.text} {said.open && <Link to={said.open} className="inline-flex min-h-11 items-center underline">Open</Link>}</p>
        )}
      </div>
      {said?.bad && <p role="alert" className="mt-2 text-sm text-bad [overflow-wrap:anywhere]">{said.text}</p>}
      {lost && waiting > 0 && <p className="mt-2 text-sm [overflow-wrap:anywhere]">{waiting === 1 ? '1 idea is' : `${waiting} ideas are`} waiting on this device until your planner can be reached.</p>}
    </Card>
  );
}
