// Pictures on issues (Settings → Experimental → "Pictures on issues"): the Pictures part of the issue form, and the
// viewer a saved picture opens in. A picture is an ordinary screenshot record that names its issue in the hidden
// "issue_id" field (shared/issue-pictures.ts), so it is on the Screenshots page too. Used only by issues.tsx.
import { Component, useEffect, useId, useRef, useState } from 'react';
import type { ComponentProps, ReactNode, RefObject } from 'react';
import type { Entity } from '../../shared/schema.ts';
import { picturesOf } from '../../shared/issue-pictures.ts';
import { api } from './api.ts';
import { Button, useAsync, useUnsaved } from './ui.tsx';
import { topLayer } from './layers.ts';
import { toast } from './toast.tsx';
import { warnBeforeUnload } from './unsaved.ts';
import type { Words } from './unsaved.ts';
import type { AddResult } from './add-pictures.ts';
import { lazyPage } from './lazy-page.tsx';
import { counted } from './plural.ts';
import type { Lightbox } from './looks.tsx';

/** The pictures the planner keeps (server/pictures.ts, MAX_PICTURE_BYTES): these types, up to 10 MB each. */
export const PICTURE_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'];
export const PICTURE_MAX_BYTES = 10 * 1024 * 1024;

/** A file's name as people know it: without the ending, as in "IMG_2041". */
export const pictureName = (fileName: string) => fileName.replace(/\.[a-z0-9]+$/i, '') || 'a picture without a name';
/** The title a picture gets, the way the Screenshots page names one. */
const shotTitle = (f: File) => (f.name || 'Screenshot').replace(/\.[a-z0-9]+$/i, '').replace(/[-_]+/g, ' ').trim() || 'Screenshot';
const listed = (names: string[]) => names.join(', ');

/**
 * Splits chosen files into those the planner would keep and a plain sentence about the rest, in the planner's own words:
 * only PNG, JPEG, GIF and WEBP, and nothing over 10 MB. The sentence is empty when every file can go.
 */
export function checkPictures(files: File[]): { ok: File[]; refused: string } {
  const notPictures = files.filter((f) => !PICTURE_TYPES.includes(f.type));
  const tooLarge = files.filter((f) => PICTURE_TYPES.includes(f.type) && f.size > PICTURE_MAX_BYTES);
  const says: string[] = [];
  if (notPictures.length) {
    const one = notPictures.length === 1;
    says.push(`${listed(notPictures.map((f) => f.name || 'A file without a name'))} ${one ? 'was' : 'were'} not added. Only PNG, JPEG, GIF and WEBP pictures are accepted (SVG is not).`);
  }
  if (tooLarge.length) {
    const one = tooLarge.length === 1;
    says.push(`${listed(tooLarge.map((f) => f.name || 'A picture without a name'))} ${one ? 'is' : 'are'} over 10 MB, so ${one ? 'it was' : 'they were'} not added. Make ${one ? 'it' : 'them'} smaller (for example save ${one ? 'it' : 'them'} as JPEG) and add ${one ? 'it' : 'them'} again.`);
  }
  return { ok: files.filter((f) => !notPictures.includes(f) && !tooLarge.includes(f)), refused: says.join(' ') };
}

/** The pictures in a paste, only when the clipboard holds a picture and no plain text, so pasting words stays a paste of words. */
export function picturesFromClipboard(data: { types: readonly string[]; files: ArrayLike<File> } | null | undefined): File[] | null {
  if (!data || [...data.types].includes('text/plain')) return null;
  const files = [...Array.from(data.files)].filter((f) => f.type.startsWith('image/'));
  return files.length ? files : null;
}

// A pasted screenshot is called "image.png" by every browser, so each gets a name of its own.
let pasted = 0;
const namePasted = (files: File[]) => files.map((f) => new File([f], `Pasted picture ${++pasted}.${f.type.split('/')[1] || 'png'}`, { type: f.type }));

/** A preview address the page's security policy allows (img-src 'self' data:): a data: address, never blob:. */
export function dataAddress(file: Blob): Promise<string> {
  return new Promise((done, fail) => {
    const reader = new FileReader();
    reader.onload = () => done(String(reader.result));
    reader.onerror = () => fail(reader.error ?? new Error('The picture could not be read.'));
    reader.readAsDataURL(file);
  });
}

