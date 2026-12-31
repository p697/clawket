import type { Translate } from '@clawket/inbox';

type Run = Readonly<{
  title: string;
  status: 'streaming' | 'tool_calling' | 'completed' | 'succeeded' | 'failed' | 'skipped';
  statusLabel: string;
  updatedAt: number;
}>;

const NIGHT_FROM_HOUR = 22;
const NIGHT_UNTIL_HOUR = 8;

function atNight(timestamp: number): boolean {
  const hour = new Date(timestamp).getHours();
  return hour >= NIGHT_FROM_HOUR || hour < NIGHT_UNTIL_HOUR;
}

/**
 * Neighbouring scheduled results as one sentence. `text` holds the sentence
 * and `failure` the only words in it that may turn red.
 */
export function describeScheduledRuns(t: Translate, runs: ReadonlyArray<Run>): Readonly<{
  before: string; failure: string; after: string;
}> {
  const failed = runs.filter(run => run.status === 'failed').length;
  const mark = '\u0000';
  const result = failed ? mark : t('all done', { ns: 'chat' });
  const only = runs.length === 1 ? runs[0]! : undefined;
  const sentence = only
    ? t('{{title}}: {{result}}', { ns: 'chat', title: only.title, result: failed ? mark : only.statusLabel })
    : t(runs.every(run => atNight(run.updatedAt))
      ? 'Ran {{count}} scheduled tasks overnight, {{result}}'
      : 'Ran {{count}} scheduled tasks, {{result}}', { ns: 'chat', count: runs.length, result });
  const [before = '', after = ''] = sentence.split(mark);
  return { before, after,
    failure: failed ? only ? only.statusLabel : t('{{count}} failed', { ns: 'chat', count: failed }) : '' };
}

type Message = Readonly<{ id: string; role: string; text: string; timestampMs?: number; streaming?: boolean }>;
type Delivered = Readonly<{ kind: string; title: string; status: string; summary?: string; updatedAt: number }>;

/** Shorter text proves nothing: two tasks may both say "Done". */
const MIN_EVIDENCE = 16;
const COMPARED = 160;
const EARLY_MS = 60_000;
const LATE_MS = 60 * 60_000;

const words = (text: string) => text.replace(/\s+/g, ' ').trim();

/**
 * Which Agent messages are a scheduled task speaking up, by message id. The
 * transcript does not name the task, so only a message that opens with that
 * run's own result, soon after the run, is attributed. Anything else stays plain.
 */
export function scheduledMessageTitles(messages: ReadonlyArray<Message>, runs: ReadonlyArray<Delivered>): ReadonlyMap<string, string> {
  const titles = new Map<string, string>();
  for (const run of runs) {
    if (run.kind !== 'cron' || run.status === 'failed' || !run.summary) continue;
    const result = words(run.summary).slice(0, COMPARED);
    if (result.length < MIN_EVIDENCE) continue;
    const match = messages.find(message => message.role === 'assistant' && !message.streaming && !titles.has(message.id)
      && message.timestampMs !== undefined && message.timestampMs >= run.updatedAt - EARLY_MS
      && message.timestampMs <= run.updatedAt + LATE_MS && words(message.text).startsWith(result));
    if (match) titles.set(match.id, run.title);
  }
  return titles;
}
