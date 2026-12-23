import { isTranscriptBoundaryNotice } from '../../chat/agentSystemNotice';
import { isIncomingParticipant } from '../../chat/messageAttribution';
import { originalRunUserIndex, type RunWorkIdentity } from '../../chat/turnIdentity';
import {
  isSystemPrompt,
  opensTurn as rowOpensTurn,
  shapeTurn,
  systemEventOf,
  turnStarts,
  wakesTurn,
  type SystemEvent,
  type TurnRow,
  type TurnShape,
  type TurnStep,
} from '../../chat/turn-model';
import type { UiMessage } from '../../types/chat';

/**
 * One turn of Agent work as the work dock and the receipts see it (tool
 * process design C, owner decision 2026-10-02). The conversation keeps only
 * what was said; a running turn's steps live in the dock above the composer,
 * and a finished turn leaves one receipt under its last reply (owner decision
 * 2026-10-05: never a centred pill).
 *
 * Every function takes `messages` newest-first, as the chat controller keeps them.
 * The rules themselves (turn boundaries, narration folding, failures, system
 * prompts, receipt wording) live in the shared `chat/turn-model.ts`, which the
 * desktop and web client read too.
 */

/**
 * An execution approval asked during a turn. The controller delivers these
 * as system rows carrying `approval` (older caches used tool rows); device
 * pairing requests are not turn work.
 */
function isExecApproval(message: UiMessage): boolean {
  return message.approval !== undefined && message.approval.kind !== 'pair';
}

const rows = new WeakMap<UiMessage, TurnRow>();

/** The shared model's view of a message, cached per message object. */
export function toTurnRow(message: UiMessage): TurnRow {
  const cached = rows.get(message);
  if (cached) return cached;
  const approval = isExecApproval(message);
  const row: TurnRow = {
    id: message.id,
    role: message.role,
    text: message.text,
    timestampMs: message.localSubmittedAtMs ?? message.timestampMs,
    turnId: message.turnId,
    idempotencyKey: message.idempotencyKey,
    boundary: isTranscriptBoundaryNotice(message),
    startsTurn: message.startsTurn,
    pending: message.delivery !== undefined,
    incoming: isIncomingParticipant(message),
    attachments: Boolean(message.imageUris?.length || message.fileAttachments?.length || message.artifactAttachments?.length),
    approval,
    tool: message.role === 'tool' && !message.approval
      ? {
        name: message.toolName ?? '',
        input: message.toolArgs,
        output: message.toolDetail,
        status: message.toolStatus ?? 'unknown',
        callId: /^tool(?:call|result)_(.+)$/.exec(message.id)?.[1],
        summary: message.toolSummary,
        durationMs: message.toolDurationMs,
        startedAtMs: message.toolStartedAt,
        finishedAtMs: message.toolFinishedAt,
      }
      : undefined,
  };
  rows.set(message, row);
  return row;
}

/**
 * A prompt that reached the Agent opens a turn. A queued, sending or held
 * draft has not reached it yet, so it never splits the turn that is running.
 */
export function opensTurn(message: UiMessage): boolean {
  return rowOpensTurn(toTurnRow(message));
}

/** The oldest row of a turn nobody prompted. A prompt stands before its turn's rows; this row is one of them. */
const wakes = (message: UiMessage | undefined) => !!message && wakesTurn(toTurnRow(message));

/**
 * Where turns start, newest-first: prompts that open one (same native
 * execution guides do not; legacy users still do), Agent output nobody
 * prompted, and transcript boundaries.
 */
function workBoundaries(messages: ReadonlyArray<UiMessage>, active?: RunWorkIdentity): boolean[] {
  const oldest = [...messages].reverse().map(toTurnRow);
  const starts = turnStarts(oldest);
  const boundaries = oldest.map((row, index) => starts[index]! || !!row.boundary).reverse();
  if (active) {
    const originalIndex = originalRunUserIndex(messages, active.turnId, active.inputMessageId, active.inputMessageKey);
    for (let index = 0; index < messages.length; index += 1) {
      const message = messages[index]!;
      if (opensTurn(message) && message.turnId === active.turnId && index !== originalIndex
        && !message.idempotencyKey) boundaries[index] = false;
    }
  }
  return boundaries;
}