/** Adds one picture to a saved issue: the file first, then the screenshot that names the issue and takes its component. */
export async function addToIssue(issue: Entity, f: File) {
  const up = await api.upload(f, f.name);
  await api.create({ kind: 'shot', project_id: issue.project_id ?? undefined, data: { name: shotTitle(f), part_id: issue.data.part_id ?? '', issue_id: issue.id, file: up.id, source: 'Real screenshot', taken_on: new Date().toISOString().slice(0, 10) } });
}

// Pictures on their way. Closing the tab asks first until the last one is in. This is not a form in the unsaved store:
// that would also ask "Discard unsaved changes?" on every move inside the app, which loses nothing here.
let sending = 0;
/** Whether pictures are still being sent, so closing the tab would lose them. */
export const stillSending = () => sending > 0;
/**
 * The code that adds pictures one at a time, fetched the first time pictures are added (the Screenshots page uses it too),
 * so the first screen does not carry it. When it cannot be fetched, every picture is counted as not added, with the reason.
 */
export const PART_NOT_LOADED = 'Part of the page did not load. Reload the page first.';
async function addAll(files: File[], add: (f: File) => Promise<void>): Promise<AddResult> {
  let code: typeof import('./add-pictures.ts');
  try { code = await import('./add-pictures.ts'); } catch { return { added: 0, failed: files.map((f) => ({ name: f.name, reason: PART_NOT_LOADED })) }; }
  return code.addEach(files, add);
}
/** The message after adding pictures to a saved issue, in the Screenshots page's words. */
async function addedMessage(r: AddResult): Promise<{ text: string; tone: 'ok' | 'bad' }> {
  try { return (await import('./add-pictures.ts')).addMessage(r); } catch { return r.failed.length ? { text: `${r.failed[0].reason} Then add the pictures again.`, tone: 'bad' } : { text: `Added ${counted(r.added, 'picture')}.`, tone: 'ok' }; }
}
async function whileSending<T>(work: () => Promise<T>): Promise<T> {
  sending++;
  const stop = warnBeforeUnload(window, { mustAsk: stillSending });
  try { return await work(); } finally { sending--; stop(); }
}

/** What to say when pictures chosen for a new issue did not all arrive. The issue itself is saved. */
export function notAddedMessage(r: AddResult): string {
  const n = r.failed.length;
  const reasons = [...new Set(r.failed.map((f) => f.reason.trim()).filter(Boolean))].map((x) => (/[.!?]$/.test(x) ? x : `${x}.`));
  return `Your issue is saved. ${counted(n, 'picture')} ${n === 1 ? 'was' : 'were'} not added: ${listed(r.failed.map((f) => pictureName(f.name)))}.${reasons.length ? ` ${reasons.join(' ')}` : ''} Open the issue and add ${n === 1 ? 'it' : 'them'} again.`;
}

/** Sends the pictures chosen for a new issue once it is saved, one at a time, each after the issue. */
export function sendPictures(issue: Entity, files: File[]): Promise<AddResult> {
  return whileSending(async () => {
    const r = await addAll(files, (f) => addToIssue(issue, f));
    if (r.failed.length) toast(notAddedMessage(r), { tone: 'bad' });
    else toast(`Added ${counted(r.added, 'picture')} to the issue.`);
    return r;
  });
}

const CHOSEN_WORDS: Words = {
  title: 'Discard unsaved changes?',
  body: 'The pictures you chose are not added yet. To keep them, choose “Keep editing”, then press “Create”.',
  stay: 'Keep editing',
  leave: 'Discard changes',
};

interface Chosen { id: number; file: File; url: string }
let chosenSeq = 0;

/**
 * Paste and drop anywhere in the open issue panel, also inside a text box, while that panel is on top (not the viewer or
 * a question). A file dropped while something else is on top is still kept from the browser, which would open it and lose
 * the form.
 */
function usePictureDrops(part: RefObject<HTMLElement | null>, add: (files: File[]) => void) {
  const latest = useRef(add);
  useEffect(() => { latest.current = add; });
  useEffect(() => {
    const onTop = () => { const top = topLayer(); return !!top && !!part.current && top.contains(part.current); };
    const hasFiles = (e: DragEvent) => [...(e.dataTransfer?.types ?? [])].includes('Files');
    const paste = (e: ClipboardEvent) => {
      if (!onTop()) return;
      const files = picturesFromClipboard(e.clipboardData);
      if (!files) return;
      e.preventDefault();
      latest.current(namePasted(files));
    };
    const over = (e: DragEvent) => { if (hasFiles(e)) e.preventDefault(); };
    const drop = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      if (onTop()) latest.current([...(e.dataTransfer?.files ?? [])]);
    };
    window.addEventListener('paste', paste); window.addEventListener('dragover', over); window.addEventListener('drop', drop);
    return () => { window.removeEventListener('paste', paste); window.removeEventListener('dragover', over); window.removeEventListener('drop', drop); };
  }, [part]);
}

