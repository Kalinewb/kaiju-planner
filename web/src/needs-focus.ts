import { useLayoutEffect, useRef, useState } from 'react';

/** Where the keyboard stays or lands on "Needs you" while Approve and No run (ids set in needs.tsx). */
export const rowId = (id: string) => `row-${id}`;
export const tickId = (id: string) => `pick-${id}`;
export const HEADING_ID = 'needs-heading';

type Plan = {
  /** The drafts the request is for. */
  ids: string[];
  /** The id of the button that was pressed, which takes the keyboard back if nothing was done. */
  pressed: string;
  /** The drafts that were on screen, in order, when the button was pressed. */
  order: string[];
  /** Null while requests run; afterwards the drafts that were dealt with. */
  done: string[] | null;
};

// `?.`: a page that cannot look elements up (a stand-in page in a test) has nowhere to move the keyboard.
const el = (id: string) => document.getElementById?.(id) ?? null;
const isLost = (at: Element | null) => !at || at === document.body || at === document.documentElement || at.isConnected === false;

/**
 * Keeps the keyboard's place on "Needs you" after Approve or No, for one draft or for the ticked ones:
 * - while the request runs, on the draft's row (a switched-off button cannot hold it, and the row may go before the end);
 * - if it failed, back on the pressed button, so that it can be pressed again;
 * - if it worked, on the tick box of the next draft (the one before when it was the last), or on the page heading.
 * It never moves the keyboard when the person has already put it somewhere else.
 */
export function useKeepPlace() {
  const plan = useRef<Plan | null>(null);
  const [, again] = useState(0);

  /** Every commit: the rows may have been drawn again or taken away. */
  function step() {
    const p = plan.current;
    if (!p) return;
    const at = document.activeElement as HTMLElement | null;
    const onRow = !!at && at.isConnected !== false && p.ids.some((id) => at.id === rowId(id));
    if (!isLost(at) && !onRow && at!.id !== p.pressed) { plan.current = null; return; }
    if (p.done === null) {
      // The list can be read again between two requests of a bulk action, taking away the row that held the keyboard.
      if (!onRow) p.ids.map((id) => el(rowId(id))).find(Boolean)?.focus();
      return;
    }
    if (p.done.length === 0) {
      const button = el(p.pressed) as HTMLButtonElement | null;
      const target = button && !button.disabled ? button : p.ids.map((id) => el(tickId(id))).find(Boolean) ?? el(HEADING_ID);
      plan.current = null;
      target?.focus();
      return;
    }
    // The rows go when the list has been read again. Until then they stay where they are, with the keyboard on one.
    if (p.done.some((id) => el(rowId(id)))) return;
    const gone = new Set(p.done);
    const first = p.order.findIndex((id) => gone.has(id));
    const here = (id: string) => !gone.has(id) && el(tickId(id));
    const next = first < 0 ? p.order.find(here) : p.order.slice(first + 1).find(here) ?? p.order.slice(0, first).reverse().find(here);
    plan.current = null;
    (next ? el(tickId(next)) : el(HEADING_ID))?.focus();
  }
  useLayoutEffect(step);

  return {
    /**
     * A button was pressed for these drafts. With `later`, the keyboard is taken to a row after the next draw, because a
     * question that was just answered still holds it (and gives it back to the button that opened it).
     */
    begin(ids: string[], pressed: string, order: string[], later = false) {
      plan.current = { ids, pressed, order, done: null };
      if (!later) step();
    },
    /**
     * All requests for `ids` (the same array as in `begin`) ended; `done` are the drafts that were dealt with. If
     * another button was pressed meanwhile, the keyboard belongs to that one, so an earlier request ending changes nothing.
     */
    end(ids: string[], done: string[]) {
      if (plan.current?.ids !== ids) return;
      plan.current.done = done;
      again((n) => n + 1);
    },
  };
}
