import type { ChatMessage, SessionUpdate } from '@clawket/agent-protocol';
import type {
  AgentId, Ask, Choice, ItemAction, Modes, Pick as Decision, Picker, Quota, ReadOptions, Seat, Skill, Standing, Text, Via,
} from '@clawket/inbox';

/** What stands between a conversation and a message, apart from what the hub knows itself. */
export type Holding = Pick<Standing, 'holder' | 'queue' | 'unconfirmed' | 'folderGone' | 'branches'>;

/** One conversation as its Agent lists it. */
export interface Row {
  session: string;
  /** Local only, to resolve a Bridge-owned session to the same native conversation. */
  nativeId?: string;
  /** As the Agent has it. The hub takes out what clients put around a prompt, and Markdown. */
  title: string | Exclude<Text, string>;
  /** When a person last wrote or was answered. Housekeeping does not count. */
  at: number;
  preview?: string;
  /** Where it works, for an Agent with projects. */
  folder?: string;
  /** The `Member` it belongs to, for an Agent with assistants. */
  person?: string;
  /** The standing conversation of an assistant. It is listed before the first message too. */
  main?: true;
  /** Started by a schedule. */
  job?: true;
  via?: Via;
  /** People also write to it from a channel, which rings by itself. Only its history tells where the last words went. */
  channels?: true;
  /** Many people write there. */
  shared?: true;
  /** A run is known to be active, whoever started it. */
  running?: true;
  /** It waits for the user, and only its own program can take the answer. */
  asking?: { state: 'ask' | 'allow'; line: Text };
  /** Session of the conversation that started this one. */
  parent?: string;
  archived?: true;
  /** From files and memory. `stand` asks again before anything is sent. */
  holding: Holding;
  /** App that `official` opens. */
  opens?: Text;
  /** Absent: the actions of the seat. */
  may?: ItemAction[];
  /** Another Agent works through this one and lists the conversation itself. Hidden while that one is here. */
  of?: AgentId;
}

/** One page of a history, oldest message first. */
export interface Page {
  messages: ChatMessage[];
  /** Native history could not prove that every message was readable. Do not settle deliveries from this page. */
  incomplete?: true;
  /** Goes on with older messages. */
  cursor?: string;
}

/** How the content of a conversation looks right now. Equal marks mean equal content. */
export interface Stamp {
  mark: string;
  /** Taken from the files that `page` reads. Otherwise a page can be older than its mark for some seconds. */
  exact?: true;
}

/** How a conversation ended, for the list. */
/** `elsewhere`: a channel has given it to the user already. */
export type Last = { elsewhere?: true } & (
  /** The last complete reply. */
  | { is: 'reply'; text: string }
  /** The user spoke last. */
  | { is: 'prompt'; text: string }
  /** The user stopped it. */
  | { is: 'stopped' }
  | { is: 'failed'; line: Text; need?: Text }
  /** Written by the Agent's own program. `need`: what it wants from the user. */
  | { is: 'summary'; line: string; need?: string; blocked?: true }
);

export interface Attachment {
  name: string;
  mime: string;
  data: Uint8Array;
}
/** A message on its way to an Agent. */
export interface Outbound {
  text: string;
  files: Attachment[];
  skill?: string;
  /** Goes along as the Agent's idempotency key where it has one. */
  nonce: string;
}

/** What the Agent's own records say about a message. */
export interface Evidence {
  session: string;
  to: 'sent' | 'steered' | 'official';
}

/** Messages that hold the words of a search. */
export interface Finds {
  /** `id`: that of the message, as `page` gives it. `text`: the words around. */
  hits: { session: string; id: string; text: string; at: number; mine: boolean }[];
  /** There may be more: not everything was searched, or there were too many. */
  partial?: true;
}

type Update<T extends SessionUpdate['type']> = Extract<SessionUpdate, { type: T }>;
/** A run, as the services of `bridge-runtime` tell it, with a few words more. */
export type RunUpdate =
  /** `there`: the Agent's own app runs it, so it cannot be stopped or steered here. */
  | (Update<'run_started'> & { there?: true })
  | Update<'agent_message_chunk' | 'agent_commentary_chunk' | 'tool_call_update'>
  /** `doing`: better words than those of `describeStep`, such as for a browser. */
  | (Update<'tool_call'> & { doing?: Text })
  /** `failed`: why, in a phrase. */
  | (Update<'run_finished'> & { failed?: Text });
export type BackendEvent =
  | RunUpdate
  /** `lasts`: it waits on after the end of its run, until it is settled. */
  | { type: 'asked'; sessionKey: string; ask: Ask; lasts?: true }
  | { type: 'settled'; askId: string }
  /** The list or a content is another now. */
  | { type: 'changed' }
  | { type: 'confirmation'; sessionKey: string; required: boolean }
  | { type: 'seat' }
  /** Came with a reply: all that is known by now, each entry with its `asOf`. */
  | { type: 'quota'; quota: Quota[] };

