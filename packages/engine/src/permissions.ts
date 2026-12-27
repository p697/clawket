import { lstatSync, realpathSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, sep } from 'node:path';
import { COMMANDS, isCommand, type AgentId, type Command, type Grant, type Params, type Scope, type SourceEvent } from '@clawket/inbox';
import { codeOf, isJson } from './store/files';

/** Whoever asks or listens: the owner on this computer, or a linked device. */
export interface Receiver {
  /** `here`, or the id of the device. */
  id: string;
  /** Of the device, shown with the messages it sends. Empty for the owner. */
  name: string;
  owner: boolean;
  write: boolean;
  scope: Scope;
  noOpenClawApproval?: boolean;
}

/** Only the owner token makes an owner. No linked device ever is one. */
export const OWNER: Receiver = { id: 'here', name: '', owner: true, write: true, scope: 'all' };

/** What a command, an event or a file is about. */
export interface Target {
  agent: AgentId;
  /** Absolute folder of the conversation or project. Without one, only a grant of the whole Agent reaches it. */
  folder?: string;
  /** The Agent itself, as its models are. A grant of any part of it is enough. */
  any?: true;
}

/** Something nobody knows here. It is in no limited scope, so a device cannot tell it from what it may not see. */
export const UNKNOWN: Target = { agent: '' };

export type EventName = SourceEvent['t'];
/** `bytes` is reading a file, which is no command. */
export type Deed = Command | EventName | 'bytes';

type Who = 'read' | 'write' | 'owner';
const EVENTS: { readonly [Name in EventName]: Who } = {
  up: 'read', down: 'read', hello: 'read', host: 'read', items: 'read', item: 'read', gone: 'read', conv: 'read',
  live: 'read', asks: 'read', done: 'read', touch: 'read', sent: 'read',
  update: 'write',
  note: 'owner', pair: 'owner', paired: 'owner', joined: 'owner',
};

type Required<T> = { [Name in keyof T]-?: object extends Pick<T, Name> ? never : Name }[keyof T];
type Aimed =
  | { [C in Command]: Extract<Required<Params<C>>, 'key' | 'agent'> extends never ? never : C }[Command]
  | { [E in SourceEvent as E['t']]: 'key' extends keyof E ? E['t'] : never }[EventName]
  | 'item' | 'conv' | 'bytes';
/** These name one conversation, Agent or file. Without a target they are refused, never let through. */
const AIMED: { readonly [Name in Aimed]: true } = {
  conv: true, projects: true, models: true, check: true, skills: true, mark: true, send: true, create: true, unqueue: true,
  release: true, stop: true, answer: true, model: true, permissions: true, rename: true, official: true, archive: true,
  remove: true, reset: true, manage: true,
  item: true, gone: true, live: true, asks: true, done: true, touch: true, sent: true, note: true, bytes: true,
};

/** What `COMMANDS` cannot say: these change something with some parameters only. */
const writes = (name: Deed, params: unknown): boolean => {
  const said = isJson(params) ? params : {};
  return (name === 'mark' && said.what !== 'read') || (name === 'models' && said.open === true);
};

export type Bar = 'owner' | 'view' | 'gone';

/** What stands between `who` and `name`, or nothing. A name that is neither command nor event is for nobody. */
export function barred(who: Receiver, name: Deed, target?: Target, params?: unknown): Bar | undefined {
  const needs = name === 'bytes' ? 'read' : isCommand(name) ? COMMANDS[name].who : Object.hasOwn(EVENTS, name) ? EVENTS[name] : 'owner';
  if (needs === 'owner' && !who.owner) return 'owner';
  // Before the right to write: a device that may only look learns no more about the rest than any other.
  if (target ? !covers(who.scope, target) : Object.hasOwn(AIMED, name) && who.scope !== 'all') return 'gone';
  if (who.noOpenClawApproval && name === 'answer' && target?.agent === 'openclaw') return 'view';
  return (needs === 'write' || writes(name, params)) && !who.write ? 'view' : undefined;
}

/**
 * The one decision about a device: every command, every event, every file and every notification goes through it.
 * What waits is decided again when its time comes.
 */
export const may = (who: Receiver, name: Deed, target?: Target, params?: unknown): boolean =>
  barred(who, name, target, params) === undefined;

export function covers(scope: Scope, { agent, folder, any }: Target): boolean {
  if (scope === 'all') return true;
  return scope.some((grant) => {
    if (grant.agent !== agent) return false;
    if (!grant.roots) return true;
    if (any) return grant.roots.length > 0;
    const place = folder === undefined ? undefined : realPath(folder);
    return place !== undefined && grant.roots.some((root) => isInside(realPath(root), place));
  });
}

/** Folder by folder, so that `/work/app` does not reach `/work/app-secret`. */
function isInside(root: string | undefined, path: string): boolean {
  if (root === undefined) return false;
  const way = relative(root, path);
  return way !== '..' && !way.startsWith(`..${sep}`) && !isAbsolute(way);
}

/**
 * The path with every link in it followed. What does not exist any more keeps its name behind the part that does.
 * Undefined: nobody can tell where it leads.
 */
function realPath(path: string): string | undefined {
  if (!isAbsolute(path)) return undefined;
  const missing: string[] = [];
  for (let at = path; ; at = dirname(at)) {
    try {
      return join(realpathSync.native(at), ...missing);
    } catch (error) {
      // `..` behind something that is missing, a link into nothing, a folder nobody may look into.
      if (!['ENOENT', 'ENOTDIR'].includes(codeOf(error)) || basename(at) === '..' || isThere(at) || dirname(at) === at) return undefined;
      missing.unshift(basename(at));
    }
  }
}

function isThere(path: string): boolean {
  try {
    lstatSync(path);
    return true;
  } catch {
    return false;
  }
}

/** For a scope from a file or a client. Anything unclear is no scope, and never the whole computer. */
export const isScope = (value: unknown): value is Scope =>
  value === 'all' || (Array.isArray(value) && value.every(isGrant));

const isGrant = (value: unknown): value is Grant =>
  isJson(value) && typeof value.agent === 'string' && value.agent !== ''
  && (value.roots === undefined || (Array.isArray(value.roots) && value.roots.every((root) => typeof root === 'string' && isAbsolute(root))));
