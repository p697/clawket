import type { PendingImage } from '../types/chat';
import { MemorySendDisk, startOn } from './__fixtures__/memory-send-disk';
import { claimConversation } from './conversation-owner';
import {
  createSendNonce,
  enqueueMessage,
  getMessageQueueStore,
  markQueuedMessageSending,
  MESSAGE_QUEUE_LIMIT,
  messageQueueScopeKey,
  nextDeliverableMessage,
  promoteQueuedMessage,
  removeQueuedMessage,
  returnQueuedMessage,
  type QueuedMessage,
} from './messageQueue';
import { getSendFiles } from './send-files';
import { beginSend, clearSends, closeSend, sendRecord, settleSend, unsureSends, withdrawSend } from './send-ledger';

const SCOPE = messageQueueScopeKey('connection-a', 'agent:main:main');
const OTHER = messageQueueScopeKey('connection-b', 'agent:main:main');

function message(id: string, images: PendingImage[] = []): QueuedMessage & { nonce: string } {
  return { id: `usr_${id}`, nonce: `nonce-${id}`, text: `Text ${id}`, createdAt: 1_000, images };
}
const photo = (name: string): PendingImage => ({
  uri: `file:///cache/${name}.jpg`, base64: `bytes-of-${name}`, mimeType: 'image/jpeg', width: 40, height: 30,
});
const enqueue = (item: QueuedMessage, scope = SCOPE) =>
  getMessageQueueStore().update(scope, state => enqueueMessage(state, item));
const remove = (id: string) => getMessageQueueStore().update(SCOPE, state => removeQueuedMessage(state, `usr_${id}`));
const queue = (scope = SCOPE) => getMessageQueueStore().read(scope);
const texts = (scope = SCOPE) => queue(scope).items.map(item => item.text);
const unsure = (scope = SCOPE) => unsureSends(scope).map(item => item.text);
const settled = () => new Promise(resolve => setImmediate(resolve));

afterEach(() => { jest.useRealTimers(); startOn(null); });

describe('a queue after a restart', () => {
  it('comes back held, in order, with ids and nonces, and is not delivered by itself', () => {
    const disk = new MemorySendDisk();
    startOn(disk);
    for (const id of ['one', 'two', 'three']) enqueue(message(id));
    getMessageQueueStore().update(SCOPE, state => promoteQueuedMessage(state, 'usr_three'));
    expect(queue().held).toBe(false);

    startOn(disk.snapshot());
    expect(queue()).toEqual({ held: true, sendingId: null, items: [message('three'), message('one'), message('two')] });
    expect(nextDeliverableMessage(queue())).toBeNull();
    const claim = claimConversation(SCOPE, 'thread');
    expect(getMessageQueueStore().take(claim)).toBeNull();
    claim.release();

    // Held again after yet another start, and released only by the user.
    startOn(disk.snapshot());
    expect(queue().held).toBe(true);
    expect(getMessageQueueStore().update(SCOPE, state => promoteQueuedMessage(state, 'usr_two')).held).toBe(false);
    expect(nextDeliverableMessage(queue())?.nonce).toBe('nonce-two');
  });

  it('comes back with the skill, the reason it was held for and what it replaces', () => {
    const disk = new MemorySendDisk();
    startOn(disk);
    const extra = { skill: 'review', held: { say: 'route.gone' as const }, replaces: ['nonce-x'] };
    getMessageQueueStore().update(SCOPE, state => (
      { ...state, items: [{ ...message('a'), ...extra }, { ...message('b'), held: true }] }));
    // What is not a reason of ours is none.
    const [[source, text]] = [...disk.texts];
    expect(text).toContain('"held":true');
    disk.texts.set(source, text.replace('"held":true', '"held":"soon"'));
    startOn(disk);
    expect(queue().items[0]).toMatchObject(extra);
    expect(queue().items[1]!.held).toBeUndefined();
  });

  it('keeps every message up to the limit and still refuses the one after it', () => {
    const disk = new MemorySendDisk();
    startOn(disk);
    for (let index = 0; index <= MESSAGE_QUEUE_LIMIT; index += 1) enqueue(message(String(index)));
    expect(MESSAGE_QUEUE_LIMIT).toBe(10);
    startOn(disk.snapshot());
    expect(texts()).toEqual(Array.from({ length: 10 }, (_, index) => `Text ${index}`));
    enqueue(message('late'));
    expect(texts()).toHaveLength(10);
    // One that was accepted before and provably never left is not turned away.
    getMessageQueueStore().update(SCOPE, state => returnQueuedMessage(state, message('returned')));
    expect(texts()[0]).toBe('Text returned');
    expect(queue()).toMatchObject({ held: true, items: { length: 11 } });
  });

  it('keeps connections and conversations apart and forgets a removed connection', () => {
    const disk = new MemorySendDisk();
    startOn(disk);
    const second = messageQueueScopeKey('connection-a', 'agent:main:second');
    enqueue(message('main'));
    enqueue(message('second'), second);
    enqueue(message('elsewhere'), OTHER);
    beginSend(SCOPE, message('unanswered'));
    settleSend(SCOPE, 'nonce-unanswered', 'unsure');
    expect(disk.texts.size).toBe(2);
    expect([...disk.texts.keys()]).toEqual([expect.stringMatching(/^c[0-9a-f]{16}$/), expect.stringMatching(/^c[0-9a-f]{16}$/)]);

    startOn(disk.snapshot());
    expect([texts(), texts(second), texts(OTHER)]).toEqual([['Text main'], ['Text second'], ['Text elsewhere']]);
    startOn(disk);
    getMessageQueueStore().clearConnection('connection-a');
    clearSends('connection-a');
    expect(disk.texts.size).toBe(1);
    startOn(disk.snapshot());
    expect([texts(), unsure(), texts(second), texts(OTHER)]).toEqual([[], [], [], ['Text elsewhere']]);
  });

  it('writes nothing for a removed connection when a refusal arrives late', async () => {
    const disk = new MemorySendDisk();
    startOn(disk);
    const late = message('late', [photo('cat')]);
    enqueue(late);
    beginSend(SCOPE, late);
    remove('late');
    getMessageQueueStore().clearConnection('connection-a');
    clearSends('connection-a');
    getMessageQueueStore().update(SCOPE, state => returnQueuedMessage(state, late));
    withdrawSend(SCOPE, late.nonce);
    enqueue(message('elsewhere'), OTHER);
    await settled();
    expect(disk.texts.size).toBe(1);
    expect([...disk.copies.values()].flatMap(copies => [...copies.keys()])).toEqual([]);
    startOn(disk.snapshot());
    expect([texts(), texts(OTHER)]).toEqual([[], ['Text elsewhere']]);
  });

  it('stays in memory without a disk', () => {
    startOn(null);
    enqueue(message('one'));
    expect(beginSend(SCOPE, message('two'))).toBe(true);
    startOn(null);
    expect([texts(), unsure()]).toEqual([[], []]);
  });
});

