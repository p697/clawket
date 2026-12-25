import { describe, expect, it } from 'vitest';

import { gatewayMessageText, OpenClawReplies } from './openclaw-stream';

/** The shapes OpenClaw 2026.10.2 sends, with invented text. */
const KEY = 'agent:main:main';
const message = (text: string) => ({ role: 'assistant', content: [{ type: 'text', text }], timestamp: 1 });
const chat = (runId: string, frame: object) => ({ runId, sessionKey: KEY, seq: 3, state: 'delta', ...frame });
const child = (data: object) => ({ runId: 'child', sessionKey: 'agent:main:subagent:one', stream: 'assistant', data });

/** What the reader sees after each frame. */
const shown = (replies: OpenClawReplies, frames: ReadonlyArray<ReturnType<typeof chat>>) =>
  frames.map((frame) => {
    const reply = replies.chat(frame);
    return typeof reply === 'object' ? reply.text : reply;
  });

describe('chat frames', () => {
  it('takes the whole text of every frame of an older Gateway', () => {
    expect(
      shown(new OpenClawReplies(), [
        chat('a', { message: message('The ') }),
        chat('a', { message: message('The roof') }),
        chat('a', { message: { role: 'assistant', content: 'The roof is dry' } }),
        // Some send both. The message already holds the addition.
        chat('a', { message: message('The roof is dry.'), deltaText: '.' }),
      ]),
    ).toEqual(['The ', 'The roof', 'The roof is dry', 'The roof is dry.']);
  });

  it('adds to the whole text that came first', () => {
    const replies = new OpenClawReplies();
    expect(
      shown(replies, [
        chat('a', { deltaText: 'The ', message: message('The ') }),
        chat('a', { deltaText: 'roof' }),
        chat('a', { deltaText: ' ' }),
        chat('a', { deltaText: 'roof' }),
        chat('a', { deltaText: '' }),
        chat('a', {}),
      ]),
    ).toEqual(['The ', 'The roof', 'The roof ', 'The roof roof', undefined, undefined]);
    expect(replies.isHeadless('a', KEY)).toBe(false);
  });

  it('starts over with a replacement, also an empty one', () => {
    expect(
      shown(new OpenClawReplies(), [
        chat('a', { deltaText: 'Draft', message: message('Draft') }),
        chat('a', { deltaText: 'Answer', replace: true, message: message('Answer') }),
        chat('a', { deltaText: ' one' }),
        chat('a', { deltaText: 'Other', replace: true }),
        chat('a', { deltaText: ' two' }),
        chat('a', { deltaText: '', replace: true, message: message('') }),
        chat('a', { deltaText: '', replace: true }),
        chat('a', { deltaText: 'Last' }),
      ]),
    ).toEqual(['Draft', 'Answer', 'Answer one', 'Other', 'Other two', '', undefined, 'Last']);
  });

  it('keeps runs apart, and forgets one when it ends', () => {
    const replies = new OpenClawReplies();
    expect(
      shown(replies, [
        chat('a', { deltaText: 'One', message: message('One') }),
        chat('b', { deltaText: 'Two', message: message('Two') }),
        chat('a', { deltaText: ' more' }),
        chat('b', { deltaText: ' too' }),
      ]),
    ).toEqual(['One', 'Two', 'One more', 'Two too']);
    replies.end('a');
    expect(replies.isHeadless('a', KEY)).toBe(false);
    expect(shown(replies, [chat('a', { deltaText: ' late' }), chat('b', { deltaText: '.' })])).toEqual([undefined, 'Two too.']);
    expect(replies.isHeadless('a', KEY)).toBe(false);
    expect(shown(replies, [chat('a', { deltaText: 'New', message: message('New') }), chat('a', { deltaText: '.' })])).toEqual(['New', 'New.']);
  });

  it('never passes the middle of a text off as the whole', () => {
    const replies = new OpenClawReplies();
    expect(shown(replies, [chat('a', { deltaText: 'dry.' })])).toEqual(['headless']);
    expect(replies.isHeadless('a', KEY)).toBe(true);
    expect(replies.isHeadless('a', 'agent:main:other')).toBe(false);
    expect(
      shown(replies, [
        chat('a', { deltaText: ' Yes.' }),
        chat('a', { deltaText: ' So.', message: message('The roof is dry. Yes. So.') }),
        chat('a', { deltaText: ' End.' }),
      ]),
    ).toEqual(['headless', 'The roof is dry. Yes. So.', 'The roof is dry. Yes. So. End.']);
    expect(replies.isHeadless('a', KEY)).toBe(false);
  });

  it('trusts no beginning after a jump in the numbers of the connection, or on a new one', () => {
    const replies = new OpenClawReplies();
    const first = chat('a', { deltaText: 'One', message: message('One') });
    replies.follow(7);
    replies.chat(first);
    replies.follow(8);
    replies.follow(undefined);
    expect(shown(replies, [chat('a', { deltaText: ' two' })])).toEqual(['One two']);
    replies.end('b');
    replies.follow(10);
    expect(replies.isHeadless('a', KEY)).toBe(true);
    expect(shown(replies, [chat('a', { deltaText: ' four' }), chat('b', { deltaText: ' late' })])).toEqual(['headless', undefined]);
    replies.chat(first);
    replies.reset();
    // A number to count from is there again only with the first frame.
    replies.follow(1);
    expect(shown(replies, [chat('a', { deltaText: ' two' }), first])).toEqual(['headless', 'One']);
    replies.follow(1);
    expect(shown(replies, [chat('a', { deltaText: ' two' })])).toEqual(['headless']);
  });

  it('remembers a bounded number of runs, the busy ones longest', () => {
    const replies = new OpenClawReplies();
    replies.chat(chat('busy', { message: message('Busy') }));
    for (let index = 0; index < 100; index += 1) {
      replies.chat(chat(`run-${index}`, { message: message('x') }));
      expect(replies.chat(chat('busy', { deltaText: '.' }))).toHaveProperty('text', `Busy${'.'.repeat(index + 1)}`);
    }
    expect(replies.chat(chat('run-0', { deltaText: '.' }))).toBe('headless');
    expect(replies.chat(chat('run-99', { deltaText: '.' }))).toEqual({ text: 'x.' });
  });
});

