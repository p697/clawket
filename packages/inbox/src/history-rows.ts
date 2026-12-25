/* From the messages of one history page to the rows `turn-model.ts` reads. */
import type { ChatMessage } from '@clawket/agent-protocol';
import {
  isAssistantDeliveryMirrorMessage,
  isSilentReplyPrefixText,
  isSilentReplyText,
} from './message-display';
import { failureOf, isTranscriptBoundaryNotice } from './notices';
import type { Say } from './say';
import {
  cue,
  isHeartbeatAcknowledgement,
  isHeartbeatPrompt,
  note,
  reply,
  sanitizeUserMessageText,
  spoken,
} from './spoken';
import { isSystemPrompt, type TurnRow } from './turn-model';
import { giftOf, isGift, type Desk, type Gift } from './turn-files';

export type Row = TurnRow & { message: ChatMessage; gift?: Gift; failure?: Say };

export interface Rows {
  rows: Row[];
  /** What to say about the turn a row belongs to, by the row's index. */
  notes: Map<number, Say>;
  /** Index of the first row of each heartbeat. */
  heartbeats: Set<number>;
  /** Ids of messages nobody has to see: written for a client, silent, or told by another row. */
  skipped: string[];
}

/** `NO_REPLY`, or what a cut stream left of it. A bare "NO" may well be the answer. */
const silent = (text: string): boolean =>
  isSilentReplyText(text) || (text.includes('_') && isSilentReplyPrefixText(text));

type Tool = NonNullable<TurnRow['tool']>;

/** The Gateways store a call and its result as two messages. */
function settled(call: Row, result: ChatMessage): Tool {
  const { tool: first, timestampMs } = call;
  const { tool: last, text } = result;
  const startedAtMs = first!.startedAtMs ?? timestampMs ?? last!.startedAtMs;
  const finishedAtMs = last!.finishedAtMs ?? result.timestampMs;
  return {
    ...first!,
    status: last!.status,
    input: first!.input ?? last!.input,
    output: last!.output ?? (text || undefined),
    ...(last!.durationMs === undefined ? {} : { durationMs: last!.durationMs }),
    ...(startedAtMs === undefined ? {} : { startedAtMs }),
    ...(finishedAtMs === undefined ? {} : { finishedAtMs }),
  };
}

/**
 * Rows carry neither `turnId` nor `incoming`: a `Turn` has room for one message, so a guide sent into a running
 * reply and the words of someone else in a group each begin a turn. Otherwise nobody would see them.
 */
export function readRows(messages: readonly ChatMessage[], agent: string, desk?: Desk): Rows {
  const rows: Row[] = [];
  const notes = new Map<number, Say>();
  const heartbeats = new Set<number>();
  const skipped: string[] = [];
  const calls = new Map<string, number>();
  // Where the source marks the turns nobody prompted, the text of a notice decides nothing.
  const marked = messages.some((message) => message.startsTurn);
  let woken = false;
  let heartbeat: 'begins' | 'goes on' | undefined;
  let arrived: Say | undefined;

  const skip = (message: ChatMessage) => skipped.push(message.id);
  const last = () => rows.length - 1;
  const boundary = (message: ChatMessage) =>
    rows.push({ id: message.id, role: 'system', text: '', boundary: true, message });

  const push = (message: ChatMessage, row: Omit<Row, 'id' | 'message'>) => {
    if (heartbeat === 'begins') {
      heartbeats.add(rows.length);
      heartbeat = 'goes on';
    }
    const { timestampMs } = message;
    rows.push({ id: message.id, ...(timestampMs === undefined ? {} : { timestampMs }), ...row, message });
  };

  const pushAgent = (message: ChatMessage, row: Omit<Row, 'id' | 'message'>) => {
    if (arrived) notes.set(rows.length, arrived);
    arrived = undefined;
    if (woken) heartbeat = undefined;
    push(message, { ...row, ...(woken ? { startsTurn: true } : {}) });
    woken = false;
  };

  const startHeartbeat = (message: ChatMessage) => {
    boundary(message);
    heartbeat = 'begins';
    woken = false;
    arrived = undefined;
  };

  const readUser = (message: ChatMessage) => {
    const clean = sanitizeUserMessageText(message.text);
    if (isSystemPrompt({ role: 'user', text: clean })) return push(message, { role: 'user', text: clean });
    const text = spoken(message.text);
    if (text || message.attachments?.length) {
      woken = false;
      heartbeat = arrived = undefined;
      const { idempotencyKey } = message;
      return push(message, { role: 'user', text, ...(idempotencyKey ? { idempotencyKey } : {}) });
    }
    skip(message);
    if (isHeartbeatPrompt(message.text)) return startHeartbeat(message);
    const said = note('user', message.text);
    if (cue(message.text)) {
      if (!marked) woken = true;
      arrived = said;
    } else if (said && rows.length) notes.set(last(), said);
  };

  const readSpeech = (message: ChatMessage) => {
    if (isAssistantDeliveryMirrorMessage(message)) return skip(message);
    const raw = desk ? message.text : (message.artifactDisplayText ?? message.text);
    let text = reply(raw);
    if (silent(text) || (heartbeat && isHeartbeatAcknowledgement(text))) text = '';
    if (text.trim() || message.attachments?.length) {
      pushAgent(message, { role: 'assistant', text, attachments: !!message.attachments?.length });
    } else if (!message.tool) {
      const said = note('assistant', raw);
      if (said && rows.length) notes.set(last(), said);
      skip(message);
    }
  };

  const readTool = (message: ChatMessage) => {
    const tool = message.tool;
    if (!tool) return skip(message);
    const call = message.role === 'tool' && tool.callId ? calls.get(tool.callId) : undefined;
    if (call !== undefined) {
      rows[call] = { ...rows[call]!, tool: settled(rows[call]!, message) };
      calls.delete(tool.callId!);
      return skip(message);
    }
    if (desk && isGift(tool.name)) {
      // A gift with a wrong path is no gift. The Agent tries again.
      if (tool.status === 'error') return skip(message);
      const gift = giftOf(tool, desk);
      if (gift) return pushAgent(message, { role: 'assistant', text: '', attachments: true, gift });
    }
    if (message.role === 'assistant' && tool.callId) calls.set(tool.callId, rows.length);
    const output = tool.output ?? (message.role === 'tool' && message.text ? message.text : undefined);
    pushAgent(message, { role: 'tool', text: '', tool: { ...tool, output } });
  };

  for (const message of messages) {
    if (message.heartbeat) startHeartbeat(message);
    if (message.startsTurn) woken = true;
    if (message.role === 'user') readUser(message);
    else if (message.role === 'system') {
      const failure = failureOf(message, agent);
      if (isTranscriptBoundaryNotice(message)) {
        boundary(message);
        heartbeat = undefined;
        calls.clear();
        skip(message);
      } else if (failure) push(message, { role: 'system', text: message.text, failure });
      else if (message.text.trim()) {
        // Written when the work was over, as a summary is: its time is not part of the turn.
        push(message, { role: 'system', text: message.text.trim(), event: 'system', timestampMs: undefined });
      } else skip(message);
    } else {
      if (message.role === 'assistant') readSpeech(message);
      if (message.role === 'tool' || message.tool) readTool(message);
    }
  }
  // Woken, but nothing said yet: the reply before it is over all the same.
  if (woken && !marked) boundary(messages.at(-1)!);
  return { rows, notes, heartbeats, skipped };
}
