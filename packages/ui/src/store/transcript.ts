import { type Conv, exportFileName, type ExportRow, type Img, Refused, stableExport } from '@clawket/inbox';
import { say, t } from '../i18n/t';
import type { Row } from './merge';
import type { Store } from './store';

const changed = () => new Error('export_changed');
const running = (conv: Conv) => !!(conv.live || conv.asks.length || conv.item.state === 'run' || conv.item.state === 'allow');

function transcript(conv: Conv): ExportRow[] {
  const rows: ExportRow[] = [];
  function add(id: string, role: 'user' | 'assistant', line: { text: string; files?: Img[]; at?: number }) {
    const { text, at } = line;
    const attachments = (line.files ?? []).map(({ name }) => (name && exportFileName(name)) || t('files.file'));
    const entry = { role, text, ...(at !== undefined && { timestampMs: at }), attachments };
    rows.push({
      id: id && role + '/' + id, signature: JSON.stringify(entry), entry,
      length: text.length + attachments.reduce((sum, name) => sum + name.length, 0),
    });
  }
  for (const { id, me, reply, note } of conv.turns) {
    if (note && typeof note === 'object' && note.say === 'error.incomplete') throw new Refused(note);
    if (me?.wait) throw new Error('export_running');
    if (me) add(id, 'user', me);
    for (const line of reply) add(line.id, 'assistant', line);
  }
  return rows;
}

/** Revalidate the same open conversation and uninterrupted source before each page and file chunk. */
export async function exportOf(store: Store, row: Row, signal: AbortSignal) {
  const { key, source } = row;
  const before = store.now().convs[key];
  const check = () => {
    const state = store.now();
    const view = state.sources.find((one) => one.source === source);
    const { openKey, opened, access } = state;
    const conv = state.convs[key];
    if (signal.aborted) throw new Error('export_cancelled');
    if (view?.phase !== 'live') throw new Refused({ say: 'error.offline' });
    if (!before || !conv || conv.old || conv.gone || conv.epoch !== before.epoch || conv.epoch !== view.epoch ||
        access.loading || openKey !== key || opened?.key !== key || opened.level !== 'open' || opened.source !== source ||
        opened.item.at !== row.item.at || !opened.host.can.conv) throw changed();
    if (running(conv) || opened.item.state === 'run') throw new Error('export_running');
  };
  const result = await stableExport(key, say(row.item.title), async (cursor) => {
    check();
    const page = await store.ask(source.id, 'conv', { key, ...(cursor && { cursor }) });
    check();
    if (page.item.key !== key) throw changed();
    return { key: page.key, cursor: page.cursor, running: running(page), rows: transcript(page) };
  }, signal, source.kind === 'connection');
  check();
  if (!result.messages.length) throw changed();
  return { result, check };
}
