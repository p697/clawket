import { COMMANDS, Refused, routeOf, type Ask, type Command, type SourceEvent } from '@clawket/inbox';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FakeHub, ITEMS, conv, hello, item } from '../test/hub';
import { Gate, type LinkSide } from './gate';
import { OWNER, type Receiver } from './permissions';

const ROOTS = [{ agent: 'codex', roots: ['/work/app'] }];
const WRITER: Receiver = { id: 'w', name: 'Device w', owner: false, write: true, scope: 'all' };
const LOOKER: Receiver = { id: 'r', name: 'Device r', owner: false, write: false, scope: 'all' };
const LIMITED: Receiver = { id: 'p', name: 'Device p', owner: false, write: true, scope: ROOTS };
const AGENT: Receiver = { id: 'a', name: 'Device a', owner: false, write: true, scope: [{ agent: 'codex' }] };
const IN_SCOPE = ['codex:app', 'codex:deep'];

function world(who: Receiver | undefined) {
  const hub = new FakeHub();
  const got: SourceEvent[] = [];
  const now = { who };
  const pending: SourceEvent[] = [];
  const link: LinkSide = {
    host: ({ owner, id }) => ({ devices: [], ...(owner ? { away: { on: true, ok: true }, lan: { on: true, ok: false } } : { reach: { relay: id, near: [] } }) }),
    cameFrom: () => ['fp-app'],
    ask: (_who, name) => (['more', 'leave', 'away', 'invite'].includes(name) ? Promise.resolve({ link: name }) : undefined),
    waiting: () => pending,
  };
  const gate = new Gate({ hub, link, who: () => now.who, send: (event) => got.push(event) });
  gate.open();
  return { hub, got, now, gate, link, pending, last: () => got.at(-1), clear: () => got.splice(0) };
}
type Hello = ReturnType<typeof hello>;
const PARAMS: Record<string, object> = { find: { text: 'x' }, fate: { nonces: ['codex:app', 'codex:secret'] }, forget: { nonce: 'n' }, list: { of: 'older' } };
const aimed = (name: Command, key: string): object => ({ key, agent: ITEMS[key]!.agent, nonce: 'n', text: 't', ...PARAMS[name] });

afterEach(() => { vi.useRealTimers(); });

