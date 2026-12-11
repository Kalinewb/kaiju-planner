// The "Safety copies" card in Settings (experimental, daily_copies): when the last daily copy was made, how many are
// kept and how much room they take. It only shows; server/daily-copies.ts makes the copies.
import { req } from './api.ts';
import type { Experimental } from './api.ts';
import { Card, LoadState, fmtDate, useAsync } from './ui.tsx';
import { megabytes } from '../../shared/importLimit.ts';

export interface DailyCopiesInfo {
  on: boolean; available: boolean; last_error: string | null;
  copies: { name: string; day: string; bytes: number; made: string }[];
}

/** "today 09:12" for a copy made today, else the date and time. */
function when(made: string): string {
  const at = new Date(made);
  return at.toDateString() === new Date().toDateString() ? `today ${at.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })}` : fmtDate(made);
}

function Copies({ info }: { info: DailyCopiesInfo }) {
  if (!info.available) return <p>This planner cannot keep safety copies here.</p>;
  const { copies, last_error } = info;
  return (
    <>
      {last_error && <p role="alert" className="mb-2 break-words text-bad">{last_error}</p>}
      {copies.length > 0
        ? <p className="break-words">Last copy: {when(copies[0].made)} · {copies.length} kept · {megabytes(copies.reduce((sum, c) => sum + c.bytes, 0))}</p>
        : !last_error && <p>The first copy is made within an hour.</p>}
      <p className="mt-2 text-sm text-muted">The copies stay on your planner and do not hold pictures. They cannot be opened from the app yet: to get something back from one, ask whoever set up your planner.</p>
    </>
  );
}

function SafetyCopies() {
  const st = useAsync(() => req<DailyCopiesInfo>('GET', '/daily-copies'), []);
  return (
    <Card className="lg:col-span-2"><h2 className="mb-2 font-semibold">Safety copies</h2>
      {st.data && !st.error
        ? <Copies info={st.data} />
        : <LoadState error={st.error === null ? null : `Could not look up your safety copies. ${st.error} Check your connection, then press Try again.`} onRetry={st.reload} />}
    </Card>
  );
}

/** Shown only once the settings are read and Daily safety copies is on. */
export function DailyCopiesCard({ settings }: { settings: { data: Experimental | null; error: string | null } }) {
  return !settings.error && settings.data?.daily_copies === true ? <SafetyCopies /> : null;
}
