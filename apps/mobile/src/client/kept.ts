import {
  isSourceId, parseUp, splitKey, sourceOfEcho, type Draft, type Echo, type Kept, type KeptConv, type Up,
} from '@clawket/inbox';

const bytes = new TextEncoder();
const size = (value: unknown) => bytes.encode(JSON.stringify(value)).length;
const LAST = 384 * 1024;
const EACH = 120 * 1024;
const TOTAL = 1536 * 1024;

export interface PageDisk {
  read(name: string): string | null;
  write(name: string, value: string | null): void;
}
type List = Kept['lists'][string];
const sourceOf = (key: string) => splitKey(key)?.source;
const dict = <T>(): Record<string, T> => Object.create(null);
const empty = (): Kept => ({ v: 1, at: Date.now(), ui: {}, lists: dict(), drafts: dict(), outbox: [] });

/** Only the identifiers and byte counts are read on startup. Open a conversation file on demand. */
export class PageStore {
  private lists = dict<List>();
  private convs = new Map<string, number>();
  private outbox: Echo[] = [];
  private ui: Kept['ui'] = {};
  private prefs = dict<string>();
  private drafts = dict<Draft>();
  private removed = new Set<string>();

  private pictureReadFailed = false;
  private pictureWrites = new Set<string>();

  constructor(
    private disk: PageDisk,
    private readonly picturesChanged?: (value: Pick<Kept, 'drafts' | 'outbox'> | null) => void,
  ) {
    const index = this.read('index');
    if (Array.isArray(index?.lists)) {
      for (const source of index.lists) {
        if (typeof source !== 'string' || !isSourceId(source)) continue;
        const saved = this.checked('list/' + source);
        if (saved?.t === 'keep/list' && saved.source === source && saved.list) this.lists[source] = saved.list;
      }
    }
    if (Array.isArray(index?.convs)) {
      for (const entry of index.convs) {
        if (!Array.isArray(entry)) continue;
        const [key, n] = entry;
        if (typeof key === 'string' && splitKey(key) && Number.isSafeInteger(n) && n > 0) this.convs.set(key, n);
      }
    }
    const echoes = this.checked('outbox');
    if (echoes?.t === 'keep/outbox') this.outbox = echoes.outbox;
    const ui = this.checked('ui');
    if (ui?.t === 'keep/ui') this.ui = ui.ui;
    for (const [key, value] of Object.entries(this.read('prefs') ?? {})) {
      if (typeof value === 'string') this.prefs[key] = value;
    }
    const drafts = this.read('drafts');
    for (const [key, draft] of Object.entries(drafts ?? {})) {
      const m = this.parse({ t: 'keep/draft', key, draft });
      if (m?.t === 'keep/draft' && m.draft) this.drafts[key] = m.draft;
      else this.pictureReadFailed = true;
    }
    this.updatePictures();
  }

  private updatePictures() {
    this.picturesChanged?.(this.pictureReadFailed || this.pictureWrites.size ? null :
      { drafts: this.drafts, outbox: this.outbox });
  }

  private read(name: string): Record<string, unknown> | undefined {
    try {
      const json = this.disk.read(name);
      const record = json && JSON.parse(json);
      if (record && typeof record === 'object' && !Array.isArray(record)) return record;
      if (json !== null && (name === 'drafts' || name === 'outbox')) this.pictureReadFailed = true;
    } catch {
      if (name === 'drafts' || name === 'outbox') this.pictureReadFailed = true;
    }
    return undefined;
  }

  private parse(fields: Record<string, unknown>) {
    const up = parseUp(JSON.stringify({ ...fields, v: 1, run: 'saved' }), 'saved');
    return up && !('unsupported' in up) ? up : undefined;
  }

  private checked(name: string) {
    const fields = this.read(name);
    const message = fields && this.parse(fields);
    if (name === 'outbox' && fields && message?.t !== 'keep/outbox') this.pictureReadFailed = true;
    return message;
  }

  private save(name: string, data: unknown) {
    const references = name === 'outbox' || name === 'drafts';
    try {
      this.disk.write(name, data === undefined ? null : JSON.stringify(data));
      if (references) this.pictureWrites.delete(name);
    } catch {
      // If a write failed the previous copy may still need files no longer shown by the page.
      if (references) this.pictureWrites.add(name);
    }
    if (references) this.updatePictures();
  }

  private index() {
    this.save('index', { convs: [...this.convs], lists: Object.keys(this.lists) });
  }

  sources(): string[] {
    return [...new Set([...Object.keys(this.lists), ...this.outbox.map(sourceOfEcho).filter((id): id is string => !!id)])];
  }

  conversation(key: string): KeptConv | null {
    if (!this.convs.has(key)) return null;
    const m = this.checked('conv/' + key);
    return m?.t === 'keep/conv' && m.conv?.key === key && m.conv.conv.key === key ? m.conv : null;
  }

  list(source: string): List | undefined {
    return this.lists[source];
  }

  /** What the shell needs for its first frame, before a registry or a page has been read. */
  shell(): { face?: string; mine: number } {
    const { face, mine } = this.read('shell') ?? {};
    return { ...(typeof face === 'string' && { face }), mine: typeof mine === 'number' && mine > 0 ? mine : 0 };
  }

