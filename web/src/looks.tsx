import { useCallback, useEffect, useRef, useState } from 'react';
import { KINDS } from '../../shared/schema.ts';
import type { Entity } from '../../shared/schema.ts';
import { parseElements } from '../../shared/uikit.ts';
import { api } from './api.ts';
import { Button, Card, Confirm, Empty, LoadState, PageHeader, cx, fmtDate, fmtDay, tabStops, useAsync, useBackCloses, useLayer, useUnsaved } from './ui.tsx';
import { holdFocus, keepTabInside } from './panel.ts';
import { isOnTop, topLayer } from './layers.ts';
import { hasChanges, unsaved } from './unsaved.ts';
import { useProject } from './App.tsx';
import { useScope } from './scope.tsx';
import { toast } from './toast.tsx';
import { addPicturesHint, currentPicturesDevice } from './screenshot-hint.ts';
import { removeWithUndo } from './undo.ts';
import { PagePreview } from './designer.tsx';
import { useLinkedItem } from './linked-item.ts';
import { NO_COMPONENT } from './no-component.ts';

/** Said when the code that adds pictures could not be fetched. */
const PART_NOT_LOADED = 'The pictures were not added, because part of the page did not load. Reload the page, then add them again.';

const SOURCES = KINDS.shot.fields.find((f) => f.key === 'source')!.options!;

