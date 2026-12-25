import { foldTurnSteps } from '../components/chat/turn-work';
import type { UiMessage } from '../types/chat';
import { preserveLocalTimelineRows, preserveOptimisticAssistantMessage } from './historyMergePolicy';
import { buildLiveRunListData, finishLiveRunPresentation, type StreamSegment } from './liveRunThread';

const START = 1_000;
const FIRST = 'I look at the roof first.';
const GROWING = ['The', 'The roof', 'The roof of the shed', 'The roof of the shed is dry.'];
const WHOLE = GROWING.at(-1)!;

type Extra = Partial<UiMessage>;
const user = (id: string, text: string, extra: Extra = {}): UiMessage => ({ id, role: 'user', text, timestampMs: START, ...extra });
const said = (id: string, text: string, timestampMs = START + 1_000, extra: Extra = {}): UiMessage => ({ id, role: 'assistant', text, timestampMs, ...extra });
const step = (id: string, toolStatus: UiMessage['toolStatus'] = 'success', extra: Extra = {}): UiMessage => ({
  id: `toolcall_${id}`, role: 'tool', text: '', toolName: id.replace(/\d+$/, ''), toolStatus, ...extra,
});
const paragraph = (index: number, text: string, afterToolCount = index, extra: Partial<StreamSegment> = {}): StreamSegment => ({
  id: `stream_segment_${index}`, renderKey: `reply:${START}:${index}`, text, timestampMs: START + 500 + index, afterToolCount, ...extra,
});

const ask = user('ask', 'Is the roof dry?', { idempotencyKey: 'ask' });
const guide = user('guide', 'Only the shed, please.', { timestampMs: START + 5_000 });
const native = (rows: UiMessage[]) => rows.map((row) => ({ ...row, turnId: 'turn' }));

/** What only the phone has: a request to answer, and a notice. */
const approval = (status: NonNullable<UiMessage['approval']>['status']): UiMessage => ({
  id: 'approval_1', role: 'system', text: '', timestampMs: START + 2_000, approval: { kind: 'exec', id: '1', command: 'rm gutter', expiresAtMs: START + 60_000, status },
});
const notice = (extra: Extra = {}): UiMessage => ({ id: 'notice', role: 'system', text: 'Compacted', timestampMs: START + 2_000, ...extra });

const labelOf = (row: UiMessage | StreamSegment) => ('role' in row && row.role === 'tool' ? `#${row.id.slice('toolcall_'.length)}`
  : 'approval' in row && row.approval ? `?${row.approval.status}` : row.text);
const outline = (rows: UiMessage[]) => rows.map(labelOf);
const keyOf = (row: UiMessage | undefined) => row?.renderKey ?? row?.id;
/** Oldest first, as the reader sees it: without the words and steps that fold into the work record. */
const visible = (rows: UiMessage[], live: boolean) => [...foldTurnSteps([...rows].reverse(), live).messages].reverse();

interface Shape {
  history: UiMessage[];
  /** What the phone saw of the run before the words that are being written. */
  paragraphs?: StreamSegment[];
  tools?: UiMessage[];
  /** The rows that must stand on screen after the reply. */
  below?: string[];
  /** How much of the reply the history has. The same words with a step after them are settled. */
  written?: string;
  codex?: true;
}

const seen = { paragraphs: [paragraph(0, FIRST, 0)], tools: [step('read1')] };
/** `exec` is the wrapper of OpenClaw, which no event reports. */
const unreported = [ask, said('h1', FIRST), step('read1'), step('exec1')];

const SHAPES: Record<string, Shape> = {
  'a step that only the history knows': { history: unreported, ...seen },
  'several steps in a row': {
    history: [...unreported, step('read2'), step('exec2'), step('exec3')],
    paragraphs: seen.paragraphs, tools: [step('read1'), step('read2')],
  },
  'a step that still runs': {
    history: [ask, said('h1', FIRST), step('read1', 'running'), step('exec1', 'running')],
    paragraphs: seen.paragraphs, tools: [step('read1', 'running')],
  },
  'commentary the phone missed': { history: [ask, said('h1', FIRST), step('read1'), said('c1', 'The forecast is in.'), step('exec1')], ...seen },
  'commentary the phone heard': {
    history: [ask, said('h1', FIRST), step('read1'), said('c1', 'The forecast is in.'), step('exec1')],
    paragraphs: [...seen.paragraphs, paragraph(1, 'The forecast is in.', 1, { commentaryItemId: 'note' })], tools: seen.tools,
  },
  'a run joined again after a restart': { history: unreported },
  'the beginning of the reply in the history': { history: [ask, said('h1', FIRST), step('read1'), said('h2', 'The')], ...seen, written: 'The' },
  'the beginning of the reply, and a step after it': { history: [...unreported.slice(0, 3), said('h2', 'The'), step('exec1')], ...seen, written: 'The' },
  'a message steered into the turn': { history: native([...unreported.slice(0, 3), guide]), ...seen, codex: true, below: [guide.text] },
  'an approval that waits': { history: [...unreported.slice(0, 3), approval('pending')], ...seen, below: ['?pending'] },
  'an approval that waits, and a step only the history knows': {
    history: [...unreported.slice(0, 3), approval('pending'), step('exec1', 'running')], ...seen, below: ['?pending'],
  },
  'an answered approval, and a step after it': { history: [...unreported.slice(0, 3), approval('allowed'), step('exec1')], ...seen },
  'a notice of this phone': { history: [...unreported, notice()], ...seen, below: ['Compacted'] },
  'a notice of the history': { history: [...unreported, notice({ historyMessageId: 'n1' })], ...seen },
  'a step after the steered message': { history: native([...unreported.slice(0, 3), guide, step('exec1')]), ...seen, codex: true },
};