  keepShell(shell: { face?: string; mine: number }): void {
    this.save('shell', shell);
  }

  /** Budget by UTF-8 size, protecting pending messages before rebuilding the first visible rows. */
  boot() {
    const last = empty();
    const prefs = size(this.prefs) <= 8 * 1024 ? this.prefs : {};
    let room = LAST - size(last);
    if (size(this.ui) < room) { last.ui = this.ui; room -= size(this.ui); }
    for (const [key, draft] of Object.entries(this.drafts)) {
      const n = size({ [key]: draft });
      if (n > room) continue;
      last.drafts[key] = draft;
      room -= n;
    }
    // A valid outbox can be larger than the whole first page. Restore it before boot
    // instead of dropping a pending send or failing every subsequent startup.
    const outboxBytes = size(this.outbox);
    const pending = outboxBytes > room ? this.outbox : undefined;
    if (!pending) { last.outbox = this.outbox; room -= outboxBytes; }
    const conv = last.ui.key && this.conversation(last.ui.key);
    if (conv && size(conv) + 10 <= room) { last.conv = conv; room -= size(conv) + 10; }
    const byTime = Object.entries(this.lists).sort(([, a], [, b]) => b.asOf - a.asOf);
    for (const [source, list] of byTime) {
      const copy: List = { ...list, items: [] };
      const overhead = size({ [source]: copy });
      if (overhead >= room) continue;
      last.lists[source] = copy;
      room -= overhead;
      for (const item of list.items) {
        const n = size(item) + 1;
        if (n > room) break;
        copy.items.push(item);
        room -= n;
      }
    }
    return { last, prefs, pending };
  }

  /** 3.x text stays in composerDraftStorage. This file only keeps image handles and page-only drafts. */
  draft(key: string, draft: Draft | undefined, shared: boolean) {
    if (this.removed.has(sourceOf(key) ?? '')) return;
    if (!draft || (shared && !draft.pics?.length && !draft.shares?.length)) delete this.drafts[key];
    else this.drafts[key] = shared ? { text: '', pics: draft.pics, shares: draft.shares } : draft;
    this.save('drafts', this.drafts);
  }

  attachments(key: string) { return this.drafts[key]; }

  keep(m: Up): void {
    switch (m.t) {
      case 'keep/list': {
        if (!isSourceId(m.source) || this.removed.has(m.source)) return;
        const list = m.list && { ...m.list, items: m.list.items.slice(0, 60) };
        if (list) this.lists[m.source] = list;
        else delete this.lists[m.source];
        this.save('list/' + m.source, list && { t: m.t, source: m.source, list });
        this.index();
        return;
      }
      case 'keep/conv': {
        const source = sourceOf(m.key);
        if (!source || this.removed.has(source)) return;
        const conv = m.conv;
        if (conv && (conv.key !== m.key || conv.conv.key !== m.key)) return;
        this.convs.delete(m.key);
        const data = conv && { t: m.t, key: m.key, conv };
        if (data && size(data) <= EACH) {
          this.save('conv/' + m.key, data);
          this.convs.set(m.key, size(data));
        } else this.save('conv/' + m.key, undefined);
        let total = [...this.convs.values()].reduce((a, b) => a + b, 0);
        for (const [old, n] of this.convs) {
          if (total <= TOTAL && this.convs.size <= 80) break;
          this.save('conv/' + old, undefined);
          this.convs.delete(old);
          total -= n;
        }
        this.index();
        return;
      }
      case 'keep/outbox':
        this.outbox = m.outbox.filter((echo) => !this.removed.has(sourceOfEcho(echo) ?? ''));
        this.save('outbox', { t: m.t, outbox: this.outbox });
        return;
      case 'keep/ui':
        this.ui = m.ui;
        this.save('ui', { t: m.t, ui: m.ui });
        return;
      case 'keep/pref':
        if (m.value === undefined) delete this.prefs[m.name];
        else this.prefs[m.name] = m.value;
        this.save('prefs', this.prefs);
        return;
    }
  }

  /** A fresh, verified pairing reuses the same source id. It starts without the previous local content. */
  paired(source: string) {
    this.removed.delete(source);
  }

  clear(source?: string) {
    const matches = (id: string | undefined) => !source || id === source;
    for (const id of Object.keys(this.lists)) {
      if (matches(id)) { delete this.lists[id]; this.save('list/' + id, undefined); }
    }
    for (const key of this.convs.keys()) {
      if (matches(sourceOf(key))) { this.convs.delete(key); this.save('conv/' + key, undefined); }
    }
    this.index();
    if (source) {
      this.removed.add(source);
      this.outbox = this.outbox.filter((echo) => sourceOfEcho(echo) !== source);
      this.save('outbox', { t: 'keep/outbox', outbox: this.outbox });
      for (const key of Object.keys(this.drafts)) if (sourceOf(key) === source) delete this.drafts[key];
      this.save('drafts', this.drafts);
    }
    if (!source || (this.ui.key && matches(sourceOf(this.ui.key)))) {
      this.ui = {};
      this.save('ui', undefined);
    }
  }
}