/** A partial page may supply a run clock, but cannot nominate its first guide as the input. */
export function liveTurnMessages(messages: ReadonlyArray<UiMessage>, active?: RunWorkIdentity): ReadonlyArray<UiMessage> {
  const boundaries = workBoundaries(messages, active);
  let end = 0;
  while (end < messages.length && !boundaries[end]) end += 1;
  if (wakes(messages[end])) end += 1;
  const turn = messages.slice(0, end);
  return active && originalRunUserIndex(messages, active.turnId, active.inputMessageId, active.inputMessageKey) < 0
    ? turn.filter(message => message.turnId === active.turnId) : turn;
}

/** A tool call the turn made. Approval requests ask the user; they are not steps. */
export function isTurnStep(message: UiMessage): boolean {
  return message.role === 'tool' && !message.approval;
}

/** An execution approval of this conversation that still waits for the user. */
export function isPendingExecApproval(message: UiMessage): boolean {
  return isExecApproval(message) && message.approval!.status === 'pending';
}

export function renderKeyOf(message: UiMessage): string {
  return message.renderKey ?? message.id;
}

function validTime(value: number | undefined): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : undefined;
}

export type TurnEntry =
  | Readonly<{ kind: 'step'; message: UiMessage; step?: TurnStep }>
  /** Words the Agent said before a later step, so the process reads against the conversation. */
  | Readonly<{ kind: 'said'; message: UiMessage }>
  | Readonly<{ kind: 'approval'; message: UiMessage }>
  /** A prompt the system wrote, such as OpenClaw carrying on after a Gateway restart. */
  | Readonly<{ kind: 'event'; message: UiMessage; event: SystemEvent }>;

export type TurnWork = Readonly<{
  /** Steps, the Agent's words between them and approvals, oldest first. */
  entries: ReadonlyArray<TurnEntry>;
  /** Tool calls, oldest first. */
  steps: ReadonlyArray<UiMessage>;
  /** The newest step still running: the one the dock names. */
  current?: UiMessage;
  /** Steps running at once. */
  running: number;
  /** When the first step started, for the dock's one-second grace. */
  firstStepAt?: number;
  /** An approval of this turn still waiting for the user. */
  pendingApproval?: UiMessage;
  /** The prompt that opened the turn, when the loaded page holds it: where its timeline starts. */
  prompt?: UiMessage;
  /** A finished turn's newest message (its last reply, else its last step): where its timeline ends. */
  endedAt?: number;
  /** The Agent's latest narration in the turn; it left the conversation for the record. */
  said?: UiMessage;
  /** The shared reading of the turn, for its receipt. */
  shape?: TurnShape;
}>;

export const EMPTY_TURN_WORK: TurnWork = Object.freeze({ entries: [], steps: [], running: 0 });

/** One turn in the shared model's order: its prompt, then everything after it, oldest first. */
function shapeOf(turn: ReadonlyArray<UiMessage>, prompt: UiMessage | undefined, live: boolean) {
  const ordered = prompt ? [prompt, ...[...turn].reverse()] : [...turn].reverse();
  return { ordered, shape: shapeTurn(ordered.map(toTurnRow), 0, ordered.length - 1, live) };
}

/**
 * Builds a turn from its messages, newest first. In the running turn a step
 * whose result is not recorded yet can read `unknown` (Claude Code and Pi
 * history reloads mid-run): when nothing else runs, the newest such legacy
 * step is still working. Explicit unknown state is never execution evidence.
 */
