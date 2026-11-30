// Experimental settings: features still being tried out. All are off until someone turns them on.
import type { DatabaseSync } from 'node:sqlite';
import { HttpError } from './store.ts';
import { getS, setS } from './settings.ts';

export const experimentalSettings = (db: DatabaseSync) => ({ team_page: getS(db, 'exp_team_page') === '1' });

export function saveExperimentalSettings(db: DatabaseSync, b: { team_page?: unknown }) {
  if (typeof b.team_page !== 'boolean') throw new HttpError(400, 'Nothing was changed. Send "team_page" as true (on) or false (off).');
  setS(db, 'exp_team_page', b.team_page ? '1' : '0');
  if (!b.team_page) db.exec('DELETE FROM team_reports; DELETE FROM loop_usage'); // off means nothing from the AI team is kept
  return experimentalSettings(db);
}
