const MAX_MESSAGES = 10_000;
const MAX_TEXT = 2_000_000;
type Entry = { role: 'user' | 'assistant'; text: string; timestampMs?: number; attachments: string[] };
export type ConversationExport = Readonly<{ title: string; messages: ReadonlyArray<Entry> }>;

/** Only the fields that may leave the client. Omit entry for a system or tool row. */
export type ExportRow = { id: string; signature: string; length: number; entry?: Entry };
interface Page {
  key: string;
  sessionId?: string;
  cursor?: string;
  running: boolean;
  rows: ExportRow[];
}

const changed = () => new Error('export_changed');
const signature = (rows: ExportRow[]) => JSON.stringify(rows.map(({ id, signature }) => [id, signature]));
export const exportFileName = (name: string) => name.split(/[\\/]/).at(-1)?.replace(/[\r\n]/g, ' ') ?? '';

/** Capture all pages in source order. The phone's 3.x connection can grow its first page as it reads older turns. */
export async function stableExport(key: string, title: string, read: (cursor?: string) => Promise<Page>,
  signal: { readonly aborted: boolean }, expands = false): Promise<ConversationExport> {
  const check = () => { if (signal.aborted) throw new Error('export_cancelled'); };
  const seen = new Map<string, string>();
  const cursors = new Set<string>();
  let cursor: string | undefined;
  let session: string | undefined;
  let initial = '';
  let size = 0;
  const pages: ExportRow[][] = [];
  for (let page = 0; page < 100; page++) {
    check();
    const snapshot = await read(cursor);
    check();
    if (snapshot.key !== key || (page && snapshot.sessionId !== session)) throw changed();
    if (snapshot.running) throw new Error('export_running');
    const added: ExportRow[] = [];
    for (const row of snapshot.rows) {
      if (!row.id || !Number.isSafeInteger(row.length) || row.length < 0) throw changed();
      if (seen.has(row.id)) {
        if (seen.get(row.id) !== row.signature) throw changed();
        continue;
      }
      seen.set(row.id, row.signature);
      size += row.length;
      if (seen.size > MAX_MESSAGES || size > MAX_TEXT) throw new Error('export_too_large');
      added.push(row);
    }
    if (!page) { session = snapshot.sessionId; initial = signature(snapshot.rows); }
    pages.push(added);
    if (!snapshot.cursor) {
      const latest = await read();
      check();
      if (latest.key !== key || latest.running || latest.sessionId !== session) throw changed();
      const all = pages.reverse().flat();
      const current = signature(latest.rows);
      if (current !== initial && !(expands && !latest.cursor && current === signature(all))) throw changed();
      return {
        title: title.trim().slice(0, 200),
        messages: all.flatMap(({ entry }) => entry ? [entry] : []),
      };
    }
    if (cursors.has(snapshot.cursor)) throw changed();
    cursor = snapshot.cursor;
    cursors.add(cursor);
  }
  throw new Error('export_too_large');
}

export function formatConversationExport(value: ConversationExport, format: 'markdown' | 'json', labels: { user: string; assistant: string }): string {
  if (format === 'json') return JSON.stringify({ version: 1, ...value }, null, 2);
  return `# ${value.title.replace(/[\r\n]/g, ' ')}\n\n${value.messages.map(message => {
    const time = message.timestampMs && Number.isFinite(new Date(message.timestampMs).getTime()) ? ` · ${new Date(message.timestampMs).toISOString()}` : '';
    return `## ${labels[message.role]}${time}\n\n${message.text}${message.attachments.length ? `\n\n${message.attachments.join('\n')}` : ''}`;
  }).join('\n\n---\n\n')}\n`;
}
