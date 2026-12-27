/**
 * The shapes every source sends and every client draws. A `Text` is a phrase or something an Agent or a
 * person wrote; a plain `string` is never a sentence of ours. Times are Unix milliseconds.
 */
import type { BackendKind, LinkNear, Usage } from '@clawket/agent-protocol';
import type { NativePage } from './host';
import type { Text } from './say';

/** Which product. A newer source may send one this client does not know. */
export type AgentId = BackendKind | (string & {});
export type State = 'ask' | 'allow' | 'stuck' | 'done' | 'run' | 'idle';
export type TurnKind =
  | 'command'
  | 'read'
  | 'edit'
  | 'search'
  | 'web'
  | 'browser'
  | 'memory'
  | 'schedule'
  | 'message'
  | 'plan'
  | 'agent'
  | 'mcp'
  | 'question'
  | 'other';
export type SystemEvent = 'gateway-restart' | 'system';

/** What a conversation belongs to. */
export type Place =
  | { kind: 'none' }
  | {
      kind: 'project' | 'person';
      id: string;
      name: string;
      /** Every icon is a ref, like `Img.ref`. */
      icon?: string;
      /** Hash of the normalized Git remote, equal on every computer that has the repository. */
      repo?: string;
    };

/** The channel a conversation came from. */
export interface Via {
  id: string;
  name: Text;
  room?: string;
}
export type ItemAction = 'rename' | 'archive' | 'remove' | 'reset' | 'model' | 'copy';

/** One row of the inbox. */
export interface Item {
  key: string;
  agent: AgentId;
  title: Text;
  place: Place;
  at: number;
  pinned: boolean;
  unread: boolean;
  state: State;
  /** How it stands now. */
  line: Text;
  /** It is the user's turn. */
  mine: boolean;
  /** What the user has to do. */
  need?: Text;
  /** Id of the request being waited on. */
  ask?: string;
  /** The user said no reply is needed. */
  put?: true;
  /** An assistant's standing conversation. */
  main?: true;
  /** Started by a schedule. */
  job?: true;
  via?: Via;
  /** The app that `official` opens. Absent when there is none. */
  opens?: Text;
  queued?: number;
  archived?: true;
  /** Required to offer removal. A source without it has not said whether it deletes the original. */
  removeKind?: 'hide' | 'delete';
  /** `<fingerprint>/<3.x sessionKey>` for each saved 3.x pairing that knew this conversation. */
  was?: string[];
  /** Key of the conversation that started this one. */
  parent?: string;
  /** Absent: the actions of its seat. */
  may?: ItemAction[];
}

export type FileGone = 'gone' | 'secret' | 'blocked' | 'large' | 'failed';

/** A picture or any other file. */
export interface Img {
  /** Opaque, for `Source.bytes`. The page never parses or builds one. */
  ref?: string;
  name?: string;
  image: boolean;
  kind?: 'image' | 'video' | 'audio' | 'text' | 'doc' | 'folder';
  size?: number;
  w?: number;
  h?: number;
  secs?: number;
  gone?: FileGone;
  /** A small version exists. */
  small?: true;
  /** Browsers cannot draw the original. */
  odd?: true;
}
export interface Pr {
  id: string;
  title: string;
  url: string;
  state: 'open' | 'draft' | 'failed' | 'merged' | 'closed';
}

export interface Step {
  title: Text;
  detail?: string;
  kind: TurnKind;
  failed?: true;
  running?: true;
  ms?: number;
  /** Key of the sub-agent conversation this step started. */
  child?: string;
}
/** `say` is the Agent's own words between steps, not a phrase. `event` is what the page words with `wordEvent`. */
export type WorkEntry = { say: string } | { event: SystemEvent } | { steps: Step[] };

