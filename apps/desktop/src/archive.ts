import { createHash, randomBytes } from 'node:crypto';
import { Denied } from './access';
import type { History, HistoryMatches, Host } from './model';
import { gatewayMessages, object, str, fingerprint } from './conversations';

type Anchor = {
  key: string;
  session: string;
  id: string;
  kind: 'match' | 'earlier';
  cut?: string;
  kept?: string[];
};
const entry = (row: unknown) => str(object(object(row).__openclaw).id);
const changed = () => Object.assign(Error(), { code: 'history_changed' });

// Reset windows are not offset pages. These single-purpose references stay
// on the desktop, outside the set of data shared with browsers and peers.
export class Archive {
  private readonly salt = randomBytes(32);
  private readonly refs = new Map<string, Anchor>();
  private dormant?: Map<string, Anchor>;
  constructor(private host: Host) {}
  // Never revive search results on a new connection. A local pagination
  // handle can resume only after the Gateway confirms the same physical
  // transcript on a fresh, unpaginated read. The index still checks its path.
  reconnect() {
    const next = new Archive(this.host);
    next.dormant = new Map(
      [...(this.dormant ?? []), ...this.refs].filter(([, a]) => a.kind === 'earlier').slice(-512),
    );
    return next;
  }
  resume(key: string, session: string) {
    if (!this.dormant) return;
    for (const [ref, a] of this.dormant) {
      if (a.key === key && a.session === session) this.refs.set(ref, a);
    }
    this.dormant = undefined;
  }

  private remember(anchor: Anchor) {
    const ref =
      'archive:' + createHash('sha256').update(this.salt).update(JSON.stringify(anchor)).digest('hex');
    this.refs.delete(ref);
    this.refs.set(ref, anchor);
    while (this.refs.size > 512) this.refs.delete(this.refs.keys().next().value!);
    return ref;
  }
  private resolve(key: string, ref: string, kind: Anchor['kind']) {
    const a = this.refs.get(ref);
    if (!a || a.key !== key || a.kind !== kind) throw new Denied();
    return a;
  }
  // A Gateway may retain up to six user/assistant messages while dropping
  // their tools. An anchor it still exposes resolves to that sparse NEW
  // window. Carry the boundary and retained IDs across offset pages.
  window(key: string, session: string, rows: unknown[], prior?: string) {
    const inherited = prior ? this.resolve(key, prior, 'earlier') : undefined;
    if (inherited && (inherited.session !== session || !inherited.cut)) throw changed();
    const index = rows.findIndex(
      (row) => object(row).role === 'system' && object(object(row).__openclaw).kind === 'reset',
    );
    const cut = index < 0 ? inherited?.cut : entry(rows[index]);
    if (inherited && cut !== inherited.cut) throw changed();
    const visible = cut
      ? rows
          .slice(0, index < 0 ? rows.length : index)
          .map(entry)
          .filter(Boolean)
      : [];
    const kept = cut ? [...new Set([...(inherited?.kept ?? []), ...visible])].slice(0, 50) : undefined;
    const id = entry(rows[0]) || cut;
    const before =
      id && session ? this.remember({ key, session, id, kind: 'earlier', cut, kept }) : undefined;
    return { before, reset: cut ? before : undefined };
  }

  async search(key: string, query: string): Promise<HistoryMatches> {
    if (!query.trim() || query.length > 256) throw new Denied();
    const raw = object(
      await this.host.call('openclaw', 'sessions.search', {
        sessionKeys: [key],
        query: query.trim(),
        limit: 20,
      }),
    );
    if (!Array.isArray(raw.results)) throw Object.assign(Error(), { code: 'unsupported' });
    const hits: HistoryMatches['hits'] = [];
    const seen = new Set<string>();
    for (const value of raw.results.slice(0, 20)) {
      const hit = object(value),
        session = str(hit.sessionId),
        id = str(hit.messageId);
      if (
        hit.sessionKey !== key ||
        !session ||
        !id ||
        !str(hit.snippet) ||
        (hit.role !== 'user' && hit.role !== 'assistant')
      )
        continue;
      const ref = this.remember({ key, session, id, kind: 'match' });
      if (seen.has(ref)) continue;
      seen.add(ref);
      hits.push({
        ref,
        text: str(hit.snippet).slice(0, 420),
        time: Number(hit.timestamp) || 0,
        mine: hit.role === 'user',
      });
    }
    return { hits, incomplete: raw.indexing === true || Number(raw.archivedTranscriptsExcluded) > 0 };
  }

  private async around({ key, session, id }: Anchor) {
    const result = object(
      await this.host.call('openclaw', 'chat.history', {
        sessionKey: key,
        sessionId: session,
        messageId: id,
        limit: 50,
      }),
    );
    if (
      result.sessionId !== session ||
      (result.sessionKey && result.sessionKey !== key) ||
      (result.key && result.key !== key) ||
      !Array.isArray(result.messages)
    )
      throw changed();
    const rows: unknown[] = result.messages;
    if (!rows.some((row) => entry(row) === id)) return [];
    return rows;
  }
  async match(key: string, ref: string) {
    const a = this.resolve(key, ref, 'match');
    const rows = await this.around(a);
    if (!rows.length) throw changed();
    return { messages: gatewayMessages(rows), focus: 'gw:' + a.id };
  }
  async earlier(key: string, ref: string): Promise<History> {
    const a = this.resolve(key, ref, 'earlier');
    const anchor = a.cut || a.id;
    const ids = await this.host.previous?.(key, a.session, anchor);
    const result: History = {
      messages: [],
      questions: [],
      approvals: [],
      partial: false,
      transcript: fingerprint(a.session),
    };
    if (!ids) throw Object.assign(Error(), { code: 'archive_unavailable' });
    const candidates = ids.filter((id) => id && id !== anchor && !a.kept?.includes(id));
    if (!candidates.length) return result;
    // A projected tool or hidden row may have no visible anchor. Bound the
    // recovery work and never substitute a tail returned by an old Gateway.
    for (const id of candidates.slice(0, 6)) {
      const rows = await this.around({ ...a, id });
      // A reset can keep only user and assistant rows of a turn. Keep
      // its intervening tools from the older interval as well.
      const overlap = rows.findIndex((row) => entry(row) === anchor);
      const earlier = overlap < 0 ? rows : rows.slice(0, overlap);
      if (!earlier.some((row) => entry(row) === id)) continue;
      result.messages = gatewayMessages(earlier);
      // An anchored page is a historical interval. Its trailing reset
      // closes that interval; it does not mean that every row in front of
      // it was retained by the current Gateway window.
      const first = entry(earlier[0]);
      if (!first || first === anchor) throw changed();
      result.cursor = this.remember({ key, session: a.session, id: first, kind: 'earlier' });
      result.before = result.cursor;
      return result;
    }
    throw Object.assign(Error(), { code: 'archive_unavailable' });
  }
}
