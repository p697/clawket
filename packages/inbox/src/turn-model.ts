import { stripAppDirectives } from './app-directives';
import {
  isQuestionTool,
  resolveToolDetail,
  resolveToolTitle,
  toolCategory,
  unwrapShellCommand,
  unwrapToolCall,
} from './tool-display';
import type { Receipt, SystemEvent, TurnKind } from './types';

/*
 * One turn of Agent work, as every client reads it (root AGENTS.md,
 * Cross-Client Consistency Rule; owner decisions 2026-10-02 and 2026-12-14).
 * The conversation keeps what was said to the user. A turn's tool steps and
 * the Agent's narration between them fold into one receipt under the last
 * reply, and the work record shows them in phases. The phone (React Native)
 * and the desktop/web renderer (React DOM) both import this file, so it stays
 * pure: no React Native, Expo, i18n runtime, DOM or Electron imports.
 *
 * Rows are oldest-first. Each client maps its own messages to `TurnRow` and
 * maps the returned row indices back.
 */

export type TurnToolStatus = 'running' | 'success' | 'error' | 'unknown';

export type TurnTool = Readonly<{
  name: string;
  input?: unknown;
  output?: unknown;
  status: TurnToolStatus;
  callId?: string;
  summary?: string;
  durationMs?: number;
  startedAtMs?: number;
  finishedAtMs?: number;
}>;

export type TurnRow = Readonly<{
  id: string;
  role: string;
  text: string;
  timestampMs?: number;
  turnId?: string;
  idempotencyKey?: string;
  /** A transcript boundary (session reset, compaction): no turn spans it. */
  boundary?: boolean;
  /** Agent output that opens a turn nobody prompted (`ChatMessage.startsTurn`). */
  startsTurn?: boolean;
  /** A queued, sending or held prompt has not reached the Agent yet. */
  pending?: boolean;
  /** Another participant's message in a shared conversation. */
  incoming?: boolean;
  /** Carries images or files, which always stay in the conversation. */
  attachments?: boolean;
  /** An execution approval asked during the turn; it stays in the conversation. */
  approval?: boolean;
  /** Live narration the client keeps outside the reply (desktop `comment-` rows). */
  narration?: boolean;
  /** A `system` row that tells what happened, where the source knows what it is. */
  event?: SystemEvent;
  tool?: TurnTool;
}>;

/** A non-zero exit that is an ordinary answer, such as grep finding nothing. */
export type NeutralExit = 'no-match' | 'differs';

export type TurnStep = Readonly<{
  row: number;
  kind: TurnKind;
  name: string;
  args?: string;
  /** The command, path, query or page the step acts on. */
  target?: string;
  /** The Agent's own title for the call. */
  title?: string;
  status: TurnToolStatus;
  neutral?: NeutralExit;
  durationMs?: number;
  /** Files a read or edit touched; repeated calls on one file count once. */
  files: ReadonlyArray<string>;
}>;

export type TurnEntry =
  | Readonly<{ type: 'prompt'; row: number }>
  | Readonly<{ type: 'said'; row: number }>
  | Readonly<{ type: 'event'; row: number; event: SystemEvent }>
  | Readonly<{ type: 'approval'; row: number }>
  | Readonly<{ type: 'steps'; steps: ReadonlyArray<TurnStep> }>;

export type TurnShape = Readonly<{
  first: number;
  last: number;
  prompt?: number;
  /** The Agent was woken by its own work: the turn has no prompt, yet nothing of it is missing. */
  woken?: true;
  entries: ReadonlyArray<TurnEntry>;
  steps: ReadonlyArray<TurnStep>;
  /** Rows the conversation no longer shows: steps and narration. */
  folded: ReadonlyArray<number>;
  /** The row the receipt follows, or -1 when the turn said nothing (or still runs). */
  anchor: number;
  live: boolean;
  failed: number;
  startedAt?: number;
  endedAt?: number;
}>;

const SYSTEM_PREFIX = /^\s*\[System\]\s*/;

