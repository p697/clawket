import type { HistoryMessage } from './model';
import { withoutAppDirectives } from './directives';
import {
  isQuestionTool,
  resolveToolDetail,
  resolveToolTitle,
  toolCategory,
  unwrapShellCommand,
  unwrapToolCall,
} from '../../mobile/src/utils/tool-display';

/*
 * One turn of Agent work (owner decision 2026-12-14). The conversation keeps
 * only what was said to the user: a turn's tool steps, the Agent's narration
 * between them and its thinking move into one receipt under the last reply,
 * and the work record panel shows them in phases. Pure and testable.
 */

export type Kind =
  | 'command'
  | 'read'
  | 'edit'
  | 'search'
  | 'web'
  | 'memory'
  | 'schedule'
  | 'message'
  | 'plan'
  | 'agent'
  | 'mcp'
  | 'question'
  | 'other';

export type Step = {
  row: number;
  message: HistoryMessage;
  kind: Kind;
  name: string;
  args?: string;
  target?: string;
  title?: string;
  status: 'running' | 'success' | 'error' | 'unknown';
  /** A non-zero exit that is an ordinary answer, such as grep finding nothing. */
  neutral?: string;
  durationMs?: number;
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
};

const SYSTEM_PREFIX = /^\s*\[System\]\s*/;

/** OpenClaw writes its own continuation prompts as user rows (formatSystemTurnPrompt). */
export function systemPrompt(m: Pick<HistoryMessage, 'role' | 'text'>) {
  return m.role === 'user' && SYSTEM_PREFIX.test(m.text);
}

export function systemLabel(text: string) {
  if (/interrupted by a gateway restart/i.test(text)) return 'Gateway 重启后，Agent 自动接着做';
  return '系统提示';
}

const plain = (value: unknown) =>
  value === undefined || value === null ? undefined : typeof value === 'string' ? value : JSON.stringify(value);

// What a row says to the reader, without Codex app directives.
export const spokenText = (m: HistoryMessage | undefined) => (m ? withoutAppDirectives(m.text).trim() : '');