describe('what a receiver gets', () => {
  it('is everything for a device that may do everything, as itself and without what is the owner’s', () => {
    const { got } = world(WRITER);
    const [first] = got as [Hello];
    expect(first.me).toEqual({ id: 'w', owner: false, write: true });
    expect(first.items).toHaveLength(Object.keys(ITEMS).length);
    expect(first.host).toMatchObject({ devices: [], reach: { relay: 'w' } });
    for (const field of ['away', 'lan', 'counts']) expect(first.host).not.toHaveProperty(field);
    expect(first.host.replaces).toHaveLength(3);
  });

  it('is the ways, the numbers and what waits for the owner', () => {
    const { hub, gate, got, pending, clear } = world(OWNER);
    expect((got[0] as Hello).me).toEqual({ id: 'here', owner: true, write: true });
    expect((got[0] as Hello).host).toMatchObject({ away: { on: true, ok: true }, lan: { on: true, ok: false }, counts: { all: 4 } });
    clear();
    pending.push({ t: 'pair', id: 'x', device: 'x', name: 'Phone', scope: 'all' });
    gate.open();
    expect(got.map(({ t }) => t)).toEqual(['hello', 'pair']);
    hub.tell({ t: 'note', id: 'n', key: 'codex:app', title: 't', body: 'b' });
    expect(got).toHaveLength(3);
  });

  it('is only its scope for a limited device', () => {
    const { got } = world(LIMITED);
    const [first] = got as [Hello];
    expect(first.me).toEqual({ id: 'p', owner: false, write: true, limited: true });
    expect(first.items.map(({ key }) => key)).toEqual(IN_SCOPE);
    // The conversation that started this one is not in scope, so nothing says that it exists.
    expect(first.items[0]).not.toHaveProperty('parent');
    expect(first.host.agents.map(({ id }) => id)).toEqual(['codex']);
    expect(first.host.agents[0]).not.toHaveProperty('members');
    expect(first.host.replaces).toEqual([{ agent: 'codex', fp: 'fp-app' }]);
    expect(JSON.stringify(got)).not.toMatch(/secret|loose|claude/);
  });

  it('is the whole Agent, with its assistants, when that is granted', () => {
    const { got } = world(AGENT);
    const [first] = got as [Hello];
    expect(first.items.map(({ key }) => key)).toEqual(Object.keys(ITEMS).filter((key) => key.startsWith('codex')));
    expect(first.host.agents[0]!.members).toHaveLength(1);
    expect(first.host.replaces!.map(({ fp }) => fp)).toEqual(['fp-app', 'fp-all']);
  });

  it('is no action and no way to write for one that may only look', async () => {
    const { got, hub, last, gate } = world(LOOKER);
    const [first] = got as [Hello];
    expect(first.me).toEqual({ id: 'r', owner: false, write: false });
    expect(first.items.every(({ may }) => may?.length === 0)).toBe(true);
    expect(first.host.agents.every(({ may }) => may.length === 0)).toBe(true);
    const no = { how: 'no', why: { say: 'error.viewOnly' } };
    hub.tell({ t: 'conv', conv: conv('codex:app') });
    expect(last()).toMatchObject({ conv: { route: no, item: { may: [] } } });
    hub.tell({ t: 'asks', key: 'codex:app', asks: [], route: { how: 'steer' } });
    expect(last()).toEqual({ t: 'asks', key: 'codex:app', asks: [], route: no });
    expect(await gate.request('conv', { key: 'codex:app' })).toMatchObject({ ok: true, json: { route: no, item: { may: [] } } });
    hub.tell({ t: 'update', state: 'running' });
    expect(last()!.t).toBe('asks');
  });

  it('projects questions and approvals per recipient without changing the shared request or the right to send', async () => {
    const { gate, hub, now, last } = world({
      ...WRITER, scope: [{ agent: 'openclaw' }, { agent: 'hermes' }], noOpenClawApproval: true,
    });
    const key = 'openclaw:main';
    hub.conversation = (id) => ({ agent: id.split(':')[0]! });
    const asks: Ask[] = [
      { id: 'a', type: 'approval', kind: 'file', title: 'Move?', picks: ['once', 'deny'] },
      { id: 'q', type: 'question', fields: [] },
    ];
    const viewOnly = asks.map((ask) => ({ ...ask, viewOnly: true }));
    const snapshot = { ...conv(key), asks, route: routeOf({ agent: 'OpenClaw', asked: true }) };
    hub.answer = (name) => name === 'conv' ? snapshot : undefined;
    const event = { t: 'asks', key, asks, route: snapshot.route } as const;
    expect(await gate.request('conv', { key })).toMatchObject({ ok: true, json: { asks: viewOnly, route: snapshot.route } });
    hub.tell({ t: 'conv', conv: snapshot });
    expect(last()).toMatchObject({ conv: { asks: viewOnly } });
    hub.tell(event);
    expect(last()).toEqual({ ...event, asks: viewOnly });
    expect(await gate.request('answer', { key, id: 'a', pick: 'once', nonce: 'n' })).toMatchObject({ code: 'forbidden' });
    expect(hub.asked.map(({ name }) => name)).toEqual(['conv']);
    expect(await gate.request('send', { key, text: 'Hi', nonce: 'm' })).toMatchObject({ ok: true });
    hub.tell({ ...event, key: 'hermes:main' });
    expect(last()).toEqual({ ...event, key: 'hermes:main' });
    expect(await gate.request('answer', { key: 'hermes:main', id: 'a', pick: 'once', nonce: 'p' })).toMatchObject({ ok: true });
    for (const who of [OWNER, WRITER, { ...WRITER, scope: [{ agent: 'openclaw' }] }]) {
      now.who = who;
      hub.tell(event);
      expect(last()).toEqual(event);
      expect(await gate.request('conv', { key })).toMatchObject({ ok: true, json: { asks } });
    }
    expect(asks.every((ask) => !('viewOnly' in ask))).toBe(true);
  });

  it('applies the current right to answer even when the read started before a downgrade', async () => {
    const { gate, hub, now, last } = world(WRITER);
    const key = 'codex:app';
    const asks: Ask[] = [{ id: 'q', type: 'question', fields: [] }];
    const viewOnly = [{ ...asks[0], viewOnly: true }];
    hub.answer = () => ({ ...conv(key), asks });
    const reading = gate.request('conv', { key });
    now.who = LOOKER;
    expect(await reading).toMatchObject({ ok: true, json: { asks: viewOnly, route: { how: 'no' } } });
    hub.tell({ t: 'asks', key, asks, route: { how: 'send' } });
    expect(last()).toMatchObject({ asks: viewOnly, route: { how: 'no' } });
  });

  it('is no event about anything outside its scope, of whatever kind', () => {
    const { hub, got, clear } = world(LIMITED);
    const about = (key: string): SourceEvent[] => [
      { t: 'item', item: item(key) }, { t: 'conv', conv: conv(key) }, { t: 'live', key }, { t: 'asks', key, asks: [], route: { how: 'send' } },
      { t: 'done', key, state: 'done', line: 'x' }, { t: 'touch', key }, { t: 'sent', key, nonce: 'n', to: 'sent' }, { t: 'gone', key, why: 'removed' },
    ];
    clear();
    for (const key of ['codex:secret', 'codex:loose', 'claude-code:app', 'codex:nobody-knows']) about(key).forEach((event) => hub.tell(event));
    const owners: SourceEvent[] = [
      { t: 'note', id: 'n', key: 'codex:app', title: 't', body: 'b' }, { t: 'pair', id: 'x', device: 'x', name: 'x', scope: 'all' },
      { t: 'paired', id: 'x' }, { t: 'joined', id: 'x', name: 'x', via: 'code' }, { t: 'up', way: 'here' }, { t: 'down', why: 'starting' },
    ];
    owners.forEach((event) => hub.tell(event));
    expect(got).toEqual([]);
    about('codex:deep').forEach((event) => hub.tell(event));
    expect(got.map(({ t }) => t)).toEqual(['item', 'conv', 'live', 'asks', 'done', 'touch', 'sent', 'gone']);
    clear();
    hub.tell({ t: 'items', items: Object.keys(ITEMS).map((key) => item(key)), asOf: 3 });
    expect(got).toMatchObject([{ items: IN_SCOPE.map((key) => ({ key })) }]);
  });

  it('is told once that a conversation has left its scope', () => {
    const { hub, got, clear } = world(LIMITED);
    clear();
    const place = ITEMS['codex:deep']!;
    ITEMS['codex:deep'] = { agent: 'codex', folder: '/work/app-secret' };
    try {
      for (let time = 0; time < 3; time += 1) hub.tell({ t: 'item', item: item('codex:deep') });
    } finally {
      ITEMS['codex:deep'] = place;
    }
    expect(got).toEqual([{ t: 'gone', key: 'codex:deep', why: 'scope' }]);
  });

  it('starts with hello, and an unchanged host is not said again', () => {
    const { hub, gate, got, clear, now } = world(WRITER);
    clear();
    gate.hostChanged();
    hub.tell({ t: 'host', host: hello().host });
    expect(got).toEqual([]);
    now.who = LIMITED;
    gate.hostChanged();
    expect(got).toHaveLength(1);
    const late = new FakeHub();
    const early: SourceEvent[] = [];
    const attach = late.attach.bind(late);
    late.attach = (by, on) => attach(by, (event) => { if (event.t !== 'hello') on(event); });
    new Gate({ hub: late, link: { host: () => ({ devices: [] }), cameFrom: () => [], ask: () => undefined, waiting: () => [] }, who: () => WRITER, send: (event) => early.push(event) }).open();
    late.tell({ t: 'touch', key: 'codex:app' });
    expect(early).toEqual([]);
  });
});

