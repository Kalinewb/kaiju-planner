import { useState } from 'react';
import type { ReactNode } from 'react';
import { api } from './api.ts';
import { Button, LoadState, cx, useAsync } from './ui.tsx';
import { downloadFile, saveExport } from './export-file.ts';
import type { ExportResult } from './export-file.ts';

const EVERYTHING = '';

/** The export buttons in Settings: everything, or one project at a time. `children` sits beside "Export everything". */
export function ExportButtons({ children }: { children: ReactNode }) {
  const projects = useAsync(() => api.list({ kind: 'project' }), []);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<(ExportResult & { at: string }) | null>(null);
  const [oneByOne, setOneByOne] = useState(false);
  async function run(project?: { id: string; title: string }) {
    setBusy(true); setDone(null);
    const result = await saveExport({ fetchFile: api.exportFile, save: downloadFile }, project);
    setDone({ ...result, at: project?.id ?? EVERYTHING }); setBusy(false);
    if (!project && result.tone === 'too-large') setOneByOne(true); // show the way out the message names
  }
  // The message appears under the button that was pressed.
  const note = (at: string) => done?.at === at && (
    <p role={done.tone === 'ok' ? 'status' : 'alert'}
      className={cx('mt-2 text-sm [overflow-wrap:anywhere]', (done.tone === 'too-large' || done.tone === 'missing-pictures') && 'rounded-lg bg-warn-soft px-3 py-2 text-warn', done.tone === 'failed' && 'text-bad')}>{done.message}</p>);
  return (
    <>
      <div className="flex flex-wrap gap-2">
        <Button disabled={busy} onClick={() => run()}>Export everything</Button>
        {children}
      </div>
      {busy && <p role="status" className="mt-2 text-sm text-muted">Preparing your file…</p>}
      {note(EVERYTHING)}
      {projects.data?.length !== 0 && (
        <details className="mt-3 text-sm" open={oneByOne} onToggle={(e) => setOneByOne(e.currentTarget.open)}>
          <summary className="cursor-pointer py-1.5 font-medium">Export one project</summary>
          {projects.data
            ? <ul className="divide-y divide-line">{projects.data.map((p) => (
              <li key={p.id} className="py-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="min-w-0 [overflow-wrap:anywhere]">{p.title || 'Untitled'}</span>
                  <Button className="shrink-0" aria-label={`Export ${p.title || 'Untitled'}`} disabled={busy} onClick={() => run(p)}>Export</Button>
                </div>
                {note(p.id)}
              </li>))}</ul>
            : <LoadState error={projects.error} onRetry={projects.reload} />}
        </details>)}
    </>
  );
}
