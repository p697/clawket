import { Refused, type Conv, type Host, type Item, type SourceEvent } from '@clawket/inbox';
import type { Attached, Hub, Part } from '../src/gate';
import type { Receiver, Target } from '../src/permissions';

export const ITEMS: Record<string, Target> = {
  'codex:app': { agent: 'codex', folder: '/work/app' },
  'codex:deep': { agent: 'codex', folder: '/work/app/src' },
  'codex:secret': { agent: 'codex', folder: '/work/app-secret' },
  'codex:loose': { agent: 'codex' },
  'claude-code:app': { agent: 'claude-code', folder: '/work/app' },
};
const PROJECTS = ['/work/app', '/work/app-secret'];

export const item = (key: string, more: Partial<Item> = {}): Item => ({
  key, agent: key.split(':')[0]!, title: `Title of ${key}`, place: { kind: 'none' }, at: 1, pinned: false, unread: false,
  state: 'idle', line: 'line', mine: false, may: ['rename', 'remove'], ...more,
});
export const conv = (key: string): Conv => ({
  key, item: item(key), turns: [], asks: [], route: { how: 'send' }, queued: [], unsure: [], asOf: 1,
});
const seat = (id: string) => ({
  id, name: id, note: '', state: 'ready' as const, place: 'project' as const, takes: { images: true, files: true }, may: ['rename' as const],
  models: 'each' as const, members: [{ id: 'm', name: 'Member' }],
});
export const host = (more: Partial<Host> = {}): Host => ({
  name: 'Computer', version: '4.0.0', since: 0, onboarded: true, ready: true, agents: [seat('codex'), seat('claude-code')], can: { conv: true },
  devices: [], counts: { day: 1, three: 2, week: 3, all: 4, mine: [0, 0, 0] },
  replaces: [{ agent: 'codex', fp: 'fp-app' }, { agent: 'codex', fp: 'fp-all' }, { agent: 'claude-code', fp: 'fp-claude' }], ...more,
});
export const hello = (): Extract<SourceEvent, { t: 'hello' }> => ({
  t: 'hello', host: host(), me: { id: 'wrong', owner: true, write: true }, asOf: 1,
  items: Object.keys(ITEMS).map((key) => item(key, key === 'codex:app' ? { parent: 'codex:secret' } : {})),
});

/** A hub that hides nothing from anybody and carries everything out, so whatever a test does not see was stopped before. */
export class FakeHub implements Hub {
  readonly asked: { by: string; name: string; params: unknown }[] = [];
  readonly log: string[] = [];
  readonly open = new Map<Receiver, (event: SourceEvent) => void>();
  /** What a command does beyond an answer that shows its parameters. */
  answer: (name: string, params: any) => unknown = () => undefined;

  attach(by: Receiver, on: (event: SourceEvent) => void): Attached {
    this.open.set(by, on);
    this.log.push(`attach ${by.id}`);
    on(hello());
    return {
      view: (key) => this.log.push(`view ${by.id} ${key ?? '-'}`),
      front: (on) => this.log.push(`front ${by.id} ${on}`),
      close: () => {
        this.open.delete(by);
        this.log.push(`close ${by.id}`);
      },
    };
  }

  async ask(by: Receiver, name: string, params: unknown): Promise<any> {
    this.asked.push({ by: by.id, name, params });
    return (await this.answer(name, params)) ?? this.usual(name, params);
  }

  async bytes(ref: string, part?: Part) {
    this.asked.push({ by: '', name: 'bytes', params: { ref, part } });
    if (ref.startsWith('missing')) throw new Refused({ say: 'file.gone' });
    const { at, n } = part && part !== 'small' ? part : { at: 0, n: 10 };
    return { data: new Uint8Array(1_000_000).subarray(at, at + n), mime: 'image/png', name: 'picture.png', size: 1_000_000 };
  }

  isClosing = false;
  host = (): Host => host();
  /** Why nobody can say yet whether a conversation exists, by its Agent. */
  readonly unread = new Map<string, Refused>();
  known = async (key: string): Promise<Refused | undefined> => (this.conversation(key) ? undefined : this.unread.get(key.split(':')[0]!));
  knownProject = async (_by: Receiver, agent: string): Promise<Refused | undefined> => this.unread.get(agent);

  tell(event: SourceEvent): void {
    for (const on of [...this.open.values()]) on(event);
  }

  conversation = (key: string): Target | undefined => ITEMS[key];
  project = (agent: string, id: string): Target | undefined => (PROJECTS.includes(id) ? { agent, folder: id } : undefined);
  file = (ref: string): Target | undefined => this.conversation(ref.replace(/^.*@/, ''));

  private usual(name: string, params: any): unknown {
    if (name === 'conv') return conv(params.key);
    if (name === 'list') return { items: Object.keys(ITEMS).map((key) => item(key)), asOf: 2 };
    if (name === 'find') return { hits: Object.keys(ITEMS).map((key) => ({ item: item(key), text: `found in ${key}` })) };
    if (name === 'projects') return PROJECTS.map((path) => ({ id: path, name: path, path, at: 1 }));
    if (name === 'fate') return Object.fromEntries(params.nonces.map((key: string) => [key, { state: 'done', key }]));
    if (name === 'setup') return host({ onboarded: true });
    return { did: name };
  }
}
