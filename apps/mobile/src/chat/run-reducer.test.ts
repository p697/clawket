import type { UiMessage } from '../types/chat';
import { mergeToolUpdate, reduceLiveRun, settleLiveTail, trackRun, type LiveRun, type LiveRunContext } from './run-reducer';
import type { SessionRunState } from './sessionRunState';
import type { AdapterChatUpdate } from './useAdapterChatEvents';

const KEY = 'agent:main:main';
const idle: LiveRun = { segments: [], tools: [], tail: null, tailAt: null, commentaryItemId: null };
const context: LiveRunContext = { runId: 'run-1', startedAt: 1_000, datesParagraphs: false, now: 5_000 };
const run = { sessionKey: KEY, runId: 'run-1', activeRunId: 'run-1', isSending: true as const };

type Update = Parameters<typeof reduceLiveRun>[1];
const say = (text: string, textMode?: 'snapshot' | 'delta', timestampMs?: number) =>
  ({ ...run, type: 'agent_message_chunk', text, textMode, timestampMs, visible: true }) as Update;
const comment = (itemId: string, text: string): Update => ({ ...run, type: 'agent_commentary_chunk', itemId, text });
const step = (id: string, toolStatus: UiMessage['toolStatus'] = 'running'): UiMessage =>
  ({ id, role: 'tool', text: '', toolName: 'exec', toolStatus });
const tool = (id: string) => ({ ...run, type: 'tool_call', message: step(id) }) as Update;
const toolDone = (id: string) => ({ ...run, type: 'tool_call_update', message: step(id, 'success') }) as Update;
const play = (updates: Update[], start = idle, at = context) => updates.reduce((live, update) => reduceLiveRun(live, update, at), start);
/** What the reader sees, top to bottom: finished paragraphs with their place among the steps, then the growing one. */
const shown = (live: LiveRun) => [
  ...live.segments.map(({ text, afterToolCount }) => `${afterToolCount}:${text}`), ...(live.tail === null ? [] : [`>${live.tail}`]),
];

describe('the text of a run', () => {
  it.each([
    ['deltas keep repeated words', [say('ha', 'delta'), say('ha', 'delta')], ['>haha']],
    ['a snapshot replaces', [say('Hel', 'snapshot'), say('Hello', 'snapshot')], ['>Hello']],
    ['without a mode a longer text replaces and a piece is added', [say('He'), say('Hello'), say(' you')], ['>Hello you']],
    ['a step ends the paragraph', [say('First', 'delta'), tool('a'), say('Second', 'delta')], ['0:First', '>Second']],
    ['a snapshot of the whole run shows only what follows the step', [say('First', 'snapshot'), tool('a'), say('First\n\nSecond', 'snapshot')], ['0:First', '>Second']],
    ['each commentary item is a paragraph', [comment('x', 'Look'), comment('x', 'Looking'), comment('y', 'Next')], ['0:Looking', '>Next']],
    ['reply text ends a commentary paragraph', [comment('x', 'Looking'), say('Done', 'delta')], ['0:Looking', '>Done']],
    ['reply text that turns out to be commentary goes on in place', [say('Loo', 'delta'), comment('x', 'Looking')], ['>Looking']],
    ['a late refresh changes the paragraph that shows it', [comment('x', 'Look'), tool('a'), comment('x', 'Looking around')], ['0:Looking around']],
  ] as Array<[string, Update[], string[]]>)('%s', (_name, updates, expected) => {
    expect(shown(play(updates))).toEqual(expected);
  });

  it('returns the same object when an update shows nothing new', () => {
    const live = play([comment('x', 'Looking'), tool('a'), comment('y', 'Next')]);
    const same = [comment('x', 'Look'), comment('x', 'Looking'), comment('y', 'Next'), comment('z', '  '), tool('a'), say('', 'snapshot')];
    expect(same.map(update => reduceLiveRun(live, update, context) === live)).toEqual(same.map(() => true));
  });

  it('never changes the state it was given', () => {
    const live = play([say('First', 'delta'), tool('a')]);
    const before = JSON.stringify(live);
    play([say('Second', 'delta'), toolDone('a'), comment('x', 'Note'), tool('b')], live);
    expect(JSON.stringify(live)).toBe(before);
  });

  it('dates a paragraph by the first text the Agent dated, only where it does so', () => {
    const dated = { ...context, datesParagraphs: true };
    const live = play([say('One', 'delta', 2_000), say(' two', 'delta', 3_000)], idle, dated);
    expect(live.tailAt).toBe(2_000);
    expect(reduceLiveRun(live, tool('a'), dated).segments[0]).toMatchObject({ timestampMs: 2_000, id: 'stream_segment_2000_0' });
    expect(play([say('One', 'delta', -1)], idle, dated).tailAt).toBe(5_000);
    expect(play([say(' ', 'delta', 2_000)], idle, dated).tailAt).toBeNull();
    expect(play([say('One', 'delta', 2_000)]).tailAt).toBeNull();
  });
});