/** Each step of a delivery, and what the next start must make of a process killed right after it. */
const lifecycle: Array<[string, () => void, { held: string[]; unsure: string[]; mayBegin: boolean }]> = [
  ['waiting', () => enqueue(message('m')), { held: ['Text m'], unsure: [], mayBegin: true }],
  ['checked before it leaves', () => getMessageQueueStore().update(SCOPE, state => markQueuedMessageSending(state, 'usr_m')),
    { held: ['Text m'], unsure: [], mayBegin: true }],
  ['its dispatch has begun', () => expect(beginSend(SCOPE, message('m'))).toBe(true), { held: [], unsure: ['Text m'], mayBegin: false }],
  ['out of the queue', () => remove('m'), { held: [], unsure: ['Text m'], mayBegin: false }],
  ['answered', () => settleSend(SCOPE, 'nonce-m', 'sent'), { held: [], unsure: [], mayBegin: false }],
];

describe('a process killed during a delivery', () => {
  it.each(lifecycle.map(([name, , expected], index) => [name, index, expected] as const))('%s', (_name, index, expected) => {
    const disk = new MemorySendDisk();
    startOn(disk);
    for (const [, step] of lifecycle.slice(0, index + 1)) step();
    startOn(disk.snapshot());
    expect({ held: texts(), unsure: unsure() }).toEqual({ held: expected.held, unsure: expected.unsure });
    expect(queue().held).toBe(expected.held.length > 0);
    expect(beginSend(SCOPE, message('m'))).toBe(expected.mayBegin);
  });

  it('is unsure while a refused message is being put back, and held once it is', () => {
    const disk = new MemorySendDisk();
    startOn(disk);
    enqueue(message('m'));
    beginSend(SCOPE, message('m'));
    remove('m');
    getMessageQueueStore().update(SCOPE, state => returnQueuedMessage(state, message('m')));
    const between = disk.snapshot();
    withdrawSend(SCOPE, 'nonce-m');
    startOn(disk.snapshot());
    expect([texts(), unsure()]).toEqual([['Text m'], []]);
    expect(beginSend(SCOPE, message('m'))).toBe(true);
    startOn(between);
    expect([texts(), unsure()]).toEqual([[], ['Text m']]);
  });

  it('does not bring back a message the user took out', () => {
    const disk = new MemorySendDisk();
    startOn(disk);
    enqueue(message('m'));
    closeSend(SCOPE, 'nonce-m');
    startOn(disk.snapshot());
    expect([texts(), unsure()]).toEqual([[], []]);
    expect(beginSend(SCOPE, message('m'))).toBe(false);
  });

  it('keeps an unsure message until its own evidence arrives', () => {
    const disk = new MemorySendDisk();
    startOn(disk);
    beginSend(SCOPE, message('m'));
    settleSend(SCOPE, 'nonce-m', 'unsure');
    startOn(disk.snapshot());
    startOn(disk);
    expect(unsure()).toEqual(['Text m']);
    settleSend(SCOPE, 'nonce-m', 'sent');
    startOn(disk.snapshot());
    expect(unsure()).toEqual([]);
  });
});