it('follows the items of a child run without `chat` frames, which each start over', () => {
  const replies = new OpenClawReplies();
  const texts = [
    child({ text: 'Look', delta: 'Look', itemId: 'one' }),
    child({ delta: 'ing', itemId: 'one' }),
    child({ text: 'Found', delta: 'Found', itemId: 'two' }),
    child({ delta: ' it', itemId: 'two' }),
    child({ delta: 'Lost', replace: true, itemId: 'two' }),
    child({ delta: ' it', itemId: 'three' }),
    child({ mediaUrls: ['https://example.com/cat.png'] }),
    child({ text: 'Older Gateways send every text whole' }),
  ].map((frame) => {
    const reply = replies.agent(frame);
    return typeof reply === 'object' ? reply.text : reply;
  });
  expect(texts).toEqual([
    'Look', 'Looking', 'Found', 'Found it', 'Lost', 'headless', undefined, 'Older Gateways send every text whole',
  ]);
  // An item is not the beginning of the whole run.
  expect(replies.chat({ ...chat('child', { deltaText: '!' }), sessionKey: 'agent:main:subagent:one' })).toBe('headless');
});

it('takes only the text of the whole run when a child run tells both', () => {
  const replies = new OpenClawReplies();
  const whole = (frame: object) => replies.chat({ ...chat('child', frame), sessionKey: 'agent:main:subagent:one' });
  const item = (data: object) => replies.agent(child(data));
  expect([
    item({ text: 'Look', delta: 'Look', itemId: 'one' }),
    whole({ deltaText: 'Look', message: message('Look') }),
    item({ delta: 'ing', itemId: 'one' }),
    whole({ deltaText: 'ing' }),
    item({ text: 'Found', delta: 'Found', itemId: 'two' }),
    whole({ deltaText: '\n\nFound' }),
    item({ delta: ' it', itemId: 'two' }),
    whole({ deltaText: ' it' }),
  ].map((reply) => typeof reply === 'object' ? reply.text : reply)).toEqual([
    'Look', 'Look', undefined, 'Looking', undefined, 'Looking\n\nFound', undefined, 'Looking\n\nFound it',
  ]);
  replies.follow(1);
  replies.follow(3);
  expect(whole({ deltaText: ' here' })).toBe('headless');
  expect(item({ text: 'Found it here', itemId: 'two' })).toBeUndefined();
});

it('shows a text whole or not at all, whatever a connection misses', () => {
  let seed = 7;
  const random = (below: number) => (seed = (seed * 48271) % 2147483647) % below;
  let whole = 0;
  let headless = 0;
  for (let round = 0; round < 400; round += 1) {
    const replies = new OpenClawReplies();
    const texts = ['', ''];
    // What the Gateway knows to have reached this connection. It sends whole texts after what it dropped
    // itself, but does not notice when the way to the phone loses a frame.
    const told = [round % 3 === 0, false];
    for (let step = 0, seq = 1; step < 40; step += 1, seq += 1) {
      const run = random(2);
      const replace = random(9) === 0;
      const added = `${step} `;
      texts[run] = replace ? added : texts[run] + added;
      const snapshot = replace || !told[run];
      const frame = chat(`run-${run}`, { deltaText: added, ...(replace && { replace }), ...(snapshot && { message: message(texts[run]!) }) });
      told[run] = true;
      if (random(12) === 0) {
        if (random(2)) told[run] = false;
        continue;
      }
      replies.follow(seq);
      const reply = replies.chat(frame);
      if (reply === 'headless') headless += 1;
      else {
        expect(reply).toEqual({ text: texts[run] });
        whole += 1;
      }
    }
  }
  expect(Math.min(whole, headless)).toBeGreaterThan(1000);
  console.log(`${whole} texts were whole, ${headless} additions were held back`);
});

it('reads the text of a Gateway message', () => {
  expect(gatewayMessageText({ content: 'plain' })).toBe('plain');
  expect(gatewayMessageText({ content: [{ type: 'text', text: 'a' }, { type: 'thinking', text: 'b' }, null, { type: 'text' }, { type: 'text', text: 'c' }] })).toBe('ac');
  for (const nothing of [undefined, null, 'text', { content: 3 }, {}]) expect(gatewayMessageText(nothing)).toBe('');
});
