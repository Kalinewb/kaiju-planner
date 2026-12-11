import { useEffect, useRef, useState } from 'react';
import { api, ApiError } from './api.ts';
import type { CommentRow } from './api.ts';
import { couldNot } from './could-not.ts';
import { Button, Confirm, LoadState, cx, fmtDate, useAsync } from './ui.tsx';
import { offerUndo } from './undo.ts';

export function Comments({ entityId, onTyped }: { entityId: string; onTyped?: (typed: boolean) => void }) {
  const list = useAsync(() => api.comments(entityId), [entityId]);
  const [text, setText] = useState(''); const [err, setErr] = useState(''); const [busy, setBusy] = useState(false);
  const [asking, setAsking] = useState<CommentRow | null>(null);
  // A comment that is typed but not added is unsaved too.
  useEffect(() => { onTyped?.(!!text.trim()); }, [text, onTyped]);
  // The message is under the list; bring it into view when the button pressed was far above it.
  const alert = useRef<HTMLDivElement>(null);
  useEffect(() => { if (err) alert.current?.scrollIntoView({ block: 'nearest' }); }, [err]);
  const loaded = !!list.data; // "none" is only true once the list has arrived
  const n = list.data?.length ?? 0;
  async function add() {
    if (!text.trim()) return;
    setBusy(true); setErr('');
    try { await api.addComment(entityId, text); setText(''); list.reload(); } catch (x) { setErr(couldNot('Your comment was not added.', x)); } finally { setBusy(false); }
  }
  async function remove(id: string) {
    setAsking(null); setErr(''); // close first, so a second tap cannot delete twice
    try { const r = await api.removeComment(id); list.reload(); offerUndo('Comment moved to the trash.', r.trash_id, 'Comment restored.'); }
    catch (x) { setErr(`Could not delete the comment. ${x instanceof ApiError ? `${x.message} ` : ''}Press Delete to try again.`); }
  }
  return (
    <details className="rounded-lg border border-line p-3" open={n > 0 || !!list.error}>
      <summary className="cursor-pointer select-none text-sm font-medium text-muted">{loaded ? `Comments (${n})` : 'Comments'}</summary>
      {!loaded && <div className="mt-3">{list.error
        ? <LoadState error="Could not load the comments. Check your connection, then press Try again." onRetry={list.reload} />
        : <p role="status" className="text-sm text-muted">Loading comments…</p>}</div>}
      {loaded && <ul className="mt-3 space-y-2">
        {(list.data ?? []).map((c) => (
          <li key={c.id} className={cx('rounded-lg px-3 py-2 text-sm', c.author === 'You' ? 'bg-sunken' : 'bg-ai-soft')}>
            <div className="mb-0.5 flex flex-wrap items-center justify-between gap-2 text-xs text-muted">
              <span className="font-medium">{c.author}</span>
              <span className="flex items-center gap-2">{fmtDate(c.at)}{c.edited_at && <span title={`Corrected ${fmtDate(c.edited_at)}. The earlier text is in the Change History.`}>· edited</span>} <Button type="button" variant="ghost" aria-label="Delete comment" onClick={() => setAsking(c)}>Delete</Button></span>
            </div>
            <p className="whitespace-pre-wrap">{c.body}</p>
          </li>))}
        {n === 0 && <li className="text-sm text-muted">No comments yet.</li>}
      </ul>}
      <div className="mt-3 space-y-2">
        <textarea aria-label="New comment" placeholder="Add a comment…" className="min-h-[60px]" value={text} onChange={(e) => setText(e.target.value)} />
        {err && <div ref={alert} role="alert" className="text-sm text-bad">{err}</div>}
        <Button type="button" disabled={busy || !text.trim()} onClick={add}>Add comment</Button>
      </div>
      {asking && (
        <Confirm danger title="Delete this comment?" body="It moves to the trash. You can undo it right after or restore it later from the Trash page." confirmLabel="Delete comment"
          onConfirm={() => remove(asking.id)} onCancel={() => setAsking(null)} />
      )}
    </details>
  );
}
