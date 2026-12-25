import {
  gatewayMessageText, HeadlessReplies, isSilentReplyText, OpenClawHeartbeats, OpenClawReplies, resolveCronRunSessionKey, routeGatewayEvent,
  type HeadlessReply, type OpenClawEvents,
} from '@clawket/inbox';
import type { RunUpdate } from '../backend';
import { whyFailed } from './failure';
import type { Frame } from './wire';

const MOST_ENDED = 500;

interface Run {
  id: string;
  session: string;
  /** What the Gateway calls the conversation, which for a run of a schedule is a key of its own. */
  own: string;
  text: string;
  /** The steps that have been told, and whether each is over. */
  steps: Map<string, boolean>;
  heardAt: number;
}

type Finished = Omit<Extract<RunUpdate, { type: 'run_finished' }>, 'type' | 'sessionKey' | 'runId'>;
type Other = Exclude<keyof OpenClawEvents, `chat${string}` | `heartbeat${string}`>;

interface RunsParts {
  tell(update: RunUpdate): void;
  /** What the history has of a reply whose beginning never came. */
  read(reply: HeadlessReply): Promise<string | undefined>;
  /** A content or the list is another now. */
  changed(session?: string): void;
  /** Everything that is not about a run. */
  other<K extends Other>(event: K, payload: OpenClawEvents[K]): void;
}

/** The runs of a Gateway, from the frames that it sends to everybody who listens. */
export class GatewayRuns {
  private readonly runs = new Map<string, Run>();
  /** A run that is over does not come back, whatever arrives late. */
  private readonly ended = new Set<string>();
  /** Messages of our own on their way. The answer to one is a run, even if it says nothing. */
  private readonly expected = new Set<string>();
  /** The hub shows one run of a conversation. Two are there while a message waits for the run before it. */
  private readonly shown = new Map<string, string>();
  private readonly replies = new OpenClawReplies();
  private readonly heartbeats = new OpenClawHeartbeats();
  private heartbeatRuns = new Set<string>();
  private readonly headless = new HeadlessReplies({
    route: ({ event, payload }) => routeGatewayEvent(event, payload, this.emit, Date.now, this.heartbeatRuns, this.replies).headlessReply,
    read: (reply) => this.parts.read(reply),
    show: ({ runId, sessionKey }, text) => this.write(runId, sessionKey, text),
  });

  constructor(private readonly parts: RunsParts) {}

  hear({ event, payload, seq }: Frame): void {
    this.replies.follow(seq);
    // The steps of a run come as `agent` to whoever began it, and as `session.tool` to everybody else.
    this.headless.receive({ event: event === 'session.tool' ? 'agent' : event, payload });
  }

  /** Another connection takes over. The runs may still go on. */
  reset(): void {
    this.replies.reset();
    this.headless.reset();
    this.heartbeats.clear();
    this.heartbeatRuns = new Set();
  }

  /** Nobody can tell any more what became of them. */
  forget(): void {
    this.runs.clear();
    this.shown.clear();
  }

  isRunning(session: string): boolean {
    return [...this.runs.values()].some((run) => run.session === session);
  }

  has(session: string, id: string): boolean {
    return this.runs.get(id)?.session === session;
  }

  /** The key to stop it by. */
  ownKey(id: string): string | undefined {
    return this.runs.get(id)?.own;
  }

  /** OpenClaw counts its own checks as runs. */
  isHeartbeat(session: string, askedAt: number): boolean {
    return this.heartbeats.explains(session, askedAt);
  }

  expect(id: string): void {
    this.expected.add(id);
  }

  unexpect(id: string): void {
    this.expected.delete(id);
  }

  begin(id: string, session: string): void {
    this.run(id, session);
    this.unexpect(id);
  }

  /** From a history that was read while it went on. What the frames said since is newer. */
  join(id: string, session: string, text: string | undefined): void {
    if (text && !this.runs.get(id)?.text) this.write(id, session, text);
    else this.run(id, session);
  }

  write(id: string, session: string, text: string): void {
    const run = this.run(id, session);
    if (!run) return;
    run.text = text;
    if (this.show(run)) this.parts.tell({ type: 'agent_message_chunk', sessionKey: run.session, runId: id, text });
  }

  /** Silent since `since`, so a list from then on that does not name them as active is right. */
  silent(since: number): { id: string; session: string }[] {
    return [...this.runs.values()].filter(({ heardAt }) => heardAt < since);
  }

  finish(id: string, session: string, how: Finished): void {
    this.unexpect(id);
    if (this.ended.has(id)) return;
    this.ended.add(id);
    if (this.ended.size > MOST_ENDED) this.ended.delete(this.ended.values().next().value!);
    const known = this.runs.get(id);
    this.runs.delete(id);
    const sessionKey = known?.session ?? resolveCronRunSessionKey(session)!;
    if (this.shown.get(sessionKey) === id) this.shown.delete(sessionKey);
    this.parts.tell({ type: 'run_finished', sessionKey, runId: id, ...how });
    this.parts.changed(sessionKey);
  }

