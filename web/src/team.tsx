// The "AI team" page (an experimental setting): what a build loop last reported about itself. Nothing here changes anything.
// Everything the loop wrote is shown as plain text: no Markdown, no HTML, no links.
import { useEffect, useState } from 'react';
import type { ReactNode } from 'react';
import { flushSync } from 'react-dom';
import { Link } from 'react-router-dom';
import { MESSAGES_PER_PAGE, newestFirst, staleSentence, taskGroups, teamRoles, timeAgo, timeOf, topLine } from '../../shared/teamSummary.ts';
import type { TeamReport } from '../../shared/teamReport.ts';
import { api, ApiError } from './api.ts';
import { Button, Empty, LoadState, PageHeader, cx, fmtDate, useAsync } from './ui.tsx';
import { useProject } from './App.tsx';

export type TeamView = { state: 'report'; received_at: string; report: TeamReport } | { state: 'off' } | { state: 'nothing_yet' };

/** "Switched off" and "nothing sent yet" are ordinary answers with their own screens; every other failure stays a failure. */
export async function loadTeam(get: () => Promise<{ received_at: string; report: TeamReport }>): Promise<TeamView> {
  try { return { state: 'report', ...await get() }; } catch (e) {
    const code = e instanceof ApiError ? e.body?.code : undefined;
    if (code === 'off' || code === 'nothing_yet') return { state: code };
    throw e;
  }
}

/** Text from the loop, with its own line breaks. */
function Said({ text, className }: { text: string; className?: string }) {
  return <span className={cx('whitespace-pre-wrap [overflow-wrap:anywhere]', className)}>{text}</span>;
}

/** "6 minutes ago", with the exact time on hover and on tap. A time that cannot be read is shown as it was sent. */
function Time({ at, now, label, className }: { at: string; now: number; label?: string; className?: string }) {
  const [open, setOpen] = useState(false);
  if (!at) return null;
  const ago = timeAgo(at, now);
  if (Number.isNaN(timeOf(at))) return <Said text={at} className={cx('block text-muted', className)} />;
  const exact = fmtDate(at);
  return (
    <button type="button" title={exact} aria-expanded={open} onClick={() => setOpen((o) => !o)} className={cx('block min-h-11 max-w-full cursor-pointer text-left', className)}>
      <time dateTime={at} className="underline decoration-dotted underline-offset-4">{label ?? (ago || exact)}</time>
      {open && <span className="block text-muted">Exact time: {exact}</span>}
    </button>
  );
}

function Section({ title, folded, children }: { title: string; folded?: boolean; children: ReactNode }) {
  return (
    <details open={!folded} className="rounded-xl border border-line bg-panel">
      <summary className="min-h-11 cursor-pointer select-none rounded-xl px-4 py-3"><h2 className="inline font-semibold">{title}</h2></summary>
      <div className="px-4 pb-4">{children}</div>
    </details>
  );
}

const Nothing = ({ children }: { children: ReactNode }) => <p className="text-muted">{children}</p>;

function Questions({ items, now }: { items: TeamReport['needs_you']; now: number }) {
  return (
    <Section title={`Questions from your AI team (${items.length})`}>
      {items.length === 0 ? <Nothing>No questions right now.</Nothing> : (
        <>
          <p className="mb-1 text-sm text-muted">You cannot answer here yet. Answer in the place where you run your AI team.</p>
          <ul className="divide-y divide-line">{items.map((q, i) => (
            <li key={i} className="py-2">
              <Said text={q.text || 'This question arrived without any words.'} className="block" />
              <Time at={q.at} now={now} className="text-sm text-muted" />
            </li>))}</ul>
        </>)}
    </Section>
  );
}

function Team({ roles, now }: { roles: TeamReport['roles']; now: number }) {
  return (
    <Section title="Team">
      {roles.length === 0 ? <Nothing>No helpers in the last update.</Nothing> : (
        <ul className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">{teamRoles(roles).map((r, i) => (
          <li key={i} className="min-w-0 space-y-2 rounded-lg border border-line p-3">
            <div><h3 className="font-semibold"><Said text={r.title} /></h3>{r.job && <Said text={r.job} className="block text-sm text-muted" />}</div>
            <div><div className="text-xs font-semibold text-muted">Doing now</div><Said text={r.now || 'Nothing reported'} className="block" /></div>
            {(r.last_result || r.last_at) && <div><div className="text-xs font-semibold text-muted">Last result</div>
              {r.last_result && <Said text={r.last_result} className="block" />}<Time at={r.last_at} now={now} className="text-sm text-muted" /></div>}
            {r.model && <div className="text-sm text-muted">Model: <Said text={r.model} /></div>}
          </li>))}</ul>)}
    </Section>
  );
}

function Tasks({ tasks }: { tasks: TeamReport['tasks'] }) {
  return (
    <Section title={`Tasks (${tasks.length})`}>
      {tasks.length === 0 ? <Nothing>No tasks in the last update.</Nothing> : taskGroups(tasks).map((g) => (
        <details key={g.word} open={!g.folded} className="border-t border-line first:border-t-0">
          <summary className="min-h-11 cursor-pointer select-none py-3"><h3 className="inline font-medium">{g.word} ({g.tasks.length})</h3></summary>
          <ul className="divide-y divide-line pb-2 pl-4">{g.tasks.map((t, i) => (
            <li key={i} className="py-2">
              <Said text={t.title || 'Untitled task'} className="block" />
              <span className="block text-sm text-muted">{t.holder ? <>Held by <Said text={t.holder} /></> : 'Nobody holds it'}</span>
            </li>))}</ul>
        </details>))}
    </Section>
  );
}

