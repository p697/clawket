import { realpathSync, lstatSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

// Only the local host knows where the standard SQLite index can be. The
// Gateway has no "previous reset" operation. Locate a few predecessor IDs
// without reading event payloads. All visible content still comes from an
// authorized, anchored chat.history response, including after a restart.
export async function previousIds(key: string, session: string, before: string) {
  const agent = /^agent:([a-z0-9][a-z0-9_-]{0,63}):\S+$/i.exec(key)?.[1];
  if (!agent || !session || !before || session.length > 256 || before.length > 512) return;
  try {
    if (process.env.OPENCLAW_HOME && process.env.OPENCLAW_HOME !== homedir()) return;
    const state = join(homedir(), '.openclaw');
    if (process.env.OPENCLAW_STATE_DIR && process.env.OPENCLAW_STATE_DIR !== state) return;
    const path = join(state, 'agents', agent, 'agent', 'openclaw-agent.sqlite');
    const info = lstatSync(path);
    if (!info.isFile() || realpathSync(path) !== path || (process.getuid && info.uid !== process.getuid()))
      return;
    const { DatabaseSync } = await import('node:sqlite');
    const db = new DatabaseSync(path, { readOnly: true, allowExtension: false });
    try {
      db.exec('PRAGMA trusted_schema=OFF; PRAGMA query_only=ON; PRAGMA busy_timeout=30; BEGIN');
      // Bind all three values to the active path. Ignore older forks, stale
      // identities, incognito stores and unrecognized schemas.
      const anchor = db
        .prepare(
          `
        SELECT a.active_position AS pos
        FROM session_nodes n
        JOIN transcript_event_identities i ON i.session_id=n.current_session_id
        JOIN session_transcript_active_events a ON a.session_id=i.session_id AND a.event_seq=i.seq
        WHERE n.session_key=? AND n.current_session_id=? AND i.event_id=? AND n.archived_at IS NULL
        LIMIT 1`,
        )
        .get(key, session, before);
      if (!anchor || typeof anchor.pos !== 'number') return;
      const rows = db
        .prepare(
          `
        SELECT i.event_id AS id
        FROM session_transcript_active_events a
        JOIN transcript_event_identities i ON i.session_id=a.session_id AND i.seq=a.event_seq
        WHERE a.session_id=? AND a.active_position<? AND a.message_position IS NOT NULL
          AND i.event_type='message'
        ORDER BY a.active_position DESC LIMIT 18`,
        )
        .all(session, anchor.pos);
      return rows.flatMap((row) =>
        typeof row.id === 'string' && row.id && row.id.length <= 512 ? [row.id] : [],
      );
    } finally {
      db.close();
    }
  } catch {
    // Nonstandard stores and older releases keep Gateway search and current history.
    return;
  }
}