describe('a disk that does not cooperate', () => {
  it('never lets a message leave that the disk would offer again as unsent', () => {
    const disk = new MemorySendDisk();
    startOn(disk);
    enqueue(message('kept'));
    disk.full = true;
    enqueue(message('never-kept'));
    expect(beginSend(SCOPE, message('kept'))).toBe(false);
    // The disk knows nothing of this one, so a full phone can still send.
    expect(beginSend(SCOPE, message('never-kept'))).toBe(true);
    disk.full = false;
    expect(beginSend(SCOPE, message('kept'))).toBe(true);
  });

  it('keeps that rule for what an earlier process had put on the disk', () => {
    const before = new MemorySendDisk();
    startOn(before);
    enqueue(message('kept'));
    const disk = before.snapshot();
    startOn(disk);
    disk.full = true;
    getMessageQueueStore().update(SCOPE, state => promoteQueuedMessage(state, 'usr_kept'));
    expect(beginSend(SCOPE, message('kept'))).toBe(false);
    startOn(disk.snapshot());
    expect([texts(), unsure()]).toEqual([['Text kept'], []]);
    expect(beginSend(SCOPE, message('kept'))).toBe(true);
  });

  it('starts over from a broken file', () => {
    const disk = new MemorySendDisk();
    startOn(disk);
    enqueue(message('m'));
    const [source] = disk.texts.keys();
    for (const broken of ['', '{', '[]', '3', '{"v":1,"queues":{},"sends":[null,{"nonce":1}]}', '{"v":1,"queues":[{"session":"agent:main:main","items":[{"id":1}]}]}']) {
      const next = new MemorySendDisk();
      next.texts.set(source!, broken);
      startOn(next);
      expect([texts(), unsure()]).toEqual([[], []]);
      enqueue(message('after'));
      startOn(next.snapshot());
      expect(texts()).toEqual(['Text after']);
    }
  });

  it.each(['newer', 'unreadable'] as const)('leaves a file it cannot take over as it is: %s', kind => {
    const disk = new MemorySendDisk();
    startOn(disk);
    enqueue(message('m'));
    const [source] = disk.texts.keys();
    if (kind === 'newer') disk.texts.set(source!, '{"v":2,"queues":[]}');
    else disk.unreadable = true;
    const before = disk.texts.get(source!);
    startOn(disk);
    enqueue(message('this-run'));
    expect(texts()).toEqual(['Text this-run']);
    expect(beginSend(SCOPE, message('this-run'))).toBe(true);
    expect(disk.texts.get(source!)).toBe(before);
  });
});

