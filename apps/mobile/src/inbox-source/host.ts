import type { BackendKind, Capabilities } from '@clawket/agent-protocol';
import {
  agentFace,
  COMMANDS,
  type Command,
  type DownWhy,
  type Feature,
  type Host,
  type ItemAction,
  type Me,
  type Seat,
  type Text,
} from '@clawket/inbox';

import type { RosterConnectionGroup } from '../connection';
import { hasAssistants } from './ids';

export interface HostInputs {
  agent: BackendKind;
  name: string;
  /** Undefined while up. */
  down?: DownWhy;
  capabilities: Capabilities;
  /** The commands this source carries out. What it cannot do is never offered. */
  commands: ReadonlySet<Command>;
  /** Without it a conversation opens in the native Thread. */
  parity: boolean;
  group?: RosterConnectionGroup;
  /** The list has been read from the computer at least once. */
  ready: boolean;
  version?: string;
  fingerprint?: string;
  since: number;
  /** Devices that ask the owner to be let in. They are no request of an Agent. */
  pairRequests: number;
}

const FEATURES: Partial<Record<Feature, (can: Capabilities) => boolean | undefined>> = {
  conv: () => true,
  list: () => true,
  find: () => true,
  create: (can) => can.sessionCreate,
  models: (can) => can.models,
  skills: (can) => can.skills,
  archive: (can) => can.sessionArchive,
  remove: (can) => can.sessionDelete,
  reset: (can) => can.sessionReset,
  permissions: (can) => can.sessionPermissions,
};

const ACTIONS: Readonly<Record<ItemAction, [Command, (can: Capabilities) => boolean | undefined]>> = {
  rename: ['rename', (can) => can.sessionRename],
  archive: ['archive', (can) => can.sessionArchive],
  remove: ['remove', (can) => can.sessionDelete],
  reset: ['reset', (can) => can.sessionReset],
  model: ['model', (can) => can.models && can.modelPerSession],
  copy: ['create', (can) => can.sessionBranch],
};

export function actionsOf(capabilities: Capabilities, commands: ReadonlySet<Command>): ItemAction[] {
  return (Object.keys(ACTIONS) as ItemAction[]).filter((action) => {
    const [command, offered] = ACTIONS[action];
    return commands.has(command) && offered(capabilities) === true;
  });
}

function featuresOf({ capabilities, commands, parity }: HostInputs): Host['can'] {
  const needed = [...commands].flatMap((command) => COMMANDS[command].needs ?? []);
  return Object.fromEntries(needed
    .filter((feature) => FEATURES[feature]?.(capabilities) === true && (feature !== 'conv' || parity))
    .map((feature) => [feature, true]));
}

function stateOf({ down, version }: HostInputs): { state: Seat['state']; note: Text } {
  switch (down) {
    case undefined:
      return { state: 'ready', note: version ? { say: 'seat.connected', with: { version } } : { say: 'seat.online' } };
    case 'starting':
      return { state: 'connecting', note: { say: 'seat.connecting' } };
    case 'needs-you':
      return { state: 'denied', note: { say: 'seat.notAllowed' } };
    case 'old-computer':
      return { state: 'outdated', note: version ? { say: 'seat.tooOld', with: { version } } : { say: 'seat.other' } };
    default:
      return { state: 'offline', note: { say: 'seat.offline' } };
  }
}

function seatOf(inputs: HostInputs): Seat {
  const { agent, capabilities, commands, group, pairRequests } = inputs;
  const person = hasAssistants(agent);
  const members = person ? group?.agents.map(({ agent: { agentId, name } }) => ({ id: agentId, name })) ?? [] : [];
  return {
    id: agent,
    name: agentFace(agent).name,
    ...stateOf(inputs),
    ...(pairRequests ? { tip: { say: 'tip.pairRequests', with: { count: pairRequests } } } : {}),
    ...(members.length ? { members } : {}),
    place: !capabilities.sessionCreate ? 'none' : person ? 'person' : capabilities.projects ? 'project' : 'none',
    takes: {
      images: capabilities.attachments,
      files: capabilities.fileAttachments || capabilities.documentAttachments === true,
    },
    may: actionsOf(capabilities, commands),
    models: !capabilities.models ? 'none' : capabilities.modelPerSession ? 'each' : 'shared',
    ...(commands.has('permissions') && capabilities.sessionPermissions ? { modes: true as const } : {}),
  };
}

/** One 3.x connection as the page sees it: one Agent, no devices of its own and nothing for an owner. */
export function hostOf(inputs: HostInputs): Host {
  const { fingerprint, name, ready, since, version } = inputs;
  return {
    name,
    version: version ?? '',
    since,
    onboarded: true,
    ready,
    agents: [seatOf(inputs)],
    can: featuresOf(inputs),
    devices: [],
    ...(fingerprint ? { fp: fingerprint } : {}),
  };
}

export const meOf = (source: string): Me => ({ id: source, owner: false, write: true });