/**
 * One Agent of this computer. The hub knows no product: what one can do is which optional members it has, and the
 * one difference in behavior is `sendsWhenFree`.
 *
 * Some accounts suffer from every contact that no person caused. So the members are in two groups. Those of the
 * first read files and memory, may be called at any time, and start or contact nothing. Those of the second are
 * only called as the direct result of what a user did, once for each time.
 *
 * `Refused` proves that the Agent did not get a call. Every other error, `error.uncertain` included, means that
 * nobody can tell.
 */
export interface Backend {
  readonly agent: AgentId;
  /** Actual local destination of a gateway backend, used only to check a 3.x grant. */
  readonly endpoint?: string;
  /** As it stands. A change is told with `seat`. */
  readonly seat: Seat;
  /**
   * True: a waiting message goes out as soon as nothing stands in its way. False: only when the turn it waited for
   * was Clawket's own and has ended well. After any other wait the user has to release it.
   */
  readonly sendsWhenFree: boolean;

  start(tell: (event: BackendEvent) => void): Promise<void>;
  /** Also ends the processes of the Agent. */
  stop(): Promise<void>;
  /** Nobody is there: closes processes that the next call opens again. */
  rest?(): Promise<void>;
  /** Called again and again while the seat is not ready. */
  look?(): void;
  /**
   * Every conversation, archived ones and those just made included. One that is missing no longer exists, so a list
   * that is not whole has to be an error.
   */
  list(): Promise<Row[]>;
  /** `quiet`: read ahead of time. It must not count as opened by anyone. */
  page(session: string, options: { cursor?: string; quiet?: true }): Promise<Page>;
  /** Undefined while nobody can tell, such as during a run in our own hands. */
  stamp(session: string): Stamp | undefined;
  last(session: string): Promise<Last | undefined>;
  /**
   * Whether the Agent has this message, without a session wherever it is. Undefined when its records would show it
   * and do not. Rejects when they cannot tell.
   */
  evidence(nonce: string, session?: string): Promise<Evidence | undefined>;
  /** Files only. */
  skills?(at: { session?: string; folder?: string }): Promise<Skill[]>;
  /** Searches these conversations with an index that the Agent has of its own. */
  find?(query: string, sessions: readonly string[]): Promise<Finds>;
  /** What the `artifactId` of an attachment in `page` stands for. Undefined when it is gone or too large. */
  file?(session: string, id: string): Promise<Attachment | undefined>;
  /** The only folders where a conversation can start. */
  folders?(): string[];
  readonly browser?: ReadOptions['browser'];

  /** Who holds it, read anew. An error counts as nobody knows. */
  stand(session: string): Promise<Holding>;
  /**
   * Resolves when the Agent has the message. The run that answers it has been told before, or its id comes back:
   * until then another message could overtake it.
   */
  send(session: string, message: Outbound): Promise<{ runId?: string } | void>;
  /** Text only. Waits by itself while a run that has just begun takes nothing yet. */
  steer?(session: string, runId: string, message: Outbound): Promise<void>;
  /** Text only, to the queue that the program holding the conversation reads. */
  enqueue?(session: string, message: Outbound): Promise<void>;
  /** Asks that program to quit, after checking again that it runs no task. */
  quit?(session: string): Promise<'gone' | 'busy' | 'stayed'>;
  /**
   * Makes a conversation without a message, all of it or nothing: one whose model could not be set is taken back
   * and refused. `from`: a copy of that session.
   */
  create(start: { folder?: string; person?: string; from?: string; choice: Choice; nonce: string }): Promise<Row>;
  interrupt(session: string, runId: string): Promise<void>;
  answer(session: string, askId: string, answer: { pick?: Decision; answers?: Record<string, string[]>; dismiss?: true }): Promise<void>;
  /** Looks anew at what the seat says. The hub calls it at most once in five minutes. */
  check?(): Promise<void>;
  /** Contacts the Agent only with `open`. Otherwise it answers from what is known, or with an empty list. */
  models?(at: { session?: string; folder?: string }, open: boolean): Promise<Picker>;
  /** Holds for the next message. */
  choose?(session: string, choice: Choice): Promise<void>;
  /** Recheck the sender's rights after reading the presets, immediately before dispatch. */
  permissions?(session: string, mode?: string, beforeWrite?: () => void): Promise<Modes>;
  rename?(session: string, title: string): Promise<void>;
  /** Begins anew under the same name, and ends a run there. `page` goes on into what was before, where it can. */
  reset?(session: string): Promise<void>;
  official?(session: string): Promise<{ app: Text }>;
  /** Not for an account that must not be asked for it. */
  quota?(): Promise<Quota[]>;
}
