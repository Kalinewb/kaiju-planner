import { cx, fmtDate } from './ui.tsx';

/** Words for an import note once a status has been set. Said the same way on every screen. */
export const IMPORT_NOTE_SUMMARY = 'Earlier note from the import';

/** Import notes written before a status was set: folded away, dated, and said to be history. */
export function EarlierImportNote({ notes, on, className }: { notes: string[]; on?: string; className?: string }) {
  if (!notes.length) return null;
  return (
    <details className={cx('mt-1 rounded-lg border border-line p-2 text-sm', className)}>
      <summary className="cursor-pointer select-none font-medium text-muted pointer-coarse:min-h-11 pointer-coarse:py-2.5">{IMPORT_NOTE_SUMMARY}{on ? `, ${fmtDate(on)}` : ''}</summary>
      <p className="mt-2 text-muted">This is what the import said about the status when it was added. It is history. The status you set is the current one.</p>
      {notes.map((n, i) => <p key={i} className="mt-1 whitespace-pre-wrap break-words">{n}</p>)}
    </details>
  );
}
