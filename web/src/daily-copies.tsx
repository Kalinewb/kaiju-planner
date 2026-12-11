// The "Safety copies" card in Settings (experimental, daily_copies): when the last daily copy was made, how many are
// kept and how much room they take, and under each day "Bring a project back", which adds a project as it was that day
// as a new project. server/daily-copies.ts makes the copies.
import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { req } from './api.ts';
import type { Experimental } from './api.ts';
import { Button, Card, Confirm, LoadState, fmtDate, useAsync, useOnce } from './ui.tsx';
import { toast } from './toast.tsx';
import { bringBackFailed, broughtBack } from './import-message.ts';
import { megabytes } from '../../shared/importLimit.ts';
import { asOn } from '../../shared/copy-day.ts';

export interface DailyCopiesInfo {
  on: boolean; available: boolean; last_error: string | null;
  copies: DailyCopy[];
}
interface DailyCopy { name: string; day: string; bytes: number; made: string }
/** A project in a copy. "now" is its name today, or null when it is no longer there. */
interface CopyProject { id: string; title: string; features: number; now: string | null }
interface BroughtBack { imported: number; pictures?: number; without_picture?: number; projects: string[]; project_id: string }

/** "today 09:12" for a copy made today, else the date and time. */
function when(made: string): string {
  const at = new Date(made);
  return at.toDateString() === new Date().toDateString() ? `today ${at.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })}` : fmtDate(made);
}

/** That day's projects, each with "Add as a new project", which asks first. */
function DayProjects({ copy }: { copy: DailyCopy }) {
  const nav = useNavigate();
  const path = `/daily-copies/${encodeURIComponent(copy.name)}`;
  const st = useAsync(() => req<CopyProject[]>('GET', `${path}/projects`), [path]);
  const [asking, setAsking] = useState<CopyProject | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [busy, once] = useOnce();
  const newName = (p: CopyProject) => `${p.title}${asOn(copy.day)}`;
  const add = (p: CopyProject) => once(async () => {
    setAsking(null); setFailed(null);
    try {
      const r = await req<BroughtBack>('POST', `${path}/restore`, { project_id: p.id });
      toast(broughtBack(newName(p), r), { action: { label: 'Open it', run: () => nav(`/p/${r.project_id}`) } });
    } catch (x) { setFailed(bringBackFailed(x)); }
  });
  if (!st.data || st.error) return <div className="mt-2"><LoadState error={st.error === null ? null : `Could not open this day's copy. ${st.error} Check your connection, then press Try again.`} onRetry={st.reload} /></div>;
  return (
    <div className="mt-2">
      {failed && <p role="alert" className="mb-2 break-words text-bad">{failed}</p>}
      {st.data.length === 0
        ? <p className="text-muted">There were no projects on this day.</p>
        : (
          <ul className="space-y-2">
            {st.data.map((p) => (
              <li key={p.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-sunken px-3 py-2">
                <span className="min-w-0 [overflow-wrap:anywhere]"><strong>{p.title}</strong> <span className="text-sm text-muted">· {p.features === 1 ? '1 feature' : `${p.features} features`}</span></span>
                <Button type="button" className="min-h-11" disabled={busy} aria-label={`Add "${p.title}" as a new project`} onClick={() => setAsking(p)}>Add as a new project</Button>
              </li>
            ))}
          </ul>
        )}
      {asking && (
        <Confirm title="Add as a new project?" confirmLabel="Add it" onCancel={() => setAsking(null)} onConfirm={() => void add(asking)}
          body={<p className="[overflow-wrap:anywhere]">This adds "{newName(asking)}" as a new project. {asking.now === null ? 'Nothing else is changed.' : <>Your current "{asking.now}" is not changed.</>}</p>} />
      )}
    </div>
  );
}

function Copies({ info }: { info: DailyCopiesInfo }) {
  const [open, setOpen] = useState<string | null>(null);
  if (!info.available) return <p>This planner cannot keep safety copies here.</p>;
  const { copies, last_error } = info;
  return (
    <>
      {last_error && <p role="alert" className="mb-2 break-words text-bad">{last_error}</p>}
      {copies.length > 0
        ? <p className="break-words">Last copy: {when(copies[0].made)} · {copies.length} kept · {megabytes(copies.reduce((sum, c) => sum + c.bytes, 0))}</p>
        : !last_error && <p>The first copy is made within an hour.</p>}
      <p className="mt-2 text-sm text-muted">Bringing a project back adds it beside your current one. Nothing is replaced: copy what you need, then delete the one you don't want. The copies stay on your planner and do not hold pictures.</p>
      {copies.length > 0 && (
        <ul className="mt-3 divide-y divide-line border-t border-line">
          {copies.map((c) => (
            <li key={c.name} className="py-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="break-words">Copy from {when(c.made)}</span>
                <Button type="button" className="min-h-11" aria-expanded={open === c.name} aria-label={`Bring a project back from the copy of ${when(c.made)}`}
                  onClick={() => setOpen(open === c.name ? null : c.name)}>Bring a project back</Button>
              </div>
              {open === c.name && <DayProjects copy={c} />}
            </li>
          ))}
        </ul>
      )}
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
