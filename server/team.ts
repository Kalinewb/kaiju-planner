// The AI team report and the build loop's usage figures (an experimental setting): only the latest of each per project
// is kept, and each new one replaces it. Each is a copy of what a build loop knows about itself, so it is left out of exports and trash snapshots.
import { HttpError } from './store.ts';
import type { Store } from './store.ts';
import { experimentalSettings } from './experimental.ts';
import { validateTeamReport, TeamReportError } from '../shared/teamReport.ts';
import type { TeamReport } from '../shared/teamReport.ts';
import { validateLoopUsage } from '../shared/loopUsage.ts';
import type { LoopUsage } from '../shared/loopUsage.ts';

const OFF = 'The AI team page is turned off. Turn it on in Settings, Experimental.';

/** What the sender got wrong is 400, in the validator's own words. */
function checked<T>(validate: (raw: unknown) => T, raw: unknown): T {
  try { return validate(raw); } catch (e) {
    if (e instanceof TeamReportError) throw new HttpError(400, e.message);
    throw e;
  }
}

type Table = 'team_reports' | 'loop_usage';

/** Replaces the project's row, and says when it arrived. */
function keep(store: Store, table: Table, projectId: string, body: unknown): string {
  const received_at = new Date().toISOString();
  store.db.prepare(`INSERT INTO ${table} (project_id, received_at, body) VALUES (?,?,?) ON CONFLICT(project_id) DO UPDATE SET received_at=excluded.received_at, body=excluded.body`)
    .run(projectId, received_at, JSON.stringify(body));
  return received_at;
}

/** The project's latest row. "Off" and "nothing yet" are 404 with their own codes. */
function latest<T>(store: Store, table: Table, projectId: string, nothing: string): { received_at: string; body: T } {
  assertProject(store, projectId);
  if (!experimentalSettings(store.db).team_page) throw new HttpError(404, OFF, { code: 'off' });
  const row = store.db.prepare(`SELECT received_at, body FROM ${table} WHERE project_id = ?`).get(projectId) as { received_at: string; body: string } | undefined;
  if (!row) throw new HttpError(404, nothing, { code: 'nothing_yet' });
  return { received_at: row.received_at, body: JSON.parse(row.body) };
}

function assertProject(store: Store, id: string) {
  if (!store.db.prepare("SELECT 1 FROM entities WHERE id = ? AND kind = 'project'").get(id))
    throw new HttpError(404, 'That project was not found. It may have been deleted. Check which project you chose.', { code: 'no_project' });
}

export function saveTeamReport(store: Store, projectId: string, raw: unknown) {
  assertProject(store, projectId);
  if (!experimentalSettings(store.db).team_page) throw new HttpError(409, OFF, { code: 'off' });
  const report = checked(validateTeamReport, raw);
  const received_at = keep(store, 'team_reports', projectId, report);
  return { received_at, counts: { roles: report.roles.length, tasks: report.tasks.length, messages: report.feed.length } };
}

export function latestTeamReport(store: Store, projectId: string): { received_at: string; report: TeamReport } {
  const { received_at, body } = latest<TeamReport>(store, 'team_reports', projectId, 'No update from your AI team yet. When your build loop sends one, it appears here.');
  return { received_at, report: body };
}

export function saveLoopUsage(store: Store, projectId: string, raw: unknown) {
  assertProject(store, projectId);
  if (!experimentalSettings(store.db).team_page) throw new HttpError(404, OFF, { code: 'off' });
  return { received_at: keep(store, 'loop_usage', projectId, checked(validateLoopUsage, raw)) };
}

export function latestLoopUsage(store: Store, projectId: string): { received_at: string; usage: LoopUsage } {
  const { received_at, body } = latest<LoopUsage>(store, 'loop_usage', projectId, 'No usage figures from your build loop yet. When it sends them, they appear here.');
  return { received_at, usage: body };
}
