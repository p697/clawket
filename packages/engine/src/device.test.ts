import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { COMMANDS, type Command, type Params } from '@clawket/inbox';
import { describe, expect, it, vi } from 'vitest';
import { FakeBackend, FakeRecords } from '../test/fake-backend';
import { nonce, OWNER, PHONE, startHub } from '../test/fake-hub';
import { temporaryHome } from '../test/home';
import { Gate } from './gate';
import { LocalShelf } from './local-shelf';
import type { Receiver } from './permissions';
import { Uploads } from './uploads';

const device = (id: string, more: Partial<Receiver>): Receiver => ({ ...PHONE, id, ...more });

/** What each command is asked about: a conversation, an Agent, or neither. */
const ASKED: Partial<Record<Command, (key: string, agent: string) => unknown>> = {
  conv: (key) => ({ key }),
  find: (key) => ({ key, text: 'query' }),
  list: (key) => ({ of: 'children', key }),
  projects: (_, agent) => ({ agent }),
  models: (key, agent) => ({ agent, key }),
  check: (_, agent) => ({ agent }),
  skills: (key, agent) => ({ agent, key }),
  quota: () => ({}),
  mark: (key) => ({ key, what: 'read', at: 1 }),
  fate: () => ({ nonces: [] }),
  send: (key) => ({ key, text: 'one', nonce: nonce(`send ${key}`) }),
  create: (key, agent) => ({ agent, from: key, text: 'one', nonce: nonce(`create ${key}`) }),
  unqueue: (key) => ({ key, nonce: nonce('waits') }),
  release: (key) => ({ key, nonce: nonce('waits') }),
  forget: (key) => ({ key, nonce: nonce('waits') }),
  stop: (key) => ({ key }),
  answer: (key) => ({ key, id: 'q', nonce: nonce(`answer ${key}`), dismiss: true }),
  model: (key) => ({ key, model: 'large' }),
  permissions: (key) => ({ key }),
  rename: (key) => ({ key, title: 'Another title' }),
  official: (key) => ({ key }),
  setup: () => ({}),
  upload: () => ({ id: 'one', name: 'a', mime: 'a/b', size: 1, at: 0, data: '' }),
  show: () => ({ ref: 'f', how: 'open' }),
  retire: () => ({ version: '9.0.0', when: 'now' }),
  reset: (key) => ({ key }),
  archive: (key) => ({ key, on: true }),
  remove: (key) => ({ key }),
};
/** Commands that need name no conversation and no Agent. */
const OPEN = ['quota', 'fate', 'setup', 'upload', 'show', 'retire'];

const start = async () => {
  const codex = new FakeBackend();
  const pi = new FakeBackend({ agent: 'pi' });
  codex.row('site', { folder: '/work/site' });
  codex.row('secret', { folder: '/work/secret', title: 'secret' });
  codex.row('loose', { title: 'secret' });
  pi.row('secret', { folder: '/work/site', title: 'secret' });
  return { codex, pi, ...(await startHub([codex, pi])) };
};
const DEVICES: { viewer: Receiver; hidden: string[] }[] = [
  { viewer: device('all', {}), hidden: [] },
  { viewer: device('agent', { scope: [{ agent: 'codex' }] }), hidden: ['pi:secret'] },
  { viewer: device('project', { scope: [{ agent: 'codex', roots: ['/work/site'] }] }), hidden: ['pi:secret', 'codex:secret', 'codex:loose'] },
  { viewer: device('looks', { write: false, scope: [{ agent: 'codex', roots: ['/work/site'] }] }), hidden: ['pi:secret', 'codex:secret', 'codex:loose'] },
];