  /** Undefined for one that is over. */
  private run(id: string, session: string | undefined): Run | undefined {
    const known = this.runs.get(id);
    if (known) {
      known.heardAt = Date.now();
      return known;
    }
    const key = resolveCronRunSessionKey(session);
    if (!key || this.ended.has(id)) return undefined;
    const run: Run = { id, session: key, own: session!, text: '', steps: new Map(), heardAt: Date.now() };
    this.runs.set(id, run);
    this.shown.set(key, id);
    this.parts.tell({ type: 'run_started', sessionKey: key, runId: id });
    this.parts.changed(key);
    return run;
  }

  /** False for a run that stands behind a newer one. When that is over, this one is told again. */
  private show({ id, session, text }: Run): boolean {
    const shown = this.shown.get(session);
    if (shown === id) return true;
    if (shown) return false;
    this.shown.set(session, id);
    this.parts.tell({ type: 'run_started', sessionKey: session, runId: id });
    if (text) this.parts.tell({ type: 'agent_message_chunk', sessionKey: session, runId: id, text });
    return true;
  }

  private step({ args, name, output, phase, runId, sessionKey, status, timestampMs, toolCallId }: OpenClawEvents['chatTool']): void {
    const run = this.run(runId, sessionKey);
    if (!run || run.steps.get(toolCallId) || !this.show(run)) return;
    const at = { sessionKey: run.session, runId, toolCallId };
    if (!run.steps.has(toolCallId)) {
      this.parts.tell({
        type: 'tool_call', ...at, title: name, ...(args === undefined ? {} : { rawInput: args }), status: 'running',
        ...(phase === 'start' && timestampMs ? { startedAtMs: timestampMs } : {}),
      });
    }
    run.steps.set(toolCallId, phase === 'result');
    if (phase !== 'result') return;
    this.parts.tell({
      type: 'tool_call_update', ...at, status, ...(output === undefined ? {} : { rawOutput: output }),
      ...(timestampMs ? { finishedAtMs: timestampMs } : {}),
    });
  }

  private final({ message, runId, sessionKey, unappliedInput, usage }: OpenClawEvents['chatFinal']): void {
    const text = gatewayMessageText(message);
    // The empty end of a message that another run has taken in. It never was a run of its own.
    if (!this.runs.has(runId) && !this.expected.has(runId) && !text) return this.parts.changed(resolveCronRunSessionKey(sessionKey));
    if (!sessionKey && !this.runs.has(runId)) return undefined;
    return this.finish(runId, sessionKey ?? '', {
      stopReason: 'end_turn',
      ...(text && !isSilentReplyText(text) ? { message: { role: 'assistant', content: text } } : {}),
      ...(usage ? { usage } : {}),
      ...(unappliedInput ? { unappliedInput } : {}),
    });
  }

  private readonly emit = <K extends keyof OpenClawEvents>(event: K, payload: OpenClawEvents[K]): void => {
    const heard = { [event]: payload } as { [E in keyof OpenClawEvents]?: OpenClawEvents[E] };
    if (heard.chatRunStart) this.run(heard.chatRunStart.runId, heard.chatRunStart.sessionKey);
    else if (heard.chatDelta) this.write(heard.chatDelta.runId, heard.chatDelta.sessionKey, heard.chatDelta.text);
    else if (heard.chatCommentary) this.comment(heard.chatCommentary);
    else if (heard.chatTool) this.step(heard.chatTool);
    else if (heard.chatFinal) this.final(heard.chatFinal);
    else if (heard.chatAborted) this.stopped(heard.chatAborted, { stopReason: 'cancelled' });
    else if (heard.chatError) this.stopped(heard.chatError, { stopReason: 'error', failed: whyFailed(heard.chatError.message) });
    else if (heard.heartbeatActivity || heard.heartbeatFinished) this.beat((heard.heartbeatActivity ?? heard.heartbeatFinished)!, heard.heartbeatFinished !== undefined);
    else if (!heard.chatCompaction) this.parts.other(event as Other, payload as OpenClawEvents[Other]);
  };

  private comment({ itemId, runId, sessionKey, text }: OpenClawEvents['chatCommentary']): void {
    const run = this.run(runId, sessionKey);
    if (run && this.show(run)) this.parts.tell({ type: 'agent_commentary_chunk', sessionKey: run.session, runId, itemId, text });
  }

  private stopped({ runId, sessionKey }: OpenClawEvents['chatAborted'], how: Finished): void {
    if (sessionKey || this.runs.has(runId)) this.finish(runId, sessionKey ?? '', how);
  }

  /** What it had to say is in the history, and it is no turn of work. */
  private beat({ runId, sessionKey }: OpenClawEvents['heartbeatActivity'], isOver: boolean): void {
    const session = resolveCronRunSessionKey(sessionKey);
    const wasTaken = this.heartbeats.observe(runId, session, isOver);
    if (isOver || wasTaken) this.parts.changed(session);
  }
}