/** What a finished turn did. The page words it. */
export interface Receipt {
  ms?: number;
  /** Most telling first, two at most. */
  did: { kind: TurnKind; n: number }[];
  /**
   * `did` names the leading kind alone, because there were more than two. The total is said beside it.
   * Never when edits lead: they stand beside the second kind, and the rest is left out.
   */
  more?: true;
  steps: number;
  failed: number;
  event?: SystemEvent;
  /** The page starts inside this turn. */
  earlier?: true;
}
export interface Said {
  id: string;
  text: string;
  at?: number;
  files?: Img[];
  failed?: Text | true;
  links?: Record<string, Img>;
  prs?: Pr[];
  /** Handed over during the work. */
  gave?: true;
}
export interface Turn {
  id: string;
  reply: Said[];
  note?: Text;
  work?: { receipt: Receipt; entries: WorkEntry[] };
  model?: string;
  usage?: Usage;
  me?: {
    text: string;
    at?: number;
    files?: Img[];
    nonce?: string;
    /** Someone else in a group. */
    from?: Text;
    /** Accepted, not in the history yet. */
    wait?: 'steered' | 'official';
  };
}
export interface Live {
  runId: string;
  text: string;
  startedAt: number;
  doing?: Text;
  steps: number;
  said: string[];
  /** The official app runs it: no Stop, no steering. */
  there?: true;
}

export interface Option {
  /** Goes back to the Agent. The label is only shown. */
  id: string;
  label: Text;
  description?: string;
}
export interface Field {
  id: string;
  title: Text;
  header?: string;
  hint?: Text;
  prefill?: string;
  kind: 'choice' | 'text' | 'long' | 'yesno';
  options: Option[];
  custom: boolean;
  multi?: true;
}
export type Pick = 'once' | 'always' | 'deny';

/** A question or an approval that waits for the user, at most `until` then. */
export type Ask = { id: string; until?: number; viewOnly?: true } & (
  | { type: 'question'; message?: Text; fields: Field[] }
  | {
      type: 'approval';
      title: Text;
      why?: Text;
      /** The command or plan. Shown complete. */
      detail?: string;
      /** Folder or host. */
      where?: string;
      kind: 'command' | 'file' | 'network' | 'app' | 'plan' | 'site' | 'browser' | 'other';
      /** What the Agent accepts. No other choice is ever drawn. */
      picks: Pick[];
    }
);

/** What the official app has to do before Clawket can go on: let one conversation go, or quit. */
export type Agree = 'release' | 'quit';

/** Where a message sent now would go. */
export type Route = {
  note?: Text;
  /** Why files cannot go now. */
  textOnly?: Text;
} & (
  | { how: 'send' }
  /** Into the running reply, or wait: the user's choice. */
  | { how: 'steer' }
  | { how: 'wait'; why: Text }
  /** Queued for the program that holds it. `app` is its name, or the Agent's where nobody knows it. */
  | { how: 'official'; app: Text }
  | { how: 'handover'; app: Text; cost: Agree; agreed: boolean }
  | { how: 'no'; why: Text; copy?: true; page?: NativePage['name'] }
);

export interface Queued {
  nonce: string;
  text: string;
  at: number;
  files?: Img[];
  state: 'waiting' | 'sending' | 'held';
  held?: Text;
  /** Name of the other device that sent it. */
  by?: string;
  /** Nonces of the steers the Agent gave back. */
  replaces?: string[];
}
/** A message nobody can prove arrived. */
export interface Unsure {
  nonce: string;
  text: string;
  at: number;
  files?: Img[];
  /** The computer has it. */
  received?: true;
}
export interface Conv {
  key: string;
  item: Item;
  turns: Turn[];
  cursor?: string;
  live?: Live;
  asks: Ask[];
  route: Route;
  /** At most 10. */
  queued: Queued[];
  /** The newest 20. */
  unsure: Unsure[];
  /** The source's clock at reading. */
  asOf: number;
}

export interface Quota {
  id: string;
  label: Text;
  left: number;
  resets?: number;
  /** Covers one model only. */
  only?: true;
  /** Seen in a reply at that time, not read now. */
  asOf?: number;
}
export interface Member {
  /** The default assistant, if this Agent has several. */
  main?: true;
  id: string;
  name: string;
  icon?: string;
}

