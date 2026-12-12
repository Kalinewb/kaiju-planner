import { Link } from 'react-router-dom';
import type { LinkedState } from './linked-item.ts';
import { Button } from './ui.tsx';

/** What a page says when a link names a record it cannot show: still looking, could not read the list, or not there any more. */
export function LinkedNotice({ state, what, onRetry }: { state: LinkedState; what: string; onRetry: () => void }) {
  if (state === 'none') return null;
  if (state === 'loading') return <div role="status" className="mb-3 rounded-lg bg-sunken px-3 py-2 text-sm text-muted">Looking for that {what}…</div>;
  if (state === 'failed') {
    return (
      <div role="alert" className="mb-3 flex flex-wrap items-center gap-2 rounded-lg bg-warn-soft px-3 py-2 text-sm text-warn">
        <span>That {what} could not be opened, because the list could not be read. Check your connection and try again.</span>
        <Button type="button" className="min-h-11" onClick={onRetry}>Try again</Button>
      </div>
    );
  }
  return <div role="alert" className="mb-3 rounded-lg bg-warn-soft px-3 py-2 text-sm text-warn">That {what} is not here any more. It may be in the <Link className="inline-flex min-h-11 items-center underline" to="/trash">Trash</Link>.</div>;
}