/** The frame both parts share: the heading, who can see the pictures, the Add pictures button and a refusal. */
function PicturesPart({ part, busy, note, onFiles, addButton, children }: { part: RefObject<HTMLElement | null>; busy: boolean; note: string; onFiles: (files: File[]) => void; addButton: RefObject<HTMLButtonElement | null>; children: ReactNode }) {
  const input = useRef<HTMLInputElement>(null);
  const heading = useId();
  return (
    <section ref={part} aria-labelledby={heading} className="space-y-2">
      <h3 id={heading} className="font-medium">Pictures</h3>
      <p className="text-sm text-muted">Claude Code can see these when it reads this issue.</p>
      {children}
      <input ref={input} type="file" accept={PICTURE_TYPES.join(',')} multiple className="hidden" tabIndex={-1} aria-hidden="true"
        onChange={(e) => { onFiles([...(e.target.files ?? [])]); e.target.value = ''; }} />
      <Button type="button" ref={addButton} className="min-h-11" disabled={busy} onClick={() => input.current?.click()}>{busy ? 'Uploading…' : 'Add pictures'}</Button>
      {note && <p role="alert" className="break-words text-sm text-bad">{note}</p>}
    </section>
  );
}

/** A new issue: chosen pictures stay in this tab as previews until Create. */
function NewPictures({ chosen, onFiles, onRemove, note }: { chosen: Chosen[]; onFiles: (files: File[]) => void; onRemove: (id: number) => void; note: string }) {
  const part = useRef<HTMLElement>(null);
  const addButton = useRef<HTMLButtonElement>(null);
  usePictureDrops(part, onFiles);
  return (
    <PicturesPart part={part} busy={false} note={note} onFiles={onFiles} addButton={addButton}>
      {chosen.length > 0 && (
        <ul className="flex flex-wrap gap-2">
          {chosen.map((c) => (
            <li key={c.id} className="flex w-24 flex-col gap-1">
              <img src={c.url} alt={pictureName(c.file.name)} className="h-24 w-24 rounded-lg border border-line bg-sunken object-cover" />
              {/* The button goes away once pressed, so the keyboard moves on to Add pictures. */}
              <Button type="button" className="min-h-11 w-full" aria-label={`Remove ${pictureName(c.file.name)}`} onClick={() => { onRemove(c.id); addButton.current?.focus(); }}>Remove</Button>
            </li>))}
        </ul>)}
    </PicturesPart>
  );
}

/** A saved issue: its pictures as thumbnails, each opening the viewer; Add pictures adds at once. */
function SavedPictures({ issue, onView }: { issue: Entity; onView: (shot: Entity) => void }) {
  const part = useRef<HTMLElement>(null);
  const addButton = useRef<HTMLButtonElement>(null);
  const shots = useAsync(() => api.list({ project: issue.project_id ?? '', kind: 'shot' }), [issue.project_id]);
  const [broken, setBroken] = useState<Set<string>>(() => new Set());
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState('');
  async function add(files: File[]) {
    if (busy) { setNote('Some pictures are still being added. When the button says Add pictures again, add these.'); return; }
    const { ok, refused } = checkPictures(files);
    setNote(refused);
    if (!ok.length) return;
    setBusy(true);
    try {
      const r = await whileSending(() => addAll(ok, (f) => addToIssue(issue, f)));
      const m = await addedMessage(r);
      toast(m.text, { tone: m.tone });
    } finally { setBusy(false); }
  }
  usePictureDrops(part, add);
  const list = shots.data ? picturesOf(shots.data, issue.id) : [];
  return (
    <PicturesPart part={part} busy={busy} note={note} onFiles={add} addButton={addButton}>
      {shots.error && !shots.data ? (
        <div role="alert" className="text-sm text-bad">
          <p>The pictures could not be loaded. Check your connection, then press Try again. The rest of the issue works as usual.</p>
          <Button type="button" className="mt-2 min-h-11" onClick={shots.reload}>Try again</Button>
        </div>
      ) : !shots.data ? <p className="text-sm text-muted">Loading pictures…</p>
        : list.length === 0 ? <p className="text-sm text-muted">No pictures yet.</p>
          : (
            <ul className="flex flex-wrap gap-2">
              {list.map((s) => {
                const title = s.title || 'Untitled picture';
                const gone = broken.has(s.id) || !s.data.file;
                return (
                  <li key={s.id}>
                    <button type="button" aria-label={gone ? `${title}: this picture could not be shown` : title} onClick={() => onView(s)}
                      className="flex min-h-24 w-24 items-center justify-center overflow-hidden rounded-lg border border-line bg-sunken hover:border-accent">
                      {gone ? <span className="p-1.5 text-center text-xs wrap-anywhere"><span className="block font-medium">{title}</span><span className="text-muted">This picture could not be shown</span></span>
                        : <img src={`/api/files/${s.data.file}`} alt="" loading="lazy" className="h-24 w-24 object-cover" onError={() => setBroken((b) => new Set(b).add(s.id))} />}
                    </button>
                  </li>);
              })}
            </ul>)}
    </PicturesPart>
  );
}

