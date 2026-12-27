import type { FromHost, Up } from '@clawket/inbox';
import type { VoiceClient } from '../chat/voice-session';
import { pageVoice } from './voice';

jest.mock('../chat/voice-session', () => ({}));
jest.mock('./pages', () => ({}));

function setup() {
  let client!: () => VoiceClient;
  const sent: FromHost[] = [];
  let allowed = true;
  let time = 1_000;
  let active = false;
  const page = pageVoice(() => ({
    send: (m) => sent.push(m),
    resolve: (key) => allowed && key !== 'locked' ? 'scope:' + key : undefined,
    t: key => key,
  }), (read) => {
    client = read;
    return {
      supported: true, attach: () => () => {}, busy: () => active,
      refresh: () => client().recovery(0), suspend: stop, cancelVoiceInput: stop,
      stopVoiceInput: () => client().phase('transcribing'), startVoiceInput: implStart,
      toggleVoiceInput: () => {}, recoverVoiceInput: () => {},
    };
  }, () => time);
  function receive(message: Omit<Up, 'v' | 'run'> & Record<string, unknown>) {
    return page.receive({ v: 1, run: 'run', ...message } as Up);
  }
  function begin(key = 'one') {
    receive({ t: 'painted', what: 'start' });
    receive({ t: 'voice/start', key, at: 2 });
  }
  return { page, receive, sent, begin, read: () => client(), tick: (ms: number) => { time += ms; },
    revoke: () => { allowed = false; page.recheck(); } };
  function stop() { active = false; client().phase('idle'); client().recovery(0); }
  function implStart() { active = true; client().phase('listening'); }
}

it('sends only the new text for the page to insert and limits the level meter to once per 80 ms', () => {
  const { begin, read, tick, sent } = setup();
  begin();
  read().level(0.2);
  tick(79);
  read().level(0.3);
  tick(1);
  read().level(0.5);
  expect(sent.filter(m => m.t === 'voice' && m.level !== undefined)).toEqual([
    { t: 'voice', key: 'one', state: 'on', level: 0.2, ms: 0 },
    { t: 'voice', key: 'one', state: 'on', level: 0.5, ms: 80 },
  ]);
  read().transcript('old draft', 'words', true);
  expect(sent.at(-1)).toEqual({ t: 'voice', state: 'done', key: 'one', text: 'words', send: true });
});

it('never sends after a reload and never redirects another recording into a new conversation', () => {
  const { begin, read, sent, page, receive } = setup();
  begin();
  receive({ t: 'voice/start', key: 'two', at: 1 });
  expect(sent.at(-1)).toMatchObject({ key: 'two', state: 'failed' });
  page.reset();
  expect(read().transcript('', 'waiting', true)).toBe(false);
  receive({ t: 'painted', what: 'live' });
  expect(sent.at(-1)).toMatchObject({ key: 'one', state: 'on' });
  read().transcript('', 'waiting', true);
  expect(sent.at(-1)).toMatchObject({ key: 'one', state: 'done', send: false, text: 'waiting' });
});

it('stops before switching recipients, on cancellation and on a loss of access', () => {
  const { begin, receive, sent, revoke } = setup();
  begin();
  receive({ t: 'nav', view: 'conv', key: 'two', modal: false, depth: 1 });
  expect(sent.at(-1)).toMatchObject({ key: 'one', state: 'failed' });
  begin('two');
  receive({ t: 'voice/cancel' });
  expect(sent.at(-1)).toMatchObject({ key: 'two', state: 'failed' });
  begin('locked');
  expect(sent.at(-1)).toMatchObject({ key: 'locked', state: 'failed' });
  begin('three');
  revoke();
  expect(sent.at(-1)).toMatchObject({ key: 'three', state: 'failed' });
});
