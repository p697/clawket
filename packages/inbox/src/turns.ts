/* From one page of a history to the turns a conversation shows. */
import type { ChatMessage } from '@clawket/agent-protocol';
import { agentFace } from './agents';
import { readRows, type Row } from './history-rows';
import { innerKey } from './key';
import type { Text } from './say';
import { carried, shownBy, withFiles, type Desk, type Shown } from './turn-files';
import {
  isSystemPrompt,
  receiptOf,
  sameWords,
  segmentTurns,
  shapeTurn,
  type TurnRow,
  type TurnShape,
  type TurnStep,
  type TurnTool,
} from './turn-model';
import type { AgentId, Img, Live, Receipt, Said, Step, Turn, WorkEntry } from './types';

export interface ReadOptions {
  agent: AgentId;
  /** The Agent is at work, or waits for an answer, on the newest turn. */
  live?: boolean;
  /** The run in progress. A client shows its text below the newest turn. */
  writing?: Pick<Live, 'text' | 'startedAt'>;
  /** An older page exists. The page's first turn may have begun there. */
  older?: boolean;
  /** Pictures and files of a message, under refs of this source. */
  files?: (message: ChatMessage) => Img[] | undefined;
  /** Only where the Agent's own files can be opened. */
  desk?: Desk;
  /**
   * Browser tools in words of their own: one call may be several steps, or none worth showing. Undefined for
   * every other tool. The engine knows the names, this package does not.
   */
  browser?: (tool: TurnTool, running: boolean) => Step[] | undefined;
}

export interface HistoryPage {
  turns: Turn[];
  /** Ids of the messages that no turn shows. Every other message stands in exactly one place. */
  skipped: string[];
}

const LONGEST_DETAIL = 400;

/** Agents that start a sub-agent name its conversation in the result of the call. */
function childOf(agent: AgentId, step: TurnStep, output: unknown): string | undefined {
  if (step.kind !== 'agent') return undefined;
  let result = output;
  if (typeof result === 'string') {
    try {
      result = JSON.parse(result);
    } catch {
      return undefined;
    }
  }
  const session = (result as { childSessionKey?: unknown } | null | undefined)?.childSessionKey;
  return typeof session === 'string' && session ? innerKey(agent, session) : undefined;
}

export function stepOf(agent: AgentId, step: TurnStep, output: unknown, live: boolean): Step {
  const title: Text = step.title ?? { say: `step.${step.kind}` };
  const detail = (step.target ?? step.files[0]?.split(/[\\/]/).pop())?.slice(0, LONGEST_DETAIL);
  const child = childOf(agent, step, output);
  return {
    title,
    kind: step.kind,
    ...(detail && detail !== title ? { detail } : {}),
    ...(step.status === 'error' ? { failed: true } : {}),
    ...(live && step.status === 'running' ? { running: true } : {}),
    ...(step.durationMs ? { ms: step.durationMs } : {}),
    ...(child ? { child } : {}),
  };
}

/** Counts browser steps as they are shown, not as the tool calls they came from. */
function counted(shape: TurnShape, browser: ReadonlyArray<Step[] | undefined>): TurnShape {
  if (!browser.some(Boolean)) return shape;
  return {
    ...shape,
    steps: shape.steps.flatMap(
      (step, index) => browser[index]?.map(() => ({ ...step, kind: 'browser' as const, files: [] })) ?? [step],
    ),
    failed: shape.steps.filter((step, index) => step.status === 'error' && browser[index]?.length !== 0).length,
  };
}

/** Someone else in a group. The user's own words in the same group carry `sentLocally`. */
function authorOf({ attribution, sentLocally }: ChatMessage): Text | undefined {
  if (!attribution?.sender || sentLocally) return undefined;
  return attribution.sender.name || attribution.sender.username || { say: 'name.colleague' };
}

class Reader {
  constructor(
    private readonly rows: readonly Row[],
    private readonly options: ReadOptions,
  ) {}

  private filesOf(message: ChatMessage): Img[] | undefined {
    const files = this.options.files?.(message);
    return files?.length ? files : undefined;
  }

  private me({ message, text, timestampMs, idempotencyKey }: Row): Turn['me'] {
    const files = this.filesOf(message);
    const from = authorOf(message);
    return {
      text,
      ...(timestampMs === undefined ? {} : { at: timestampMs }),
      ...(files ? { files } : {}),
      ...(idempotencyKey ? { nonce: idempotencyKey } : {}),
      ...(from ? { from } : {}),
    };
  }

  private said({ id, message, text, timestampMs, gift, failure }: Row, shown: Shown): Said {
    const { desk } = this.options;
    const base = { id, ...(timestampMs === undefined ? {} : { at: timestampMs }) };
    if (failure) return { ...base, text: '', failed: failure };
    if (gift) return { ...base, ...withFiles(gift.text, gift.files, desk!), gave: true };
    if (desk) return { ...base, ...withFiles(text, this.filesOf(carried(message)), desk, shown) };
    const files = this.filesOf(message);
    return { ...base, text, ...(files ? { files } : {}) };
  }