function frame({ history, paragraphs = [], tools = [], codex }: Shape, text: string | null): UiMessage[] {
  return buildLiveRunListData({
    historyMessages: history, streamSegments: paragraphs, toolMessages: tools, liveStreamText: text,
    liveStreamStartedAt: START, activeRunId: 'run', includePlaceholder: true,
    ...(codex ? { activeTurnId: 'turn', inputMessageId: 'ask' } : {}),
  }).reverse().filter((row) => !row.streaming || row.text);
}

describe('a reply that is being written', () => {
  it.each(Object.entries(SHAPES))('stays on screen and grows: %s', (_name, shape) => {
    const key = `reply:${START}:${shape.paragraphs?.length ?? 0}`;
    for (const text of GROWING.filter((words) => words !== shape.written)) {
      const rows = frame(shape, text);
      const shown = visible(rows, true);
      expect(outline(shown).slice(-1 - (shape.below?.length ?? 0))).toEqual([text, ...(shape.below ?? [])]);
      expect(keyOf(shown.find((row) => row.streaming))).toBe(key);
      // Nothing is lost, and nothing is there twice.
      const told = [...shape.history.filter((row) => row.text !== shape.written), ...(shape.paragraphs ?? [])]
        .map(labelOf);
      expect(outline(rows).sort()).toEqual([...new Set(told), text].sort());
    }
  });

  it('stands behind the steps in the order they were taken', () => {
    expect(outline(frame(SHAPES['several steps in a row']!, 'The roof')))
      .toEqual([ask.text, FIRST, '#read1', '#exec1', '#read2', '#exec2', '#exec3', 'The roof']);
  });

  it('folds once the history shows it whole with a step after it', () => {
    const rows = frame({ ...seen, history: [...unreported.slice(0, 3), said('h2', WHOLE), step('exec1')] }, WHOLE);
    expect(outline(rows)).toEqual([ask.text, FIRST, '#read1', WHOLE, '#exec1']);
    expect(outline(visible(rows, true))).toEqual([ask.text]);
  });

  it('is one row where the history is ahead of it', () => {
    const rows = frame({ ...seen, history: [...unreported, said('h2', WHOLE)] }, 'The roof of the');
    expect(outline(rows)).toEqual([ask.text, FIRST, '#read1', '#exec1', 'The roof of the']);
  });

  it('is not taken for an earlier paragraph that begins with the same letters', () => {
    const rows = frame({ history: [ask, said('h1', 'The forecast is in.'), step('exec1')] }, 'The');
    expect(outline(rows)).toEqual([ask.text, 'The forecast is in.', '#exec1', 'The']);
  });

  it('leaves settled words above a step that follows them', () => {
    const rows = frame({ history: unreported, paragraphs: [...seen.paragraphs, paragraph(1, 'Now the shed.', 1)], tools: [step('read1'), step('read2', 'running')] }, null);
    expect(outline(rows).slice(-2)).toEqual(['#read2', '#exec1']);
    expect(outline(visible(rows, true))).toEqual([ask.text]);
  });
});

