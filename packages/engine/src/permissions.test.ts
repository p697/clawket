import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import { COMMANDS, type Command, type Scope } from '@clawket/inbox';
import { afterAll, describe, expect, it } from 'vitest';
import { OWNER, UNKNOWN, barred, covers, isScope, may, type Bar, type Deed, type EventName, type Receiver, type Target } from './permissions';

const device = (write: boolean, scope: Scope): Receiver => ({ id: 'd1', name: 'Phone', owner: false, write, scope });

const root = realpathSync(mkdtempSync(join(tmpdir(), 'clawket-engine-')));
afterAll(() => rmSync(root, { recursive: true, force: true }));
const project = join(root, 'app');
for (const folder of [project, join(project, 'src'), join(root, 'app-secret'), join(root, 'other')]) mkdirSync(folder, { recursive: true });

const WHO = {
  owner: OWNER,
  write: device(true, 'all'),
  read: device(false, 'all'),
  agent: device(true, [{ agent: 'codex' }]),
  project: device(true, [{ agent: 'codex', roots: [project] }]),
  look: device(false, [{ agent: 'codex', roots: [project] }]),
};
type Name = keyof typeof WHO;

/** Where something is, seen from the two limited scopes. */
const AT = {
  inside: { agent: 'codex', folder: join(project, 'src') },
  outside: { agent: 'codex', folder: join(root, 'other') },
  loose: { agent: 'codex' },
  itself: { agent: 'codex', any: true },
  foreign: { agent: 'claude-code', folder: project },
  unknown: UNKNOWN,
} satisfies Record<string, Target>;
/** Whether the scope of each receiver reaches it. Whatever is not in here is in reach of everybody. */
const REACH: Record<keyof typeof AT, Partial<Record<Name, false>>> = {
  inside: {},
  outside: { project: false, look: false },
  loose: { project: false, look: false },
  itself: {},
  foreign: { agent: false, project: false, look: false },
  unknown: { agent: false, project: false, look: false },
};

/** Written out by hand from sections 5, 6 and 17 of the contract, not read from the code. */
const RIGHTS: Record<Command | EventName | 'bytes', 'read' | 'write' | 'owner'> = {
  conv: 'read', list: 'read', find: 'read', projects: 'read', models: 'read', skills: 'read', quota: 'read', mark: 'read',
  push: 'read', 'push/test': 'read', more: 'read', leave: 'read', fate: 'read', bytes: 'read',
  check: 'write', send: 'write', create: 'write', unqueue: 'write', release: 'write', forget: 'write', stop: 'write',
  answer: 'write', model: 'write', permissions: 'write', rename: 'write', official: 'write', archive: 'write', remove: 'write',
  reset: 'write', upload: 'write', manage: 'write', update: 'write',
  setup: 'owner', away: 'owner', lan: 'owner', invite: 'owner', pair: 'owner', device: 'owner', show: 'owner', act: 'owner',
  presence: 'owner', retire: 'owner', diagnose: 'owner',
  up: 'read', down: 'read', hello: 'read', host: 'read', items: 'read', item: 'read', gone: 'read', live: 'read', asks: 'read',
  done: 'read', touch: 'read', sent: 'read',
  note: 'owner', paired: 'owner', joined: 'owner',
};
const DEEDS = Object.keys(RIGHTS) as Deed[];
/** With nothing named they are about the device or the computer. All the others name what they are about. */
const FREE = new Set<Deed>([
  'list', 'find', 'quota', 'push', 'push/test', 'more', 'leave', 'fate', 'forget', 'upload', 'update', 'setup', 'away', 'lan', 'invite',
  'pair', 'device', 'show', 'act', 'presence', 'retire', 'diagnose', 'up', 'down', 'hello', 'host', 'items', 'paired', 'joined',
]);

function expected(who: Name, name: Deed, at: keyof typeof AT | 'nothing'): Bar | undefined {
  const right = RIGHTS[name];
  if (right === 'owner' && who !== 'owner') return 'owner';
  const isLimited = ['agent', 'project', 'look'].includes(who);
  if (at === 'nothing' ? isLimited && !FREE.has(name) : REACH[at][who] === false) return 'gone';
  return right === 'write' && ['read', 'look'].includes(who) ? 'view' : undefined;
}