function buildTurnWork(turn: ReadonlyArray<UiMessage>, live = false, prompt?: UiMessage): TurnWork {
  if (turn.length === 0) return EMPTY_TURN_WORK;
  const { ordered, shape } = shapeOf(turn, prompt, live);
  const entries: TurnEntry[] = [];
  let said: UiMessage | undefined;
  let pendingApproval: UiMessage | undefined;
  for (const entry of shape.entries) {
    if (entry.type === 'steps') {
      for (const step of entry.steps) entries.push({ kind: 'step', message: ordered[step.row]!, step });
    } else if (entry.type === 'said') {
      said = ordered[entry.row]!;
      entries.push({ kind: 'said', message: said });
    } else if (entry.type === 'approval') {
      const message = ordered[entry.row]!;
      entries.push({ kind: 'approval', message });
      if (message.approval!.status === 'pending') pendingApproval = message;
    } else if (entry.type === 'event') {
      entries.push({ kind: 'event', message: ordered[entry.row]!, event: entry.event });
    }
  }
  const steps = shape.steps.map((step) => ordered[step.row]!);
  if (steps.length === 0 && !pendingApproval) return EMPTY_TURN_WORK;
  let current: UiMessage | undefined;
  let running = 0;
  let firstStepAt: number | undefined;
  for (const message of steps) {
    if (message.toolStatus === 'running') {
      running += 1;
      current = message;
    }
    const started = validTime(message.toolStartedAt) ?? validTime(message.timestampMs);
    if (started !== undefined) firstStepAt = firstStepAt === undefined ? started : Math.min(firstStepAt, started);
  }
  const newest = steps[steps.length - 1];
  if (live && !current && newest?.toolStatus === 'unknown' && !newest.toolStatusReported) {
    current = newest;
    running = 1;
  }
  const endedAt = live ? undefined : validTime(turn.find(message => !message.delivery)?.timestampMs);
  return { entries, steps, current, running, firstStepAt, pendingApproval, prompt, endedAt, said, shape };
}

/** The prompt that opened the newest turn; a partial page that lacks it has none. */
function liveTurnPrompt(messages: ReadonlyArray<UiMessage>, active?: RunWorkIdentity): UiMessage | undefined {
  if (active && originalRunUserIndex(messages, active.turnId, active.inputMessageId, active.inputMessageKey) < 0) return undefined;
  const end = workBoundaries(messages, active).indexOf(true);
  return end < 0 || !opensTurn(messages[end]!) ? undefined : messages[end];
}

/** The newest turn: everything after the latest prompt the Agent received. */
export function collectLiveTurnWork(messages: ReadonlyArray<UiMessage>, active?: RunWorkIdentity): TurnWork {
  return buildTurnWork(liveTurnMessages(messages, active), true, liveTurnPrompt(messages, active));
}

/**
 * The turn around `anchorKey` (a message render key): from the prompt that
 * opened it to the next prompt. An unknown anchor yields an empty turn.
 */
export function collectTurnWorkAround(messages: ReadonlyArray<UiMessage>, anchorKey: string): TurnWork {
  const anchor = messages.findIndex((message) => renderKeyOf(message) === anchorKey);
  if (anchor < 0) return EMPTY_TURN_WORK;
  const boundaries = workBoundaries(messages);
  let newest = anchor;
  while (newest > 0 && !boundaries[newest - 1]) newest -= 1;
  let oldest = anchor;
  while (oldest < messages.length - 1 && !wakes(messages[oldest]) && (!boundaries[oldest + 1] || wakes(messages[oldest + 1]))) oldest += 1;
  if (wakes(messages[oldest])) return buildTurnWork(messages.slice(newest, oldest + 1));
  const next = messages[oldest + 1];
  const prompt = next && boundaries[oldest + 1] && opensTurn(next) ? next : undefined;
  return buildTurnWork(messages.slice(newest, oldest + 1), false, prompt);
}

export type TurnReceipt = Readonly<{
  /** The turn's tool calls, oldest first. */
  steps: ReadonlyArray<UiMessage>;
  /** The shared reading of the turn: what the receipt says. */
  shape: TurnShape;
}>;

export type FoldedTurns = Readonly<{
  /** Messages the conversation shows, newest first: a turn's steps leave it. */
  messages: ReadonlyArray<UiMessage>;
  /** The receipt under each finished turn's last reply, by that reply's render key. */
  receipts: ReadonlyMap<string, TurnReceipt>;
  /**
   * A finished turn that said nothing at all keeps its receipt in a bubble of
   * its own, standing at its newest step's render key (that step stays in `messages`).
   */
  standalone: ReadonlyMap<string, TurnReceipt>;
}>;