describe('the steps of a run', () => {
  it('adds a step once and settles it in place', () => {
    const live = play([tool('a'), tool('b'), tool('a'), toolDone('a')]);
    expect(live.tools.map(({ id, toolStatus }) => [id, toolStatus])).toEqual([['a', 'success'], ['b', 'running']]);
  });

  it('prefers the run time of the producer to one between two clocks', () => {
    const started = { ...step('a'), toolStartedAt: 1_000 };
    const finished = { ...step('a', 'success'), toolName: undefined, toolFinishedAt: 4_000 };
    expect(mergeToolUpdate(started, finished)).toMatchObject({ toolName: 'exec', toolDurationMs: 3_000, toolStatus: 'success' });
    expect(mergeToolUpdate(started, { ...finished, toolDurationMs: 7 }).toolDurationMs).toBe(7);
    expect(mergeToolUpdate({ ...started, toolStartedAt: 9_000 }, finished).toolDurationMs).toBe(0);
    expect(mergeToolUpdate(undefined, finished)).toMatchObject({ toolName: 'tool', toolDurationMs: undefined });
  });

  it('completes an empty tail as nothing', () => {
    expect(settleLiveTail(idle, context)).toBe(idle);
    expect(settleLiveTail({ ...idle, tail: ' ', commentaryItemId: 'x' }, context)).toEqual({ ...idle, tail: ' ' });
  });
});

describe('which run a conversation has', () => {
  type Tracked = Parameters<typeof trackRun>[1];
  const track = (runs: Map<string, SessionRunState>, update: Partial<AdapterChatUpdate>, now = 5_000) =>
    trackRun(runs, { ...run, ...update } as Tracked, { datesParagraphs: false, now });

  it('follows it from start to end, also off screen', () => {
    const runs = new Map<string, SessionRunState>();
    track(runs, { type: 'run_started' }, 1_000);
    track(runs, { type: 'agent_message_chunk', text: 'Hel', textMode: 'delta' } as Partial<AdapterChatUpdate>, 2_000);
    track(runs, { type: 'agent_message_chunk', text: 'lo', textMode: 'delta' } as Partial<AdapterChatUpdate>, 3_000);
    expect(runs.get(KEY)).toMatchObject({ runId: 'run-1', streamText: 'Hello', startedAt: 1_000 });
    // The end of an earlier run is not the end of this one.
    track(runs, { type: 'run_finished', runId: 'run-0' } as Partial<AdapterChatUpdate>);
    expect(runs.has(KEY)).toBe(true);
    track(runs, { type: 'run_finished' } as Partial<AdapterChatUpdate>);
    expect(runs.has(KEY)).toBe(false);
  });

  it('starts over with another run and says when the identity became known', () => {
    const runs = new Map<string, SessionRunState>();
    track(runs, { type: 'agent_message_chunk', text: 'Old', textMode: 'delta' } as Partial<AdapterChatUpdate>);
    expect(track(runs, { type: 'run_started', runId: 'run-2' })).toBe(false);
    expect(runs.get(KEY)).toMatchObject({ runId: 'run-2', streamText: null });
    const identity = { type: 'run_started', runId: 'run-2', turnId: 'turn-2', inputMessageId: 'input-2' } as Partial<AdapterChatUpdate>;
    expect([track(runs, identity), track(runs, identity)]).toEqual([true, false]);
    expect(runs.get(KEY)).toMatchObject({ turnId: 'turn-2', inputMessageId: 'input-2' });
  });
});
