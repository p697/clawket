/** The one table of commands. The loopback API, the encrypted channel and the 3.x source carry exactly it. */
import type { Text } from './say';
import type { AgentId, Agree, Conv, Feature, Host, Img, Item, Pick, PushReg, Scope } from './types';

export interface Done {
  ok?: true;
}
export interface Project {
  id: string;
  name: string;
  path: string;
  icon?: string;
  repo?: string;
  at: number;
}
export interface Skill {
  id: string;
  kind: 'command' | 'skill';
  name: string;
  about?: Text;
  insert: string;
}
export interface Model {
  id: string;
  name: string;
  provider?: string;
  about?: Text;
  levels: { id: string; label?: Text }[];
  level?: string;
  speeds: {
    id: 'fast' | 'ultrafast';
    times?: number;
    more?: true;
    /** Billed outside the plan. */
    paid?: true;
  }[];
}
export interface Choice {
  model?: string;
  level?: string | null;
  speed?: string;
}
export interface Picker {
  models: Model[];
  usual?: string;
  now: { model?: string; level?: string; speed: string };
}
export interface Modes {
  requiresConfirmation?: true;
  unencrypted?: true;
  now?: string;
  modes: { id: string; name: Text; about?: Text; full?: true }[];
}
export interface Hit {
  item: Item;
  turn?: string;
  at?: number;
  text: string;
}

/** data: small and inline. upload: sent before. pic: a shell handle, only for 3.x sources on that phone. */
export type Outgoing = { name: string; mime: string } & (
  { data: string } | { upload: string } | { pic: string }
);
export type Delivered = 'sent' | 'steered' | 'official' | 'waiting' | 'unsure';
export interface Sent {
  to: Delivered;
  received?: true;
}
export interface Fate {
  state: 'unknown' | 'queued' | 'started' | 'done' | 'closed';
  key?: string;
  to?: Delivered;
}

type None = Record<string, never>;

export interface Commands {
  conv: { params: { key: string; cursor?: string; ahead?: true }; result: Conv };
  /** `children` needs `key`. */
  list: {
    params: { of: 'older' | 'archived' | 'children'; key?: string; agent?: AgentId; cursor?: string };
    result: { items: Item[]; asOf: number; cursor?: string };
  };
  find: {
    params: { text: string; key?: string; agent?: AgentId; cursor?: string };
    result: { hits: Hit[]; cursor?: string; partial?: true };
  };
  projects: { params: { agent: AgentId }; result: Project[] };
  /** `open`: the user opened the list. Only that tap sends it, and it takes a device that may write. */
  models: { params: { agent: AgentId; key?: string; project?: string; open?: true }; result: Picker };
  /** Only sent for a tap of the user. The answer arrives as `host`. */
  check: { params: { agent: AgentId }; result: Done };
  skills: { params: { agent: AgentId; key?: string; project?: string }; result: Skill[] };
  /** The answer arrives as `host`. */
  quota: { params: None; result: Done };
  /**
   * `at` is the item's time as shown, so a newer reply is never dismissed unseen. A view-only device may
   * only mark `read`.
   */
  mark: {
    params: { key: string; what: 'read' | 'put' | 'back' | 'pin' | 'unpin'; at: number };
    result: Done;
  };
  push: { params: PushReg; result: Done };
  'push/test': { params: None; result: Done };
  more: { params: None; result: Done };
  leave: { params: None; result: Done };
  /** At most 50. */
  fate: { params: { nonces: string[] }; result: Record<string, Fate> };

  /** A source never steers without `as: 'steer'`. */
  send: {
    params: {
      key: string;
      text: string;
      nonce: string;
      files?: Outgoing[];
      skill?: string;
      as?: 'steer' | 'wait';
      agree?: Agree;
    };
    result: Sent;
  };
  /**
   * `place` is a project or assistant id, as `Seat.place` says. `from` copies a conversation. `key` is
   * absent only when `to` is `unsure` and no conversation is known to exist.
   */
  create: {
    params: {
      agent: AgentId;
      place?: string;
      from?: string;
      text: string;
      nonce: string;
      files?: Outgoing[];
      skill?: string;
    } & Choice;
    result: { key?: string } & Sent;
  };
  unqueue: { params: { key: string; nonce: string }; result: { text: string; files?: Img[] } };
  release: { params: { key: string; nonce: string }; result: Done };
  forget: { params: { key?: string; nonce: string }; result: Done };
  stop: { params: { key: string }; result: Done };
  answer: {
    params: {
      key: string;
      id: string;
      nonce: string;
      pick?: Pick;
      answers?: Record<string, string[]>;
      dismiss?: true;
    };
    result: Done;
  };
  model: { params: { key: string } & Choice; result: Picker };
  /** Without `mode` it only reads. */
  permissions: { params: { key: string; mode?: string }; result: Modes };
  rename: { params: { key: string; title: string }; result: Done };
  official: { params: { key: string }; result: { app: Text } };
  archive: { params: { key: string; on: boolean }; result: Done };
  remove: { params: { key: string }; result: Done };
  reset: { params: { key: string }; result: Done };
  /** One part in base64, starting at `at`. `size` is the whole file, `have` what has arrived. */
  upload: {
    params: { id: string; name: string; mime: string; size: number; at: number; data: string };
    result: { have: number };
  };
  manage: { params: { agent: AgentId }; result: { payload: string; until: number } };
  /** Progress arrives as `update`. */
  update: { params: None; result: Done };