const NO_RECEIPTS: ReadonlyMap<string, TurnReceipt> = new Map();

/**
 * Takes tool steps out of the conversation. A finished turn puts its receipt
 * under its last words, even when they came before its last step; a turn
 * that said nothing keeps the receipt standing where its newest step was.
 * The running turn (`liveTurnOpen`) shows nothing for its steps: the dock does. Approvals
 * and everything said stay where they are.
 */
export function foldTurnSteps(messages: ReadonlyArray<UiMessage>, liveTurnOpen: boolean, active?: RunWorkIdentity): FoldedTurns {
  if (!messages.some(isTurnStep)) return { messages, receipts: NO_RECEIPTS, standalone: NO_RECEIPTS };
  if (liveTurnOpen && active
    && originalRunUserIndex(messages, active.turnId, active.inputMessageId, active.inputMessageKey) < 0) {
    // Without the input, only exact execution-tagged rows belong to its dock.
    // Keep older/unreported work in its own legacy record, never under this run's reply.
    const older = foldTurnSteps(messages.filter(message => message.turnId !== active.turnId), false);
    const retained = new Set(older.messages);
    return { ...older, messages: messages.filter(message => message.turnId === active.turnId
      ? !isTurnStep(message) : retained.has(message)) };
  }
  const shown: UiMessage[] = [];
  const receipts = new Map<string, TurnReceipt>();
  const standalone = new Map<string, TurnReceipt>();
  const boundaries = workBoundaries(messages, liveTurnOpen ? active : undefined);
  let index = 0;
  let newestTurn = true;
  while (index < messages.length) {
    const start = index;
    while (index < messages.length && !boundaries[index]) index += 1;
    const woken = wakes(messages[index]);
    if (woken) index += 1;
    const turn = messages.slice(start, index);
    const next = woken ? undefined : messages[index];
    const prompt = next && opensTurn(next) ? next : undefined;
    const live = newestTurn && liveTurnOpen;
    newestTurn = false;
    const newestStep = turn.find(isTurnStep);
    if (!newestStep) {
      shown.push(...turn);
    } else {
      // Steps and the narration between them leave the conversation for the record.
      const { ordered, shape } = shapeOf(turn, prompt, live);
      const folded = new Set(shape.folded.map((row) => ordered[row]!));
      if (live || shape.anchor >= 0) {
        for (const message of turn) if (!folded.has(message)) shown.push(message);
      } else {
        for (const message of turn) if (!folded.has(message) || message === newestStep) shown.push(message);
      }
      if (!live) {
        const receipt = { steps: shape.steps.map((step) => ordered[step.row]!), shape };
        if (shape.anchor >= 0) receipts.set(renderKeyOf(ordered[shape.anchor]!), receipt);
        else standalone.set(renderKeyOf(newestStep), receipt);
      }
    }
    if (!woken && index < messages.length) {
      shown.push(messages[index]!);
      index += 1;
    }
  }
  return { messages: shown, receipts, standalone };
}

const SYSTEM_EVENT_NOTICE: Record<SystemEvent, string> = {
  'gateway-restart': 'The Agent carried on after the Gateway restarted',
  system: 'System message',
};

const eventNotices = new WeakMap<UiMessage, UiMessage>();

/**
 * OpenClaw writes its own continuation prompts as user rows starting with
 * `[System]` (owner decision 2026-12-14): the conversation shows them as one
 * system line, never as the owner's bubble. The record keeps the original.
 */
export function withSystemEvents(messages: ReadonlyArray<UiMessage>): ReadonlyArray<UiMessage> {
  if (!messages.some(isSystemPrompt)) return messages;
  return messages.map((message) => {
    if (!isSystemPrompt(message)) return message;
    let notice = eventNotices.get(message);
    if (!notice) {
      notice = { ...message, role: 'system', text: SYSTEM_EVENT_NOTICE[systemEventOf(message.text)], delivery: undefined };
      eventNotices.set(message, notice);
    }
    return notice;
  });
}
