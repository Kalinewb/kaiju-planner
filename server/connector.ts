// Which version of the Claude Code connector (mcp/server.ts) each access token last came from, so Settings can say
// when a saved copy is out of date. Kept in the settings table, one key per token: no schema change.
// Nothing here changes who may do what: it only reads a header the request may or may not carry.
import type { DatabaseSync } from 'node:sqlite';
import { CONNECTOR_RECENT_DAYS, CONNECTOR_REVISION } from '../shared/connect.ts';
import { delS, getS, setS } from './settings.ts';

const key = (tokenId: string) => `connector:${tokenId}`;
/** Stored for a connector that sent no version: every saved copy from before the header existed. */
const NONE = 'none';

/**
 * Called once per request that carries a valid token. A numeric header is the connector's revision. Without one, a
 * request from Node's own fetch (user agent exactly "node", which is what the older connector sends) is an older
 * connector; anything else (curl, a script, the app) says nothing about a connector and is left alone. A token
 * that has been seen with a version is never put back to "none" by a request without one.
 */
export function noteConnector(db: DatabaseSync, tokenId: string, header: string | undefined, userAgent: string | undefined): void {
  const sent = header !== undefined && /^\d{1,6}$/.test(header.trim()) ? String(Number(header.trim())) : null;
  const seen = getS(db, key(tokenId));
  if (sent !== null) { if (seen !== sent) setS(db, key(tokenId), sent); return; }
  if (seen === undefined && userAgent === 'node') setS(db, key(tokenId), NONE);
}

export interface OldConnector { id: string; name: string; last_used: string; version: number | null }

/**
 * The tokens whose connector is older than this server expects and that were used in the last CONNECTOR_RECENT_DAYS.
 * Empty when no token has been used lately, or none has been seen coming from a connector.
 */
export function oldConnectors(db: DatabaseSync, now = new Date()): OldConnector[] {
  const since = new Date(now.getTime() - CONNECTOR_RECENT_DAYS * 86_400_000).toISOString();
  const rows = db.prepare('SELECT id, name, last_used FROM api_tokens WHERE last_used IS NOT NULL AND last_used >= ? ORDER BY last_used DESC').all(since) as { id: string; name: string; last_used: string }[];
  const out: OldConnector[] = [];
  for (const r of rows) {
    const seen = getS(db, key(r.id));
    if (seen === undefined) continue; // never seen coming from a connector
    const version = seen === NONE ? null : Number(seen);
    if (version === null || version < CONNECTOR_REVISION) out.push({ ...r, version });
  }
  return out;
}

/** A revoked token takes its note with it. */
export const forgetConnector = (db: DatabaseSync, tokenId: string) => { delS(db, key(tokenId)); };
