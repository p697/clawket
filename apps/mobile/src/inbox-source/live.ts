import type { BackendKind, SessionHistory, SessionUpdate } from '@clawket/agent-protocol';
import { describeStep, isSilentReplyPrefixText, stripAppDirectives, type Live, type Text } from '@clawket/inbox';

import { mapAdapterChatMessage, mapAdapterSessionUpdate } from '../chat/adapterUpdates';
import { recoverLiveRunPresentation, replyTextSegments } from '../chat/liveRunThread';
import { reduceLiveRun, trackRun, type LiveRun } from '../chat/run-reducer';
import { markSessionRunDelta, rememberSessionRunIdentity, type SessionRunState } from '../chat/sessionRunState';
import { finalReplyTail } from '../chat/streamText';
import type { UiMessage } from '../types/chat';

interface Run {
  shown: LiveRun;
  /** What each tool that still runs is doing, the newest last. */
  tools: Map<string, Text>;
  /** Seen from its start. Otherwise the history knows more of it. */
  whole: boolean;
}

const EMPTY: LiveRun = { segments: [], tools: [], tail: null, tailAt: null, commentaryItemId: null };

const clean = (text: string): string => stripAppDirectives(text).trim();

function doingOf({ rawInput, title }: Extract<SessionUpdate, { type: 'tool_call' }>, { toolName }: UiMessage): Text {
  const { kind, title: own } = describeStep({ name: toolName ?? title, input: rawInput, status: 'running', summary: title }, 0);
  return own ?? { say: `doing.${kind}` };
}

/** The runs of one connection as far as this phone heard them, by the conversation that shows them. */
export class LiveRuns {
  private readonly states = new Map<string, SessionRunState>();
  private readonly runs = new Map<string, Run>();
  /** A run that is over does not come back, whatever arrives late. By session. */
  private readonly over = new Map<string, Set<string>>();
  private readonly heard = new Map<string, number>();

  constructor(private readonly backend: BackendKind, private readonly now: () => number) {}

  /** `session`: the conversation that shows it. True when there is something new to show. */
  observe(session: string, update: SessionUpdate): boolean {
    if (!('runId' in update) || !update.runId || this.isOver(session, update.runId)) return false;
    const now = this.now();
    const change = mapAdapterSessionUpdate({ ...update, sessionKey: session }, { now: () => now });
    switch (change.type) {
      case 'run_finished':
        this.end(session, update.runId);
        this.over.set(session, (this.over.get(session) ?? new Set()).add(update.runId));
        return true;
      case 'run_started':
      case 'agent_thought_chunk':
      case 'agent_message_chunk':
      case 'agent_commentary_chunk':
      case 'tool_call':
      case 'tool_call_update':
        break;
      default:
        return false;
    }
    this.heard.set(session, now);
    const datesParagraphs = this.backend === 'codex';
    const known = this.states.get(session)?.runId === change.runId ? this.runs.get(session) : undefined;
    trackRun(this.states, change, { datesParagraphs, now });
    const run = known ?? { shown: EMPTY, tools: new Map<string, Text>(), whole: change.type === 'run_started' };
    if (!known) this.runs.set(session, run);
    if (change.type === 'run_started' || change.type === 'agent_thought_chunk') return !known;

    const { runId, startedAt } = this.states.get(session)!;
    const before = run.shown;
    run.shown = reduceLiveRun(before, change, { runId, startedAt, datesParagraphs, now });
    if (update.type === 'tool_call' && change.type === 'tool_call' && (update.status ?? 'running') === 'running') {
      run.tools.set(update.toolCallId, doingOf(update, change.message));
    }
    if (update.type === 'tool_call_update' && update.status !== 'running') run.tools.delete(update.toolCallId);
    return !known || run.shown !== before;
  }

  /**
   * Goes on from what the history knows of the run, where this phone has missed a part of it. What was heard
   * since then is in there as well: both came over one socket, in order.
   */
  adopt(session: string, { activeRun, messages }: Pick<SessionHistory, 'activeRun' | 'messages'>): void {
    if (!activeRun || this.isOver(session, activeRun.runId)) return;
    const { inputMessageId, inputMessageKey, runId, startedAtMs, turnId } = activeRun;
    const state = this.states.get(session);
    const same = state?.runId === runId ? state : undefined;
    if (same && startedAtMs) same.startedAt = Math.min(same.startedAt, startedAtMs);
    if (state && this.runs.get(session)?.whole) return;
    const now = this.now();
    const streamed = same?.streamText ?? '';
    const text = streamed.length > activeRun.text.length ? streamed : activeRun.text;
    markSessionRunDelta(this.states, session, runId, text, startedAtMs ?? now, true);
    rememberSessionRunIdentity(this.states, session, runId, turnId, inputMessageId, inputMessageKey);
    const rows = messages.flatMap((message) => mapAdapterChatMessage(message) ?? []);
    const { segments, tools } = recoverLiveRunPresentation(text, rows, turnId, inputMessageId, inputMessageKey);
    this.runs.set(session, {
      shown: { ...EMPTY, segments, tools, tail: finalReplyTail(text, replyTextSegments(segments)) },
      tools: this.runs.get(session)?.tools ?? new Map(),
      whole: true,
    });
    this.heard.set(session, now);
  }

  /** Its end was heard. Some backends tell it twice. */
  isOver(session: string, runId: string): boolean {
    return this.over.get(session)?.has(runId) === true;
  }

  /** The backend says that nothing runs there. */
  end(session: string, runId?: string): void {
    const state = this.states.get(session);
    if (!state || (runId && state.runId !== runId)) return;
    this.states.delete(session);
    this.runs.delete(session);
  }

  /** After a gap nobody knows what still runs. */
  clear(): void {
    for (const known of [this.states, this.runs, this.over, this.heard]) known.clear();
  }

  /** When it last gave a sign, or was confirmed. */
  heardAt(session: string): number {
    return this.heard.get(session) ?? 0;
  }

  confirm(session: string): void {
    this.heard.set(session, this.now());
  }

  /** What the reply says so far, for a run that ends without its last message. */
  textOf(session: string): string | undefined {
    return this.states.get(session)?.streamText ?? undefined;
  }

  /** Its steps with the times this phone measured. */
  stepsOf(session: string): readonly UiMessage[] {
    return this.runs.get(session)?.shown.tools ?? [];
  }

  doing(session: string): Text | undefined {
    const run = this.runs.get(session);
    return run && [...run.tools.values()].at(-1);
  }

  sessions(): Iterable<string> {
    return this.states.keys();
  }

  read(session: string): Live | undefined {
    const state = this.states.get(session);
    const run = this.runs.get(session);
    if (!state || !run) return undefined;
    const { segments, tail, tools } = run.shown;
    // The beginning of a reply nobody is to see looks like a word.
    const text = tail && !isSilentReplyPrefixText(tail) ? clean(tail) : '';
    const doing = this.doing(session) ?? (text ? undefined : { say: 'doing.thinking' });
    return {
      runId: state.runId,
      text,
      startedAt: state.startedAt,
      ...(doing ? { doing } : {}),
      steps: tools.length,
      said: segments.map((segment) => clean(segment.text)).filter(Boolean),
    };
  }
}