  /** The words and steps that led to the reply, in order. */
  private entries(shape: TurnShape, browser: ReadonlyArray<Step[] | undefined>): WorkEntry[] {
    const { agent } = this.options;
    const own = new Map(shape.steps.map((step, index) => [step, browser[index]]));
    return shape.entries.flatMap((entry): WorkEntry[] => {
      if (entry.type === 'steps') {
        const steps = entry.steps.flatMap(
          (step) => own.get(step) ?? [stepOf(agent, step, this.rows[step.row]!.tool?.output, shape.live)],
        );
        return steps.length ? [{ steps }] : [];
      }
      if (entry.type === 'event') {
        // OpenClaw's own prompt is nobody's words. A summary the Agent wrote is.
        const row = this.rows[entry.row]!;
        return [isSystemPrompt(row) ? { event: entry.event } : { say: row.text }];
      }
      return entry.type === 'said' && shape.folded.includes(entry.row) ? [{ say: this.rows[entry.row]!.text }] : [];
    });
  }

  /** Returns the rows that stay out of it as well. */
  turn(first: number, last: number, live: boolean, note: Text | undefined): { turn: Turn; hidden: Row[] } {
    const { browser, older } = this.options;
    const shape = shapeTurn(this.rows, first, last, live);
    const own = shape.steps.map((step) => browser?.(this.rows[step.row]!.tool!, live));
    const told = this.told(shape);
    const hidden = live ? this.beingWritten(told) : [];
    const said = told.filter((row) => !hidden.includes(row));
    const shown = shownBy(said.flatMap((row) => row.gift ?? []));
    const entries = this.entries(shape, own);
    const receipt: Receipt = receiptOf(counted(shape, own), first === 0 && !!older);
    const prompt = shape.prompt === undefined ? undefined : this.rows[shape.prompt];
    const turn = {
      id: (prompt ?? this.rows[first]!).id,
      ...(prompt ? { me: this.me(prompt) } : {}),
      ...(note ? { note } : {}),
      reply: said.map((row) => this.said(row, shown)),
      ...(entries.length ? { work: { receipt, entries } } : {}),
    };
    return { turn, hidden };
  }

  /**
   * The history can already hold what is still being written, in part or further than the run has come. Those
   * rows are left to the run, so that nothing stands there twice.
   */
  private beingWritten(told: readonly Row[]): Row[] {
    const { startedAt = 0, text: written = '' } = this.options.writing ?? {};
    let rest = written.trim();
    return told.filter(({ attachments, text, timestampMs }) => {
      // Older rows are the reply before this run, whose prompt is not in the history yet.
      if (attachments || timestampMs === undefined || timestampMs < startedAt || !sameWords(text, rest)) return false;
      rest = rest.slice(text.trim().length).trimStart();
      return true;
    });
  }

  /**
   * OpenClaw also works on its own. What it did then is not the user's business: no work record, no failure. What
   * it had to say is a message like any other. Returns the rows that stay out of it as well.
   */
  heartbeat(first: number, last: number): { turn?: Turn; hidden: Row[] } {
    const said = this.told(shapeTurn(this.rows, first, last, false)).filter((row) => !row.failure);
    const shown = shownBy(said.flatMap((row) => row.gift ?? []));
    return {
      ...(said.length ? { turn: { id: said[0]!.id, reply: said.map((row) => this.said(row, shown)) } } : {}),
      hidden: this.rows.slice(first, last + 1).filter((row) => !said.includes(row)),
    };
  }

  /** The rows that stay in the conversation: replies, files and what ended the turn. */
  private told(shape: TurnShape): Row[] {
    return this.rows
      .slice(shape.first, shape.last + 1)
      .filter((row, index) => !shape.folded.includes(shape.first + index) && (row.role === 'assistant' || !!row.failure));
  }
}

export function toTurns(messages: readonly ChatMessage[], options: ReadOptions): HistoryPage {
  const { rows, notes, heartbeats, skipped } = readRows(messages, agentFace(options.agent).name, options.desk);
  const reader = new Reader(rows, options);
  const turns = segmentTurns(rows).flatMap(([first, last]): Turn[] => {
    if (heartbeats.has(first)) {
      const { turn, hidden } = reader.heartbeat(first, last);
      skipped.push(...hidden.map((row) => row.id));
      return turn ? [turn] : [];
    }
    const note = [...notes].filter(([row]) => row >= first && row <= last).at(-1)?.[1];
    const { turn, hidden } = reader.turn(first, last, !!options.live && last === rows.length - 1, note);
    skipped.push(...hidden.map((row) => row.id));
    return [turn];
  });
  return { turns, skipped };
}
