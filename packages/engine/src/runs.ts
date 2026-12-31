import { describeStep, isGift, isSilentReplyPrefixText, stripAppDirectives, type Live, type Text } from '@clawket/inbox';
import type { RunUpdate } from './backend';

/** Live text goes out at most this often for each conversation. */
const LIVE_EVERY = 60;

/** `item`: a commentary paragraph, which the Agent sends whole each time it grows. */
interface Paragraph {
  text: string;
  item?: string;
}

const shown = (text: string): string => stripAppDirectives(text).trim();

type ToolCall = Extract<RunUpdate, { type: 'tool_call' }>;
function doingOf({ doing, rawInput, title }: ToolCall): Text {
  if (doing) return doing;
  if (isGift(title)) return { say: 'doing.sharing' };
  const { kind, title: own } = describeStep({ name: title, input: rawInput, status: 'running' }, 0);
  return own ?? { say: `doing.${kind}` };
}

class Run {
  private readonly said: Paragraph[] = [];
  private tail: Paragraph = { text: '' };
  /** Everything the reply says so far, and where in it the growing paragraph begins. */
  private reply = '';
  private from = 0;
  /** What each step that still runs is doing. */
  private readonly steps = new Map<string, Text | undefined>();

  constructor(readonly runId: string, readonly startedAt: number, readonly there: boolean) {}

  hear(update: RunUpdate): void {
    switch (update.type) {
      case 'agent_message_chunk':
        return this.write(update.textMode === 'delta' ? this.reply + update.text : update.text);
      case 'agent_commentary_chunk':
        return this.comment(update.itemId, update.text);
      case 'tool_call':
        if (this.steps.has(update.toolCallId)) return undefined;
        this.settle();
        this.steps.set(update.toolCallId, (update.status ?? 'running') === 'running' ? doingOf(update) : undefined);
        return undefined;
      case 'tool_call_update':
        if (update.status !== 'running' && this.steps.has(update.toolCallId)) this.steps.set(update.toolCallId, undefined);
        return undefined;
      default:
        return undefined;
    }
  }

  private write(reply: string): void {
    // An Agent may also send each message from its own beginning.
    if (!reply.startsWith(this.reply.slice(0, this.from))) this.from = 0;
    this.reply = reply;
    const text = reply.slice(this.from);
    // A commentary paragraph ends only when text of the reply follows it.
    if (this.tail.item && !text.trim()) return;
    if (this.tail.item) this.settle();
    this.tail = { text };
  }

  private comment(item: string, text: string): void {
    if (!text.trim()) return;
    const known = this.tail.item === item ? this.tail : this.said.find((paragraph) => paragraph.item === item);
    if (known) {
      // Updates can arrive out of order.
      if (!known.text.startsWith(text)) known.text = text;
      return;
    }
    const begun = this.tail.text.trim();
    // Text of the reply that turns out to be this commentary goes on in place.
    if (!this.tail.item && begun && text.startsWith(begun)) this.from = this.reply.length;
    else this.settle();
    this.tail = { text, item };
  }

  /** Something else follows the growing paragraph, so it is complete. */
  private settle(): void {
    if (this.tail.text.trim()) this.said.push(this.tail);
    if (!this.tail.item) this.from = this.reply.length;
    this.tail = { text: '' };
  }

  get words(): string {
    return shown(this.tail.text);
  }

  read(): Live {
    // The beginning of a reply that nobody is to see looks like a word.
    const text = isSilentReplyPrefixText(this.words) ? '' : this.words;
    const doing = [...this.steps.values()].filter((step) => step !== undefined).at(-1) ?? (text ? undefined : { say: 'doing.thinking' });
    return {
      runId: this.runId,
      text,
      startedAt: this.startedAt,
      ...(doing ? { doing } : {}),
      steps: this.steps.size,
      said: this.said.map((paragraph) => shown(paragraph.text)).filter(Boolean),
      ...(this.there ? { there: true as const } : {}),
    };
  }
}

/** The runs that go on, by conversation. */
export class Runs {
  private readonly runs = new Map<string, Run>();
  /** A run that is over does not come back, whatever arrives late. */
  private readonly over = new Map<string, string>();
  /** The last one that began, also once it is over. */
  private readonly begun = new Map<string, string>();
  private readonly timers = new Map<string, NodeJS.Timeout>();

  /** `tell`: a run has something new to show. */
  constructor(private readonly tell: (key: string, live: Live) => void) {}

  /** False when it is known already, or over. */
  begin(key: string, runId: string, there = false, startedAt = Date.now()): boolean {
    if (this.runs.get(key)?.runId === runId || this.isOver(key, runId)) return false;
    const run = new Run(runId, startedAt, there);
    this.runs.set(key, run);
    this.begun.set(key, runId);
    this.tell(key, run.read());
    return true;
  }

  hear(key: string, update: RunUpdate): void {
    const run = this.runs.get(key);
    if (!run || run.runId !== update.runId) return;
    run.hear(update);
    if (this.timers.has(key)) return;
    this.timers.set(key, setTimeout(() => {
      this.timers.delete(key);
      const live = this.get(key);
      if (live) this.tell(key, live);
    }, LIVE_EVERY));
  }

  last(key: string): string | undefined {
    return this.begun.get(key);
  }

  isOver(key: string, runId: string): boolean {
    return this.over.get(key) === runId;
  }

  /** The run as it was, with the words that nothing has followed. Undefined for one that is not going on. */
  end(key: string, runId: string): { live: Live; words: string } | undefined {
    const run = this.runs.get(key);
    this.over.set(key, runId);
    if (run?.runId !== runId) return undefined;
    this.runs.delete(key);
    return { live: run.read(), words: run.words };
  }

  get(key: string): Live | undefined {
    return this.runs.get(key)?.read();
  }

  /** Those that Clawket started or can stop. */
  own(): { key: string; runId: string }[] {
    return [...this.runs].filter(([, run]) => !run.there).map(([key, { runId }]) => ({ key, runId }));
  }

  /** The Agent is gone, and what it was doing with it. */
  drop(keys: (key: string) => boolean): string[] {
    const gone = [...this.runs.keys()].filter(keys);
    for (const key of gone) this.runs.delete(key);
    return gone;
  }

  stop(): void {
    for (const timer of this.timers.values()) clearTimeout(timer);
    this.timers.clear();
    this.runs.clear();
  }
}