export function LooksPage() {
  const { project, expState } = useProject();
  const scope = useScope();
  const shots = useAsync(() => api.list({ project: project.id, kind: 'shot' }), [project.id]);
  // Pictures on issues: the issues are read only while the setting is on, to name the one a picture shows.
  const issuePictures = typeof expState === 'object' && expState.issue_pictures === true;
  const issues = useAsync(() => (issuePictures ? api.list({ project: project.id, kind: 'issue' }) : Promise.resolve(null)), [project.id, issuePictures]);
  const issueOf = (s: Entity) => (issuePictures && s.data.issue_id ? issues.data?.find((i) => i.id === s.data.issue_id) : undefined);
  const parts = useAsync(() => api.list({ project: project.id, kind: 'part' }), [project.id]);
  const pages = useAsync(() => api.list({ project: project.id, kind: 'page' }), [project.id]);
  const [open, setOpen] = useState<Entity | null>(null);
  useLinkedItem(shots.data, open, setOpen, shots.reload); const [drag, setDrag] = useState(false); const [busy, setBusy] = useState(false);
  const [cmpShot, setCmpShot] = useState(''); const [cmpPage, setCmpPage] = useState('');
  const input = useRef<HTMLInputElement>(null);
  const list = (shots.data ?? []).filter((s) => !scope.ids || scope.ids.has(s.data.part_id));
  const myPages = (pages.data ?? []).filter((p) => !scope.nodeId || p.data.part_id === scope.nodeId);

  async function addFiles(files: File[], source = 'Real screenshot') {
    const imgs = files.filter((f) => f.type.startsWith('image/'));
    if (!imgs.length) { toast('Those are not pictures. PNG, JPEG, GIF and WEBP work.', { tone: 'bad' }); return; }
    setBusy(true);
    try {
      // Fetched when pictures are added, so the first screen does not carry it.
      let code: typeof import('./add-pictures.ts');
      try { code = await import('./add-pictures.ts'); } catch { toast(PART_NOT_LOADED, { tone: 'bad' }); return; }
      const { addEach, addMessage } = code;
      const r = await addEach(imgs, async (f) => {
        const up = await api.upload(f, f.name);
        await api.create({ kind: 'shot', project_id: project.id, data: { name: (f.name || 'Screenshot').replace(/\.[a-z0-9]+$/i, '').replace(/[-_]+/g, ' ') || 'Screenshot', part_id: scope.nodeId ?? '', file: up.id, source, taken_on: new Date().toISOString().slice(0, 10) } });
      });
      const m = addMessage(r);
      toast(m.text, { tone: m.tone });
    } finally { setBusy(false); }
  }
  // paste a screenshot straight from the clipboard
  useEffect(() => {
    const h = (e: ClipboardEvent) => { if ((e.target as HTMLElement | null)?.closest('input,textarea')) return; const f = [...(e.clipboardData?.files ?? [])]; if (f.length) { e.preventDefault(); addFiles(f); } };
    window.addEventListener('paste', h); return () => window.removeEventListener('paste', h);
  });

  const hint = addPicturesHint(currentPicturesDevice());
  const compareShot = list.find((s) => s.id === (cmpShot || list[0]?.id));
  const comparePage = myPages.find((p) => p.id === (cmpPage || myPages[0]?.id));
  if (!shots.data || !parts.data || !pages.data) return <LoadState error={shots.error ?? parts.error ?? pages.error} onRetry={() => { for (const x of [shots, parts, pages]) x.reload(); }} />;
  return (
    <>
      <PageHeader title="Screenshots" help={hint.help}
        actions={<><input ref={input} type="file" accept="image/png,image/jpeg,image/gif,image/webp" multiple className="hidden" onChange={(e) => { addFiles([...(e.target.files ?? [])]); e.target.value = ''; }} /><Button variant="primary" disabled={busy} onClick={() => input.current?.click()}>{busy ? 'Uploading…' : 'Add pictures'}</Button></>} />
      <div onDragOver={(e) => { e.preventDefault(); setDrag(true); }} onDragLeave={() => setDrag(false)} onDrop={(e) => { e.preventDefault(); setDrag(false); addFiles([...e.dataTransfer.files]); }}
        className={cx('mb-4 rounded-xl border-2 border-dashed p-4 text-center text-sm', drag ? 'border-accent bg-accent-soft' : 'border-line text-muted')}>{hint.drop}</div>
      {list.length === 0 && <Empty>No pictures yet{scope.nodeId ? ' for this component' : ''}.</Empty>}
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
        {list.map((s) => (
          <button key={s.id} onClick={() => setOpen(s)} className="flex min-w-0 flex-col items-stretch overflow-hidden rounded-xl border border-line bg-panel text-left hover:border-accent">
            <div className="flex aspect-video items-center justify-center bg-sunken">{s.data.file ? <img src={`/api/files/${s.data.file}`} alt={s.title} loading="lazy" className="max-h-full max-w-full object-contain" /> : <span className="text-muted">No image</span>}</div>
            <div className="p-2.5 wrap-anywhere"><div className="font-medium">{s.title}</div>
              <div className="text-xs text-muted">{s.data.source || 'Real screenshot'}{(parts.data ?? []).find((p) => p.id === s.data.part_id) ? ` · ${(parts.data ?? []).find((p) => p.id === s.data.part_id)!.title}` : ''}</div>
              {issueOf(s) && <div className="text-xs text-muted">Issue: {issueOf(s)!.title || 'Untitled'}</div>}</div>
          </button>))}
      </div>

      {list.length > 0 && myPages.length > 0 && (
        <Card className="mt-6">
          <h2 className="mb-1 font-semibold">Plan vs reality</h2>
          <p className="mb-3 text-sm text-muted">The design page you drew next to a picture of what exists.</p>
          <div className="mb-3 flex flex-wrap gap-2">
            <select aria-label="Picture" className="!w-auto max-w-full" value={compareShot?.id ?? ''} onChange={(e) => setCmpShot(e.target.value)}>{list.map((s) => <option key={s.id} value={s.id}>{s.title}</option>)}</select>
            <select aria-label="Design page" className="!w-auto max-w-full" value={comparePage?.id ?? ''} onChange={(e) => setCmpPage(e.target.value)}>{myPages.map((p) => <option key={p.id} value={p.id}>{p.title}</option>)}</select>
          </div>
          <div className="grid gap-4 md:grid-cols-2">
            <div><div className="mb-1 text-xs font-semibold text-muted">Reality</div><div className="flex justify-center rounded-xl border border-line bg-sunken p-3">{compareShot?.data.file ? <img src={`/api/files/${compareShot.data.file}`} alt={compareShot.title} className="max-h-[520px] max-w-full object-contain" /> : null}</div></div>
            <div><div className="mb-1 text-xs font-semibold text-muted">Plan (design)</div><div className="flex justify-center rounded-xl border border-line bg-sunken p-3">{comparePage ? <PagePreview els={safe(comparePage.data.elements)} /> : null}</div></div>
          </div>
        </Card>)}

      {open && <Lightbox shot={open} parts={parts.data ?? []} onClose={() => setOpen(null)} />}
    </>
  );
}
function safe(json: string | undefined) { try { return parseElements(json); } catch { return []; } }