/** OpenClaw writes its own continuation prompts as user rows (formatSystemTurnPrompt). */
export function isSystemPrompt(row: Readonly<{ role: string; text: string }>): boolean {
  return row.role === 'user' && SYSTEM_PREFIX.test(row.text);
}

export function systemEventOf(text: string): SystemEvent {
  return /interrupted by a gateway restart/i.test(text) ? 'gateway-restart' : 'system';
}

/** What a row says to the reader, without Codex app directives. */
export function spokenText(row: Readonly<{ text: string }> | undefined): string {
  return row ? stripAppDirectives(row.text).trim() : '';
}

export function textOf(value: unknown): string {
  if (value === undefined || value === null) return '';
  if (typeof value === 'string') return value;
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

const plain = (value: unknown): string | undefined =>
  value === undefined || value === null ? undefined : typeof value === 'string' ? value : JSON.stringify(value);

export function toolKind(name: string): TurnKind {
  const key = name.replace(/^mcp__.+?__/, '').toLowerCase();
  if (isQuestionTool(name)) return 'question';
  if (/^(todowrite|update_plan|exitplanmode)$/.test(key)) return 'plan';
  if (/^(task|agent|sessions_spawn|spawn_agent|subagent)$/.test(key)) return 'agent';
  if (/^(web_search|websearch|web_fetch|webfetch)$/.test(key)) return 'web';
  const category = toolCategory(name);
  if (category !== 'other') return category;
  if (name.startsWith('mcp__')) return 'mcp';
  return 'other';
}

// grep and its kin answer "no" with exit code 1; that is a result, not a failure.
const ANSWERS_WITH_ONE = /^(?:\S*\/)?(?:rg|grep|egrep|fgrep|ag|fd|test|\[|diff|cmp)\b|^git\s+diff\s+--(?:quiet|exit-code)\b/;

function neutralExit(kind: TurnKind, target: string | undefined, output: unknown): NeutralExit | undefined {
  if (kind !== 'command' || !target) return undefined;
  const command = target.trim();
  if (!ANSWERS_WITH_ONE.test(command) || /[|;&]/.test(command)) return undefined;
  const compares = /^(diff|cmp)\b/.test(command);
  const text = textOf(output).trim();
  const rest = text.replace(/\(?\s*Command exited with code 1\s*\)?\.?$/i, '').trim();
  if (rest && !compares) return undefined;
  if (text && !/exited with code 1/i.test(text) && !compares) return undefined;
  return compares || /^git/.test(command) ? 'differs' : 'no-match';
}

function parse(raw: string | undefined): unknown {
  if (!raw?.trim()) return undefined;
  try {
    return JSON.parse(raw);
  } catch {
    return undefined;
  }
}

/** Codex file changes carry every path in `changes`; other tools name one. */
function filesOf(kind: TurnKind, args: string | undefined, target: string | undefined): string[] {
  if (kind !== 'read' && kind !== 'edit') return [];
  const parsed = parse(args);
  if (parsed && typeof parsed === 'object' && Array.isArray((parsed as { changes?: unknown }).changes)) {
    const paths = (parsed as { changes: unknown[] }).changes
      .map((change) => (change && typeof change === 'object' ? (change as { path?: unknown }).path : undefined))
      .filter((path): path is string => typeof path === 'string' && path.trim().length > 0);
    if (paths.length > 0) return paths;
  }
  return target ? [target] : [];
}

function validTime(value: number | undefined): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : undefined;
}

/** A finished step's own time: a reported duration, else its start and finish. */
export function stepDuration(tool: TurnTool): number | undefined {
  const duration = tool.durationMs;
  if (typeof duration === 'number' && Number.isFinite(duration) && duration >= 0) return duration;
  const started = validTime(tool.startedAtMs);
  const finished = validTime(tool.finishedAtMs);
  return started !== undefined && finished !== undefined && finished >= started ? finished - started : undefined;
}

export function describeStep(tool: TurnTool, row: number): TurnStep {
  const unwrapped = unwrapToolCall(tool.name.trim(), plain(tool.input));
  const kind = toolKind(unwrapped.name);
  let target = resolveToolDetail(unwrapped.name, unwrapped.args);
  if (!target && kind === 'command' && typeof tool.input === 'string') target = unwrapShellCommand(tool.input);
  if (!target && tool.summary) target = tool.summary;
  target = target?.replace(/\s+/g, ' ').trim() || undefined;
  const neutral = tool.status === 'error' ? neutralExit(kind, target, tool.output) : undefined;
  return {
    row,
    kind,
    name: unwrapped.name,
    args: unwrapped.args,
    target,
    title: resolveToolTitle(unwrapped.args),
    status: neutral ? 'success' : tool.status,
    neutral,
    durationMs: stepDuration(tool),
    files: filesOf(kind, unwrapped.args, target),
  };
}

const isStep = (row: TurnRow) => row.role === 'tool' && !!row.tool && !row.approval;
const speaks = (row: TurnRow) => row.role === 'assistant' && row.text.trim().length > 0;

/** Fewer characters of a reply that is still being written can be the beginning of anything. */
const LEAST_BEGINNING = 12;

/**
 * Whether a paragraph of the history is what a run says at the moment. Either may hold only the beginning:
 * a stream lags behind, and a transcript is not finished yet.
 */
export function sameWords(history: string, run: string, isOver = false): boolean {
  const [told, heard] = [history.trim(), run.trim()];
  if (!told || !heard) return false;
  return heard.startsWith(told) || (told.startsWith(heard) && (isOver || heard.length >= LEAST_BEGINNING));
}

/** A prompt that reached the Agent from this user opens a turn. */
export function opensTurn(row: TurnRow): boolean {
  return row.role === 'user' && !row.boundary && !row.pending && !row.incoming && !isSystemPrompt(row);
}

/**
 * Agent output that opens a turn by itself: background work ended, or another
 * conversation wrote, after the previous reply was finished. Unlike a prompt,
 * the row belongs to the turn's content.
 */
export function wakesTurn(row: TurnRow): boolean {
  return !!row.startsTurn && (row.role === 'assistant' || row.role === 'tool');
}

/**
 * Rows that start a new turn, oldest-first: prompts and Agent output nobody
 * prompted. A guide sent into a running execution (same `turnId`, no new
 * idempotency key) continues that turn.
 */
export function turnStarts(rows: ReadonlyArray<TurnRow>): boolean[] {
  const starts = new Array<boolean>(rows.length).fill(false);
  let original: TurnRow | undefined;
  rows.forEach((row, index) => {
    if (row.boundary) {
      original = undefined;
      return;
    }
    if (wakesTurn(row)) {
      original = undefined;
      starts[index] = true;
      return;
    }
    if (!opensTurn(row)) return;
    if (!original || !row.turnId || row.turnId !== original.turnId
      || (!!row.idempotencyKey && row.idempotencyKey !== original.idempotencyKey)) {
      original = row;
      starts[index] = true;
    }
  });
  return starts;
}

/** Each turn's first and last row, oldest-first. Boundaries belong to none. */
export function segmentTurns(rows: ReadonlyArray<TurnRow>, starts = turnStarts(rows)): Array<[number, number]> {
  const segments: Array<[number, number]> = [];
  let first = 0;
  const close = (last: number) => {
    if (last >= first) segments.push([first, last]);
  };
  rows.forEach((row, index) => {
    if (row.boundary) {
      close(index - 1);
      first = index + 1;
    } else if (starts[index] && index > first) {
      close(index - 1);
      first = index;
    }
  });
  close(rows.length - 1);
  return segments;
}

/**
 * Reads one turn. Words before a later step narrate the work and fold into
 * the record; a finished turn keeps its last words even when a step followed
 * them, and rows with files always stay visible. `live` marks the turn still
 * running: it has no receipt, the client's live surface speaks for it.
 */
export function shapeTurn(rows: ReadonlyArray<TurnRow>, first: number, last: number, live: boolean): TurnShape {
  const entries: TurnEntry[] = [];
  const steps: TurnStep[] = [];
  const folded: number[] = [];
  let prompt: number | undefined;
  let lastStep = -1;
  let lastWords = -1;
  for (let i = first; i <= last; i++) {
    if (isStep(rows[i]!)) lastStep = i;
    if (speaks(rows[i]!)) lastWords = i;
  }
  let group: TurnStep[] | undefined;
  for (let i = first; i <= last; i++) {
    const row = rows[i]!;
    if (i === first && opensTurn(row)) {
      prompt = i;
      entries.push({ type: 'prompt', row: i });
      continue;
    }
    if (isStep(row)) {
      const step = describeStep(row.tool!, i);
      steps.push(step);
      if (!group) entries.push({ type: 'steps', steps: (group = []) });
      group.push(step);
      folded.push(i);
      continue;
    }
    if (row.approval) {
      group = undefined;
      entries.push({ type: 'approval', row: i });
      continue;
    }
    const event = row.event ?? (isSystemPrompt(row) ? systemEventOf(row.text) : undefined);
    if (event) {
      group = undefined;
      entries.push({ type: 'event', row: i, event });
      continue;
    }
    if (row.narration) {
      folded.push(i);
      if (!spokenText(row)) continue;
      group = undefined;
      entries.push({ type: 'said', row: i });
      continue;
    }
    if (speaks(row) && i < lastStep) {
      group = undefined;
      entries.push({ type: 'said', row: i });
      if (!row.attachments && (live || i !== lastWords)) folded.push(i);
    }
  }
  let anchor = -1;
  for (let i = live ? first - 1 : last; i >= first; i--) {
    const row = rows[i]!;
    if (folded.includes(i) || row.role === 'tool') continue;
    if (speaks(row) || (row.role === 'assistant' && row.attachments)) {
      anchor = i;
      break;
    }
  }
  const times: number[] = [];
  for (let i = first; i <= last; i++) {
    const row = rows[i]!;
    if (row.pending) continue;
    for (const time of [row.timestampMs, row.tool?.startedAtMs, row.tool?.finishedAtMs]) {
      const valid = validTime(time);
      if (valid !== undefined) times.push(valid);
    }
  }
  return {
    first,
    last,
    prompt,
    ...(rows[first] && wakesTurn(rows[first]!) ? { woken: true as const } : {}),
    entries,
    steps,
    folded,
    anchor,
    live,
    failed: steps.filter((step) => step.status === 'error').length,
    startedAt: times.length ? Math.min(...times) : undefined,
    endedAt: times.length ? Math.max(...times) : undefined,
  };
}

/** Every turn that did work or met a system event, oldest-first. */
export function shapeTurns(rows: ReadonlyArray<TurnRow>, live: boolean): TurnShape[] {
  return segmentTurns(rows)
    .map(([first, last]) => shapeTurn(rows, first, last, live && last === rows.length - 1))
    .filter((turn) => turn.live || turn.steps.length > 0 || turn.entries.some((entry) => entry.type === 'event'));
}

/* Wording. Keys are the phone's English catalog (apps/mobile/src/i18n/locales);
 * the desktop renders the same catalog's Chinese. */

export type Translate = (key: string, options?: Record<string, unknown>) => string;

/** What the clients say for one step of a kind and for several. Every key is in the phone's catalogs. */
export const WORK_PHRASES: Readonly<Record<TurnKind, readonly [one: string, many: string]>> = {
  command: ['Ran a command', 'Ran {{count}} commands'],
  read: ['Read a file', 'Read {{count}} files'],
  edit: ['Edited a file', 'Edited {{count}} files'],
  search: ['Searched once', 'Searched {{count}} times'],
  web: ['Opened a page', 'Opened {{count}} pages'],
  browser: ['Took a step in the browser', 'Took {{count}} steps in the browser'],
  memory: ['Checked memory once', 'Checked memory {{count}} times'],
  schedule: ['Changed a scheduled task', 'Changed scheduled tasks {{count}} times'],
  message: ['Sent a message', 'Sent {{count}} messages'],
  plan: ['Updated the plan', 'Updated the plan {{count}} times'],
  agent: ['Started a subtask', 'Started {{count}} subtasks'],
  mcp: ['Used an extension tool', 'Used extension tools {{count}} times'],
  question: ['Asked you a question', 'Asked you {{count}} questions'],
  other: ['Used a tool', 'Used {{count}} tools'],
};

export function kindPhrase(kind: TurnKind, count: number, t: Translate): string {
  const [one, many] = WORK_PHRASES[kind];
  return count === 1 ? t(one, { ns: 'chat' }) : t(many, { ns: 'chat', count });
}

/** Joined phrases continue a sentence; scripts without case are unchanged. */
function lowerFirst(value: string): string {
  const first = value.charAt(0);
  return first.toLocaleLowerCase() === first ? value : `${first.toLocaleLowerCase()}${value.slice(1)}`;
}

/** What a run of steps did, most first; edits lead whenever there were any. */
export function stepCounts(steps: ReadonlyArray<Pick<TurnStep, 'kind' | 'files'>>): Array<{ kind: TurnKind; count: number }> {
  const counts = new Map<TurnKind, { n: number; files: Set<string>; order: number }>();
  steps.forEach((step, order) => {
    const entry = counts.get(step.kind) ?? { n: 0, files: new Set<string>(), order };
    entry.n += 1;
    step.files.forEach((file) => entry.files.add(file));
    counts.set(step.kind, entry);
  });
  return [...counts.entries()]
    .map(([kind, entry]) => ({ kind, count: entry.files.size || entry.n, order: entry.order }))
    .sort((a, b) => Number(b.kind === 'edit') - Number(a.kind === 'edit') || b.count - a.count || a.order - b.order)
    .map(({ kind, count }) => ({ kind, count }));
}

/** The two leading kinds. With more kinds the first stands alone beside the total, unless edits lead. */
function leadingKinds(steps: ReadonlyArray<Pick<TurnStep, 'kind' | 'files'>>): Pick<Receipt, 'did' | 'more' | 'steps'> {
  const kinds = stepCounts(steps);
  const more = kinds.length > 2 && kinds[0]!.kind !== 'edit';
  return {
    did: kinds.slice(0, more ? 1 : 2).map(({ kind, count }) => ({ kind, n: count })),
    ...(more ? { more: true as const } : {}),
    steps: steps.length,
  };
}

/** "Ran 41 commands, edited 3 files": verb first, edits lead, two kinds at most. */
function workPhrase({ did: [lead, next], more, steps }: Pick<Receipt, 'did' | 'more' | 'steps'>, t: Translate): string {
  if (!lead) return '';
  const first = kindPhrase(lead.kind, lead.n, t);
  if (more) return t('{{phrase}}, {{count}} steps in all', { ns: 'chat', phrase: first, count: steps });
  if (!next) return first;
  return t('{{first}}, {{second}}', { ns: 'chat', first, second: lowerFirst(kindPhrase(next.kind, next.n, t)) });
}

export function stepsPhrase(steps: ReadonlyArray<Pick<TurnStep, 'kind' | 'files'>>, t: Translate): string {
  return workPhrase(leadingKinds(steps), t);
}

/** "38 s", "2 min 40 s", "1 h 5 min". */
export function formatSpan(ms: number, t: Translate): string {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  if (seconds < 60) return t('{{count}} s', { ns: 'chat', count: seconds });
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return t('{{minutes}} min {{seconds}} s', { ns: 'chat', minutes, seconds: seconds % 60 });
  return t('{{hours}} h {{minutes}} min', { ns: 'chat', hours: Math.floor(minutes / 60), minutes: minutes % 60 });
}

/** "0:42", "2:40", "1:05:03": a running turn's elapsed time. */
export function formatElapsedClock(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = String(total % 60).padStart(2, '0');
  return hours > 0 ? `${hours}:${String(minutes).padStart(2, '0')}:${seconds}` : `${minutes}:${seconds}`;
}

/** Mark elapsed time separately from message timestamps. A quick reply needs no clock. */
export function formatElapsedLabel(ms: number | undefined, t: Translate): string {
  return ms !== undefined && Number.isFinite(ms) && ms >= 1000
    ? t('Elapsed {{time}}', { ns: 'chat', time: formatElapsedClock(ms) })
    : '';
}

/** The live feed can know the total before the individual steps reach the history. */
export function totalStepsLabel(count: number, t: Translate): string {
  if (!count) return '';
  return count === 1 ? t('1 step', { ns: 'chat' }) : t('{{count}} steps', { ns: 'chat', count });
}

/** Show an ordinal only while that step is active. A pause or request leaves the total. */
export function stepCountLabel<T>(
  { steps, current, running = 0 }: Readonly<{ steps: readonly T[]; current?: T; running?: number }>,
  t: Translate,
): string {
  if (running > 1) return t('{{count}} steps at once', { ns: 'chat', count: running });
  if (!steps.length) return '';
  if (current !== undefined) {
    const index = steps.indexOf(current);
    return t('Step {{count}}', { ns: 'chat', count: index >= 0 ? index + 1 : steps.length });
  }
  return totalStepsLabel(steps.length, t);
}

export function failedPhrase(count: number, t: Translate): string {
  return count === 1 ? t('1 step failed', { ns: 'chat' }) : t('{{count}} steps failed', { ns: 'chat', count });
}

export function neutralLabel(neutral: NeutralExit, t: Translate): string {
  return neutral === 'differs' ? t('Differs', { ns: 'chat' }) : t('No match', { ns: 'chat' });
}

export function systemEventLabel(event: SystemEvent, t: Translate): string {
  return event === 'gateway-restart'
    ? t('The Agent carried on after the Gateway restarted', { ns: 'chat' })
    : t('System message', { ns: 'chat' });
}

/**
 * A finished turn's receipt (owner decision 2026-12-14): how long it worked,
 * what it did, what failed. `pageStart` marks a page's oldest turn, which may
 * have begun on an older page.
 */
export function receiptOf(turn: TurnShape, pageStart = false): Receipt {
  const ms = turn.startedAt !== undefined && turn.endedAt !== undefined ? turn.endedAt - turn.startedAt : 0;
  const complete = turn.prompt !== undefined || !!turn.woken;
  const event = turn.entries.find((entry) => entry.type === 'event')?.event;
  return {
    ...(ms >= 1000 && complete ? { ms } : {}),
    ...leadingKinds(turn.steps),
    failed: turn.failed,
    ...(event ? { event } : {}),
    ...(pageStart && !complete ? { earlier: true as const } : {}),
  };
}

/** A receipt in the words of `t`, failures apart. Without `time` it does not say how long the turn took. */
export function receiptText(receipt: Receipt, t: Translate, time = true): Readonly<{ text: string; failed: string }> {
  const parts: string[] = [];
  if (time && receipt.ms !== undefined) parts.push(t('Worked {{time}}', { ns: 'chat', time: formatSpan(receipt.ms, t) }));
  const phrase = workPhrase(receipt, t);
  if (phrase) parts.push(phrase);
  else if (receipt.event) parts.push(t('System event', { ns: 'chat' }));
  if (receipt.earlier) parts.push(t('Earlier steps are in older messages', { ns: 'chat' }));
  return { text: parts.join(' · '), failed: receipt.failed > 0 ? failedPhrase(receipt.failed, t) : '' };
}

/** The receipt of a turn as the 3.x clients show it. */
export function formatReceipt(turn: TurnShape, t: Translate, pageStart = false): Readonly<{ text: string; failed: string }> {
  return receiptText(receiptOf(turn, pageStart), t);
}