describe('a reply that is over', () => {
  const end = (history: UiMessage[], tail: string, cancelled = false) => {
    const rows = finishLiveRunPresentation({ ...seen, segments: seen.paragraphs, tail, runId: 'run', startedAt: START, cancelled });
    return preserveOptimisticAssistantMessage([...history.filter((row) => !rows.some(({ id }) => id === row.id)), ...rows], history);
  };
  const keys = [`reply:${START}:0`, `reply:${START}:1`];
  const replyKeys = (rows: UiMessage[]) => rows.filter((row) => row.role === 'assistant').map(keyOf);

  it.each([['finished', WHOLE, false], ['stopped', 'The roof of', true], ['failed', 'The roof of', false]])(
    '%s: keeps its place and its row until the history has it, and after', (_how, tail, cancelled) => {
      let rows = end(unreported, tail, cancelled);
      const order = [ask.text, FIRST, '#read1', '#exec1', tail];
      expect(outline(rows)).toEqual(order);
      expect(outline(visible(rows, false))).toEqual([ask.text, tail]);
      for (const history of [unreported, [...unreported, said('h2', tail, 9_000)], [...unreported, said('h2', tail, 9_000)]]) {
        rows = preserveOptimisticAssistantMessage(rows, history);
        expect(outline(rows)).toEqual(order);
        expect(replyKeys(rows)).toEqual(keys);
      }
    },
  );

  it.each([['stopped', true], ['failed', false]])('%s while an approval waits: the words stay above it', (_how, cancelled) => {
    const history = [...unreported.slice(0, 3), approval('pending')];
    const order = [ask.text, FIRST, '#read1', 'Now the gutter.', '?pending'];
    const rows = end(history, 'Now the gutter.', cancelled);
    expect(outline(rows)).toEqual(order);
    expect(outline(visible(rows, false))).toEqual([ask.text, 'Now the gutter.', '?pending']);
    // The history never tells the card. It is put back beside its neighbour.
    const again = preserveLocalTimelineRows([...rows].reverse(), preserveOptimisticAssistantMessage(rows, history.slice(0, 3)).reverse()).reverse();
    expect(outline(again)).toEqual(order);
  });

  it('takes the rest of a stopped reply from the history', () => {
    const rows = end([...unreported, said('h2', WHOLE, 9_000)], 'The roof of', true);
    expect(outline(rows)).toEqual([ask.text, FIRST, '#read1', '#exec1', WHOLE]);
    expect(replyKeys(rows)).toEqual(keys);
  });

  it('is not cut off by a history that has only its beginning', () => {
    const partly = [...unreported, said('h2', 'The roof', 9_000)];
    let rows = end(partly, WHOLE);
    for (const history of [partly, partly, [...unreported, said('h2', WHOLE, 9_000)]]) {
      expect(outline(rows)).toEqual([ask.text, FIRST, '#read1', '#exec1', WHOLE]);
      expect(replyKeys(rows)).toEqual(keys);
      rows = preserveOptimisticAssistantMessage(rows, history);
    }
  });
});

/** A run whose steps this phone never saw ends with one flat reply. */
describe('the last words of a run without steps', () => {
  const flat = (text: string, history: UiMessage[], id = 'final_run', at = 9_000) =>
    outline(preserveOptimisticAssistantMessage([ask, said(id, text, at)], history)).slice(1);
  const two = [...unreported.slice(0, 2), step('exec1'), said('h2', 'Now the shed.', 3_000), step('exec2')];

  it('follow a step that the history ends with, and replace nothing before it', () => {
    for (const at of [9_000, 200_000]) {
      expect(flat(WHOLE, unreported, 'final_run', at)).toEqual([FIRST, '#read1', '#exec1', WHOLE]);
      expect(flat(`${FIRST}\n${WHOLE}`, unreported, 'final_run', at)).toEqual([FIRST, '#read1', '#exec1', WHOLE]);
      expect(flat(WHOLE, two, 'final_run', at)).toEqual([FIRST, '#exec1', 'Now the shed.', '#exec2', WHOLE]);
      expect(flat(`${FIRST}\nNow the shed.\n${WHOLE}`, two, 'final_run', at)).toEqual([FIRST, '#exec1', 'Now the shed.', '#exec2', WHOLE]);
    }
  });

  it('are not told twice where a step followed them', () => {
    const known = [FIRST, '#exec1', 'Now the shed.', '#exec2'];
    expect(flat('Now the shed.', two)).toEqual(known);
    expect(flat(`${FIRST}\n\nNow  the shed.`, two)).toEqual(known);
    expect(flat('Now the', two, 'abort_run')).toEqual(known);
  });

  it('do not come back in a later turn', () => {
    const later = [ask, said('h1', FIRST, 200_000), step('exec1')];
    expect(flat(WHOLE, later)).toEqual([FIRST, '#exec1']);
  });

  it('are never the answer to the next question, which came from elsewhere', () => {
    const next = user('next', 'And the gutter?', { timestampMs: 200_000 });
    for (const [history, known] of [
      [two, [FIRST, '#exec1', 'Now the shed.', '#exec2']], [unreported, [FIRST, '#read1', '#exec1']], [[ask], []],
    ] as const) {
      for (const text of ['The roof of the', `${FIRST}\nNow the shed.\nThe roof of the`]) {
        expect(flat(text, [...history, next], 'abort_run')).toEqual([...known, next.text]);
        expect(flat(text, [...history, next, said('h9', 'It is.', 201_000)], 'abort_run', 199_000)).toEqual([...known, next.text, 'It is.']);
      }
    }
  });

  it('stay below their own question where the phone is behind the computer', () => {
    // By the two clocks the question came after the reply.
    expect(flat(WHOLE, unreported, 'final_run', START + 1_000)).toEqual([FIRST, '#read1', '#exec1', WHOLE]);
    expect(flat(WHOLE, [ask], 'final_run', START - 500)).toEqual([WHOLE]);
  });
});
