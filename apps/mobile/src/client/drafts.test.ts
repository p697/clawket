import AsyncStorage from '@react-native-async-storage/async-storage';
import type { FromHost } from '@clawket/inbox';

import type { AppServices } from '../app/services-context';
import { sourceIdOf } from '../inbox-source/ids';
import { composerDraftStorage as storage } from '../services/composer-drafts';
import { Drafts } from './drafts';
import { PageStore } from './kept';

jest.mock('@react-native-async-storage/async-storage', () => require('@react-native-async-storage/async-storage/jest/async-storage-mock'));

beforeEach(async () => { await AsyncStorage.clear(); });
afterEach(() => { jest.restoreAllMocks(); });

const session = 'main:work/a';
const key = (id: string) => sourceIdOf(id) + '/hermes:' + session;
function services(...ids: string[]) {
  const connections = ['one', 'two'].map((id) => ({ id, backendKind: 'hermes' }));
  const roster = connections.filter(({ id }) => ids.includes(id)).map((connection) => ({
    connection, agents: [{ agent: { agentId: 'same', mainSessionKey: session }, sessions: [{ agentId: 'same', key: session }] }],
  }));
  return { connections: { connections, roster }, canAccessRosterAgent: () => true } as unknown as AppServices;
}

function fixture() {
  const events: FromHost[] = [];
  const page = new PageStore({ read: () => null, write: () => {} });
  const drafts = new Drafts(page, (m) => events.push(m));
  return { events, drafts, page };
}

it('restores drafts when the roster arrives later than the registry, and skips status-only changes', async () => {
  const { events, drafts } = fixture();
  await storage.setComposerDraft('same', session, 'only here', 'one');
  await storage.setComposerDraft('same', session, 'never import this');
  const reads = jest.spyOn(storage, 'readScopedDrafts');
  await drafts.restore(services());
  expect(events).toHaveLength(0);
  await drafts.restore(services('one', 'two'));
  expect(events).toEqual([{ t: 'draft', key: key('one'), draft: { text: 'only here' } }]);
  const before = reads.mock.calls.length;
  await drafts.restore(services('two', 'one'));
  expect(reads).toHaveBeenCalledTimes(before);
  await drafts.restore(services('two'));
  expect(events).toHaveLength(1);
});

it('does not let a newer edit or a clear cancel every other conversation', async () => {
  const { events, drafts } = fixture();
  const all = services('one', 'two');
  for (const id of ['one', 'two']) await storage.setComposerDraft('same', session, 'earlier ' + id, id);
  const pending = drafts.restore(all);
  drafts.write(all, key('one'), { text: 'just typed' });
  await pending;
  expect(events).toEqual([{ t: 'draft', key: key('two'), draft: { text: 'earlier two' } }]);
  expect(await storage.getComposerDraft('same', session, 'one')).toBe('just typed');
  drafts.stop();
  const next = drafts.restore(all);
  drafts.write(all, key('one'));
  await next;
  expect(events).toHaveLength(1);
  expect(await storage.getComposerDraft('same', session, 'one')).toBeNull();
});

it('drops old reads and brings back native edits together with the attachment handles', async () => {
  const { events, drafts, page } = fixture();
  const all = services('one');
  const pics = [{ id: 'a'.repeat(32), mime: 'image/png', name: 'a.png', size: 2 }];
  page.draft(key('one'), { text: '', pics }, true);
  await storage.setComposerDraft('same', session, 'obsolete', 'one');
  const pending = drafts.restore(all);
  drafts.stop();
  await pending;
  expect(events).toHaveLength(0);
  await storage.setComposerDraft('same', session, 'from native', 'one');
  await drafts.restore(all);
  expect(events).toEqual([{ t: 'draft', key: key('one'), draft: { text: 'from native', pics } }]);
  drafts.stop();
  await storage.setComposerDraft('same', session, '', 'one');
  await drafts.restore(all);
  expect(events.at(-1)).toEqual({ t: 'draft', key: key('one'), draft: { text: '', pics } });
});

it('retries a failed read on a new roster snapshot', async () => {
  const { events, drafts } = fixture();
  await storage.setComposerDraft('same', session, 'safe', 'one');
  jest.spyOn(storage, 'readScopedDrafts').mockRejectedValueOnce(new Error('read failed'));
  await drafts.restore(services('one'));
  await drafts.restore(services('one'));
  expect(events).toHaveLength(1);
});
