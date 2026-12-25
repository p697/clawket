import { mkdirSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { COMMANDS, type Command, type Params } from '@clawket/inbox';
import { describe, expect, it, vi } from 'vitest';
import { FakeBackend } from '../test/fake-backend';
import { nonce, PHONE, startHub } from '../test/fake-hub';
import { temporaryHome } from '../test/home';
import { allow, sees, type Viewer } from './scope';

const device = (id: string, more: Partial<Viewer>): Viewer => ({ ...PHONE, id, ...more });

describe('a folder', () => {
  const work = (): { root: string; viewer: Viewer } => {
    const root = temporaryHome();
    for (const folder of ['site', 'site/inner', 'site-secret']) mkdirSync(join(root, folder), { recursive: true });
    return { root, viewer: device('project', { scope: [{ agent: 'codex', roots: [join(root, 'site')] }] }) };
  };

  it('is compared by where it really is, name by name', () => {
    const { root, viewer } = work();
    symlinkSync(join(root, 'site-secret'), join(root, 'site/link'), 'junction');
    symlinkSync(join(root, 'site'), join(root, 'alias'), 'junction');
    const seen = (folder?: string, agent = 'codex') => sees(viewer, { agent, folder: folder && join(root, folder) });
    expect(['site', 'site/inner', 'alias/inner', 'site/removed/deep'].map((folder) => seen(folder))).toEqual([true, true, true, true]);
    expect(['site-secret', 'site/link', 'site/../site-secret', 'site/link/new', 'elsewhere'].map((folder) => seen(folder))).toEqual(Array(5).fill(false));
    expect(seen(undefined)).toBe(false);
    expect(seen('site', 'pi')).toBe(false);
  });
});

/** What each command is asked about: a conversation, an Agent, or neither. */
const ASKED: Partial<Record<Command, (key: string, agent: string) => unknown>> = {
  conv: (key) => ({ key }),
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
};
/** Commands about no conversation and no Agent, which answer everybody with what is theirs. */
const OPEN = ['quota', 'fate', 'forget', 'setup'];

const start = async () => {
  const codex = new FakeBackend();
  const pi = new FakeBackend({ agent: 'pi' });
  codex.row('site', { folder: '/work/site' });
  codex.row('secret', { folder: '/work/secret', title: 'secret' });
  codex.row('loose', { title: 'secret' });
  pi.row('secret', { folder: '/work/site', title: 'secret' });
  return { codex, pi, ...(await startHub([codex, pi])) };
};
const DEVICES: { viewer: Viewer; hidden: string[] }[] = [
  { viewer: device('all', {}), hidden: [] },
  { viewer: device('agent', { scope: [{ agent: 'codex' }] }), hidden: ['pi:secret'] },
  { viewer: device('project', { scope: [{ agent: 'codex', roots: ['/work/site'] }] }), hidden: ['pi:secret', 'codex:secret', 'codex:loose'] },
  { viewer: device('looks', { write: false, scope: [{ agent: 'codex', roots: ['/work/site'] }] }), hidden: ['pi:secret', 'codex:secret', 'codex:loose'] },
];

describe('a device', () => {
  it.each(DEVICES)('$viewer.id gets no answer about what it may not see, from any command', async ({ hidden, viewer }) => {
    const { hub, refusal } = await start();
    const names = Object.keys(ASKED) as Command[];
    const handled = (Object.keys(COMMANDS) as Command[]).filter((name) => (hub as unknown as { handlers: object }).handlers[name as never]);
    expect(names.sort(), 'every command of the hub is asked here').toEqual(handled.sort());
    let checked = 0;
    for (const name of names.filter((one) => !OPEN.includes(one))) {
      for (const key of hidden) {
        const agent = key.split(':')[0]!;
        const params = ASKED[name]!(key, agent) as Params<typeof name>;
        const refused = await refusal(name, params, viewer);
        const mayRun = viewer.write || COMMANDS[name].who === 'read';
        const isAboutAgent = name === 'projects' || name === 'check';
        // An Agent it may use in one folder is known to it.
        if (isAboutAgent && agent === 'codex') expect(refused, name).not.toContain('secret');
        else expect(refused, `${name} ${key}`).toMatch(mayRun ? /^(route\.gone|error\.unsupported)$/ : /^error\.viewOnly$/);
        checked += 1;
      }
      const own = await refusal(name, ASKED[name]!('codex:site', 'codex') as Params<typeof name>, viewer);
      if (!viewer.write && COMMANDS[name].who === 'write') expect(own, name).toBe('error.viewOnly');
      else expect(own, name).not.toMatch(/^(route\.gone|error\.viewOnly|failed)/);
    }
    console.log(`${viewer.id}: ${names.length} commands, ${checked} times about something hidden`);
  });

  it.each(DEVICES)('$viewer.id hears nothing about it, in any event', async ({ hidden, viewer }) => {
    const { ask, codex, page, pi } = await start();
    const window = page(viewer);
    for (const [backend, session] of [[codex, 'secret'], [codex, 'loose'], [pi, 'secret'], [codex, 'site']] as const) {
      const key = `${backend.agent}:${session}`;
      window.attached.view(key);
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

  it('that may only look gets no actions', async () => {
    const { ask, page } = await start();
    const viewer = device('looks', { write: false });
    const [hello] = page(viewer).of('hello');
    expect(hello!.items.every(({ may }) => may?.length === 0)).toBe(true);
    expect(hello!.host.agents.every(({ may }) => may.length === 0)).toBe(true);
    expect(hello!.me).toMatchObject({ limited: true, write: false });
    expect((await ask('conv', { key: 'codex:site' }, viewer)).route).toEqual({ how: 'no', why: { say: 'error.viewOnly' } });
  });

  it('is told when a conversation or its rights move', async () => {
    const { codex, page } = await start();
    const viewer = DEVICES[2]!.viewer;
    const window = page(viewer);
    expect(window.item('codex:site')).toBeDefined();
    codex.row('site', { folder: '/work/secret' });
    codex.say({ type: 'changed' });
    await vi.waitFor(() => expect(window.of('gone')).toEqual([{ t: 'gone', key: 'codex:site', why: 'scope' }]), { timeout: 2_000 });
    window.attached.change({ ...viewer, scope: 'all' });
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
});

describe('the kind of a device', () => {
  it('decides for every command there is', () => {
    const refusedFor = (viewer: Viewer, name: Command, params: object = {}): string | undefined => {
      try {
        allow(viewer, name, params as Params<Command>);
        return undefined;
      } catch (error) {
        return (error as { why: { say: string } }).why.say;
      }
    };
    const names = Object.keys(COMMANDS) as Command[];
    for (const name of names) {
      const { who } = COMMANDS[name];
      expect(refusedFor({ ...PHONE, owner: true, write: false }, name), name).toBeUndefined();
      expect(refusedFor(PHONE, name), name).toBe(who === 'owner' ? 'error.ownerOnly' : undefined);
      if (name !== 'mark') expect(refusedFor({ ...PHONE, write: false }, name), name).toBe(who === 'read' ? undefined : who === 'write' ? 'error.viewOnly' : 'error.ownerOnly');
    }
    const looks = { ...PHONE, write: false };
    expect(refusedFor(looks, 'mark', { what: 'read' })).toBeUndefined();
    expect(refusedFor(looks, 'mark', { what: 'put' })).toBe('error.viewOnly');
    expect(refusedFor(looks, 'models', { open: true })).toBe('error.viewOnly');
    expect(names.length).toBeGreaterThan(30);
    console.log(`Checked ${names.length} commands for the owner, a device and one that may only look`);
  });
});
