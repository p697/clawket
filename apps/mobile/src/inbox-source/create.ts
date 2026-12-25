import { changeRefusal, type SessionDescriptor } from '@clawket/agent-protocol';
import { innerKey, Refused, type Choice, type Params, type Result, type Say } from '@clawket/inbox';

import { beginSend, moveSend, sendRecord, settleSend, withdrawSend } from '../chat/send-ledger';
import { sendErrorDetails } from '../chat/send-outcome';
import { ManualSessions } from '../services/manual-sessions';
import type { SavedConnection, SourceCoordinator } from './connection';
import { hasAssistants } from './ids';
import { attachmentsFor, nonceOf, readLetter, refuseCommand, reportTapped } from './letter';
import type { Models } from './models';
import type { Order } from './post';
import type { Letter } from './queue';
import { OFFLINE, OTHER, refuse, UNSUPPORTED, whyNoRoute, whyUnchanged } from './refusals';
import type { Send, SendDeps } from './send';
import { Until } from './until';

type Made = Result<'create'>;

/** A new row is there at once. What the account may do with it is told by the shell a moment later. */
const ACCESS_LIMIT_MS = 5_000;

export interface CreateDeps extends SendDeps {
  connection: Pick<SavedConnection, 'group' | 'made'>;
  coordinator: SendDeps['coordinator'] & Pick<SourceCoordinator, 'refreshRoster'>;
  models: Pick<Models, 'change' | 'choose'>;
  sender: Pick<Send, 'fateOf' | 'once'>;
  moved: () => void;
}

/** Where the new conversation goes, in the words of an adapter. */
interface Plan {
  agentId: string;
  options: { fromSession?: string; projectId?: string; title?: string };
}

const isChoice = ({ level, model, speed }: Choice): boolean => level !== undefined || model !== undefined || speed !== undefined;

/**
 * A new conversation with its first message. The ledger has the nonce before the computer is asked for the
 * conversation, so a repeat makes no second one, whatever became of the first. Once the conversation exists the
 * message is never lost: it is sent, or it is there with the reason.
 */
export class Create {
  private readonly until = new Until();

  constructor(private readonly deps: CreateDeps) {}

  /** A change may have ended what a new conversation waits for. */
  look(): void {
    this.until.look();
  }

  async create(params: Params<'create'>): Promise<Made> {
    const { sender } = this.deps;
    const nonce = nonceOf(params.nonce);
    const made: Made = await sender.once(nonce, () => this.start(params, nonce));
    if (made.key !== undefined) return made;
    const { key } = sender.fateOf(nonce);
    return { ...(key === undefined ? {} : { key }), ...made };
  }

  private async start(params: Params<'create'>, nonce: string): Promise<Made> {
    const { backend, capabilities, connection, connectionId, moved, now, report } = this.deps;
    this.plan(params);
    const letter = readLetter(params, nonce, now());
    refuseCommand(letter, backend, capabilities());
    attachmentsFor([...letter.images], capabilities());
    // Before the computer is asked: a conversation this phone cannot remember is one a free account cannot open.
    await ManualSessions.ready().catch(() => refuse(OTHER));
    reportTapped(letter, backend, report);
    const session = await this.make(params, letter);
    if (!session) return { to: 'unsure' };
    connection.made(session, now());
    moved();
    await ManualSessions.remember({ connectionId, agentId: session.agentId, key: session.key }).catch(() => undefined);
    return { key: innerKey(backend, session.key), to: await this.begin(session.key, letter, params) };
  }

  private plan({ agent, from, place }: Params<'create'>): Plan {
    const { backend, capabilities, connection, post, rows, up } = this.deps;
    if (agent !== backend || !capabilities().sessionCreate) return refuse(UNSUPPORTED);
    if (!up()) return refuse(OFFLINE);
    if (from !== undefined) {
      const row = post.row(from);
      if (!rows.may(row, 'copy')) return refuse(UNSUPPORTED);
      const { key, scope } = rows.scopeOf(row);
      const { title } = row.item;
      return { agentId: scope.agentId, options: { fromSession: key, ...(typeof title === 'string' ? { title } : {}) } };
    }
    const agents = connection.group?.agents.map(({ agent: known }) => known) ?? [];
    if (!hasAssistants(backend)) {
      return { agentId: agents[0]?.agentId ?? 'main', options: place !== undefined && capabilities().projects ? { projectId: place } : {} };
    }
    const assistant = agents.find(({ agentId }) => agentId === place) ?? (place === undefined ? agents[0] : undefined) ?? refuse(UNSUPPORTED);
    // Whoever may write to an assistant may begin something new with it.
    if (rows.of(assistant.mainSessionKey)?.level !== 'open') return refuse({ say: 'error.locked' });
    return { agentId: assistant.agentId, options: {} };
  }

