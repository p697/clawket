import type { HistoryMessage } from './model';
import {
  describeStep,
  formatElapsedClock,
  formatReceipt,
  formatSpan,
  neutralLabel,
  shapeTurns,
  spokenText as spoken_,
  stepsPhrase as phrase_,
  systemEventLabel,
  textOf,
  type TurnKind,
  type TurnRow,
  type TurnShape,
  type TurnStep,
} from '../../mobile/src/chat/turn-model';
import { t } from './copy';

/*
 * One turn of Agent work (owner decision 2026-12-14). The rules live in the
 * phone's shared `chat/turn-model.ts`; this file maps desktop history rows to
 * it and keeps the record panel's identities. Pure and testable.
 */

export { textOf };
export type Kind = TurnKind;

export type Step = Omit<TurnStep, 'neutral'> & {
  message: HistoryMessage;
  /** A non-zero exit that is an ordinary answer, such as grep finding nothing. */
  neutral?: string;
};

export type Entry =
  | { type: 'prompt'; row: number }
  | { type: 'said'; row: number }
  | { type: 'event'; row: number; label: string }
  | { type: 'steps'; steps: Step[] };

export type Turn = {
  /** Every identity a member row is known by, so a record survives live-to-history swaps. */
  ids: string[];
  key: string;
  first: number;
  last: number;
  prompt?: number;
  entries: Entry[];
  steps: Step[];
  /** Rows the conversation no longer shows: steps and narration. */
  folded: number[];
  /** The row the receipt follows, or -1 when the turn said nothing and the receipt stands alone. */
  anchor: number;
  live: boolean;
  failed: number;
  startedAt?: number;
  endedAt?: number;
  shape: TurnShape;
};

const SYSTEM_PREFIX = /^\s*\[System\]\s*/;

/** OpenClaw writes its own continuation prompts as user rows (formatSystemTurnPrompt). */
export function systemPrompt(m: Pick<HistoryMessage, 'role' | 'text'>) {
  return m.role === 'user' && SYSTEM_PREFIX.test(m.text);
}

// What a row says to the reader, without Codex app directives.
export const spokenText = (m: HistoryMessage | undefined) => spoken_(m);

export function rowOf(m: HistoryMessage): TurnRow {
  return {
    id: m.id,
    role: m.role,
    text: m.text,
    timestampMs: m.timestampMs,
    turnId: m.turnId,
    idempotencyKey: m.idempotencyKey,
    boundary: !!m.boundary,
    attachments: !!m.attachments?.length,
    narration: m.role === 'system' && m.id.startsWith('comment-'),
    tool: m.role === 'tool' && m.tool
      ? {
          name: m.tool.name,
          input: m.tool.input,
          output: m.tool.output,
          status: m.tool.status,
          callId: m.tool.callId,
          summary: m.tool.summary,
          durationMs: m.tool.durationMs,
          startedAtMs: m.tool.startedAtMs,
          finishedAtMs: m.tool.finishedAtMs,
        }
      : undefined,
  };
}

const stepOf = (all: HistoryMessage[], s: TurnStep): Step => ({
  ...s,
  message: all[s.row],
  neutral: s.neutral ? neutralLabel(s.neutral, t) : undefined,
});

export function describe(message: HistoryMessage, row: number): Step {
  const all: HistoryMessage[] = [];
  all[row] = message;
  return stepOf(all, describeStep(rowOf(message).tool!, row));
}

/**
 * Builds turns from a chronological timeline. `live` marks the newest turn as
 * still running: it gets no receipt, the live bar speaks for it.
 */
export function buildTurns(all: HistoryMessage[], live: boolean): Turn[] {
  return shapeTurns(all.map(rowOf), live).map((shape) => {
    const steps = new Map(shape.steps.map((s) => [s.row, stepOf(all, s)]));
    const ids = new Set<string>();
    for (let i = shape.first; i <= shape.last; i++) {
      const m = all[i];
      ids.add(m.id);
      if (m.idempotencyKey) ids.add('key:' + m.idempotencyKey);
      if (m.tool?.callId) ids.add('call:' + m.tool.callId);
    }
    const p = shape.prompt !== undefined ? all[shape.prompt] : undefined;
    const firstStep = shape.steps[0] ? all[shape.steps[0].row] : undefined;
    const entries: Entry[] = [];
    for (const e of shape.entries) {
      if (e.type === 'steps') entries.push({ type: 'steps', steps: e.steps.map((s) => steps.get(s.row)!) });
      else if (e.type === 'event') entries.push({ type: 'event', row: e.row, label: systemEventLabel(e.event, t) });
      else if (e.type === 'prompt' || e.type === 'said') entries.push(e);
    }
    return {
      ids: [...ids],
      key:
        (p && (p.idempotencyKey ? 'key:' + p.idempotencyKey : p.id)) ||
        (firstStep?.tool?.callId ? 'call:' + firstStep.tool.callId : all[shape.first].id),
      first: shape.first,
      last: shape.last,
      prompt: shape.prompt,
      entries,
      steps: [...steps.values()],
      folded: [...shape.folded],
      anchor: shape.anchor,
      live: shape.live,
      failed: shape.failed,
      startedAt: shape.startedAt,
      endedAt: shape.endedAt,
      shape,
    };
  });
}

/** Follows a record across page loads and live-to-history swaps. */
export function findTurn(turns: Turn[], pin: ReadonlySet<string>) {
  return turns.find((turn) => turn.ids.some((id) => pin.has(id)));
}

export const VERB: Record<Kind, string> = {
  command: '运行',
  read: '读取',
  edit: '修改',
  search: '搜索',
  web: '联网',
  memory: '记忆',
  schedule: '定时',
  message: '发送',
  plan: '计划',
  agent: '子任务',
  mcp: '扩展',
  question: '提问',
  other: '工具',
};

/** "跑了 41 条命令，改了 3 个文件": verb first, edits lead, two kinds at most. */
export const stepsPhrase = (steps: Step[]) => phrase_(steps, t);

export const spoken = (ms: number) => formatSpan(ms, t);

export const clock = formatElapsedClock;

export function stepTime(ms?: number) {
  if (ms === undefined || !Number.isFinite(ms) || ms < 0) return '';
  if (ms < 60000) return t('{{count}} s', { count: Math.max(0.1, Math.round(ms / 100) / 10) });
  return spoken(ms);
}

/** The receipt's one line; failures are named apart. */
export function receipt(turn: Turn, earlier = false) {
  return formatReceipt(turn.shape, t, earlier);
}

/** Phases split at the Agent's own words; the phrase names what each did. */
export function phases(turn: Turn) {
  return turn.entries.filter((e): e is Extract<Entry, { type: 'steps' }> => e.type === 'steps');
}

export function groupKey(steps: Step[]) {
  const s = steps[0];
  return s ? (s.message.tool?.callId ? 'call:' + s.message.tool.callId : s.message.id) : '';
}

export function groupSpan(steps: Step[]) {
  const times = steps
    .flatMap((s) => [s.message.tool?.startedAtMs ?? s.message.timestampMs, s.message.tool?.finishedAtMs])
    .filter((t): t is number => typeof t === 'number' && t > 0);
  const span = times.length > 1 ? Math.max(...times) - Math.min(...times) : 0;
  if (span >= 1000) return span;
  const summed = steps.reduce((sum, s) => sum + (s.durationMs ?? 0), 0);
  return summed >= 1000 ? summed : undefined;
}
