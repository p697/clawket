import type { Capabilities, SessionDescriptor } from '@clawket/agent-protocol';
import { routeOf, type Level, type Route, type Standing, type Text } from '@clawket/inbox';

import { takesMessage, takesQueuedMessage } from '../chat/inbox-rows';

export interface RouteInputs {
  /** Product name, or the connection's label for a local model. */
  agent: string;
  up: boolean;
  level: Level;
  /** Absent for a standing conversation nobody has written to. */
  session?: SessionDescriptor;
  capabilities: Capabilities;
  /** A change of its permissions was sent, and no answer says whether it holds. */
  unconfirmed: boolean;
  asked: boolean;
  /** The run in progress. Its id is empty while only the list says that there is one. */
  runId?: string;
  channel?: Text;
}

type Held = Pick<Standing, 'folderGone' | 'holder' | 'queue'>;

/** Who has the conversation. The shared rules decide whether a message goes in, as for the native Thread. */
function heldBy(session: SessionDescriptor, capabilities: Capabilities): Held {
  const { continuationBlockedReason, continuationHolderApp, hasActiveRun, project } = session;
  if (project?.available === false || continuationBlockedReason === 'project_unavailable') return { folderGone: true };
  if (takesMessage(session, capabilities.sessionBranch === true)) return {};
  if (session.canContinue !== false || continuationBlockedReason !== 'in_use') return { holder: 'unknown' };
  return {
    holder: !continuationHolderApp ? 'program' : {
      app: continuationHolderApp,
      ...(capabilities.sessionHolderRelease ? { quit: hasActiveRun ? 'busy' as const : 'idle' as const } : {}),
    },
    ...(capabilities.sessionQueue && takesQueuedMessage(session) ? { queue: true as const } : {}),
  };
}

/** Where a message for the conversation would go now. */
export function routeFor(inputs: RouteInputs): Route {
  const { agent, asked, capabilities, channel, level, runId, session, unconfirmed, up } = inputs;
  return routeOf({
    agent,
    ...(up ? {} : { down: true }),
    ...(level === 'open' ? {} : { locked: true }),
    ...(session ? heldBy(session, capabilities) : {}),
    ...(unconfirmed ? { unconfirmed: { page: 'thread' } } : {}),
    ...(asked ? { asked: true } : {}),
    ...(runId === undefined ? {} : { live: { steer: capabilities.steer === true && runId !== '' } }),
    ...(capabilities.sessionBranch ? { branches: true } : {}),
    ...(channel === undefined ? {} : { channel }),
  });
}
