// "Room on your planner" (experimental, planner_room): the Settings card, which says how much room is left and what the
// old copies take, and removes the old ones after asking; and the one line on the Overview that appears when room runs
// low. server/room.ts reads the disk and decides what may be removed. Both pieces are loaded apart from the first screen
// (lazyPage).
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { ApiError, req } from './api.ts';
import type { Experimental } from './api.ts';
import { Button, Card, Confirm, LoadState, useAsync, useOnce } from './ui.tsx';
import { roomLeft, roomUsed } from '../../shared/size-text.ts';

/** What GET /api/room answers. */
export interface RoomNow { on: boolean; free: number | null; low: boolean }
/** What GET /api/old-copies answers. `unchecked` names folders (pre-update-copies, pre-import-copies) that were left alone. */
/** `removable` is what the keep rule lets go; a planner that cannot remove leaves it out, and nothing is offered. */
export interface OldCopiesInfo { free: number | null; low: boolean; copies: number; bytes: number; kept_for_help: number; unchecked: string[]; removable?: { names: string[]; bytes: number } }
/** What POST /api/old-copies/remove answers. */
export interface Removed { removed: number; bytes: number; failed: number; free: number | null }

const plural = (n: number, one: string, many: string) => (n === 1 ? one : many);

/** Plain words for a folder name; an internal name is never shown. */
const FOLDER_WORDS: Record<string, string> = {
  'pre-update-copies': 'the copies made before updates',
  'pre-import-copies': 'the copies made before imports',
};

/** The sentence about how much room is left. */
export function roomSentence(free: number | null, low: boolean): string {
  if (free === null) return 'Kaiju could not find out how much room is left.';
  if (low) return `Your planner is running out of room: ${roomLeft(free)} left. Updates and safety copies may stop working.`;
  return `Your planner has ${roomLeft(free)} of room left.`;
}

/** The sentence about the old copies. */
export function copiesSentence(copies: number, bytes: number): string {
  if (copies === 0) return 'Kaiju makes a copy before each update and import, so you can go back. There are no old copies on your planner.';
  return `Kaiju makes a copy before each update and import, so you can go back. ${copies} old ${plural(copies, 'copy takes', 'copies take')} ${roomUsed(bytes)}.`;
}

const LOW_HELP = 'Ask whoever set up your planner to give it more room. If Kaiju runs on this computer, free some space on it.';

/** The question before removing; the title is `Remove 38 old copies?`. The size is rounded down: never promise more. */
export const removeTitle = (n: number) => `Remove ${n} old ${plural(n, 'copy', 'copies')}?`;
export const removeBody = (bytes: number) =>
  `This gives back about ${roomLeft(bytes)}. Kaiju keeps the 3 newest of each kind and one from each of the last 7 days. Your projects and pictures are not touched. Removed copies cannot be brought back.`;

/** What the card says once the planner has answered. */
export function removedSentence(r: Removed): string {
  if (r.failed > 0) return `${r.removed} removed. ${r.failed} could not be removed: ask whoever set up your planner to look at ${plural(r.failed, 'it', 'them')}.`;
  if (r.removed === 0) return 'Nothing was removed: those copies were already gone, or Kaiju keeps them now.';
  return `Removed ${r.removed} ${plural(r.removed, 'copy', 'copies')}.${r.free === null ? '' : ` Your planner now has ${roomLeft(r.free)} of room.`}`;
}

/** A removal that did not get an answer. The planner's own refusals already say what to do. */
export function removeFailed(error: unknown): string {
  if (error instanceof ApiError && error.status === 0) return 'Could not reach your planner, so Kaiju cannot tell what was removed. Check your connection, then look at this card again.';
  const said = error instanceof Error && error.message ? (/[.!?]$/.test(error.message) ? error.message : `${error.message}.`) : '';
  if (/already being removed/i.test(said)) return `${said} Wait a moment, then look at this card again to see what is left.`;
  return `Could not remove the old copies. ${said && /try again|reload|turn it on|ask whoever/i.test(said) ? said : `${said} Reload the page, then try again.`.trim()}`;
}

