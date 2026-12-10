// The "AI team" page (an experimental setting): what a build loop last reported about itself and what it has used.
// Nothing here changes anything.
// Everything the loop wrote is shown as plain text: no Markdown, no HTML, no links.
import { useEffect, useState } from 'react';
import type { ReactNode } from 'react';
import { flushSync } from 'react-dom';
import { Link } from 'react-router-dom';
import { MESSAGES_PER_PAGE, newestFirst, staleSentence, taskGroups, teamRoles, timeAgo, timeOf, topLine } from '../../shared/teamSummary.ts';
import { dayTime, money, paceLine, percent, runway, trendWords, usageStale } from '../../shared/usageSummary.ts';
import type { LoopUsage, UsageAgent, UsageDaily, UsageWindow } from '../../shared/loopUsage.ts';
import type { TeamReport } from '../../shared/teamReport.ts';
import { dailyCards } from '../../shared/dailySpend.ts';
import { liveCards } from '../../shared/teamActivity.ts';
import type { LiveCard, TeamActivity } from '../../shared/teamActivity.ts';
import { api, ApiError, req } from './api.ts';
import { Button, Empty, LoadState, PageHeader, cx, fmtDate } from './ui.tsx';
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

export type UsageView = { state: 'usage'; received_at: string; usage: LoopUsage } | { state: 'off' } | { state: 'nothing_yet' };

export async function loadUsage(get: () => Promise<{ received_at: string; usage: LoopUsage }>): Promise<UsageView> {
  try { return { state: 'usage', ...await get() }; } catch (e) {
    const code = e instanceof ApiError ? e.body?.code : undefined;
    if (code === 'off' || code === 'nothing_yet') return { state: code };
    throw e;
  }
}

export type LiveView = { received_at: string; activity: TeamActivity };

/** `on` is false only while "AI team right now" is switched off. On with nothing sent yet still keeps asking. */
export async function loadLive(get: () => Promise<LiveView>): Promise<{ on: boolean; view: LiveView | null }> {
  let on = true;
  const view = await loadActivity(() => get().catch((e) => {
    if (e instanceof ApiError && e.body?.code === 'off') on = false;
    throw e;
  }));
  return { on, view };
}

/** Null while "AI team right now" is off or nothing has been sent, so the cards keep the report's words. */
export async function loadActivity(get: () => Promise<LiveView>): Promise<LiveView | null> {
  try { return await get(); } catch (e) {
    const code = e instanceof ApiError ? e.body?.code : undefined;
    if (code === 'off' || code === 'nothing_yet') return null;
    throw e;
  }
}

/** A request counter, as in chat.tsx: a late answer never replaces the answer to a newer request. */
export function newestOnly<T>(get: () => Promise<T>, show: (data: T) => void, fail: (message: string) => void) {
  let latest = 0;
  return {
    load() {
      const n = ++latest;
      return get().then((data) => { if (n === latest) show(data); }, (e) => { if (n === latest) fail((e as Error).message); });
    },
    stop() { latest++; },
  };
}

/**
 * Calls `tick` every 60 seconds. With `live` ("AI team right now" is on) it is every 30 seconds instead, and the
 * interval only runs while the page is on screen. Returns what stops it.
 */
export function keepAsking(live: boolean, tick: (now: number) => void, doc: Pick<Document, 'visibilityState' | 'addEventListener' | 'removeEventListener'> = document): () => void {
  let timer: ReturnType<typeof setInterval> | undefined;
  const stop = () => { clearInterval(timer); timer = undefined; };
  const start = () => { timer ??= setInterval(() => tick(Date.now()), live ? 30_000 : 60_000); };
  const follow = () => { if (!live || doc.visibilityState === 'visible') start(); else stop(); };
  follow();
  if (live) doc.addEventListener('visibilitychange', follow);
  return () => { stop(); doc.removeEventListener('visibilitychange', follow); };
}

/** Like useAsync, for something asked for again and again: `refresh` keeps a failure on screen until an answer arrives. */
function useRepeated<T>(get: () => Promise<T>) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [asking] = useState(() => newestOnly(get, (d) => { setData(() => d); setError(null); }, setError));
  useEffect(() => { asking.load(); return asking.stop; }, [asking]);
  return { data, error, refresh: asking.load, reload: () => { setError(null); asking.load(); } };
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

