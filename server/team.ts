// The AI team report (an experimental setting): only the latest one per project is kept, and each new one replaces it.
// It is a copy of what a build loop knows about itself, so it is left out of exports and trash snapshots.
import { HttpError } from './store.ts';
import type { Store } from './store.ts';
import { experimentalSettings } from './experimental.ts';
import { validateTeamReport, TeamReportError } from '../shared/teamReport.ts';
import type { TeamReport } from '../shared/teamReport.ts';

const OFF = 'The AI team page is turned off. Turn it on in Settings, Experimental.';

function assertProject(store: Store, id: string) {
  if (!store.db.prepare("SELECT 1 FROM entities WHERE id = ? AND kind = 'project'").get(id))
    throw new HttpError(404, 'That project was not found. It may have been deleted. Check which project you chose.', { code: 'no_project' });
}

export function saveTeamReport(store: Store, projectId: string, raw: unknown) {
  assertProject(store, projectId);
  if (!experimentalSettings(store.db).team_page) throw new HttpError(409, OFF, { code: 'off' });
  let report: TeamReport;
  try { report = validateTeamReport(raw); } catch (e) {
    if (e instanceof TeamReportError) throw new HttpError(400, e.message);
    throw e;
  }
  const received_at = new Date().toISOString();
  store.db.prepare('INSERT INTO team_reports (project_id, received_at, body) VALUES (?,?,?) ON CONFLICT(project_id) DO UPDATE SET received_at=excluded.received_at, body=excluded.body')
    .run(projectId, received_at, JSON.stringify(report));
  return { received_at, counts: { roles: report.roles.length, tasks: report.tasks.length, messages: report.feed.length } };
}

export function latestTeamReport(store: Store, projectId: string): { received_at: string; report: TeamReport } {
  assertProject(store, projectId);
  if (!experimentalSettings(store.db).team_page) throw new HttpError(404, OFF, { code: 'off' });
  const row = store.db.prepare('SELECT received_at, body FROM team_reports WHERE project_id = ?').get(projectId) as { received_at: string; body: string } | undefined;
  if (!row) throw new HttpError(404, 'No update from your AI team yet. When your build loop sends one, it appears here.', { code: 'nothing_yet' });
  return { received_at: row.received_at, report: JSON.parse(row.body) };
}