function Room({ info, onRemoved }: { info: OldCopiesInfo; onRemoved: () => void }) {
  const [asking, setAsking] = useState(false);
  const [busy, once] = useOnce();
  const [done, setDone] = useState<{ text: string; bad: boolean } | null>(null);
  const names = info.removable?.names ?? [];
  const remove = () => once(async () => {
    setAsking(false); setDone(null);
    try {
      const r = await req<Removed>('POST', '/old-copies/remove', { names });
      setDone({ text: removedSentence(r), bad: r.failed > 0 });
    } catch (x) { setDone({ text: removeFailed(x), bad: true }); }
    // Read the card again, so it shows what is there now. (A change that worked also has every list read again.)
    onRemoved();
  });
  return (
    <div className="space-y-2">
      <p role="status" className={info.low ? 'text-warn' : undefined}>{roomSentence(info.free, info.low)}</p>
      {info.low && names.length === 0 && <p>There are no old copies to remove. {LOW_HELP}</p>}
      <p>{copiesSentence(info.copies, info.bytes)}</p>
      {info.kept_for_help > 0 && (
        <p>{info.kept_for_help} {plural(info.kept_for_help, 'copy holds', 'copies hold')} text saved when an update failed. Kaiju never removes {plural(info.kept_for_help, 'it', 'them')}.</p>
      )}
      {info.unchecked.length > 0 && (
        <p role="alert" className="text-warn">
          Kaiju could not look in {info.unchecked.map((f) => FOLDER_WORDS[f] ?? 'a folder of old copies').join(' or in ')}, so {plural(info.unchecked.length, 'it is', 'they are')} not counted here. Ask whoever set up your planner to check {plural(info.unchecked.length, 'it', 'them')}.
        </p>
      )}
      {done && <p role={done.bad ? 'alert' : 'status'} className={done.bad ? 'break-words text-bad' : undefined}>{done.text}</p>}
      {(names.length > 0 || busy) && (
        <Button type="button" className="min-h-11" disabled={busy} onClick={() => setAsking(true)}>{busy ? 'Removing…' : 'Remove old copies…'}</Button>
      )}
      {asking && (
        <Confirm title={removeTitle(names.length)} body={<p>{removeBody(info.removable?.bytes ?? 0)}</p>} confirmLabel="Remove them" danger focusCancel
          onCancel={() => setAsking(false)} onConfirm={() => void remove()} />
      )}
    </div>
  );
}

function RoomOnYourPlanner() {
  const st = useAsync(() => req<OldCopiesInfo>('GET', '/old-copies'), []);
  return (
    <Card className="lg:col-span-2"><h2 className="mb-2 font-semibold">Room on your planner</h2>
      {st.data && !st.error
        ? <Room info={st.data} onRemoved={st.refresh} />
        : <LoadState error={st.error === null ? null : `Could not look up the room on your planner. ${st.error} Check your connection, then press Try again.`} onRetry={st.reload} />}
    </Card>
  );
}

/** Shown only once the settings are read and Room on your planner is on; while it is off, nothing is asked of the planner. */
export function RoomCard({ settings }: { settings: { data: Pick<Experimental, 'planner_room'> | null; error: string | null } }) {
  return !settings.error && settings.data?.planner_room === true ? <RoomOnYourPlanner /> : null;
}

/**
 * The line on the Overview, only while room is low. It asks once. While it loads, when it fails, and when the room is
 * fine or the switch is off, it shows nothing: it is only a hint, so it never adds a "could not load" of its own.
 */
export function RoomLine() {
  const st = useAsync(() => req<RoomNow>('GET', '/room'), []);
  if (st.error || st.data?.on !== true || st.data.low !== true || st.data.free === null) return null;
  return (
    <p role="status" className="mb-4 rounded-lg bg-warn-soft px-3 py-2 text-warn">
      Your planner is running out of room ({roomLeft(st.data.free)} left). <Link to="/settings" className="tap-link font-medium underline">See what you can do</Link>
    </p>
  );
}