describe('a command', () => {
  it('reaches the hub only when the scope and the right allow it, whichever it is', async () => {
    let [stopped, passed] = [0, 0];
    for (const who of [WRITER, LOOKER, LIMITED, AGENT]) {
      const { gate, hub } = world(who);
      for (const name of Object.keys(COMMANDS) as Command[]) {
        for (const key of Object.keys(ITEMS)) {
          hub.asked.length = 0;
          const answer = await gate.request(name, { what: 'read', ...aimed(name, key) });
          const isIn = who.scope === 'all' || (who === AGENT ? key.startsWith('codex') : IN_SCOPE.includes(key)) ;
          const isWhole = name !== 'manage' || who !== LIMITED;
          const isAllowed = COMMANDS[name].who !== 'owner' && isIn && isWhole && (who.write || COMMANDS[name].who === 'read');
          expect(answer.ok, `${who.id} ${name} ${key}: ${JSON.stringify(answer)}`).toBe(isAllowed);
          if (!isAllowed) expect(hub.asked, `${who.id} ${name} ${key}`).toEqual([]);
          if (isAllowed) passed += 1;
          else stopped += 1;
        }
      }
    }
    expect(stopped).toBeGreaterThan(200);
    expect(passed).toBeGreaterThan(200);
    console.log(`gate: ${passed} commands passed, ${stopped} stopped before the hub`);
  });

  it('is answered as gone where a device must not know whether there is something', async () => {
    const { gate } = world(LIMITED);
    const gone = { ok: false, code: 'gone', error: { say: 'route.gone' } };
    for (const key of ['codex:secret', 'codex:no-such-thing', '', 5, null]) {
      expect(await gate.request('conv', { key })).toEqual(gone);
      expect(await gate.request('send', { key, text: 't', nonce: 'n' })).toEqual(gone);
    }
    // `String(['codex:app'])` is a key as well.
    for (const params of [{ key: ['codex:app'] }, { key: 'codex:app', agent: ['codex'] }]) {
      expect(await world(LIMITED).gate.request('models', { agent: 'codex', ...params })).toEqual(gone);
      expect(await world(WRITER).gate.request('models', { agent: 'codex', ...params })).toEqual(gone);
    }
    expect(await gate.request('bytes', { ref: 'x@codex:secret' })).toEqual({ ...gone, error: { say: 'file.gone' } });
    expect(await gate.request('bytes', { ref: 'x@nowhere' })).toEqual({ ...gone, error: { say: 'file.gone' } });
  });

  it('is checked with everything it names', async () => {
    const { gate, hub } = world(LIMITED);
    const tries: [Command, object][] = [
      ['create', { agent: 'codex', text: 't', nonce: 'n' }],
      ['create', { agent: 'codex', place: '/work/app-secret', text: 't', nonce: 'n' }],
      ['create', { agent: 'codex', place: '/work/nowhere', text: 't', nonce: 'n' }],
      ['create', { agent: 'claude-code', place: '/work/app', text: 't', nonce: 'n' }],
      ['create', { agent: 'codex', place: '/work/app', from: 'codex:secret', text: 't', nonce: 'n' }],
      ['create', { agent: 'claude-code', from: 'codex:app', text: 't', nonce: 'n' }],
      ['models', { agent: 'claude-code', key: 'codex:app' }],
      ['models', { agent: 'codex', key: 'codex:secret' }],
      ['skills', { agent: 'codex', project: '/work/app-secret' }],
      ['skills', { key: 'codex:app', agent: 'claude-code' }],
      ['list', { of: 'children', key: 'codex:secret' }],
      ['list', { of: 'older', agent: 'claude-code' }],
      ['find', { text: 'x', key: 'codex:loose' }],
      ['forget', { key: 'codex:secret', nonce: 'n' }],
      ['projects', { agent: 'claude-code' }],
      ['manage', { agent: 'codex' }],
      ['conv', {}],
      ['projects', {}],
    ];
    for (const [name, params] of tries) expect(await gate.request(name, params), `${name} ${JSON.stringify(params)}`).toMatchObject({ ok: false, code: 'gone' });
    expect(hub.asked).toEqual([]);
    for (const params of [{ place: '/work/app' }, { from: 'codex:app' }]) {
      expect(await gate.request('create', { agent: 'codex', text: 't', nonce: 'n', ...params })).toMatchObject({ ok: true });
    }
    console.log(`gate: ${tries.length} ways around the scope stopped`);
  });

  it('brings back only what is in scope', async () => {
    const { gate } = world(LIMITED);
    const json = async (name: string, params: object): Promise<any> => {
      const answer = await gate.request(name, params);
      expect(answer.ok, name).toBe(true);
      return answer.ok ? answer.json : undefined;
    };
    expect((await json('list', { of: 'older' })).items.map(({ key }: { key: string }) => key)).toEqual(IN_SCOPE);
    expect((await json('find', { text: 'x' })).hits.map((hit: any) => hit.item.key)).toEqual(IN_SCOPE);
    expect((await json('projects', { agent: 'codex' })).map(({ path }: { path: string }) => path)).toEqual(['/work/app']);
    expect(await json('fate', { nonces: ['codex:app', 'codex:secret'] })).toEqual({ 'codex:app': { state: 'done', key: 'codex:app' }, 'codex:secret': { state: 'unknown' } });
  });

  it('that is not in the table, or not for this side, is unsupported', async () => {
    for (const name of ['nothing', 'constructor', '__proto__', '', 'hello', 'item']) {
      expect(await world(WRITER).gate.request(name, {})).toEqual({ ok: false, code: 'unsupported', error: { say: 'error.unsupported' } });
    }
    for (const name of ['more', 'leave']) {
      expect(await world(OWNER).gate.request(name, undefined)).toMatchObject({ code: 'unsupported' });
      expect(await world(LOOKER).gate.request(name, undefined)).toEqual({ ok: true, json: { link: name } });
    }
    expect(await world(OWNER).gate.request('away', { on: true })).toMatchObject({ ok: true, json: { name: 'Computer', away: { on: true } } });
    expect(await world(OWNER).gate.request('setup', {})).toMatchObject({ ok: true, json: { name: 'Computer', lan: { on: true } } });
    for (const name of ['away', 'invite']) expect(await world(WRITER).gate.request(name, {})).toEqual({ ok: false, code: 'forbidden', error: { say: 'error.ownerOnly' } });
    expect(await world(LOOKER).gate.request('send', { key: 'codex:app' })).toEqual({ ok: false, code: 'forbidden', error: { say: 'error.viewOnly' } });
  });

  it('reads files in parts that fit', async () => {
    const { gate, hub } = world(LIMITED);
    const read = async (params: object) => {
      const answer = await gate.request('bytes', { ref: 'x@codex:app', ...params });
      return answer.ok ? answer.data!.length : answer;
    };
    expect(await read({})).toBe(400_000);
    expect(await read({ at: 900_000 })).toBe(100_000);
    expect(await read({ at: 0, n: 900_000 })).toBe(400_000);
    expect(await read({ at: -5, n: 1.5 })).toBe(400_000);
    expect(await read({ at: 10, n: 20 })).toBe(20);
    await read({ small: true });
    expect(hub.asked.at(-1)!.params).toEqual({ ref: 'x@codex:app', part: 'small' });
  });

  it('gets an answer whatever happens, and never one that says "not done" without proof', async () => {
    vi.useFakeTimers();
    const { gate, hub } = world(WRITER);
    const answers: [unknown, object][] = [
      [new Refused({ say: 'error.busy', with: { agent: 'Codex' } }), { code: 'refused', error: { say: 'error.busy', with: { agent: 'Codex' } } }],
      [new Refused({ say: 'error.uncertain' }), { code: 'failed' }],
      [new Refused({ say: 'error.offline' }), { code: 'offline' }],
      [new Refused({ say: 'error.unsupported' }), { code: 'unsupported' }],
      [new Error('/home/someone/secret: broken'), { code: 'failed', error: { say: 'error.uncertain' } }],
    ];
    for (const [error, answer] of answers) {
      hub.answer = () => { throw error; };
      expect(await gate.request('rename', { key: 'codex:app', title: 't' })).toEqual({ ok: false, error: expect.anything(), ...answer });
    }
    hub.answer = () => new Promise(() => {});
    const [never, read] = [gate.request('send', { key: 'codex:app' }), gate.request('conv', { key: 'codex:app' })];
    await vi.advanceTimersByTimeAsync(120_000);
    expect(await never).toMatchObject({ ok: false, code: 'failed' });
    expect(await read).toMatchObject({ ok: false, code: 'failed' });
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('a right that changes', () => {
  it('replaces the entire list when an imported gateway becomes unavailable and comes back', () => {
    const { gate, now, got, clear } = world(AGENT);
    clear();
    now.who = { ...AGENT, scope: [] };
    gate.hostChanged();
    expect(got).toMatchObject([{ t: 'hello', items: [] }]);
    clear();
    now.who = AGENT;
    gate.hostChanged();
    expect((got[0] as Hello).items.length).toBeGreaterThan(0);
  });

  it('counts for the next event, the next command and an answer under way', async () => {
    const { gate, hub, now, got, clear } = world(WRITER);
    let finish = (_value?: unknown): void => {};
    hub.answer = () => new Promise((done) => { finish = done; });
    const read = gate.request('conv', { key: 'codex:secret' });
    const write = gate.request('stop', { key: 'codex:secret' });
    await Promise.resolve();
    now.who = LIMITED;
    clear();
    hub.tell({ t: 'touch', key: 'codex:secret' });
    expect(got).toEqual([]);
    expect(await gate.request('stop', { key: 'codex:secret' })).toMatchObject({ code: 'gone' });
    finish({ ok: true });
    // It was carried out while the device still might.
    expect(await write).toEqual({ ok: true, json: { ok: true } });
    expect(hub.asked.map(({ name }) => name)).toEqual(['conv', 'stop']);
    now.who = undefined;
    expect(await gate.request('fate', { nonces: [] })).toMatchObject({ code: 'gone' });
    void read;
  });

  it('counts for a conversation that moves while it is looked at', () => {
    const { gate, hub, clear, got } = world(LIMITED);
    gate.view('codex:loose');
    clear();
    hub.log.length = 0;
    ITEMS['codex:loose'] = { agent: 'codex', folder: '/work/app' };
    try {
      hub.tell({ t: 'item', item: item('codex:loose') });
      hub.tell({ t: 'item', item: item('codex:loose') });
      expect(hub.log).toEqual(['view p codex:loose']);
    } finally {
      ITEMS['codex:loose'] = { agent: 'codex' };
    }
    hub.tell({ t: 'item', item: item('codex:loose') });
    expect(hub.log).toEqual(['view p codex:loose', 'view p -']);
    expect(got.map(({ t }) => t)).toEqual(['item', 'item', 'gone']);
  });

  it('waits for the first list before anything is gone, and says only what the device may know', async () => {
    const { gate, hub } = world(LIMITED);
    hub.unread.set('codex', new Refused({ say: 'error.noAnswer' }));
    hub.unread.set('claude-code', new Refused({ say: 'error.noAnswer' }));
    expect(await gate.request('conv', { key: 'codex:new' })).toMatchObject({ ok: false, error: { say: 'error.noAnswer' } });
    expect(await gate.request('create', { agent: 'codex', from: 'codex:new' })).toMatchObject({ ok: false, error: { say: 'error.noAnswer' } });
    expect(await gate.request('conv', { key: 'claude-code:new' })).toMatchObject({ code: 'gone', error: { say: 'route.gone' } });
    // The same for a project that nobody knows yet and for one that the device may not see.
    for (const id of ['/work/app-secret', '/work/new']) {
      for (const [name, params] of [['create', { place: id }], ['models', { project: id }], ['skills', { project: id }]] as const) {
        expect(await gate.request(name, { agent: 'codex', ...params }), `${name} ${id}`).toMatchObject({ ok: false, error: { say: 'error.noAnswer' } });
        expect(await gate.request(name, { agent: 'claude-code', ...params }), `${name} ${id}`).toMatchObject({ code: 'gone', error: { say: 'error.projectGone' } });
      }
    }
    expect(hub.asked).toEqual([]);
    ITEMS['codex:new'] = { agent: 'codex', folder: '/work/app' };
    try {
      expect(await gate.request('conv', { key: 'codex:new' })).toMatchObject({ ok: true });
    } finally {
      delete ITEMS['codex:new'];
    }
    expect(hub.asked.map(({ name }) => name)).toEqual(['conv']);
    // Never `unknown`, after which a page would offer to send it again.
    const nonces = ['codex:app', 'codex:new', 'claude-code:new'];
    expect(await gate.request('fate', { nonces })).toMatchObject({ json: { 'codex:app': { state: 'done' }, 'codex:new': { state: 'started' }, 'claude-code:new': { state: 'unknown' } } });
    hub.unread.clear();
    expect(await gate.request('fate', { nonces })).toMatchObject({ json: { 'codex:app': { state: 'done' }, 'codex:new': { state: 'unknown' }, 'claude-code:new': { state: 'unknown' } } });
  });

  it('takes back what was being read', async () => {
    const { gate, hub, now } = world(WRITER);
    let finish = (_value?: unknown): void => {};
    hub.answer = () => new Promise((done) => { finish = done; });
    const read = gate.request('conv', { key: 'codex:secret' });
    await vi.waitFor(() => expect(hub.asked).toHaveLength(1));
    now.who = LIMITED;
    finish(conv('codex:secret'));
    expect(await read).toMatchObject({ ok: false, code: 'gone' });
  });

  it('starts over with a new hello, and the old connection to the hub says nothing any more', () => {
    const { gate, hub, now, got, clear } = world(WRITER);
    gate.front(true);
    gate.view('codex:secret');
    const old = [...hub.open.values()][0]!;
    now.who = LIMITED;
    clear();
    gate.open();
    expect(got).toMatchObject([{ t: 'hello', me: { limited: true } }]);
    old({ t: 'touch', key: 'codex:app' });
    expect(got).toHaveLength(1);
    expect(hub.log).toEqual(['attach w', 'front w true', 'view w codex:secret', 'close w', 'attach p', 'front p true']);
    gate.close();
    gate.open();
    expect(hub.open.size).toBe(0);
  });

  it('leaves nothing at the hub when the hello was too much for the line and ended it', () => {
    const { hub, link } = world(undefined);
    const got: SourceEvent[] = [];
    const slow: Gate = new Gate({ hub, link, who: () => WRITER, send: (event) => { got.push(event); slow.close(); } });
    slow.front(true);
    slow.view('codex:app');
    slow.open();
    expect(got.map(({ t }) => t)).toEqual(['hello']);
    expect(hub.log).toEqual(['attach w', 'close w']);
    expect(hub.open.size).toBe(0);
  });
});
