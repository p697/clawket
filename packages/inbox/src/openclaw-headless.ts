type EventFrame = { readonly event: string; readonly payload?: unknown };
export type HeadlessReply = { readonly runId: string; readonly sessionKey: string };

type Run = {
  readonly reply: HeadlessReply;
  /** Something was added after the last read began. */
  unread: boolean;
  reading: boolean;
  timer?: ReturnType<typeof setTimeout>;
  held: EventFrame[];
};

const READ_INTERVAL_MS = 3_000;

/**
 * Replies whose beginning never reached this connection: it joined in the middle, as clients behind a
 * v1 Relay do on the one Gateway connection they share, or a frame was lost.
 *
 * What is added to them cannot be shown, so the history is read instead: at once, then every 3 s while
 * more was added, until a whole text or the end arrives. A tool or a commentary closes the paragraph
 * before it, and the Gateway sends the last addition right before a tool. So these wait for the read.
 */
export class HeadlessReplies {
  private readonly runs = new Map<string, Run>();

  constructor(private readonly options: {
    /** Hands the frame on, and names the reply it added to without a beginning. */
    route: (frame: EventFrame) => HeadlessReply | undefined;
    /** What the history says so far. It may lack what was added while it was read. */
    read: (reply: HeadlessReply) => Promise<string | undefined>;
    show: (reply: HeadlessReply, text: string) => void;
  }) {}

  receive(frame: EventFrame): void {
    const payload = isRecord(frame.payload) ? frame.payload : {};
    const run = this.runs.get(payload.runId as string);
    if (run && frame.event === 'chat' && !isAddition(payload)) {
      // The whole text or the end. Nothing has to wait for the history any more.
      this.forget(run);
      for (const held of run.held) this.options.route(held);
    } else if (run && (run.held.length || ((run.unread || run.reading) && closesParagraph(frame.event, payload)))) {
      run.held.push(frame);
      if (!run.reading) void this.read(run);
      return;
    }
    const headless = this.options.route(frame);
    if (headless) this.added(headless);
  }

  /** Another socket takes over, or none. */
  reset(): void {
    for (const run of this.runs.values()) this.forget(run);
  }

  private added(reply: HeadlessReply): void {
    const run: Run = this.runs.get(reply.runId) ?? { reply, unread: false, reading: false, held: [] };
    this.runs.set(reply.runId, run);
    run.unread = true;
    if (!run.reading && !run.timer) void this.read(run);
  }

  private async read(run: Run): Promise<void> {
    clearTimeout(run.timer);
    run.reading = true;
    run.unread = false;
    const text = await this.options.read(run.reply).catch(() => undefined);
    if (this.runs.get(run.reply.runId) !== run) return;
    run.reading = false;
    if (text) this.options.show(run.reply, text);
    // What came during the read may be missing from the answer, and belongs before the frame that waits.
    if (run.unread && run.held.length) return this.read(run);
    run.timer = setTimeout(() => {
      run.timer = undefined;
      if (run.unread) void this.read(run);
      else this.forget(run);
    }, READ_INTERVAL_MS);
    for (const frame of run.held.splice(0)) this.receive(frame);
  }

  private forget(run: Run): void {
    clearTimeout(run.timer);
    this.runs.delete(run.reply.runId);
  }
}

const isAddition = ({ state, message, replace }: Record<string, unknown>): boolean =>
  state === 'delta' && !isRecord(message) && replace !== true;

function closesParagraph(event: string, { stream, data }: Record<string, unknown>): boolean {
  if (event !== 'agent' || !isRecord(data)) return false;
  return (stream === 'tool' && data.phase === 'start') || (stream === 'item' && data.kind === 'preamble');
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);
