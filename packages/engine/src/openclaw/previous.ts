import { lstatSync, realpathSync } from 'node:fs';
import { join } from 'node:path';

const MOST = 18;
const LONGEST = { session: 256, id: 512 };

type Sqlite = typeof import('node:sqlite');
/** Node 20 has no SQLite, so nothing can be offered there. */
const load = (): Promise<Sqlite> => import('node:sqlite');

/**
 * The messages before `before` in the same transcript, the newest of them first: only their ids, because a Gateway
 * reads around a message but cannot say what came before a reset. Undefined when nobody can tell. The index is that
 * of a Gateway on this computer, opened to read. Whatever it names is asked of the Gateway, which decides what may
 * be seen.
 */
export async function previousIds(
  state: string,
  { before, key, session }: { key: string; session: string; before: string },
  sqlite: () => Promise<Sqlite> = load,
): Promise<string[] | undefined> {
  const agent = /^agent:([a-z0-9][a-z0-9_-]{0,63}):\S+$/i.exec(key)?.[1];
  if (!agent || !session || !before || session.length > LONGEST.session || before.length > LONGEST.id) return undefined;
  try {
    const path = join(realpathSync(state), 'agents', agent, 'agent', 'openclaw-agent.sqlite');
    const file = lstatSync(path);
    if (!file.isFile() || realpathSync(path) !== path || (process.getuid && file.uid !== process.getuid())) return undefined;
    const { DatabaseSync } = await sqlite();
    const index = new DatabaseSync(path, { readOnly: true, allowExtension: false });
    try {
      index.exec('PRAGMA trusted_schema=OFF; PRAGMA query_only=ON; PRAGMA busy_timeout=30; BEGIN');
      // All three have to fit the transcript in use: not an older copy, another conversation or a store of another shape.
      const anchor = index.prepare(`
        SELECT a.active_position AS position
        FROM session_nodes n
        JOIN transcript_event_identities i ON i.session_id = n.current_session_id
        JOIN session_transcript_active_events a ON a.session_id = i.session_id AND a.event_seq = i.seq
        WHERE n.session_key = ? AND n.current_session_id = ? AND i.event_id = ? AND n.archived_at IS NULL
        LIMIT 1`).get(key, session, before);
      if (typeof anchor?.position !== 'number') return undefined;
      const rows = index.prepare(`
        SELECT i.event_id AS id
        FROM session_transcript_active_events a
        JOIN transcript_event_identities i ON i.session_id = a.session_id AND i.seq = a.event_seq
        WHERE a.session_id = ? AND a.active_position < ? AND a.message_position IS NOT NULL AND i.event_type = 'message'
        ORDER BY a.active_position DESC LIMIT ${MOST}`).all(session, anchor.position);
      return rows.flatMap(({ id }) => (typeof id === 'string' && id && id.length <= LONGEST.id ? [id] : []));
    } finally {
      index.close();
    }
  } catch {
    return undefined;
  }
}
