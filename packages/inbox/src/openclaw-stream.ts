/**
 * What an OpenClaw reply says so far, from the frames of one Gateway connection.
 *
 * Older Gateways send the whole text in every frame. Newer ones (seen in 2026.10.2) send it to each
 * connection once per run, and again whenever their own record of what that connection got is broken.
 * In between a frame only carries what was added: `deltaText` in `chat`, `data.delta` in `agent`.
 */
export type ReplySoFar =
  /** The whole text. Empty only when a text that was there is gone. */
  | { readonly text: string }
  /** Something was added to a text whose beginning never arrived. It must not be shown. */
  | 'headless'
  /** The frame says nothing about the text. */
  | undefined;

type ChatFrame = {
  readonly runId: string;
  readonly sessionKey: string;
  readonly message?: unknown;
  readonly deltaText?: unknown;
  readonly replace?: unknown;
};

type AgentFrame = {
  readonly runId: string;
  readonly sessionKey: string;
  readonly data?: unknown;
};

/** A text, and in `agent` frames the item it belongs to: each item starts over. */
type Known = { readonly text: string; readonly item?: unknown };

/** A run whose end never arrives must not be remembered for ever. */
const MAX_RUNS = 64;

const record = (value: unknown): Record<string, unknown> | undefined =>
  value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;

/** The text blocks of a Gateway message, joined. */
export function gatewayMessageText(message: unknown): string {
  const content = record(message)?.content;
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .map((block) => {
      const { type, text } = record(block) ?? {};
      return type === 'text' && typeof text === 'string' ? text : '';
    })
    .join('');
}

/** Belongs to one connection. `reset` it whenever another socket takes over. */
export class OpenClawReplies {
  /** By run, then by the kind of frame and the conversation. `null`: headless. Nothing at all: the run has ended. */
  private readonly runs = new Map<string, Map<string, Known | null>>();
  private lastSeq: number | undefined;

  /**
   * To be told the `seq` of every event frame. They count up by one on each Gateway connection, so
   * after a jump an addition may be missing, and the next one would close the gap unseen.
   */
  follow(seq: unknown): void {
    if (typeof seq !== 'number') return;
    if (this.lastSeq !== undefined && seq !== this.lastSeq + 1) {
      for (const streams of this.runs.values()) for (const stream of streams.keys()) streams.set(stream, null);
    }
    this.lastSeq = seq;
  }

  /** A `chat` frame with `state: 'delta'`. */
  chat({ runId, sessionKey, message, deltaText, replace }: ChatFrame): ReplySoFar {
    const whole = record(message) && gatewayMessageText(message);
    return this.take(runId, `chat ${sessionKey}`, whole, deltaText, replace === true);
  }

  /**
   * An `agent` frame with `stream: 'assistant'`. It tells the current item only, `chat` the whole run.
   * So it says nothing once the run has had a `chat` frame, and is there for runs that get none.
   */
  agent({ runId, sessionKey, data }: AgentFrame): ReplySoFar {
    if (this.runs.get(runId)?.has(`chat ${sessionKey}`)) return undefined;
    const { text, delta, replace, itemId } = record(data) ?? {};
    const whole = typeof text === 'string' ? text : undefined;
    return this.take(runId, `agent ${sessionKey}`, whole, delta, replace === true, itemId);
  }

  /** Whether the run's `chat` text is still headless: no whole text and no end has come since. */
  isHeadless(runId: string, sessionKey: string): boolean {
    return this.runs.get(runId)?.get(`chat ${sessionKey}`) === null;
  }

  /** Drops the text. What is still added afterwards came too late to be shown. */
  end(runId: string): void {
    this.keep(runId, new Map());
  }

  reset(): void {
    this.runs.clear();
    this.lastSeq = undefined;
  }

  private take(
    runId: string,
    stream: string,
    whole: string | undefined,
    added: unknown,
    replace: boolean,
    item?: unknown,
  ): ReplySoFar {
    if (whole === undefined && (typeof added !== 'string' || (!added && !replace))) return undefined;
    const streams = this.runs.get(runId);
    const known = streams?.get(stream);
    let text = whole;
    if (text === undefined && replace) text = added as string;
    if (text === undefined && known && known.item === item) text = known.text + (added as string);
    const ended = streams?.size === 0;
    if (text === undefined && ended) return undefined;
    this.keep(runId, (streams ?? new Map<string, Known | null>()).set(stream, text === undefined ? null : { text, item }));
    if (text === undefined) return 'headless';
    return text || known?.text ? { text } : undefined;
  }

  private keep(runId: string, streams: Map<string, Known | null>): void {
    // The run that was silent for longest goes first.
    this.runs.delete(runId);
    this.runs.set(runId, streams);
    if (this.runs.size > MAX_RUNS) this.runs.delete(this.runs.keys().next().value!);
  }
}
