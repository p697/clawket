import type { ChatMessage } from '@clawket/agent-protocol';
import { endsGatewayRun, gatewayMessageText, mapGatewayHistoryMessage, mapGatewayHistoryMessages, preserveOpenClawCliHistorySegments, reconcileOpenClawArtifactHistory, toTurns } from '@clawket/inbox';
import type { Last, RunUpdate } from '../backend';
import type { Json } from '../store/files';
import { sentenceFor } from './failure';
import { json, list, text } from './read';

/** Before the names of files that people sent, which the Gateway keeps in a folder instead of listing them as artifacts. */
export const INBOUND = 'inbound:';

const meta = (row: unknown): Json => json(json(row).__openclaw);
export const idOf = (row: unknown): string | undefined => text(meta(row).id);
export const isReset = (row: unknown): boolean => json(row).role === 'system' && meta(row).kind === 'reset';
/** Where a row stands in the transcript. The Gateway sorts them by time, which is not always the same. */
export const placeOf = (row: unknown): number => Number(json(meta(row).transcriptPosition).rawSeq);

/** Files of a person are told beside the text. */
function received(row: Json): Json {
  const files = list(meta(row).media).map(json).flatMap(({ contentType, fileName, kind, url }) => {
    const name = /^media:\/\/inbound\/([^/\\]+)$/.exec(text(url) ?? '')?.[1];
    if (!name) return [];
    return [{
      type: kind === 'image' ? 'image' : 'file', artifactId: INBOUND + name, mimeType: text(contentType) ?? 'application/octet-stream',
      name: text(fileName) ?? name,
    }];
  });
  if (files.length === 0) return row;
  const { content } = row;
  // The same pictures may stand in the text too, there without a way to load them.
  const said = Array.isArray(content) ? content.filter((block) => json(block).type === 'text') : [{ type: 'text', text: text(content) ?? '' }];
  return { ...row, content: [...said, ...files] };
}

/** The error of the model that ended a turn. Its words stay here, because they can name an account. */
function errorOf(row: Json): string | undefined {
  if (row.role === 'custom' && row.customType === 'run-failed-before-reply') return text(json(row.details).error) ?? gatewayMessageText(row);
  return row.role === 'assistant' && row.stopReason === 'error' ? text(row.errorMessage) ?? '' : undefined;
}

/** `isActive`: a run goes on, so an error at the end may be followed by another try. */
function prepared(rows: readonly unknown[], isActive: boolean): Json[] {
  const known = rows.map(json);
  return known.flatMap((row, index) => {
    if (row.role === 'user') return [received(row)];
    const error = errorOf(row);
    if (error === undefined) return [row];
    const next = known.slice(index + 1).find(({ role }) => role === 'user' || role === 'assistant' || role === 'custom');
    const isLast = next ? next.role === 'user' : !isActive;
    const hasText = row.role === 'assistant' && gatewayMessageText(row) !== '';
    const notice = { role: 'system', content: sentenceFor(error), timestamp: row.timestamp, __openclaw: { id: `${idOf(row) ?? index}:failed` } };
    return [...(hasText ? [row] : []), ...(isLast ? [notice] : [])];
  });
}

/** The rows of `chat.history` as messages, oldest first. */
export function messagesOf(session: string, rows: readonly unknown[], isActive = false): ChatMessage[] {
  const known = prepared(rows, isActive);
  return reconcileOpenClawArtifactHistory(preserveOpenClawCliHistorySegments(session, known, mapGatewayHistoryMessages(session, known)));
}

/** What a history says about runs. Undefined `isActive`: this Gateway does not say, so nobody knows. */
export function activityOf(answer: Json): { isActive?: boolean; runs: string[] } {
  const { activeRunIds, hasActiveRun = answer.hasActiveRun } = json(answer.sessionInfo);
  // Only the first has words. It leaves out what other programs began, which the list has where the Gateway knows it.
  const runs = [...new Set([json(answer.inFlightRun).runId, ...list(activeRunIds)].flatMap((id) => text(id) ?? []))];
  const isActive = hasActiveRun === true || runs.length > 0 || (hasActiveRun === false ? false : undefined);
  return { runs, ...(isActive === undefined ? {} : { isActive }) };
}

/** The Gateway keeps what a stopped reply had said so far, and marks it. */
const wasStopped = (row: Json): boolean => row.stopReason === 'aborted' || row.openclawAbort !== undefined;

/** How the conversation ended, by the turns that a page would show. Undefined when these rows do not tell. */
export function endOf(session: string, rows: readonly unknown[]): Last | undefined {
  const last = rows.map(json).filter(({ role }) => role === 'user' || role === 'assistant').at(-1);
  if (last?.role === 'assistant' && wasStopped(last)) return { is: 'stopped' };
  const turn = toTurns(messagesOf(session, rows), { agent: 'openclaw' }).turns.at(-1);
  const said = turn?.reply.at(-1);
  if (said?.failed) return { is: 'failed', line: said.failed === true ? { say: 'stop.error' } : said.failed };
  if (said?.text) return { is: 'reply', text: said.text };
  return turn?.me && !said ? { is: 'prompt', text: turn.me.text } : undefined;
}

/** Whether a reply that was completed or stopped follows the message that began this run. */
export function isAnswered(run: string, rows: readonly unknown[]): boolean {
  const known = rows.map(json);
  const prompt = known.map((row) => mapGatewayHistoryMessage('', row, 0)).findIndex((message) => message?.role === 'user' && message.idempotencyKey === run);
  return prompt >= 0 && known.slice(prompt + 1).some((row) => wasStopped(row) || endsGatewayRun(row));
}

/** The end of a run that was missed, as the history has it. */
export function finishOf(session: string, rows: readonly unknown[]): Omit<Extract<RunUpdate, { type: 'run_finished' }>, 'type' | 'sessionKey' | 'runId'> {
  const end = endOf(session, rows);
  switch (end?.is) {
    case 'reply':
      return { stopReason: 'end_turn', message: { role: 'assistant', content: end.text } };
    case 'stopped':
      return { stopReason: 'cancelled' };
    case 'failed':
      return { stopReason: 'error', failed: end.line };
    case 'prompt':
      return { stopReason: 'error', failed: { say: 'stop.noReply' } };
    default:
      return { stopReason: 'end_turn' };
  }
}
