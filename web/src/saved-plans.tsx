// "Read your plans without a connection": the plans kept on this device, listed on the Offline screen, each opening in the
// usual side panel. Loaded only when the planner can't be reached and this device has copies.
import { useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { PlanBody } from './plan-body.tsx';
import { readCopies } from './plan-copies.ts';
import { Drawer } from './ui.tsx';

/** The day and the time of a copy in the device's own style, for example "11 Dec" and "14:02". */
export function savedWhen(savedAt: string): { day: string; time: string } {
  const d = new Date(savedAt);
  return { day: d.toLocaleDateString(undefined, { day: 'numeric', month: 'short' }), time: d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' }) };
}

/**
 * Which plan is open. It is a step of its own in the browser's history, because the Offline screen is often the first and only
 * page there: the phone's Back button then returns to the list instead of leaving the app. Closing takes that step away again.
 */
function useOpenPlan(): { id: string | undefined; open: (id: string) => void; close: () => void } {
  const navigate = useNavigate();
  const { pathname, search, hash, state, key } = useLocation();
  const closing = useRef(false);
  useEffect(() => { closing.current = false; }, [key]);
  return {
    id: state?.savedPlan,
    open: (id) => navigate({ pathname, search, hash }, { state: { savedPlan: id } }),
    // Going back takes a moment, and a second press in that time must not go back once more, out of the app.
    close: () => { if (!closing.current) { closing.current = true; navigate(-1); } },
  };
}

export function SavedPlans() {
  // Read once: reading removes the copies that are too old, and says how many there were.
  const [{ copies, expired }] = useState(() => readCopies());
  const { id, open, close } = useOpenPlan();
  if (!copies.length && !expired) return null;
  const shown = copies.find((c) => c.project_id === id);
  return (
    <section aria-labelledby="saved-plans" className="space-y-2 border-t border-line pt-4">
      <h2 id="saved-plans" className="font-semibold">Your plans on this device</h2>
      {!copies.length && <p className="text-sm text-muted">The saved copies were more than 14 days old, so they were removed.</p>}
      <ul className="space-y-2">
        {[...copies].reverse().map((c) => {
          const { day, time } = savedWhen(c.saved_at);
          return (
            <li key={c.project_id}>
              <button type="button" className="flex min-h-11 w-full flex-col items-start justify-center rounded-lg border border-line bg-sunken px-3 py-2 text-left hover:border-accent" onClick={() => open(c.project_id)}>
                <span className="max-w-full font-medium [overflow-wrap:anywhere]">{c.title}</span>
                <span className="text-sm text-muted">Saved {day}, {time}</span>
              </button>
            </li>
          );
        })}
      </ul>
      {shown && (
        <Drawer title={shown.title} onClose={close}>
          <p className="mb-3 text-sm text-muted">Saved on this device on {savedWhen(shown.saved_at).day} at {savedWhen(shown.saved_at).time}. It may be out of date, and nothing can be changed here.</p>
          <div className="[overflow-wrap:anywhere]"><PlanBody plan={shown.plan} /></div>
        </Drawer>
      )}
    </section>
  );
}
