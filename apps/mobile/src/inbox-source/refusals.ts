import {
  AdapterError,
  changeRefusal,
  isRequestSettled,
  LocalSendRejectedError,
  runRefusal,
  type QueueReceipt,
  type SendRefusal,
} from '@clawket/agent-protocol';
import { Refused, type Route, type Say, type Text } from '@clawket/inbox';

import { sendErrorDetails, type SendOutcome } from '../chat/send-outcome';

export const OFFLINE: Say = { say: 'error.offline' };
export const TOO_LARGE: Say = { say: 'error.tooLarge' };
export const HANDLED: Say = { say: 'error.handled' };
export const UNCERTAIN: Say = { say: 'error.uncertain' };
export const UNSUPPORTED: Say = { say: 'error.unsupported' };
export const OTHER: Say = { say: 'error.other' };
export const JUST_FINISHED: Say = { say: 'error.justFinished' };

/** Who is meant: the Agent, and the program that has the conversation, or the Agent's own where nobody can name it. */
export interface Names {
  agent: string;
  app: Text;
}

/** The app of a phrase is a product name or a phrase itself. */
const withApp = (say: string, app: Text): Say => ({ say, with: { app } });

function refusalOfSend(code: SendRefusal, { agent, app }: Names): Say {
  switch (code) {
    case 'send_in_use':
      return withApp('error.heldBy', app);
    case 'send_task_running':
      return { say: 'error.busy', with: { agent } };
    case 'send_folder_access':
      return { say: 'error.folderAccess' };
    case 'send_agent_start':
      return { say: 'error.signInOnComputer', with: { agent } };
    case 'send_settings_unconfirmed':
      return withApp('error.settingsUnread', app);
    case 'send_node_outdated':
      return { say: 'error.nodeOld' };
    case 'send_bridge_outdated':
      return withApp('error.notOpen', app);
  }
}

/** Why the computer did not hand a message to the Agent. */
export function whyNotSent(outcome: Exclude<SendOutcome, 'unsure'>, names: Names): Say {
  if (outcome === 'permissions') return { say: 'route.confirmSettings' };
  return outcome === 'tooLarge' ? TOO_LARGE : refusalOfSend(outcome, names);
}

/** An adapter throws instead of rejecting only before it writes anything. */
export function whyThrown(error: unknown): Say {
  if (error instanceof LocalSendRejectedError) return TOO_LARGE;
  if (!(error instanceof AdapterError)) return OTHER;
  return error.code === 'unsupported' ? UNSUPPORTED : OFFLINE;
}

/** A guidance or a stop that provably never reached the Agent. Undefined: nobody can tell. */
export function whyRunRefused(error: unknown, { app }: Names): Say | undefined {
  if (error instanceof LocalSendRejectedError) return TOO_LARGE;
  switch (runRefusal(sendErrorDetails(error))) {
    case 'run_over':
      return JUST_FINISHED;
    case 'run_in_app':
      return withApp('error.runsIn', app);
    case 'run_unsupported':
      return UNSUPPORTED;
    case 'run_changed':
      return OTHER;
    default:
      return undefined;
  }
}

/** A change of a conversation or of its settings that was provably not made. Undefined: nobody can tell. */
export function whyUnchanged(error: unknown, busy: Say = OTHER, gone: Say = UNSUPPORTED): Say | undefined {
  if (error instanceof Refused) return error.why;
  if (error instanceof LocalSendRejectedError) return TOO_LARGE;
  if (error instanceof AdapterError && error.code === 'unsupported') return UNSUPPORTED;
  switch (changeRefusal(sendErrorDetails(error))) {
    case 'change_busy':
      return busy;
    case 'change_folder_gone':
      return { say: 'error.projectGone' };
    case 'change_name_taken':
      return { say: 'error.nameTaken' };
    case 'change_choice_gone':
      return gone;
    case 'change_full':
    case 'change_not_here':
      return UNSUPPORTED;
    default:
      return undefined;
  }
}

/** Why something could not be read. */
export function whyUnread(error: unknown): Say {
  if (error instanceof AdapterError && error.code !== 'server') return error.code === 'unsupported' ? UNSUPPORTED : OFFLINE;
  return whyUnchanged(error) ?? OTHER;
}

export const whyQueueRefused = ({ reason }: Extract<QueueReceipt, { status: 'rejected' }>, { app }: Names): Say =>
  (reason === 'full' ? { say: 'error.queueFull' } : withApp('error.notAccepted', app));

export const isLateAnswer = (error: unknown): boolean => isRequestSettled(sendErrorDetails(error));

/** A route that takes no message, as the refusal of one. */
export function whyNoRoute(route: Extract<Route, { how: 'no' | 'handover' }>): Say {
  if (route.how === 'handover') return withApp('route.askFirst', route.app);
  return typeof route.why === 'string' ? { say: 'route.other' } : route.why;
}

export const refuse = (why: Say): never => {
  throw new Refused(why);
};