/** `live` holds the cards with what each helper is doing now. Without it the cards show the report alone. */
export function Team({ roles, now, live, reportAt = '' }: { roles: TeamReport['roles']; now: number; live?: ReturnType<typeof liveCards>; reportAt?: string }) {
  const cards: (Partial<LiveCard> & Pick<LiveCard, 'title' | 'job' | 'model' | 'doing' | 'last' | 'last_at'>)[] =
    live?.cards ?? teamRoles(roles).map((r) => ({ title: r.title, job: r.job, model: r.model, doing: r.now, last: r.last_result, last_at: r.last_at }));
  return (
    <Section title="Team">
      {live?.sentence && <p role="status" className="mb-3 rounded-lg bg-warn-soft px-3 py-2 text-warn">{live.sentence}</p>}
      {cards.length === 0 ? <Nothing>No helpers in the last update.</Nothing> : (
        <ul className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">{cards.map((c, i) => (
          <li key={i} className="min-w-0 space-y-2 rounded-lg border border-line p-3">
            {c.state && <div className={cx('text-sm font-semibold', c.state === 'working' ? 'text-ok' : 'text-muted')}>
              <span aria-hidden="true">{c.state === 'working' ? '▶ ' : '○ '}</span>{c.state === 'working' ? 'Working' : 'Idle'}</div>}
            <div><h3 className="font-semibold"><Said text={c.title} /></h3>{c.job && <Said text={c.job} className="block text-sm text-muted" />}</div>
            <div><div className="text-xs font-semibold text-muted">Doing now</div>
              {/* With one line per lane the time gets its own line: it belongs to the oldest of them, not the last. */}
              <Said text={[c.doing || 'Nothing reported', c.duration && (c.doing?.includes('\n') ? `Longest ${c.duration}` : c.duration)].filter(Boolean).join(c.doing?.includes('\n') ? '\n' : ' · ')} className="block" />
              {c.fromReport && timeAgo(reportAt, now) && <span className="block text-sm text-muted">{`From the update ${timeAgo(reportAt, now)}`}</span>}</div>
            {(c.last || c.last_at) && <div><div className="text-xs font-semibold text-muted">Last result</div>
              {c.last && <Said text={c.last} className="block" />}<Time at={c.last_at} now={now} className="text-sm text-muted" /></div>}
            {c.model && <div className="text-sm text-muted">Model: <Said text={c.model} /></div>}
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

function PlanBar({ title, limit, w, now }: { title: string; limit: string; w?: UsageWindow; now: number }) {
  const last = w && runway(w, limit, now);
  const used = Math.round(Math.min(100, Math.max(0, w?.pct ?? 0)));
  return (
    <div className="min-w-0 space-y-1 rounded-lg border border-line p-3">
      <h3 className="font-semibold">{title}</h3>
      {!w || !last ? <Nothing>Claude has not reported this limit yet.</Nothing> : (
        <>
          <p>{w.pct === null ? 'Amount used is not known' : `${percent(w.pct)} used`}</p>
          {w.pct !== null && (
            <div className="h-2.5 overflow-hidden rounded-full bg-sunken" role="progressbar" aria-label={`${title} used`} aria-valuenow={used} aria-valuemin={0} aria-valuemax={100}>
              <div className={cx('h-full rounded-full', last.warn ? 'bg-warn' : 'bg-accent')} style={{ width: `${used}%` }} />
            </div>)}
          {w.resets_at && <p className="text-sm text-muted">{`${Date.parse(w.resets_at) > now ? 'Resets' : 'Reset'} ${dayTime(w.resets_at)}`}</p>}
          <p className={cx('text-sm', last.warn && 'rounded bg-warn-soft px-2 py-1 text-warn')}>{last.text}</p>
        </>)}
    </div>
  );
}

/** One bar per value, as tall as its share of the highest. `label` says the same in words for screen readers. */
function Bars({ values, label, caption }: { values: number[]; label: string; caption: ReactNode }) {
  const top = Math.max(0, ...values);
  return (
    <figure>
      <div role="img" aria-label={label} className={cx('flex h-24 items-end border-b border-line', values.length <= 48 && 'gap-px')}>
        {values.map((v, i) => <span key={i} className="min-w-0 flex-1 bg-accent" style={{ height: `${top > 0 ? Math.max(0, v / top) * 100 : 0}%` }} />)}
      </div>
      <figcaption className="mt-1 text-sm text-muted">{caption}</figcaption>
    </figure>
  );
}

function HourlyChart({ hours }: { hours: number[] }) {
  const top = Math.max(0, ...hours);
  return <Bars values={hours} label={`Estimated spend in each hour. Highest ${money(top)}, newest ${money(hours[hours.length - 1])}.`}
    caption={`Spend in each hour, oldest on the left. Highest hour: ${money(top)}.`} />;
}

/** What each helper spent on each day ("AI team spend by day"), one card per helper. */
function DayByDay({ daily, weekPctPerUsd, roles }: { daily: UsageDaily; weekPctPerUsd: number | null; roles: TeamReport['roles'] }) {
  const { cards, quiet } = dailyCards(daily, weekPctPerUsd, roles);
  const period = daily.days.length === 1 ? 'day' : `${daily.days.length} days`;
  return (
    <div className="space-y-2">
      <h3 className="font-semibold">{`Day by day (last ${period})`}</h3>
      {cards.length > 0 && (
        <ul className="grid grid-cols-1 gap-3 sm:grid-cols-2">{cards.map((c) => (
          <li key={c.title} className="min-w-0 space-y-2 rounded-lg border border-line p-3">
            <h4 className="font-semibold"><Said text={c.title} /></h4>
            <p>{c.total}</p>
            {/* Initials fit under a week of bars; a longer run of days has no room for them. */}
            <Bars values={c.bars} label={`${c.total}. ${c.busiest}.`} caption={c.days.length > 7 ? 'Oldest day on the left, today on the right.' : (
              <span aria-hidden="true" className="flex gap-px text-xs">{c.days.map((d, i) => <span key={i} className="min-w-0 flex-1 text-center">{d.initial}</span>)}</span>)} />
            <p className="text-sm">{c.busiest}</p>
            <details>
              <summary className="min-h-11 cursor-pointer select-none py-3 text-accent">See each day</summary>
              <ul className="divide-y divide-line text-sm">{c.days.map((d, i) => (
                <li key={i} className="flex justify-between gap-3 py-1"><span>{d.label}</span><span className="text-right">{`${d.amount}, ${d.runs}`}</span></li>))}</ul>
            </details>
          </li>))}</ul>)}
      {(quiet || cards.length === 0) && <p className="text-muted [overflow-wrap:anywhere]">{quiet ?? `No spend in the last ${period}.`}</p>}
    </div>
  );
}

/** A table on wide screens, one card per agent on narrow ones. Both show the same columns. */
function Agents({ agents }: { agents: UsageAgent[] }) {
  const columns: [string, (a: UsageAgent) => ReactNode][] = [
    ['Agent', (a) => <Said text={a.agent || 'Unnamed agent'} className="font-medium" />],
    ['Model', (a) => <Said text={a.model || 'Not known'} />],
    ['Runs', (a) => a.runs ?? 'Not known'],
    ['Average run', (a) => money(a.avg_usd)],
    ['Share of spend', (a) => percent(a.share_pct)],
    ['Trend', (a) => { const t = trendWords(a.trend_pct); return <>{t.arrow && <span aria-hidden>{t.arrow} </span>}{t.text}</>; }],
  ];
  if (agents.some((a) => a.week_pct_per_run !== null))
    columns.push(['Weekly limit per run', (a) => (a.week_pct_per_run === null ? 'Not known' : `${a.week_pct_per_run}%`)]);
  return (
    <>
      <ul className="space-y-2 sm:hidden">{agents.map((a, i) => (
        <li key={i} className="rounded-lg border border-line p-3">
          <dl>{columns.map(([label, cell]) => (
            <div key={label} className="flex justify-between gap-3"><dt className="text-muted">{label}</dt><dd className="min-w-0 text-right">{cell(a)}</dd></div>))}</dl>
        </li>))}</ul>
      <div className="hidden overflow-x-auto sm:block">
        <table className="w-full text-left text-sm">
          <thead><tr>{columns.map(([label]) => <th key={label} scope="col" className="py-1 pr-3 align-bottom font-semibold text-muted">{label}</th>)}</tr></thead>
          <tbody>{agents.map((a, i) => (
            <tr key={i} className="border-t border-line">{columns.map(([label, cell]) => <td key={label} className="py-2 pr-3 align-top">{cell(a)}</td>)}</tr>))}</tbody>
        </table>
      </div>
    </>
  );
}

type DaySettings = { spendOn?: boolean; roles?: TeamReport['roles'] };

function UsageFigures({ received_at, usage, now, spendOn, roles = [] }: DaySettings & { received_at: string; usage: LoopUsage; now: number }) {
  const stale = usageStale(received_at, now);
  const period = usage.hours === null ? 'this period' : `the last ${usage.hours} hours`;
  const before = usage.prev_total_usd === null ? '' : ` The period before: ${money(usage.prev_total_usd)}.`;
  return (
    <div className="space-y-4">
      <Time at={received_at} now={now} label={`Figures received ${timeAgo(received_at, Math.max(now, timeOf(received_at)))}`} className="text-sm text-muted" />
      {stale && <p role="status" className="rounded-lg bg-warn-soft px-3 py-2 text-warn">{stale}</p>}
      <div>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <PlanBar title="5-hour limit" limit="5-hour limit" w={usage.plan.five_hour} now={now} />
          <PlanBar title="Weekly limit" limit="weekly limit" w={usage.plan.seven_day} now={now} />
        </div>
        <p className="mt-1 text-sm text-muted">These percentages are for your whole Claude plan, so your own use counts too.</p>
      </div>
      <div className="[overflow-wrap:anywhere]">
        {usage.pace.name && <p className="font-medium">{`Pace: ${usage.pace.name}`}</p>}
        <p>{paceLine(usage.pace)}</p>
      </div>
      <div className="space-y-2">
        <h3 className="font-semibold">{`Spend in ${period}`}</h3>
        <p>{`Total: ${money(usage.total_usd)}. Per hour: ${money(usage.usd_per_hour)}.${before}`}</p>
        <p className="text-sm text-muted">Dollar figures are estimates at API prices, not a bill.</p>
        {usage.hourly_usd.length > 0 && <HourlyChart hours={usage.hourly_usd} />}
        {usage.by_loop.length > 0 && (
          <ul aria-label="Spend by loop" className="divide-y divide-line">{usage.by_loop.map((l, i) => (
            <li key={i} className="flex justify-between gap-3 py-1"><Said text={l.loop || 'Unnamed loop'} className="min-w-0" /><span>{money(l.usd)}</span></li>))}</ul>)}
      </div>
      <div className="space-y-2">
        <h3 className="font-semibold">By agent</h3>
        {usage.runs !== null && <p className="text-sm text-muted">{[
          `Runs with a recorded cost: ${usage.runs}.`,
          usage.runs_without_spend ? `Runs without one: ${usage.runs_without_spend}.` : '',
          usage.runs_with_error ? `Runs that ended in an error: ${usage.runs_with_error}.` : '',
        ].filter(Boolean).join(' ')}</p>}
        {usage.agents.length === 0 ? <Nothing>{`No agent runs in ${period}.`}</Nothing> : (
          <>
            <Agents agents={usage.agents} />
            <p className="text-sm text-muted">Trend compares the average cost of a run with the period before.</p>
          </>)}
      </div>
      {usage.daily ? <DayByDay daily={usage.daily} weekPctPerUsd={usage.plan.week_pct_per_usd} roles={roles} /> : spendOn && (
        <div className="space-y-2">
          <h3 className="font-semibold">Day by day (last 7 days)</h3>
          <Nothing>No day-by-day figures yet. When your build loop sends them, they appear here.</Nothing>
        </div>)}
    </div>
  );
}

/** Loaded on its own, so the rest of the page works whatever happens here. Nothing is shown while the page is off. */
export function Usage({ view, error, onRetry, now, spendOn, roles }: DaySettings & { view: UsageView | null; error: string | null; onRetry: () => void; now: number }) {
  if (view?.state === 'off') return null;
  return (
    <Section title="Usage">
      {/* Figures already on screen stay there when asking again fails. */}
      {(error || !view) && <div className="mb-3"><LoadState error={error} onRetry={onRetry} /></div>}
      {view?.state === 'nothing_yet' && <Nothing>No usage figures yet. When your build loop sends them, they appear here.</Nothing>}
      {view?.state === 'usage' && <UsageFigures received_at={view.received_at} usage={view.usage} now={now} spendOn={spendOn} roles={roles} />}
    </Section>
  );
}

export function TeamReportView({ received_at, report, now, usage, activity, activityError, onActivityRetry }: {
  received_at: string; report: TeamReport; now: number; usage?: ReactNode; activity?: LiveView | null; activityError?: string | null; onActivityRetry?: () => void;
}) {
  const live = activity ? liveCards(report.roles, activity.activity, activity.received_at, now) : undefined;
  // One staleness message at a time: the newer, shorter one wins.
  const stale = live?.sentence ? null : staleSentence(received_at, now);
  return (
    <div className="space-y-3">
      <Time at={received_at} now={now} label={topLine(received_at, report, now)} className="font-medium" />
      {stale && <p role="status" className="rounded-lg bg-warn-soft px-3 py-2 text-warn">{stale}</p>}
      <Questions items={report.needs_you} now={now} />
      {usage}
      <Team roles={report.roles} now={now} live={live} reportAt={received_at} />
      {activityError && <LoadState error={activityError} onRetry={onActivityRetry} />}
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
  const view = useRepeated(() => loadTeam(() => api.team(pid)));
  const spend = useRepeated(() => loadUsage(() => api.loopUsage(pid)));
  const live = useRepeated(() => loadLive(() => req<LiveView>('GET', `/projects/${pid}/team-activity`)));
  // Tells "AI team spend by day" apart from "switched on, but nothing sent yet". If it cannot be read, neither is said.
  const settings = useRepeated(() => api.experimental());
  const [now, setNow] = useState(() => Date.now());
  const { data, error, reload } = view;
  // Coming back to the page asks for the newest update.
  useEffect(() => {
    const back = () => { if (document.visibilityState === 'visible') { setNow(Date.now()); reload(); spend.reload(); live.reload(); settings.reload(); } };
    document.addEventListener('visibilitychange', back); return () => document.removeEventListener('visibilitychange', back);
    // reload only sets state, so the first one keeps working
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // "AI team right now": everything on screen is asked for again, so nothing on the page stands still.
  const watching = !!live.data?.on;
  useEffect(() => {
    if (!watching) return;
    return keepAsking(true, (t) => { setNow(t); view.refresh(); spend.refresh(); live.refresh(); });
    // refresh only sets state, so the first one keeps working
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [watching]);
  // Without it, the ages on screen keep counting. Once an update looks old, keep asking, so the warning never outlives a newer one.
  const received = data?.state === 'report' ? data.received_at : '';
  useEffect(() => {
    if (watching) return;
    return keepAsking(false, (t) => { setNow(t); if (!error && staleSentence(received, t)) reload(); });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [watching, received, error]);
  // Usage figures are sent every 10 minutes, so older ones on screen are asked for again.
  const spent = spend.data?.state === 'usage' ? spend.data.received_at : '';
  useEffect(() => {
    if (watching) return;
    return keepAsking(false, (t) => { setNow(t); if (!spend.error && t - timeOf(spent) > 10 * 60_000) spend.reload(); });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [watching, spent, spend.error]);
  // Under the report's questions when there is a report, and on its own otherwise.
  const usage = data?.state === 'off' ? null : <Usage view={spend.data} error={spend.error} onRetry={spend.reload} now={now}
    spendOn={settings.data?.team_spend} roles={data?.state === 'report' ? data.report.roles : undefined} />;
  return (
    <>
      <PageHeader title="AI team" help="What your AI build loop last reported. Nothing on this page changes anything." />
      {/* An update already on screen stays there when asking again fails. */}
      {(error || !data) && <div className="mb-3"><LoadState error={error} onRetry={reload} /></div>}
      {data?.state === 'off' && <TeamOff />}
      {data?.state === 'nothing_yet' && <TeamNothingYet />}
      {data?.state === 'report'
        ? <TeamReportView received_at={data.received_at} report={data.report} now={now} usage={usage} activity={live.data?.view} activityError={live.error} onActivityRetry={live.reload} />
        : <div className="mt-3">{usage}</div>}
    </>
  );
}

export function TeamPage() {
  const { project } = useProject();
  // Keyed, so one project's update is never shown under another project.
  return <ProjectTeam key={project.id} pid={project.id} />;
}