  setup: { params: { days?: number; onboarded?: true; hide?: AgentId[] }; result: Host };
  away: { params: { on: boolean }; result: Host };
  lan: { params: { on: boolean }; result: Host };
  invite: { params: { write?: boolean; scope?: Scope }; result: { url: string; until: number } };
  pair: { params: { id: string; yes: boolean }; result: Done };
  device: {
    params: { id: string; name?: string; write?: boolean; scope?: Scope; remove?: true };
    result: Done;
  };
  show: { params: { ref: string; how: 'open' | 'find' }; result: { how: 'open' | 'find' } };
  /** `id` is the note's, and serves as the nonce. */
  act: { params: { id: string; do: string; text?: string }; result: Done };
  /** `idle` in seconds. `looking`: key of the conversation on screen. */
  presence: { params: { idle: number; locked: boolean; looking?: string }; result: Done };
  retire: { params: { version: string; when: 'idle' | 'now' }; result: { turns: number } };
  diagnose: {
    params: None;
    result: { checks: { id: string; state: 'ok' | 'bad' | 'unknown'; code?: string }[] };
  };
}

export type Command = keyof Commands;
export type Params<C extends Command> = Commands[C]['params'];
export type Result<C extends Command> = Commands[C]['result'];

export interface Rule {
  who: 'read' | 'write' | 'owner';
  /** Carries a nonce of its own: a repeat gets the first result. */
  once?: true;
  /** The entry of `Host.can` it needs. */
  needs?: Feature;
  /** Only over a link. */
  link?: true;
}

export const COMMANDS: { readonly [C in Command]: Rule } = {
  conv: { who: 'read', needs: 'conv' },
  list: { who: 'read', needs: 'list' },
  find: { who: 'read', needs: 'find' },
  projects: { who: 'read' },
  models: { who: 'read', needs: 'models' },
  check: { who: 'write', needs: 'check' },
  skills: { who: 'read', needs: 'skills' },
  quota: { who: 'read', needs: 'quota' },
  mark: { who: 'read' },
  push: { who: 'read', needs: 'push' },
  /** Asked for even without `push`, because it says why nothing can arrive. */
  'push/test': { who: 'read' },
  more: { who: 'read', link: true },
  leave: { who: 'read', link: true },
  fate: { who: 'read' },

  send: { who: 'write', once: true },
  create: { who: 'write', once: true, needs: 'create' },
  unqueue: { who: 'write' },
  release: { who: 'write' },
  forget: { who: 'write' },
  stop: { who: 'write' },
  answer: { who: 'write', once: true },
  model: { who: 'write', needs: 'models' },
  permissions: { who: 'write', needs: 'permissions' },
  rename: { who: 'write' },
  official: { who: 'write', needs: 'official' },
  archive: { who: 'write', needs: 'archive' },
  remove: { who: 'write', needs: 'remove' },
  reset: { who: 'write', needs: 'reset' },
  upload: { who: 'write', needs: 'upload' },
  manage: { who: 'write', needs: 'manage' },
  update: { who: 'write', needs: 'update' },

  setup: { who: 'owner' },
  away: { who: 'owner' },
  lan: { who: 'owner' },
  invite: { who: 'owner' },
  pair: { who: 'owner' },
  device: { who: 'owner' },
  show: { who: 'owner' },
  act: { who: 'owner', once: true },
  presence: { who: 'owner' },
  retire: { who: 'owner' },
  diagnose: { who: 'owner' },
};

/** For a name from outside. Anything else answers `error.unsupported`. */
export const isCommand = (name: string): name is Command => Object.hasOwn(COMMANDS, name);