/** One Agent of a source, and what can be done with it there. */
export interface Seat {
  id: AgentId;
  /** Product name, never translated. A phrase for a local model, which is no product. */
  name: Text;
  note: Text;
  tip?: Text;
  state: 'connecting' | 'ready' | 'signed-out' | 'offline' | 'absent' | 'outdated' | 'denied' | 'failed';
  /** Its assistants. */
  members?: Member[];
  /** Where a new conversation goes. */
  place: 'project' | 'person' | 'none';
  /** Why not any folder. */
  folders?: Text;
  takes: { images: boolean; files: boolean };
  may: ItemAction[];
  models: 'each' | 'shared' | 'none';
  modelHint?: Text;
  /** The command `permissions` works. */
  modes?: true;
  quota?: Quota[];
  /**
   * Hash of the provider's opaque account id, never of an address, so one account on two computers shows
   * one quota. None for Claude Code, whose newest `Quota.asOf` wins.
   */
  account?: string;
}

export interface Grant {
  agent: AgentId;
  /** Absolute folders. Absent: the whole Agent. */
  roots?: string[];
}
export type Scope = 'all' | Grant[];
export type DeviceKind = 'phone' | 'tablet' | 'web' | 'desktop';
export interface Device {
  id: string;
  name: string;
  kind: DeviceKind;
  at: number;
  seen: number;
  write: boolean;
  scope: Scope;
  push?: { need: boolean; done: boolean; body: boolean };
}
export interface Me {
  id: string;
  owner: boolean;
  write: boolean;
  /** The command `more` can ask for the rest. */
  limited?: true;
}
export type Near = LinkNear;

/** What a source can do. The page hides what is not listed. */
export type Feature =
  | 'conv'
  | 'create'
  | 'find'
  | 'list'
  | 'models'
  | 'speed'
  | 'quota'
  | 'skills'
  | 'upload'
  | 'files'
  | 'prs'
  | 'official'
  | 'push'
  | 'archive'
  | 'remove'
  | 'reset'
  | 'permissions'
  | 'manage'
  | 'check'
  | 'update';

/** A computer or a 3.x connection, as one receiver may see it. */
export interface Host {
  /** The computer's name, or the 3.x connection's label. */
  name: string;
  os?: 'mac' | 'windows' | 'linux';
  /** Shown to people, never compared. */
  version: string;
  update?: { to?: string };
  /** Nothing before this is the user's turn or, from an engine, unread. */
  since: number;
  onboarded: boolean;
  /** The first full read is done. */
  ready: boolean;
  agents: Seat[];
  can: Partial<Record<Feature, true>>;
  /** The owner gets all devices, a device only itself. */
  devices: Device[];
  /** `away` and `lan` are for the owner only. `why`: what keeps it off until the user does something. */
  away?: { on: boolean; ok: boolean; why?: Text };
  lan?: { on: boolean; ok: boolean; why?: Text };
  /**
   * For the owner choosing `setup.days`: conversations active in the last day, three days and week, and in
   * `mine` how many of each would be the user's turn.
   */
  counts?: { day: number; three: number; week: number; all: number; mine: [number, number, number] };
  /** Read by packages/link. */
  reach?: { relay: string; near: Near[] };
  /** Fingerprints of the 3.x pairings this computer covers, within the receiver's scope. */
  replaces?: { agent: AgentId; fp: string }[];
  /** A 3.x source's own fingerprint. */
  fp?: string;
}

/** What a device tells the computer about its notifications. */
export type PushReg =
  | { on: false }
  | {
      on: true;
      platform: 'ios' | 'android';
      /** iOS only. */
      env?: 'production' | 'sandbox';
      token: string;
      /** 32 bytes, one per link. */
      key: string;
      /** 8 random bytes. */
      kid: string;
      lang: string;
      need: boolean;
      done: boolean;
      body: boolean;
      /** What this account can open. Absent: all in scope. */
      agents?: AgentId[];
    };