function Lightbox({ shot, parts, onClose }: { shot: Entity; parts: Entity[]; onClose: () => void }) {
  const [title, setTitle] = useState(shot.title); const [caption, setCaption] = useState(shot.data.caption ?? ''); const [source, setSource] = useState(shot.data.source || 'Real screenshot');
  const [part, setPart] = useState(shot.data.part_id ?? ''); const [ask, setAsk] = useState(false);
  const [stored] = useState(() => ({ title, caption, source, part }));
  const form = useUnsaved(hasChanges(stored, { title, caption, source, part }));
  // Close, Escape and a click outside all come here, so unsaved changes are asked about first.
  const close = useCallback(() => unsaved.leave({ by: 'replacing a form', form }, onClose), [form, onClose]);
  useEffect(() => {
    // An open question takes Escape itself; the key that opens one stops here, so it cannot also answer it.
    const h = (e: KeyboardEvent) => { if (e.key === 'Escape' && !e.repeat && !ask && !unsaved.pending() && isOnTop(dialog.current)) { e.stopPropagation(); close(); } };
    window.addEventListener('keydown', h, true); return () => window.removeEventListener('keydown', h, true);
  }, [close, ask]);
  const dialog = useRef<HTMLDivElement>(null);
  const titleField = useRef<HTMLInputElement>(null);
  // Read while drawing, so the picture that opened the viewer gets the keyboard back when it closes.
  const [before] = useState(() => document.activeElement as HTMLElement | null);
  useLayer(dialog, before);
  // The phone's Back button closes the picture, and whatever it was opened over stays.
  useBackCloses(dialog, close);
  useEffect(() => holdFocus<HTMLElement>({ contains: () => false, focus: () => (titleField.current ?? dialog.current?.querySelector<HTMLElement>('button'))?.focus() }, before), [before]);
  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      if (e.key !== 'Tab') return;
      // Whatever opened after the viewer (the Delete question, search) is on top of it and owns Tab.
      if (topLayer() ? !isOnTop(dialog.current) : [...document.querySelectorAll('[aria-modal="true"]')].at(-1) !== dialog.current) return;
      const next = keepTabInside(e, tabStops(dialog.current!), document.activeElement);
      if (next) { e.preventDefault(); next.focus(); }
    };
    window.addEventListener('keydown', h, true); return () => window.removeEventListener('keydown', h, true);
  }, []);
  // A picture needs a title: with it erased nothing is sent, and the box says so instead of "Saved.".
  const titleMissing = !title.trim();
  async function save() { if (titleMissing) return; try { await api.update(shot.id, { data: { name: title, caption, source, part_id: part } }); form.dirty = false; toast('Saved.'); onClose(); } catch (x) { toast((x as Error).message, { tone: 'bad' }); } }
  return (
    <div ref={dialog} className="fixed inset-0 z-50 flex flex-col bg-black/80 p-4 md:flex-row enter-layer" role="dialog" aria-modal="true" aria-label={shot.title} onClick={close}>
      <div className="flex min-h-24 min-w-0 flex-1 items-center justify-center p-2" onClick={(e) => e.stopPropagation()}>{shot.data.file && <img src={`/api/files/${shot.data.file}`} alt={shot.title} className="max-h-full max-w-full rounded-lg object-contain" />}</div>
      <div className="min-h-0 max-h-[55dvh] w-full shrink space-y-3 overflow-y-auto rounded-xl bg-panel p-4 md:max-h-full md:w-80 md:shrink-0" onClick={(e) => e.stopPropagation()}>
        <div><label htmlFor="sh-title" className="mb-1 block text-sm font-medium">Title</label><input ref={titleField} id="sh-title" value={title} aria-invalid={titleMissing || undefined} aria-describedby={titleMissing ? 'sh-title-need' : undefined} onChange={(e) => setTitle(e.target.value)} />{titleMissing && <p id="sh-title-need" className="mt-1 text-sm text-bad">Give the picture a title. An empty title is not saved.</p>}</div>
        <div><label htmlFor="sh-part" className="mb-1 block text-sm font-medium">Component</label><select id="sh-part" value={part} onChange={(e) => setPart(e.target.value)}><option value="">{NO_COMPONENT}</option>{parts.map((p) => <option key={p.id} value={p.id}>{p.title}</option>)}</select></div>
        <div><label htmlFor="sh-src" className="mb-1 block text-sm font-medium">What is it?</label><select id="sh-src" value={source} onChange={(e) => setSource(e.target.value)}>{SOURCES.map((o) => <option key={o}>{o}</option>)}</select></div>
        <div><label htmlFor="sh-cap" className="mb-1 block text-sm font-medium">What to look at</label><textarea id="sh-cap" value={caption} onChange={(e) => setCaption(e.target.value)} /></div>
        <div className="text-xs text-muted">{shot.data.taken_on ? `Taken ${fmtDay(shot.data.taken_on)}. ` : ''}Added {fmtDate(shot.created_at)}.</div>
        <div data-testid="picture-actions" className="sticky bottom-0 -mx-4 -mb-4 flex gap-2 bg-panel px-4 pb-4 pt-2"><Button variant="primary" onClick={save} disabled={titleMissing} aria-describedby={titleMissing ? 'sh-title-need' : undefined}>Save</Button><Button variant="ghost" onClick={close}>Close</Button><Button variant="danger" className="ml-auto" onClick={() => setAsk(true)}>Delete</Button></div>
        {ask && <Confirm danger title="Delete this picture?" confirmLabel="Delete" body="It moves to the trash and you can undo it." onConfirm={async () => { setAsk(false); try { await removeWithUndo(shot.id, shot.title); } catch { toast('Could not delete the picture. Check your connection and try again.', { tone: 'bad' }); return; } form.dirty = false; onClose(); }} onCancel={() => setAsk(false)} />}
      </div>
    </div>
  );
}
export { Lightbox };
