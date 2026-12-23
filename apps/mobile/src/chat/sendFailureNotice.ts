import { sendRefusal, type SendRefusal } from '@clawket/agent-protocol';

type Translate = (key: string, options: { ns: 'chat' }) => string;

/**
 * A send the computer refused for a named reason reads as that reason, not as
 * a generic failure. Exact Bridge-authored sentences only: any other text keeps
 * the generic line, and the original stays available under Details.
 * The sentences live in agent-protocol's `send-refusal.ts`, shared by all clients.
 * Keep literal keys and namespaces visible to the locale-pruning check.
 */
export function localizeSendFailure(
  details: string | null | undefined,
  t: Translate,
): string {
  return localizeSendRefusal(details, t) ?? t('Sending failed. Check the conversation before trying again.', { ns: 'chat' });
}

/** Only an exact Bridge notice earns its own, immediately actionable banner. */
export function localizeSendRefusal(details: string | null | undefined, t: Translate): string | undefined {
  const code = sendRefusal(details);
  return code && sendRefusalCopy(code, t);
}

/** The desktop and web clients receive the code alone and read the same line. */
export function sendRefusalCopy(code: SendRefusal, t: Translate): string {
  switch (code) {
    case 'send_in_use':
      return t('This conversation is in use on your computer. Send again when it is idle there.', { ns: 'chat' });
    case 'send_task_running':
      return t('A task may still be running in this conversation. Continue it on your computer.', { ns: 'chat' });
    case 'send_folder_access':
      return t('The Agent did not start in this folder. If your computer is asking for access to the folder, allow it there, then send again.', { ns: 'chat' });
    case 'send_agent_start':
      return t('The Agent did not start. Check its sign-in on your computer.', { ns: 'chat' });
    case 'send_settings_unconfirmed':
      return t('The settings of this conversation could not be confirmed. Continue it on your computer first, then send again.', { ns: 'chat' });
    case 'send_node_outdated':
      return t('This older conversation needs a newer Node.js. Update Node.js on your computer to 22.15 or later, restart Clawket there, then send again.', { ns: 'chat' });
    case 'send_bridge_outdated':
      return t('This conversation cannot be continued from the phone yet. Update Clawket on your computer, or open Codex there.', { ns: 'chat' });
  }
}
