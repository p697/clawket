import type { UiMessage } from '../types/chat';
import { liveReplyRenderKey, replyTextSegments, type StreamSegment } from './liveRunThread';
import { sameLiveToolCall, withToolMessage } from './liveToolMessages';
import {
  clearSessionRunState,
  markSessionRunDelta,
  markSessionRunStarted,
  rememberSessionRunIdentity,
  type SessionRunState,
} from './sessionRunState';
import { finalReplyTail, mergeStreamText, validStreamTimestamp } from './streamText';
import type { AdapterChatUpdate } from './useAdapterChatEvents';

type Update<T extends AdapterChatUpdate['type']> = Extract<AdapterChatUpdate, { type: T }>;

/** Everything a run in progress shows below the message that started it. */
export type LiveRun = Readonly<{
  /** Paragraphs that are complete, with their place among the tools. */
  segments: StreamSegment[];
  tools: UiMessage[];
  /** The paragraph that still grows. */
  tail: string | null;
  /** When it began, for an Agent that dates its paragraphs. */
  tailAt: number | null;
  /** The commentary item the tail shows; null while it is reply text. */
  commentaryItemId: string | null;
}>;

export type LiveRunContext = Readonly<{
  runId: string | null;
  startedAt: number | null;
  /** Codex tells when each paragraph began. */
  datesParagraphs: boolean;
  now: number;
}>;

/**
 * Which run each conversation has, who it answers and its reply so far, also for
 * conversations that are not on screen. True when the run's identity became known.
 */
export function trackRun(
  runs: Map<string, SessionRunState>,
  update: Update<'run_started' | 'agent_message_chunk' | 'agent_thought_chunk' | 'agent_commentary_chunk'
    | 'tool_call' | 'tool_call_update' | 'run_finished'>,
  { datesParagraphs, now }: Pick<LiveRunContext, 'datesParagraphs' | 'now'>,
): boolean {
  const { sessionKey, runId } = update;
  if (update.type === 'run_finished') {
    clearSessionRunState(runs, sessionKey, runId);
    return false;
  }
  if (update.type === 'agent_message_chunk') {
    const known = runs.get(sessionKey);
    const run = known?.runId === runId ? known : undefined;
    markSessionRunDelta(
      runs, sessionKey, runId,
      mergeStreamText(run?.streamText ?? null, update.text, update.textMode),
      now, update.textMode !== undefined,
      datesParagraphs && update.text.trim()
        ? validStreamTimestamp(run?.streamTimestampMs) ?? validStreamTimestamp(update.timestampMs) ?? now
        : undefined,
    );
  } else {
    markSessionRunStarted(runs, sessionKey, runId, now);
  }
  return 'turnId' in update
    && rememberSessionRunIdentity(runs, sessionKey, runId, update.turnId, update.inputMessageId, update.inputMessageKey);
}

/** Completes the growing paragraph, because something else follows it. */
export function settleLiveTail(run: LiveRun, { runId, startedAt, now }: LiveRunContext): LiveRun {
  const { segments, tools, tail, tailAt, commentaryItemId } = run;
  if (!tail?.trim()) return commentaryItemId ? { ...run, commentaryItemId: null } : run;
  const timestampMs = tailAt ?? now;
  return {
    segments: [...segments, {
      id: `stream_segment_${timestampMs}_${segments.length}`,
      ...(runId ? { renderKey: liveReplyRenderKey(startedAt, runId, segments.length) } : {}),
      text: tail,
      timestampMs,
      afterToolCount: tools.length,
      ...(commentaryItemId ? { commentaryItemId } : {}),
    }],
    tools,
    tail: null,
    tailAt: null,
    commentaryItemId: null,
  };
}

/** The same object comes back when the update shows nothing new. */
export function reduceLiveRun(
  run: LiveRun,
  update: Update<'agent_message_chunk' | 'agent_commentary_chunk' | 'tool_call' | 'tool_call_update'>,
  context: LiveRunContext,
): LiveRun {
  switch (update.type) {
    case 'agent_message_chunk': {
      // OpenClaw snapshots cover the entire run's reply text, including text
      // committed before tools, but never commentary. Delta backends must
      // retain repeated tokens.
      const grow = ({ segments, tail }: LiveRun) => update.textMode === 'snapshot'
        ? finalReplyTail(update.text, replyTextSegments(segments))
        : mergeStreamText(tail, update.text, update.textMode);
      // A live commentary paragraph ends only when reply text follows it.
      if (run.commentaryItemId && !grow(run).trim()) return run;
      const before = run.commentaryItemId ? settleLiveTail(run, context) : run;
      const tail = grow(before);
      return {
        ...before,
        tail,
        tailAt: before.tailAt ?? (context.datesParagraphs && tail.trim()
          ? validStreamTimestamp(update.timestampMs) ?? context.now : null),
      };
    }
    case 'agent_commentary_chunk': {
      const { itemId, text } = update;
      if (!text.trim()) return run;
      // Each commentary item is its own paragraph. A late update refreshes the
      // row that already shows it instead of opening a second one.
      const outdated = (shown: string) => shown.startsWith(text);
      const settled = run.segments.findIndex(segment => segment.commentaryItemId === itemId);
      if (settled >= 0) {
        if (outdated(run.segments[settled]!.text)) return run;
        return { ...run, segments: run.segments.map((segment, index) => index === settled ? { ...segment, text } : segment) };
      }
      if (run.commentaryItemId === itemId) return outdated(run.tail ?? '') ? run : { ...run, tail: text };
      // Reply text that turns out to be this commentary continues in place.
      const shown = run.tail?.trim() ?? '';
      const continues = !run.commentaryItemId && shown && text.startsWith(shown);
      return { ...(continues ? run : settleLiveTail(run, context)), tail: text, commentaryItemId: itemId };
    }
    case 'tool_call': {
      if (run.tools.some(tool => sameLiveToolCall(tool, update.message))) return run;
      const before = settleLiveTail(run, context);
      return { ...before, tools: withToolMessage(before.tools, update.message) };
    }
    case 'tool_call_update':
      return { ...run, tools: withToolMessage(run.tools, update.message) };
  }
}

/** A step with its latest state. The producer's own run time wins over one measured between two clocks. */
export function mergeToolUpdate(previous: UiMessage | undefined, update: UiMessage): UiMessage {
  const startedAt = update.toolStartedAt ?? previous?.toolStartedAt;
  const finishedAt = update.toolFinishedAt;
  return {
    ...previous,
    ...update,
    toolName: previous?.toolName ?? 'tool',
    toolDurationMs: update.toolDurationMs
      ?? (finishedAt && startedAt ? Math.max(0, finishedAt - startedAt) : undefined),
  };
}