describe('attachments', () => {
  const source = () => [...getDisk().texts.keys()][0]!;
  let disk: MemorySendDisk;
  const getDisk = () => disk;
  beforeEach(() => { disk = new MemorySendDisk(); startOn(disk); });

  it('survive a restart as copies and are sent from there', async () => {
    enqueue(message('m', [photo('cat'), { ...photo('notes'), uri: 'file:///cache/x', mimeType: 'application/pdf', fileName: 'Notes.PDF' }]));
    await settled();
    expect(disk.texts.get(source())).not.toContain('bytes-of');
    startOn(disk.snapshot());
    expect(queue().items[0]!.images).toEqual([
      { uri: `file:///kept/${source()}/usr_m-0.jpg`, base64: '', mimeType: 'image/jpeg', width: 40, height: 30 },
      { uri: `file:///kept/${source()}/usr_m-1.pdf`, base64: '', mimeType: 'application/pdf', fileName: 'Notes.PDF', width: 40, height: 30 },
    ]);
  });

  it('point to the original while there is no copy', async () => {
    enqueue(message('m', [photo('cat')]));
    // Killed before the copy was made.
    startOn(disk.snapshot());
    expect(queue().items[0]!.images[0]!.uri).toBe('file:///cache/cat.jpg');
    await settled();
  });

  it('stay with a message that is unsure and go with one that arrived', async () => {
    enqueue(message('m', [photo('cat')]));
    enqueue(message('n', [photo('dog')]));
    await settled();
    beginSend(SCOPE, message('m', [photo('cat')]));
    remove('m');
    expect(disk.names(source())).toEqual(['usr_m-0.jpg', 'usr_n-0.jpg']);
    startOn(disk.snapshot());
    expect(unsureSends(SCOPE)[0]!.images[0]!.uri).toBe(`file:///kept/${source()}/usr_m-0.jpg`);
  });

  it('are dropped once nothing needs them, a restored one only by the next start', async () => {
    enqueue(message('m', [photo('cat')]));
    await settled();
    beginSend(SCOPE, message('m', [photo('cat')]));
    remove('m');
    settleSend(SCOPE, 'nonce-m', 'sent');
    expect(disk.names(source())).toEqual([]);

    enqueue(message('n', [photo('dog')]));
    await settled();
    const next = disk.snapshot();
    startOn(next);
    // The user moved it back into the composer, which still shows the copy.
    remove('n');
    enqueue({ ...message('o'), images: [{ ...photo('dog'), uri: `file:///kept/${source()}/usr_n-0.jpg` }] });
    await settled();
    expect(next.names(source())).toEqual(['usr_n-0.jpg', 'usr_o-0.jpg']);
    const later = next.snapshot();
    startOn(later);
    expect(texts()).toEqual(['Text o']);
    expect(later.names(source())).toEqual(['usr_o-0.jpg']);
  });

  it('leave nothing behind when the message was settled before its copy was ready', async () => {
    enqueue(message('m', [photo('cat')]));
    beginSend(SCOPE, message('m', [photo('cat')]));
    remove('m');
    settleSend(SCOPE, 'nonce-m', 'sent');
    await settled();
    expect(disk.names(source())).toEqual([]);
  });
});

describe('what the ledger forgets', () => {
  it('drops settled messages after a day and the oldest beyond 2000, never one that is under way', () => {
    jest.useFakeTimers({ now: 1_000_000 });
    const disk = new MemorySendDisk();
    startOn(disk);
    beginSend(SCOPE, message('under-way'));
    beginSend(SCOPE, message('old'));
    settleSend(SCOPE, 'nonce-old', 'sent');
    jest.advanceTimersByTime(24 * 60 * 60 * 1000 + 1);
    beginSend(SCOPE, message('new'));
    const { sends } = getSendFiles().of('connection-a');
    expect([...sends.keys()]).toEqual(['nonce-under-way', 'nonce-new']);
    for (let index = 0; index < 2005; index += 1) sends.set(`filler-${index}`, { session: 's', state: 'done', to: 'sent', at: Date.now() });
    settleSend(SCOPE, 'nonce-new', 'sent');
    expect(sends.size).toBe(2001);
    expect(sends.has('nonce-under-way')).toBe(true);
    expect([sends.has('filler-4'), sends.has('filler-5')]).toEqual([false, true]);
  });

  it('keeps the newest 20 unsure messages of each conversation', () => {
    const disk = new MemorySendDisk();
    startOn(disk);
    for (let index = 0; index < 22; index += 1) {
      beginSend(SCOPE, message(String(index)));
      settleSend(SCOPE, `nonce-${index}`, 'unsure');
    }
    beginSend(OTHER, message('other'));
    settleSend(OTHER, 'nonce-other', 'unsure');
    expect(unsure()).toEqual(Array.from({ length: 20 }, (_, index) => `Text ${index + 2}`));
    expect(unsure(OTHER)).toEqual(['Text other']);
    // Its text is gone, not the fact that it was sent once.
    expect(beginSend(SCOPE, message('0'))).toBe(false);
  });
});

it('makes a settled message unsure again, with its text, and tells of any message by its connection', () => {
  const disk = new MemorySendDisk();
  startOn(disk);
  expect(beginSend(SCOPE, message('a'))).toBe(true);
  settleSend(SCOPE, 'nonce-a', 'official');
  expect(sendRecord('connection-a', 'nonce-a')).toMatchObject({ state: 'done', to: 'official' });
  settleSend(SCOPE, 'nonce-a', 'unsure', message('a'));
  expect(unsure()).toEqual(['Text a']);
  startOn(disk);
  expect(unsure()).toEqual(['Text a']);
  expect(sendRecord('connection-b', 'nonce-a')).toBeUndefined();
});

it('makes nonces OpenClaw recognizes in its echo', () => {
  for (const random of [0, 0.5, 0.999999, Math.random()]) {
    expect(`${createSendNonce(1_766_000_000_000, () => random)}:user`).toMatch(/^\d{13}_[a-z0-9]{0,8}:user$/);
  }
  expect(createSendNonce(1_766_000_000_000, () => 0.123456789)).toMatch(/^\d{13}_[a-z0-9]{8}$/);
});
