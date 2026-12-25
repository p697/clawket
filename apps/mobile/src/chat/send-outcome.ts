import {
  AdapterError,
  LocalSendRejectedError,
  sendRefusal,
  type Capabilities,
  type SendRefusal,
} from '@clawket/agent-protocol';
import { sanitizeReplyFailure } from './reply-failure';

/**
 * What a failed `prompt` proves. Every value but `unsure` means that nothing
 * reached the Agent. A lost socket, a timeout or a remote error proves nothing:
 * the message may have arrived, so nobody may send it again on their own.
 */
export type SendOutcome = 'unsure' | 'permissions' | 'tooLarge' | SendRefusal;

export function classifySendError(
  error: unknown,
  capabilities: Pick<Capabilities, 'sessionPermissions'>,
): SendOutcome {
  // This fixed native guard rejects before dispatch.
  if (capabilities.sessionPermissions && error instanceof AdapterError
    && error.recoveryAction === 'confirm_permissions') return 'permissions';
  if (error instanceof LocalSendRejectedError) return 'tooLarge';
  return sendRefusal(sendErrorDetails(error)) ?? 'unsure';
}

export function sendErrorDetails(error: unknown): string {
  return sanitizeReplyFailure(error instanceof Error ? error.message : String(error ?? ''));
}
