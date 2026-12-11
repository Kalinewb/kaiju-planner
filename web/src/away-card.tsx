// The "While you were away" card on the Overview (experimental, away_summary): what Claude Code did since you last
// pressed "Got it" on this device. The sentences are worked out in away.ts. Loaded only on the Overview, on its own.
import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, req } from './api.ts';
import type { HistoryItem } from './api.ts';
import { awayHistory, awayLines, awaySummary } from './away.ts';
import type { AwayProject, AwaySummary } from './away.ts';
import { Button, Card, LinkButton, useAsync } from './ui.tsx';

const SEEN = 'kaiju-away-seen';
const INTRO = 'kaiju-away-intro';

// A browser can refuse to keep anything (private windows, full or blocked storage). The card then works for this
// page view only, and the next visit shows the same lines again.
function read(key: string) {
  try { return localStorage.getItem(key); } catch { return null; }
}
function keep(key: string, value: string) {
  try { localStorage.setItem(key, value); } catch { /* see above */ }
}
/** The time of the newest change you have seen on this device, or null for none. */
export const seenTime = () => read(SEEN);
export const keepSeenTime = (at: string) => { if (at) keep(SEEN, at); };
export const introShown = () => read(INTRO) === '1';
export const keepIntroShown = () => keep(INTRO, '1');

const LINE = 'block min-h-11 content-center underline wrap-anywhere';

export function AwayView({ summary, cut, intro, onGotIt }: { summary: AwaySummary; cut: boolean; intro: boolean; onGotIt: () => void }) {
  if (!summary.anything && !intro) return null;
  const lines = awayLines(summary);
  return (
    <Card className="mb-6">
      <h2 className="mb-2 font-semibold">While you were away</h2>
      {intro && <p>From now on, this shows what Claude Code changed since you last looked.</p>}
      {summary.anything && (
        <ul className="space-y-2">
          {lines.projects.map((p) => (
            <li key={p.pid}>
              <Link to={`/p/${p.pid}/history`} className={LINE}>{p.text}</Link>
              {p.waiting > 0 && <LinkButton to={`/p/${p.pid}/needs`} className="min-h-11" aria-label={`See what waits for you in ${summary.projects.find((x) => x.pid === p.pid)!.name}`}>See what waits for you</LinkButton>}
            </li>
          ))}
          {lines.more && <li>{lines.more}</li>}
          {lines.trashed && <li><Link to="/trash" className={LINE}>{lines.trashed}</Link></li>}
          {lines.outside && <li className="wrap-anywhere">{lines.outside}</li>}
        </ul>
      )}
      {cut && <p className="mt-2 text-muted">There were more changes than fit here. Each project's Change history has them all.</p>}
      <Button className="mt-3 min-h-11" onClick={onGotIt}>Got it</Button>
    </Card>
  );
}

/** Reads the setting itself and shows nothing unless it is on. While loading, and on any error, it shows nothing too. */
export function AwayCard({ projects }: { projects: AwayProject[] }) {
  // Read once, so what is on screen stays when it is read again after a change, until "Got it".
  const [seenAt] = useState(seenTime);
  const [intro] = useState(() => !seenAt && !introShown());
  const [done, setDone] = useState(false);
  const r = useAsync(async () => {
    if ((await api.experimental()).away_summary !== true) return null;
    return awayHistory((offset) => req<HistoryItem[]>('GET', `/history?offset=${offset}&changes=0`), seenAt);
  }, []);
  const found = r.error ? null : r.data;
  // The first time, nothing is counted: only where to count from is kept.
  useEffect(() => {
    if (!found || seenAt) return;
    keepSeenTime(found.newestAt);
    if (intro) keepIntroShown();
  }, [found, seenAt, intro]);
  if (!found || done) return null;
  return <AwayView summary={awaySummary(found.items, seenAt, projects)} cut={found.cut} intro={intro} onGotIt={() => { keepSeenTime(found.newestAt); setDone(true); }} />;
}
