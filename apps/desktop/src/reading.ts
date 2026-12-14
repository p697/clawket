import { randomBytes, createHmac } from 'node:crypto';
import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { preferences, type InboxPreferences } from './inbox';
import { identity, type Thread, type Agent } from './model';

// The trusted process only persists opaque local bookmarks, never session keys,
// machine labels, conversation text or the contents of temporary grants.
export class Reading {
  private salt = randomBytes(32).toString('hex');
  private marks = new Map<string, number>();
  private last = '';
  private options?: InboxPreferences;
  get inbox() {
    return this.options;
  }
  setInbox(value: InboxPreferences) {
    const previous = this.options;
    this.options = value;
    this.dirty = true;
    this.flush();
    if (this.dirty) {
      this.options = previous;
      throw Error();
    }
  }
  private automatic = false;
  get autoConnect() { return this.automatic; }
  setAutoConnect(enabled: boolean) {
    const before = this.automatic;
    this.automatic = enabled;
    this.dirty = true;
    this.flush();
    if (this.dirty) { this.automatic = before; throw Error(); }
  }
  private expanded = false;
  private alerts = true;
  get notify() {
    return this.alerts;
  }
  setNotify(value: boolean) {
    this.alerts = value;
    this.dirty = true;
    this.flush();
  }
  private pins = new Set<string>();
  private dirty = false;
  private timer?: ReturnType<typeof setTimeout>;
  constructor(private path: string) {
    try {
      const data = JSON.parse(readFileSync(path, 'utf8'));
      if (!/^[0-9a-f]{64}$/.test(data.salt) || !Array.isArray(data.marks)) return;
      this.salt = data.salt;
      this.options = preferences(data.inbox);
      this.expanded = data.sidebar === true;
      this.automatic = data.autoConnect === true;
      this.alerts = data.notify !== false;
      if (Array.isArray(data.pins))
        for (const pin of data.pins.slice(-2000))
          if (typeof pin === 'string' && /^[0-9a-f]{64}$/.test(pin)) this.pins.add(pin);
      this.last = /^[0-9a-f]{64}$/.test(data.last) ? data.last : '';
      for (const row of data.marks.slice(-2000))
        if (Array.isArray(row) && /^[0-9a-f]{64}$/.test(row[0]) && Number.isFinite(row[1]))
          this.marks.set(row[0], row[1]);
    } catch {
      /* A fresh profile or a damaged bookmark file starts without history. */
    }
  }

  get sidebar() {
    return this.expanded;
  }
  setSidebar(expanded: boolean) {
    this.expanded = expanded;
    this.dirty = true;
    this.flush();
  }
  private key(t: Thread) {
    return createHmac('sha256', this.salt).update(identity(t)).digest('hex');
  }
  private put(key: string, time: number) {
    this.marks.delete(key);
    this.marks.set(key, time);
    if (this.marks.size > 2000) this.marks.delete(this.marks.keys().next().value!);
    this.dirty = true;
    this.timer ??= setTimeout(() => this.flush(), 1000);
  }
  read(t: Thread) {
    const key = this.key(t);
    if (key === this.last && this.marks.get(key) === t.updated) return;
    this.last = key;
    this.put(key, t.updated);
  }
  pin(t: Thread, value: boolean) {
    const key = this.key(t);
    if (this.pins.has(key) === value) return;
    if (value && this.pins.size >= 2000) throw Error();
    if (value) this.pins.add(key);
    else this.pins.delete(key);
    this.dirty = true;
    this.flush();
    if (this.dirty) {
      if (value) this.pins.delete(key);
      else this.pins.add(key);
      throw Error();
    }
  }
  // `mark: false` reads for the tray. It must not record a baseline before
  // the window has shown a new conversation as unread.
  project(agents: Agent[], mark = true) {
    return agents.map((a) => {
      if (a.machine || !a.connected) return a;
      return {
        ...a,
        sessions: a.sessions.map((t) => {
          const key = this.key(t);
          const previous = this.marks.get(key);
          if (mark && previous === undefined && this.marks.size < 2000) this.put(key, t.updated);
          return { ...t, previous, pinned: this.pins.has(key), selected: key === this.last };
        }),
      };
    });
  }
  flush() {
    clearTimeout(this.timer);
    this.timer = undefined;
    if (!this.dirty) return;
    const temp = this.path + '.' + randomBytes(8).toString('hex');
    try {
      writeFileSync(
        temp,
        JSON.stringify({
          sidebar: this.expanded,
          ...(this.automatic && { autoConnect: true }),
          notify: this.alerts,
          inbox: this.options,
          salt: this.salt,
          last: this.last,
          pins: [...this.pins],
          marks: [...this.marks],
        }),
        {
          flag: 'wx',
          mode: 0o600,
        },
      );
      renameSync(temp, this.path);
      this.dirty = false;
    } catch {
      /* Unwritable profiles still support in-memory reading. */
    }
  }
}