/** The rule itself is tested in `permissions.test.ts`, the gate in front of a hub that hides nothing in `gate.test.ts`. */
describe('a device in front of the hub', () => {
  it.each(DEVICES)('$viewer.id gets no answer about what it may not see, from any command', async ({ hidden, viewer }) => {
    const { hub, refusal } = await start();
    const names = Object.keys(ASKED) as Command[];
    const handled = (Object.keys(COMMANDS) as Command[]).filter((name) => (hub as unknown as { handlers: object }).handlers[name as never]);
    // Keep the original order so removal is the final change to the fixture, after rename and send.
    expect([...names].sort(), 'every command of the hub is asked here').toEqual(handled.sort());
    let checked = 0;
    for (const name of names.filter((one) => !OPEN.includes(one))) {
      for (const key of hidden) {
        const agent = key.split(':')[0]!;
        const params = ASKED[name]!(key, agent) as Params<typeof name>;
        const refused = await refusal(name, params, viewer);
        const isAboutAgent = name === 'projects' || name === 'check';
        // An Agent it may use in one folder is known to it.
        if (isAboutAgent && agent === 'codex') expect(refused, name).not.toContain('secret');
        else expect(refused, `${name} ${key}`).toBe(isAboutAgent ? 'error.projectGone' : 'route.gone');
        checked += 1;
      }
      const own = await refusal(name, ASKED[name]!('codex:site', 'codex') as Params<typeof name>, viewer);
      if (!viewer.write && COMMANDS[name].who === 'write') expect(own, name).toBe('error.viewOnly');
      else expect(own, name).not.toMatch(/^(route\.gone|error\.(viewOnly|uncertain)|failed)/);
    }
    expect(checked).toBe(hidden.length * (names.length - OPEN.length));
    for (const name of OPEN as Command[]) {
      const { who } = COMMANDS[name];
      const said = await refusal(name, ASKED[name]!('codex:site', 'codex') as Params<typeof name>, viewer);
      expect(said, name).toMatch(who === 'owner' ? /^error\.ownerOnly$/ : who === 'write' && !viewer.write ? /^error\.viewOnly$/ : /^answered/);
    }
    console.log(`${viewer.id}: ${names.length} commands, ${checked} times about something hidden`);
  });

  it.each(DEVICES)('$viewer.id hears nothing about it, in any event', async ({ hidden, viewer }) => {
    const { ask, codex, page, pi } = await start();
    const window = page(viewer);
    for (const [backend, session] of [[codex, 'secret'], [codex, 'loose'], [pi, 'secret'], [codex, 'site']] as const) {
      const key = `${backend.agent}:${session}`;
      window.gate.view(key);
      backend.begin(session);
      backend.update(session, { type: 'agent_message_chunk', text: 'secret words' });
      backend.asks(session, { id: `ask-${key}`, type: 'question', fields: [] });
      await ask('send', { key, text: 'secret', nonce: nonce(key) });
      backend.finish(session);
      await new Promise((resolve) => setTimeout(resolve, 80));
      backend.finish(session);
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
    const heard = JSON.stringify(window.events);
    const kinds = new Set(window.events.map(({ t }) => t));
    expect([...kinds].sort()).toEqual(expect.arrayContaining(['asks', 'done', 'hello', 'item', 'live', 'sent']));
    for (const key of hidden) expect(heard).not.toContain(key);
    if (hidden.length === 0) expect(heard).toContain('pi:secret');
    else expect(window.of('hello')[0]!.host.agents.map(({ id }) => id)).toEqual(['codex']);
  });

  it.each([...DEVICES, { viewer: OWNER, hidden: [] }])('$viewer.id reads the files of the conversations it sees, and no other', async ({ hidden, viewer }) => {
    const user = temporaryHome();
    const home = join(user, 'engine');
    const codex = new FakeBackend();
    const pi = new FakeBackend({ agent: 'pi' });
    const site = join(user, 'site');
    const folders: [FakeBackend, string, string | undefined][] = [[codex, 'site', site], [codex, 'secret', join(user, 'secret')], [codex, 'loose', undefined], [pi, 'secret', site]];
    for (const [backend, session, folder] of folders) {
      if (folder) mkdirSync(folder, { recursive: true });
      const file = join(folder ?? user, `${backend.agent}.txt`);
      writeFileSync(file, `words of ${session}`);
      backend.row(session, folder ? { folder } : {});
      backend.write(session, 'user', 'go');
      backend.write(session, 'assistant', `See [it](${file.replaceAll('\\', '/')})`);
    }
    mkdirSync(home);
    const uploads = new Uploads(home, () => []);
    const { ask, devices, hub } = await startHub([codex, pi], { home, shelf: new LocalShelf({ home, user, uploads }) });
    const scope = viewer.scope === 'all' ? 'all' : viewer.scope.map((grant) => ({ ...grant, ...(grant.roots ? { roots: [site] } : {}) }));
    devices.set(viewer.id, { ...viewer, scope });
    const gate = new Gate({ hub, link: { host: () => ({ devices: [] }), cameFrom: () => [], ask: () => undefined, waiting: () => [] }, who: () => devices.get(viewer.id), send: () => {} });
    for (const [{ agent }, session] of folders) {
      const key = `${agent}:${session}`;
      const { turns } = await ask('conv', { key });
      const ref = Object.values(turns[0]!.reply[0]!.links!)[0]!.ref!;
      const read = await gate.request('bytes', { ref, at: 0, n: 5 });
      if (hidden.includes(key)) expect(read, key).toEqual({ ok: false, code: 'gone', error: { say: 'file.gone' } });
      else expect(read, key).toMatchObject({ ok: true, name: `${agent}.txt`, size: `words of ${session}`.length, data: Buffer.from('words') });
    }
    expect(await gate.request('bytes', { ref: 'f_unknown' })).toMatchObject({ ok: false, error: { say: 'file.gone' } });
  });

  it('that may only look gets no actions', async () => {
    const { ask, page } = await start();
    const viewer = device('looks', { write: false });
    const [hello] = page(viewer).of('hello');
    expect(hello!.items.every(({ may }) => may?.length === 0)).toBe(true);
    expect(hello!.host.agents.every(({ may }) => may.length === 0)).toBe(true);
    expect(hello!.me).toEqual({ id: 'looks', owner: false, write: false });
    expect(page(DEVICES[2]!.viewer).of('hello')[0]!.me).toEqual({ id: 'project', owner: false, write: true, limited: true });
    expect((await ask('conv', { key: 'codex:site' }, viewer)).route).toEqual({ how: 'no', why: { say: 'error.viewOnly' } });
  });

  it('is told when a conversation or its rights move', async () => {
    const { codex, devices, page } = await start();
    const viewer = DEVICES[2]!.viewer;
    const window = page(viewer);
    expect(window.item('codex:site')).toBeDefined();
    codex.row('site', { folder: '/work/secret' });
    codex.say({ type: 'changed' });
    await vi.waitFor(() => expect(window.of('gone')).toEqual([{ t: 'gone', key: 'codex:site', why: 'scope' }]), { timeout: 2_000 });
    devices.set(viewer.id, { ...viewer, scope: 'all' });
    window.gate.open();
    expect(window.of('hello').at(-1)!.items).toHaveLength(4);
  });

  it('starts nothing outside of its folders', async () => {
    const { ask, refusal, codex } = await start();
    const { viewer } = DEVICES[2]!;
    expect((await ask('projects', { agent: 'codex' }, viewer)).map(({ id }) => id)).toEqual(['project-site']);
    for (const place of ['project-secret', undefined]) {
      expect(await refusal('create', { agent: 'codex', ...(place ? { place } : {}), text: 'one', nonce: nonce('one') }, viewer)).toBe('error.projectGone');
    }
    expect(codex.contacts).toEqual([]);
    expect(await ask('create', { agent: 'codex', place: 'project-site', text: 'one', nonce: nonce('one') }, viewer)).toMatchObject({ to: 'sent' });
  });

  it('waits for the first list instead of losing a conversation that nobody has read yet', async () => {
    const codex = new FakeBackend();
    codex.row('site', { folder: '/work/site' });
    codex.row('secret', { folder: '/work/secret' });
    let listed = () => {};
    codex.before.list = () => new Promise<void>((resolve) => { listed = resolve; });
    const { ask, page, refusal } = await startHub([codex], { waits: false });
    const { viewer } = DEVICES[2]!;
    const window = page(viewer);
    window.gate.view('codex:site');
    const answers = [ask('conv', { key: 'codex:site' }, viewer), refusal('conv', { key: 'codex:secret' }, viewer), refusal('conv', { key: 'pi:secret' }, viewer)];
    // The Agent that it does not know about gives nothing away, by waiting either.
    expect(await answers[2]).toBe('route.gone');
    expect(window.of('gone')).toEqual([]);
    await vi.waitFor(() => listed());
    expect(await answers[0]).toMatchObject({ key: 'codex:site' });
    expect(await answers[1]).toBe('route.gone');
    // What the page looked at before anybody knew the conversation is followed by now.
    codex.begin('site');
    codex.finish('site');
    await vi.waitFor(() => expect(window.conv('codex:site')).toBeDefined());
    expect(JSON.stringify(window.events)).not.toContain('secret');
  });

  it('is told what became of its message, and starts in its project, as soon as the first list is there', async () => {
    const { viewer } = DEVICES[2]!;
    const home = temporaryHome();
    const records = new FakeRecords();
    records.rows.set('site', { session: 'site', title: 'Site', at: Date.now(), folder: '/work/site', holding: {} });
    records.rows.set('secret', { session: 'secret', title: 'Secret', at: Date.now(), folder: '/work/secret', holding: {} });
    const first = await startHub([new FakeBackend({}, records)], { home });
    expect(await first.send('codex:site', 'one', {}, viewer)).toEqual({ to: 'sent' });
    first.crash();

    const codex = new FakeBackend({}, records);
    let listed = () => {};
    codex.before.list = () => new Promise<void>((resolve) => { listed = resolve; });
    const { ask, refusal } = await startHub([codex], { home, waits: false });
    const nonces = [nonce('one'), nonce('never sent')];
    const answers = [
      ask('fate', { nonces }, viewer),
      ask('create', { agent: 'codex', place: 'project-site', text: 'two', nonce: nonce('two') }, viewer),
      refusal('models', { agent: 'codex', project: 'project-site' }, viewer),
      refusal('models', { agent: 'codex', project: 'project-secret' }, viewer),
      // The owner is asked to wait like everybody else.
      refusal('skills', { agent: 'codex', project: 'project-site' }),
    ];
    let isAnswered = false;
    void Promise.race(answers).then(() => { isAnswered = true; });
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(isAnswered).toBe(false);
    listed();
    const [fate, made, ...said] = await Promise.all(answers);
    expect(fate).toEqual({ [nonces[0]!]: { state: 'done', key: 'codex:site', to: 'sent' }, [nonces[1]!]: { state: 'unknown' } });
    expect(made).toMatchObject({ to: 'sent' });
    expect(said).toEqual([expect.stringMatching(/^answered/), 'error.projectGone', expect.not.stringMatching(/projectGone|noAnswer/)]);
  });

  it('starts in its project however many newer ones this computer has', async () => {
    const codex = new FakeBackend();
    const at = Date.now();
    codex.row('site', { folder: '/work/site', at: at - 1_000_000 });
    for (let one = 0; one < 60; one += 1) codex.row(`new${one}`, { folder: `/work/new${one}`, at: at - one });
    const { ask, refusal } = await startHub([codex]);
    const { viewer } = DEVICES[2]!;
    expect((await ask('projects', { agent: 'codex' })).map(({ id }) => id)).not.toContain('project-site');
    expect((await ask('projects', { agent: 'codex' }, viewer)).map(({ id }) => id)).toEqual(['project-site']);
    expect(await refusal('models', { agent: 'codex', project: 'project-site' }, viewer)).toMatch(/^answered/);
    expect(await ask('create', { agent: 'codex', place: 'project-site', text: 'one', nonce: nonce('one') }, viewer)).toMatchObject({ to: 'sent' });
    expect(await refusal('create', { agent: 'codex', place: 'project-new1', text: 'one', nonce: nonce('two') }, viewer)).toBe('error.projectGone');
  });

  it('hears of every conversation that leaves its scope, also when many do at once', async () => {
    const codex = new FakeBackend();
    for (let one = 0; one < 60; one += 1) codex.row(`a${one}`, { folder: '/work/site' });
    for (const session of ['stays', 'goes']) codex.row(session, { folder: '/work/site' });
    const { page } = await startHub([codex]);
    const [window, whole] = [page(DEVICES[2]!.viewer), page(DEVICES[0]!.viewer)];
    expect(window.of('hello')[0]!.items).toHaveLength(62);
    for (let one = 0; one < 60; one += 1) codex.row(`a${one}`, { folder: '/work/secret' });
    codex.records.rows.delete('goes');
    codex.say({ type: 'changed' });
    await vi.waitFor(() => expect(window.of('gone')).toHaveLength(61), { timeout: 2_000 });
    expect(window.of('items').at(-1)!.items.map(({ key }) => key)).toEqual(['codex:stays']);
    expect(window.of('gone').filter(({ why }) => why === 'scope').map(({ key }) => key).sort()).toEqual(Array.from({ length: 60 }, (_, one) => `codex:a${one}`).sort());
    expect(window.of('gone').filter(({ why }) => why === 'removed')).toEqual([{ t: 'gone', key: 'codex:goes', why: 'removed' }]);
    expect(whole.of('gone')).toEqual([{ t: 'gone', key: 'codex:goes', why: 'removed' }]);
  });

  it('that has gone looks at nothing any more, and a line that breaks at its first word leaves nothing', async () => {
    const { codex, hub, page } = await start();
    const window = page(PHONE);
    const { viewer } = DEVICES[0]!;
    const heard: string[] = [];
    const attached = hub.attach(viewer, ({ t }) => heard.push(t));
    attached.close();
    attached.close();
    attached.view('codex:site');
    attached.front(true);
    expect(() => hub.attach(viewer, () => { throw new Error('broken'); })).toThrow('broken');
    const read = codex.pages.length;
    codex.begin('site');
    codex.finish('site');
    await vi.waitFor(() => expect(window.of('item').length).toBeGreaterThan(0));
    expect(heard).toEqual(['hello']);
    expect(codex.pages.slice(read).every(({ quiet }) => quiet)).toBe(true);
  });
});