describe('may', () => {
  it('decides on every command and every event for every kind of receiver', () => {
    expect(DEEDS).toEqual(expect.arrayContaining(Object.keys(COMMANDS)));
    let checked = 0;
    for (const who of Object.keys(WHO) as Name[]) {
      for (const name of DEEDS) {
        // `mark` without `read` changes something, see below.
        const params = name === 'mark' ? { what: 'read' } : undefined;
        for (const at of ['nothing', ...Object.keys(AT)] as (keyof typeof AT | 'nothing')[]) {
          const target = at === 'nothing' ? undefined : AT[at];
          const said = barred(WHO[who], name, target, params);
          expect(said, `${who} ${name} ${at}`).toBe(expected(who, name, at));
          expect(may(WHO[who], name, target, params)).toBe(said === undefined);
          checked += 1;
        }
      }
    }
    expect(checked).toBe(6 * DEEDS.length * 7);
    console.log(`may: ${checked} decisions about ${DEEDS.length} commands and events`);
  });

  it('gives a name to nobody but the owner when it is neither command nor event', () => {
    for (const name of ['constructor', 'toString', 'nothing', '__proto__']) expect(barred(WHO.write, name as Deed)).toBe('owner');
  });

  it('lets a device that may only look mark as read and read models, and change nothing with either', () => {
    for (const what of ['put', 'back', 'pin', 'unpin', undefined]) expect(barred(WHO.read, 'mark', AT.inside, { what })).toBe('view');
    expect(barred(WHO.read, 'mark', AT.inside, { what: 'read' })).toBeUndefined();
    expect(barred(WHO.read, 'models', AT.itself, { agent: 'codex' })).toBeUndefined();
    expect(barred(WHO.read, 'models', AT.itself, { agent: 'codex', open: true })).toBe('view');
    expect(barred(WHO.write, 'models', AT.itself, { agent: 'codex', open: true })).toBeUndefined();
  });
});

describe('covers', () => {
  const scope: Scope = [{ agent: 'codex', roots: [project] }];
  const reaches = (folder: string) => covers(scope, { agent: 'codex', folder });

  it('compares folder by folder', () => {
    expect(reaches(project)).toBe(true);
    expect(reaches(project + sep)).toBe(true);
    expect(reaches(join(project, 'src'))).toBe(true);
    expect(reaches(join(project, '..app'))).toBe(true);
    expect(reaches(join(root, 'app-secret'))).toBe(false);
    expect(reaches(root)).toBe(false);
    expect(reaches(`${project}${sep}..${sep}app-secret`)).toBe(false);
    expect(reaches('app')).toBe(false);
    expect(reaches('')).toBe(false);
  });

  it('follows links, on both sides', () => {
    symlinkSync(join(root, 'other'), join(project, 'way-out'), 'junction');
    symlinkSync(project, join(root, 'way-in'), 'junction');
    expect(reaches(join(project, 'way-out'))).toBe(false);
    expect(reaches(join(project, 'way-out', 'deeper', 'missing'))).toBe(false);
    expect(reaches(join(root, 'way-in', 'src'))).toBe(true);
    expect(covers([{ agent: 'codex', roots: [join(root, 'way-in')] }], AT.inside)).toBe(true);
    // The part behind `..` counts from where the link leads, as the system counts it. Windows takes it off first.
    expect(reaches(`${project}${sep}way-out${sep}..${sep}app`)).toBe(true);
    expect(reaches(`${project}${sep}way-out${sep}..${sep}src`)).toBe(process.platform === 'win32');
  });

  it('takes a folder that is gone for what it was, and anything unclear for outside', () => {
    expect(reaches(join(project, 'removed', 'deeper'))).toBe(true);
    expect(reaches(join(root, 'app-removed'))).toBe(false);
    expect(reaches(`${project}${sep}removed${sep}..${sep}..${sep}other`)).toBe(false);
    symlinkSync(join(root, 'nowhere'), join(project, 'into-nothing'), 'junction');
    expect(reaches(join(project, 'into-nothing'))).toBe(false);
    expect(reaches(`${project}\0`)).toBe(false);
  });

  it('gives nothing for an empty scope or empty roots', () => {
    for (const target of Object.values(AT)) {
      expect(covers([], target)).toBe(false);
      expect(covers([{ agent: 'codex', roots: [] }], target)).toBe(false);
    }
  });
});

it('reads nothing unclear as a scope', () => {
  for (const good of ['all', [], [{ agent: 'codex' }], [{ agent: 'codex', roots: [project] }, { agent: 'pi' }]]) expect(isScope(good)).toBe(true);
  for (const bad of [
    undefined, null, true, '', 'ALL', {}, { agent: 'codex' }, ['codex'], [{}], [{ agent: '' }], [{ agent: 1 }], [{ agent: 'codex', roots: 'all' }],
    [{ agent: 'codex', roots: [1] }], [{ agent: 'codex', roots: ['relative'] }], [{ agent: 'codex', roots: null }], [{ agent: 'codex' }, null],
  ]) expect(isScope(bad), JSON.stringify(bad)).toBe(false);
});
