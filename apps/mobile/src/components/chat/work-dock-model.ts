import { formatElapsedClock, formatElapsedLabel, stepCountLabel, type Translate } from '../../chat/turn-model';
import type { UiMessage } from '../../types/chat';
import { unwrapShellCommand } from '../../utils/tool-display';
import { liveTurnMessages, type TurnWork } from './turn-work';
import type { RunWorkIdentity } from '../../chat/turnIdentity';

/**
 * What the work dock says (tool process design C, owner decision
 * 2026-10-02). It names the step running now; between steps the Agent is
 * thinking, and while its words stream it is replying. A request waiting for
 * the user outranks all of that, and a lost connection outranks everything.
 */
export type WorkDockPhase =
  | Readonly<{ kind: 'thinking' }>
  | Readonly<{ kind: 'step'; step: UiMessage }>
  | Readonly<{ kind: 'replying' }>
  | Readonly<{ kind: 'stopping'; label: string }>
  | Readonly<{ kind: 'approval'; request: UiMessage }>
  | Readonly<{ kind: 'question' }>
  | Readonly<{ kind: 'offline' }>;

/**
 * A running turn that has neither used a tool nor said a word for this long
 * raises the dock to say the Agent is thinking; a quick reply never does.
 */
export const WORK_DOCK_GRACE_MS = 1_000;

/** The newest turn has said something so far. `messages` is newest-first. */
export function liveTurnHasWords(messages: ReadonlyArray<UiMessage>, active?: RunWorkIdentity): boolean {
  return liveTurnMessages(messages, active).some(message => message.role === 'assistant' && message.text.trim().length > 0);
}

/** The newest turn's reply is streaming words. `messages` is newest-first. */
function isReplying(messages: ReadonlyArray<UiMessage>, active?: RunWorkIdentity): boolean {
  for (const message of liveTurnMessages(messages, active)) {
    if (message.role === 'tool' && !message.approval) return false;
    if (message.role === 'assistant' && message.text.trim()) return message.streaming === true;
  }
  return false;
}

/**
 * The running turn's phase. A waiting question is not resolved here: it
 * takes the dock's place above the composer itself (`AgentQuestions`).
 */
export function resolveWorkDockPhase({
  work,
  messages,
  offline,
  stopping,
  active,
}: Readonly<{
  work: TurnWork;
  /** Newest-first, as the controller keeps them. */
  messages: ReadonlyArray<UiMessage>;
  offline: boolean;
  stopping?: string;
  active?: RunWorkIdentity;
}>): WorkDockPhase {
  if (offline) return { kind: 'offline' };
  if (work.pendingApproval) return { kind: 'approval', request: work.pendingApproval };
  if (stopping) return { kind: 'stopping', label: stopping };
  if (work.current) return { kind: 'step', step: work.current };
  if (isReplying(messages, active)) return { kind: 'replying' };
  return { kind: 'thinking' };
}

/** "0:42", "2:40", "1:05:03": the turn's elapsed time on the dock, shared with the desktop. */
export { formatElapsedClock };

/**
 * The dock's second line, shared with the work panel: which step and how far
 * along, and the turn's time. An approval shows
 * its command, a question what it asks, a lost connection what it means.
 */
export function formatWorkDockCaption({ phase, work, elapsed, detail, t }: Readonly<{
  phase: WorkDockPhase;
  work: TurnWork;
  elapsed?: number;
  detail?: string;
  t: Translate;
}>): string {
  if (phase.kind === 'offline') return t('The Agent may still be working on your computer', { ns: 'chat' });
  if (phase.kind === 'approval') {
    const approval = phase.request.approval;
    // The card keeps the exact command; the dock's summary drops a shell wrapper.
    return approval && approval.kind !== 'pair' ? unwrapShellCommand(approval.command.replace(/\s+/g, ' ').trim()) : '';
  }
  if (phase.kind === 'question') return detail?.replace(/\s+/g, ' ').trim() ?? '';
  const parts: string[] = [];
  const label = stepCountLabel({
    steps: work.steps,
    current: phase.kind === 'step' ? phase.step : undefined,
    running: work.running,
  }, t);
  if (label) parts.push(label);
  // Failures are not counted here (owner decision 2026-10-06): the panel marks each failed step.
  const elapsedLabel = formatElapsedLabel(elapsed, t);
  if (elapsedLabel) parts.push(elapsedLabel);
  return parts.join(' · ');
}