/** What the issue form takes from the Pictures part: the part itself, and its Create step around the form's own. */
export interface IssuePictureParts { part: ReactNode; saved: (then: (e: Entity) => void) => (e: Entity) => void }

/**
 * The Pictures part of one issue form, given to the form by `children`. With "Pictures on issues" on, `part` goes above the
 * form's Save row and `saved` sends the chosen pictures after a new issue is created. Off, unknown or still loading, `part`
 * is nothing and `saved` changes nothing, so the form is as it always was and nothing extra is asked of the planner.
 * `onView` opens a saved picture: the page draws the viewer outside the form, because its buttons would also save the issue.
 * Drawn inside the side panel, so closing the panel asks about chosen pictures first.
 */
export function IssuePictures({ pictures, entity: saved, onView, children }: { pictures: boolean; entity?: Entity; onView?: (shot: Entity) => void; children: (p: IssuePictureParts) => ReactNode }) {
  const [chosen, setChosen] = useState<Chosen[]>([]);
  const [note, setNote] = useState('');
  const form = useUnsaved(pictures && !saved && chosen.length > 0, () => setChosen([]), CHOSEN_WORDS);
  async function choose(files: File[]) {
    const { ok, refused } = checkPictures(files);
    const read = await Promise.all(ok.map(async (file) => { try { return { id: ++chosenSeq, file, url: await dataAddress(file) }; } catch { return file; } }));
    const unread = read.filter((x): x is File => x instanceof File);
    setNote([refused, unread.length ? `${listed(unread.map((f) => f.name))} could not be read. Choose ${unread.length === 1 ? 'it' : 'them'} again.` : ''].filter(Boolean).join(' '));
    const fresh = read.filter((x): x is Chosen => !(x instanceof File));
    if (fresh.length) setChosen((c) => [...c, ...fresh]);
  }
  const afterCreate = (then: (e: Entity) => void) => (e: Entity) => {
    if (pictures && !saved && chosen.length) {
      form.dirty = false;
      void sendPictures(e, chosen.map((c) => c.file));
    }
    then(e);
  };
  const part = !pictures ? undefined
    : saved ? <SavedPictures issue={saved} onView={(s) => onView?.(s)} />
      : <NewPictures chosen={chosen} note={note} onFiles={(f) => void choose(f)} onRemove={(id) => setChosen((c) => c.filter((x) => x.id !== id))} />;
  return <>{children({ part, saved: afterCreate })}</>;
}

export const VIEWER_FAILED = 'The picture could not be opened, because part of the page did not load. Reload the page, then open the picture again.';

/** If the viewer's code cannot be fetched, the issue and its thumbnails stay, and a message says to reload. */
class ViewerLoaded extends Component<{ onFail: () => void; children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  componentDidCatch() { this.props.onFail(); }
  render() { return this.state.failed ? null : this.props.children; }
}

type ViewerProps = ComponentProps<typeof Lightbox>;

/** The viewer of the Screenshots page, fetched the first time a picture is opened (it comes with the designer). */
export function viewerFrom(load: () => Promise<{ Lightbox: typeof Lightbox }>) {
  const Viewer = lazyPage(load, 'Lightbox', null);
  return function PictureViewer(props: ViewerProps) {
    return <ViewerLoaded onFail={() => { toast(VIEWER_FAILED, { tone: 'bad' }); props.onClose(); }}><Viewer {...props} /></ViewerLoaded>;
  };
}

export const PictureViewer = viewerFrom(() => import('./looks.tsx'));