  /** Undefined: nobody can tell whether there is a new conversation, so none is made for this message again. */
  private async make(params: Params<'create'>, letter: Letter): Promise<SessionDescriptor | undefined> {
    const { agentName, backend, broker, connectionId, coordinator, post } = this.deps;
    const { nonce } = letter;
    const nowhere = post.scopeKey('');
    return broker.withActive(connectionId, async (loan) => {
      // The account or the list may have changed while it waited for its turn.
      const { agentId, options } = this.plan(params);
      const { adapter } = loan;
      if (!adapter.createSession) return refuse(UNSUPPORTED);
      if (!beginSend(nowhere, letter)) return refuse(OTHER);
      try {
        const session = await adapter.createSession(agentId, options);
        moveSend(post.scopeKey(session.key), nonce);
        return session;
      } catch (error) {
        // A released Codex Bridge makes the copy before it finds that it has no room for it.
        const mayBeCopied = backend === 'codex' && options.fromSession !== undefined && changeRefusal(sendErrorDetails(error)) === 'change_full';
        const why = mayBeCopied ? undefined : whyUnchanged(error, { say: 'error.busy', with: { agent: agentName() } });
        if (why) {
          if (!this.isClosed(nonce)) withdrawSend(nowhere, nonce);
          return refuse(why);
        }
        if (!this.isClosed(nonce)) settleSend(nowhere, nonce, 'unsure');
        // If there is one, the list shows it. Asking the Bridge of Claude Code for its list would start Claude once more.
        if (backend !== 'claude-code') void coordinator.refreshRoster().catch(() => undefined);
        return undefined;
      }
    }, { errand: 'command' });
  }

  /** The first message, with the settings chosen for it. */
  private async begin(session: string, letter: Letter, { level, model, speed }: Choice): Promise<Made['to']> {
    const { backend, changed, models, post, rows, runner } = this.deps;
    const choice: Choice = { level, model, speed };
    try {
      await this.until.wait(() => rows.of(session)?.level === 'open', ACCESS_LIMIT_MS);
      const row = rows.of(session) ?? refuse(OTHER);
      let before: Order['before'];
      if (isChoice(choice)) {
        if (backend === 'claude-code') models.choose(row, choice);
        else before = async (loan, current) => { await models.change(loan, current, choice); };
      }
      const posted = await post.hand(row.key, letter, {
        errand: 'command',
        begun: true,
        before,
        way: (route) => {
          if (route.how === 'no' || route.how === 'handover') return refuse(whyNoRoute(route));
          return route.how === 'send' ? 'send' : undefined;
        },
      });
      if (posted) return 'refused' in posted ? 'waiting' : posted.to;
      this.withdraw(session, letter);
      runner.add(session, letter);
    } catch (error) {
      this.withdraw(session, letter);
      runner.keep(session, letter, this.whyOf(error));
    } finally {
      changed(session);
    }
    return 'waiting';
  }

  /** The user can let go of the message at any time, and then it is not kept either. */
  private withdraw(session: string, { nonce }: Letter): void {
    if (this.isClosed(nonce)) refuse({ say: 'error.handled' });
    withdrawSend(this.deps.post.scopeKey(session), nonce);
  }

  private whyOf(error: unknown): Say {
    if (!(error instanceof Refused)) return OTHER;
    // It is the settings nobody can tell, not the message.
    return error.why.say === 'error.uncertain' ? { say: 'route.confirmSettings' } : error.why;
  }

  private isClosed(nonce: string): boolean {
    return sendRecord(this.deps.connectionId, nonce)?.state === 'closed';
  }
}