export function textOf(value: unknown): string {
  if (value === undefined || value === null) return '';
  if (typeof value === 'string') return value;
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

function kindOf(name: string): Kind {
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
function neutralExit(kind: Kind, target: string | undefined, output: unknown) {
  if (kind !== 'command' || !target) return;
  const command = target.trim();
  if (!ANSWERS_WITH_ONE.test(command) || /[|;&]/.test(command)) return;
  const text = textOf(output).trim();
  const rest = text.replace(/\(?\s*Command exited with code 1\s*\)?\.?$/i, '').trim();
  if (rest && !/^(diff|cmp)\b/.test(command)) return;
  if (text && !/exited with code 1/i.test(text) && !/^(diff|cmp)\b/.test(command)) return;
  return /^(diff|cmp)\b|^git/.test(command) ? '有差异' : '无匹配';
}

export function describe(message: HistoryMessage, row: number): Step {
  const tool = message.tool!;
  const unwrapped = unwrapToolCall(tool.name, plain(tool.input));
  const kind = kindOf(unwrapped.name);
  let target = resolveToolDetail(unwrapped.name, unwrapped.args);
  if (!target && kind === 'command' && typeof tool.input === 'string') target = unwrapShellCommand(tool.input);
  if (!target && tool.summary) target = tool.summary;
  const duration =
    tool.durationMs ??
    (tool.startedAtMs && tool.finishedAtMs && tool.finishedAtMs >= tool.startedAtMs
      ? tool.finishedAtMs - tool.startedAtMs
      : undefined);
  const neutral = tool.status === 'error' ? neutralExit(kind, target, tool.output) : undefined;
  return {
    row,
    message,
    kind,
    name: unwrapped.name,
    args: unwrapped.args,
    target: target?.replace(/\s+/g, ' ').trim() || undefined,
    title: resolveToolTitle(unwrapped.args),
    status: neutral ? 'success' : tool.status,
    neutral,
    durationMs: duration,
  };
}

const opensTurn = (m: HistoryMessage) => m.role === 'user' && !m.boundary && !systemPrompt(m);
const speaks = (m: HistoryMessage) => m.role === 'assistant' && !!m.text.trim();
const narration = (m: HistoryMessage) => m.role === 'assistant' && !!m.text.trim();

/**
 * Builds turns from a chronological timeline. `live` marks the newest turn as
 * still running: it gets no receipt, the live bar speaks for it.
 */
export function buildTurns(all: HistoryMessage[], live: boolean): Turn[] {
  const turns: Turn[] = [];
  let start = 0;
  const close = (end: number) => {
    if (end < start) return;
    const turn = makeTurn(all, start, end, live && end === all.length - 1);
    if (turn) turns.push(turn);
  };
  for (let i = 0; i < all.length; i++) {
    const m = all[i];
    if (m.boundary) {
      close(i - 1);
      start = i + 1;
    } else if (opensTurn(m) && i > start) {
      close(i - 1);
      start = i;
    }
  }
  close(all.length - 1);
  return turns.filter((t) => t.live || t.steps.length || t.entries.some((e) => e.type === 'event'));
}

function makeTurn(all: HistoryMessage[], first: number, last: number, live: boolean): Turn | undefined {
  const entries: Entry[] = [];
  const steps: Step[] = [];
  const folded: number[] = [];
  const ids = new Set<string>();
  let prompt: number | undefined;
  let lastStep = -1;
  let lastWords = -1;
  for (let i = first; i <= last; i++) {
    if (all[i].role === 'tool' && all[i].tool) lastStep = i;
    if (speaks(all[i])) lastWords = i;
  }
  let group: Step[] | undefined;
  for (let i = first; i <= last; i++) {
    const m = all[i];
    ids.add(m.id);
    if (m.idempotencyKey) ids.add('key:' + m.idempotencyKey);
    if (m.tool?.callId) ids.add('call:' + m.tool.callId);
    if (i === first && opensTurn(m)) {
      prompt = i;
      entries.push({ type: 'prompt', row: i });
      continue;
    }
    if (m.role === 'tool' && m.tool) {
      const step = describe(m, i);
      steps.push(step);
      if (!group) entries.push({ type: 'steps', steps: (group = []) });
      group.push(step);
      folded.push(i);
      continue;
    }
    if (systemPrompt(m)) {
      group = undefined;
      entries.push({ type: 'event', row: i, label: systemLabel(m.text) });
      continue;
    }
    // Words before a later step narrate the work. A finished turn keeps its
    // last words even when a step followed them, and files always stay visible.
    if (m.role === 'system' && m.id.startsWith('comment-')) {
      folded.push(i);
      if (!spokenText(m)) continue;
      group = undefined;
      entries.push({ type: 'said', row: i });
      continue;
    }
    if (narration(m) && i < lastStep) {
      group = undefined;
      entries.push({ type: 'said', row: i });
      if (!m.attachments?.length && (live || i !== lastWords)) folded.push(i);
    }
  }
  let anchor = -1;
  for (let i = live ? first - 1 : last; i >= first; i--) {
    if (folded.includes(i) || all[i].role === 'tool') continue;
    if (speaks(all[i]) || all[i].attachments?.length) {
      anchor = i;
      break;
    }
  }
  const times = all
    .slice(first, last + 1)
    .flatMap((m) => [m.timestampMs, m.tool?.startedAtMs, m.tool?.finishedAtMs])
    .filter((t): t is number => typeof t === 'number' && Number.isFinite(t) && t > 0);
  const p = prompt !== undefined ? all[prompt] : undefined;
  return {
    ids: [...ids],
    key:
      (p && (p.idempotencyKey ? 'key:' + p.idempotencyKey : p.id)) ||
      (steps[0]?.message.tool?.callId ? 'call:' + steps[0].message.tool.callId : all[first].id),
    first,
    last,
    prompt,
    entries,
    steps,
    folded,
    anchor,
    live,
    failed: steps.filter((s) => s.status === 'error').length,
    startedAt: times.length ? Math.min(...times) : undefined,
    endedAt: times.length ? Math.max(...times) : undefined,
  };
}

/** Follows a record across page loads and live-to-history swaps. */
export function findTurn(turns: Turn[], pin: ReadonlySet<string>) {
  return turns.find((t) => t.ids.some((id) => pin.has(id)));
}

const COPY: Record<Kind, (n: number) => string> = {
  command: (n) => `跑了 ${n} 条命令`,
  read: (n) => `读了 ${n} 个文件`,
  edit: (n) => `改了 ${n} 个文件`,
  search: (n) => `搜索了 ${n} 次`,
  web: (n) => `联网 ${n} 次`,
  memory: (n) => `查了 ${n} 次记忆`,
  schedule: (n) => `调整了 ${n} 次定时任务`,
  message: (n) => `发了 ${n} 条消息`,
  plan: () => `更新了计划`,
  agent: (n) => `派出 ${n} 个子任务`,
  mcp: (n) => `调用了 ${n} 次扩展工具`,
  question: (n) => `问了你 ${n} 个问题`,
  other: (n) => `用了 ${n} 次工具`,
};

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

function fileOf(step: Step) {
  if (step.kind !== 'read' && step.kind !== 'edit') return;
  return step.target;
}

/** "跑了 41 条命令，改了 3 个文件": verb first, edits lead, two kinds at most. */
export function stepsPhrase(steps: Step[]) {
  const counts = new Map<Kind, { n: number; files: Set<string>; order: number }>();
  steps.forEach((s, order) => {
    const entry = counts.get(s.kind) ?? { n: 0, files: new Set<string>(), order };
    entry.n++;
    const file = fileOf(s);
    if (file) entry.files.add(file);
    counts.set(s.kind, entry);
  });
  const kinds = [...counts.entries()]
    .map(([kind, e]) => ({ kind, n: e.files.size || e.n, order: e.order }))
    .sort((a, b) => Number(b.kind === 'edit') - Number(a.kind === 'edit') || b.n - a.n || a.order - b.order);
  if (!kinds.length) return '';
  if (kinds.length > 2 && kinds[0].kind !== 'edit')
    return COPY[kinds[0].kind](kinds[0].n) + `，共 ${steps.length} 步`;
  return kinds
    .slice(0, 2)
    .map((k) => COPY[k.kind](k.n))
    .join('，');
}

export function spoken(ms: number) {
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s} 秒`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m} 分钟`;
  const h = Math.floor(m / 60);
  return m % 60 ? `${h} 小时 ${m % 60} 分` : `${h} 小时`;
}

export function clock(ms: number) {
  const s = Math.max(0, Math.floor(ms / 1000));
  const m = Math.floor(s / 60);
  return m >= 60
    ? `${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`
    : `${m}:${String(s % 60).padStart(2, '0')}`;
}

export function stepTime(ms?: number) {
  if (ms === undefined || !Number.isFinite(ms) || ms < 0) return '';
  if (ms < 1000) return `${Math.max(0.1, Math.round(ms / 100) / 10)} 秒`;
  if (ms < 60000) return `${Math.round(ms / 100) / 10} 秒`;
  return spoken(ms);
}

/** The receipt's one line, failure last. */
export function receipt(turn: Turn, earlier = false) {
  const parts: string[] = [];
  const span = turn.startedAt !== undefined && turn.endedAt !== undefined ? turn.endedAt - turn.startedAt : 0;
  if (span >= 1000 && turn.prompt !== undefined) parts.push('工作了 ' + spoken(span));
  const phrase = stepsPhrase(turn.steps);
  if (phrase) parts.push(phrase);
  else if (turn.entries.some((e) => e.type === 'event')) parts.push('系统事件');
  if (earlier && turn.prompt === undefined) parts.push('更早的步骤在旧消息里');
  return { text: parts.join(' · '), failed: turn.failed };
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
