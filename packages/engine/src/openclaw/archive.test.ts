import { mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { KEY, NOW, startClaw, type FakeGateway } from '../../test/fake-gateway';
import { temporaryHome } from '../../test/home';
import type { Page } from '../backend';
import { previousIds } from './previous';

const words = ({ messages }: Page): string[] => messages.map(({ text }) => String(text));
/** Node 20 has none, and there the tests of the index have nothing to open. */
const sqlite = (() => {
  try {
    return createRequire(import.meta.url)('node:sqlite') as typeof import('node:sqlite');
  } catch {
    return undefined;
  }
})();

const SESSION = `transcript of ${KEY}`;
/** The index of a Gateway, as OpenClaw 2026.10.2 lays it out: only what is read of it. */
function writeIndex(state: string, ids: readonly string[], session = SESSION): void {
  const folder = join(state, 'agents', 'main', 'agent');
  mkdirSync(folder, { recursive: true });
  const index = new sqlite!.DatabaseSync(join(folder, 'openclaw-agent.sqlite'));
  index.exec(`
    CREATE TABLE session_nodes (session_key TEXT, current_session_id TEXT, archived_at INTEGER);
    CREATE TABLE transcript_event_identities (session_id TEXT, event_id TEXT, seq INTEGER, event_type TEXT);
    CREATE TABLE session_transcript_active_events (session_id TEXT, event_seq INTEGER, active_position INTEGER, message_position INTEGER)`);
  index.prepare('INSERT INTO session_nodes VALUES (?, ?, NULL)').run(KEY, session);
  ids.forEach((id, at) => {
    index.prepare('INSERT INTO transcript_event_identities VALUES (?, ?, ?, ?)').run(session, id, at + 1, 'message');
    index.prepare('INSERT INTO session_transcript_active_events VALUES (?, ?, ?, ?)').run(session, at + 1, at + 1, at + 1);
  });
  index.close();
}

const said = (id: string, role: string, content: string, rawSeq: number) => ({ role, content, timestamp: NOW + rawSeq * 1_000, __openclaw: { id, transcriptPosition: { rawSeq } } });
/** Four messages, a reset, which keeps the last one, and one more. */
const BEFORE = [said('m1', 'user', 'One', 1), said('m2', 'assistant', 'Two', 2), said('m3', 'user', 'Three', 3), said('m4', 'assistant', 'Four', 4)];
const RESET = { role: 'system', content: '', timestamp: NOW + 5_000, __openclaw: { id: 'reset', kind: 'reset', transcriptPosition: { rawSeq: 5 } } };
const AFTER = [said('m6', 'user', 'Six', 6)];

function wasReset(fake: FakeGateway): void {
  fake.row(KEY);
  fake.on['chat.history'] = ({ messageId }) => {
    const all = [...BEFORE, RESET, ...AFTER];
    const at = all.findIndex((row) => row.__openclaw.id === messageId);
    return { sessionKey: KEY, sessionId: SESSION, messages: messageId ? all.slice(Math.max(0, at - 1), at + 2) : [BEFORE[3], RESET, ...AFTER] };
  };
}

describe('the history of a conversation', () => {
  it('is read page by page, each message once', async () => {
    const { claw } = await startClaw((fake) => {
      fake.row(KEY);
      for (let index = 1; index <= 300; index += 1) fake.write(KEY, index % 2 ? 'user' : 'assistant', `Message ${index}`);
    });
    const newest = await claw.page(KEY, {});
    expect(words(newest)).toHaveLength(120);
    const next = await claw.page(KEY, { cursor: newest.cursor });
    const last = await claw.page(KEY, { cursor: next.cursor });
    expect(last.cursor).toBeUndefined();
    expect([...words(last), ...words(next), ...words(newest)]).toEqual(Array.from({ length: 300 }, (_, index) => `Message ${index + 1}`));
  });

  it('takes no place from another conversation, nor one that means nothing any more', async () => {
    const { claw, gateway } = await startClaw((fake) => {
      for (const key of [KEY, 'agent:main:main']) {
        fake.row(key);
        for (let index = 0; index < 130; index += 1) fake.write(key, 'user', `Message ${index}`);
      }
    });
    const { cursor } = await claw.page(KEY, {});
    const asked = gateway.of('chat.history').length;
    await expect(claw.page('agent:main:main', { cursor })).rejects.toThrow('unknown cursor');
    for (const wrong of ['x', '{}', Buffer.from('{"key":1}').toString('base64url'), 'a'.repeat(20_000)]) {
      await expect(claw.page(KEY, { cursor: wrong })).rejects.toThrow('unknown cursor');
    }
    expect(gateway.of('chat.history')).toHaveLength(asked);
    gateway.row(KEY, { sessionId: 'another transcript' });
    await expect(claw.page(KEY, { cursor })).rejects.toThrow('another transcript');
  });

  it.runIf(sqlite)('goes on into what was before a reset', async () => {
    const state = temporaryHome();
    writeIndex(state, ['m1', 'm2', 'm3', 'm4', 'reset', 'm6']);
    const { claw } = await startClaw(wasReset, { state });
    const pages = [await claw.page(KEY, {})];
    while (pages.at(-1)!.cursor && pages.length < 9) pages.push(await claw.page(KEY, { cursor: pages.at(-1)!.cursor }));
    expect(pages.reverse().flatMap(words)).toEqual(['One', 'Two', 'Three', 'Four', 'Session reset', 'Six']);
  });

  it('ends at the reset where there is no index', async () => {
    const { claw } = await startClaw(wasReset);
    const page = await claw.page(KEY, {});
    expect(page.cursor).toBeUndefined();
    // Nothing else holds the message that the reset kept.
    expect(words(page)).toEqual(['Four', 'Session reset', 'Six']);
  });
});

describe('the index of a Gateway', () => {
  const at = { key: KEY, session: SESSION, before: 'm4' };

  it.runIf(sqlite)('names what came before, the newest first', async () => {
    const state = temporaryHome();
    writeIndex(state, ['m1', 'm2', 'm3', 'm4']);
    expect(await previousIds(state, at)).toEqual(['m3', 'm2', 'm1']);
    // Not this transcript, not this conversation, not this message.
    expect(await previousIds(state, { ...at, session: 'older' })).toBeUndefined();
    expect(await previousIds(state, { ...at, key: 'agent:main:other' })).toBeUndefined();
    expect(await previousIds(state, { ...at, before: 'm9' })).toBeUndefined();
    expect(await previousIds(state, { ...at, key: 'agent:../main:x' })).toBeUndefined();
  });

  it('is not there on Node 20, without a file, or in another shape', async () => {
    const state = temporaryHome();
    expect(await previousIds(state, at)).toBeUndefined();
    mkdirSync(join(state, 'agents', 'main', 'agent', 'openclaw-agent.sqlite'), { recursive: true });
    expect(await previousIds(state, at)).toBeUndefined();
    const other = temporaryHome();
    if (sqlite) writeIndex(other, ['m1', 'm4']);
    expect(await previousIds(other, at, () => Promise.reject(new Error('No such built-in module: node:sqlite')))).toBeUndefined();
  });
});