function Messages({ feed, now }: { feed: TeamReport['feed']; now: number }) {
  const [limit, setLimit] = useState(MESSAGES_PER_PAGE);
  const all = newestFirst(feed);
  // The keyboard moves to the first older message, because the button moves down or disappears.
  function showOlder() {
    const first = limit;
    flushSync(() => setLimit(first + MESSAGES_PER_PAGE));
    document.getElementById(`team-message-${first}`)?.focus();
  }
  return (
    <Section title="Latest messages">
      {all.length === 0 ? <Nothing>No messages in the last update.</Nothing> : (
        <ul className="divide-y divide-line">{all.slice(0, limit).map((m, i) => (
          <li key={i} id={`team-message-${i}`} tabIndex={-1} className="py-2">
            <div className="flex flex-wrap items-center gap-x-3">
              <Said text={m.from || 'Unnamed helper'} className="font-medium" />
              <Time at={m.at} now={now} className="text-sm text-muted" />
            </div>
            <Said text={m.text} className="block" />
          </li>))}</ul>)}
      {all.length > limit && <Button type="button" className="mt-2 min-h-11 w-full" onClick={showOlder}>Show older ({all.length - limit} more)</Button>}
    </Section>
  );
}

function Health({ lines }: { lines: TeamReport['scorecard'] }) {
  return (
    <Section title="Health">
      {lines.length === 0 ? <Nothing>No health checks in the last update.</Nothing> : (
        <ul className="divide-y divide-line">{lines.map((l, i) => (
          <li key={i} className="flex items-start gap-2 py-2">
            <span aria-hidden className={cx('mt-1.5 h-2.5 w-2.5 shrink-0 rounded-full', l.ok ? 'bg-ok' : 'bg-warn')} />
            <span className="min-w-0"><Said text={`${l.label || 'Unnamed check'}: ${l.value || 'no result sent'}`} className="block" />
              <span className={cx('block text-sm', l.ok ? 'text-ok' : 'text-warn')}>{l.ok ? 'Fine' : 'Needs attention'}</span></span>
          </li>))}</ul>)}
    </Section>
  );
}

export function TeamReportView({ received_at, report, now }: { received_at: string; report: TeamReport; now: number }) {
  const stale = staleSentence(received_at, now);
  return (
    <div className="space-y-3">
      <Time at={received_at} now={now} label={topLine(received_at, report, now)} className="font-medium" />
      {stale && <p role="status" className="rounded-lg bg-warn-soft px-3 py-2 text-warn">{stale}</p>}
      <Questions items={report.needs_you} now={now} />
      <Team roles={report.roles} now={now} />
      <Tasks tasks={report.tasks} />
      <Messages feed={report.feed} now={now} />
      <Section title="Today's standup" folded>
        {report.standup ? <Said text={report.standup} className="block" /> : <Nothing>No standup in the last update.</Nothing>}
      </Section>
      <Health lines={report.scorecard} />
    </div>
  );
}

export function TeamOff() {
  return (
    <Empty>
      <p>The AI team page is turned off. You can turn it on in Settings, under Experimental.</p>
      <Link to="/settings" className="mt-2 inline-flex min-h-11 items-center text-accent underline">Open Settings</Link>
    </Empty>
  );
}

export function TeamNothingYet() {
  return (
    <Empty>
      <p>No update from your AI team yet. When your build loop sends one, it appears here.</p>
      <p className="mt-2 [overflow-wrap:anywhere]">To send one, ask Claude Code to send your team report file with its <code>kaiju_send_team_report</code> tool. It needs an Admin or Full token, which you create in Settings.</p>
    </Empty>
  );
}

function ProjectTeam({ pid }: { pid: string }) {
  const view = useAsync(() => loadTeam(() => api.team(pid)), [pid]);
  const [now, setNow] = useState(() => Date.now());
  const { data, error, reload } = view;
  // Coming back to the page asks for the newest update.
  useEffect(() => {
    const back = () => { if (document.visibilityState === 'visible') { setNow(Date.now()); reload(); } };
    document.addEventListener('visibilitychange', back); return () => document.removeEventListener('visibilitychange', back);
    // reload only sets state, so the first one keeps working
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // The ages on screen keep counting. Once an update looks old, keep asking, so the warning never outlives a newer one.
  const received = data?.state === 'report' ? data.received_at : '';
  useEffect(() => {
    const timer = setInterval(() => { const t = Date.now(); setNow(t); if (!error && staleSentence(received, t)) reload(); }, 60_000);
    return () => clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [received, error]);
  return (
    <>
      <PageHeader title="AI team" help="What your AI build loop last reported. Nothing on this page changes anything." />
      {/* An update already on screen stays there when asking again fails. */}
      {(error || !data) && <div className="mb-3"><LoadState error={error} onRetry={reload} /></div>}
      {data?.state === 'off' && <TeamOff />}
      {data?.state === 'nothing_yet' && <TeamNothingYet />}
      {data?.state === 'report' && <TeamReportView received_at={data.received_at} report={data.report} now={now} />}
    </>
  );
}

export function TeamPage() {
  const { project } = useProject();
  // Keyed, so one project's update is never shown under another project.
  return <ProjectTeam key={project.id} pid={project.id} />;
}
