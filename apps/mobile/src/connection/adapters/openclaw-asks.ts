import type {
  AgentAdapter,
  AgentQuestion,
  ManagementOperations,
  PendingApproval,
  SessionUpdate,
} from '@clawket/agent-protocol';
import {
  isSettledOpenClawAsk,
  openClawAnswers,
  readOpenClawExecApproval,
  readOpenClawPluginApproval,
  readOpenClawQuestion,
  type OpenClawDecision,
  type OpenClawOwner,
  type OpenClawQuestion,
} from '@clawket/inbox';
import { requestExpired } from '../../chat/request-deadline';
import type { GatewayClient } from '../protocol';
import { toAdapterError } from './gateway-adapter';
import type { GatewayAdapterEvent } from './gateway-session-update';

type Approval = PendingApproval['approval'];
type Questions = NonNullable<AgentAdapter['questions']>;

/** What answering takes beyond the question itself. */
type AskedQuestion = Readonly<{
  sessionKey: string;
  /** The question names this conversation, instead of falling back to the main one. */
  named: boolean;
  values: OpenClawQuestion['values'];
}>;

/**
 * What an OpenClaw Gateway asks the user: command approvals, plugin approvals
 * and questions. Each kind counts only when the Gateway advertises its
 * methods, so an older Gateway keeps the command approvals it had, and nothing
 * else. Reading what waits writes nothing.
 */
export class OpenClawAsks {
  /**
   * What the Gateway of the last handshake offers. It stays while that Gateway
   * is away, so an answer given then fails where the user sees it.
   */
  private offered = { execList: false, plugins: false, questions: false };

  /** By question ID: the event that settles one names no conversation. */
  private readonly asked = new Map<string, AskedQuestion>();

  constructor(private readonly host: Readonly<{
    gateway: GatewayClient;
    /** Settles once the Agents and their main conversations are known, or cannot be read. */
    readAgents(): Promise<void>;
    mainSessionKey(agentId: string | undefined): string;
    emit(update: SessionUpdate): void;
  }>) {}

  /** Reads what the Gateway advertised in the handshake that just ended. */
  public negotiated(): void {
    const offers = (...methods: string[]) => methods.every((method) => this.host.gateway.supportsMethod?.(method) === true);
    this.offered = {
      execList: offers('exec.approval.list'),
      plugins: offers('plugin.approval.list', 'plugin.approval.resolve'),
      questions: offers('question.list', 'question.resolve'),
    };
  }

  public get offersQuestions(): boolean {
    return this.offered.questions;
  }

  public get approvals(): NonNullable<ManagementOperations['approvals']> {
    const { execList, plugins } = this.offered;
    return {
      resolveExec: this.resolveExec,
      ...(plugins || execList ? { listPending: this.listApprovals } : {}),
      ...(plugins ? { resolvePlugin: this.resolvePlugin } : {}),
    };
  }

  public readonly questions: Questions = {
    list: async (key) => (await this.listQuestions())
      .filter(({ sessionKey }) => sessionKey === key)
      .map(({ question }) => question),
    listPending: () => this.listQuestions(),
    respond: (key, id, answer) => this.respond(key, id, answer),
  };

  /** `mapped` is what the shared event mapping made of the event. */
  public updates(event: GatewayAdapterEvent, mapped: SessionUpdate[]): SessionUpdate[] {
    switch (event.type) {
      case 'execApprovalRequested': {
        const read = this.offered.execList ? readOpenClawExecApproval(event.payload) : undefined;
        if (!read) return mapped;
        // Without a conversation it stays without one, as before: the open chat shows it.
        return [{ type: 'approval_requested', ...read.owner, approval: read.approval }];
      }
      case 'pluginApprovalRequested': {
        const read = this.offered.plugins ? readOpenClawPluginApproval(event.payload.record) : undefined;
        return read ? [{ type: 'approval_requested', sessionKey: this.home(read.owner), approval: read.approval }] : [];
      }
      case 'pluginApprovalResolved':
        return this.offered.plugins
          ? [{ type: 'approval_resolved', approvalId: event.payload.id, decision: event.payload.decision, kind: 'plugin' }]
          : [];
      case 'questionRequested': {
        const read = this.offered.questions ? this.readQuestion(event.payload.record) : undefined;
        return read ? [{ type: 'question_requested', ...read }] : [];
      }
      case 'questionResolved':
        return this.settleQuestion(event.payload.id);
      default:
        return mapped;
    }
  }

  private home(owner: OpenClawOwner): string {
    return owner.sessionKey ?? this.host.mainSessionKey(owner.agentId);
  }

  private readonly listApprovals = async (): Promise<PendingApproval[]> => {
    const { gateway } = this.host;
    const { execList, plugins } = this.offered;
    // First, so that the list also holds whatever arrived before the Agents were known.
    await this.host.readAgents();
    const [exec, plugin] = await request(() => Promise.all([
      execList ? gateway.listPendingApprovals('exec') : [],
      plugins ? gateway.listPendingApprovals('plugin') : [],
    ]));
    return [...exec.map(readOpenClawExecApproval), ...plugin.map(readOpenClawPluginApproval)]
      .flatMap((read) => (read && !requestExpired(read.approval.expiresAtMs, Date.now())
        ? [{ sessionKey: this.home(read.owner), approval: read.approval }]
        : []));
  };

  private readonly resolveExec = (id: string, decision: OpenClawDecision): Promise<void> => this.answer(
    () => this.host.gateway.resolveExecApproval(id, decision),
    () => (this.offered.execList ? [expiredApproval(id, 'exec')] : []),
  );

  private readonly resolvePlugin = (id: string, decision: OpenClawDecision): Promise<void> => this.answer(
    () => this.host.gateway.resolvePluginApproval(id, decision),
    () => [expiredApproval(id, 'plugin')],
  );

  private async listQuestions(): Promise<Array<{ sessionKey: string; question: AgentQuestion }>> {
    await this.host.readAgents();
    const before = [...this.asked.keys()];
    const records = await request(() => this.host.gateway.listPendingQuestions());
    const pending = records.flatMap((record) => this.readQuestion(record) ?? []);
    // Whatever was settled while the phone was away sent no event it could hear.
    const waiting = new Set(pending.map(({ question }) => question.id));
    for (const id of before) if (!waiting.has(id)) this.asked.delete(id);
    return pending;
  }

  private async respond(key: string, id: string, answer: Parameters<Questions['respond']>[2]): Promise<void> {
    const { gateway } = this.host;
    const asked = this.asked.get(id);
    const settled = (): SessionUpdate[] => {
      this.asked.delete(id);
      return [{ type: 'question_resolved', sessionKey: asked?.sessionKey ?? key, questionId: id }];
    };
    if (answer.cancelled) {
      await this.answer(() => gateway.resolveQuestion(id, 'cancel'), settled);
      // The form's button says "Stop task" for every Agent. Cancelling alone
      // would let the run go on without the answer.
      if (asked?.named) await request(() => gateway.abortChat(asked.sessionKey));
      return;
    }
    const answers = openClawAnswers(asked?.values, answer.answers ?? {});
    await this.answer(() => gateway.resolveQuestion(id, { answers }), settled);
  }

  /** The Gateway tells a late answer only that it came too late, so say it to everyone who still shows the request. */
  private async answer(send: () => Promise<void>, settled: () => SessionUpdate[]): Promise<void> {
    await request(send, (error) => {
      if (isSettledOpenClawAsk(error)) {
        for (const update of settled()) this.host.emit(update);
      }
    });
  }

  private readQuestion(record: unknown): { sessionKey: string; question: AgentQuestion } | undefined {
    const read = readOpenClawQuestion(record, Date.now());
    if (!read) return undefined;
    const { owner, question, values } = read;
    const sessionKey = this.home(owner);
    this.asked.set(question.id, { sessionKey, named: owner.sessionKey !== undefined, values });
    return { sessionKey, question };
  }

  private settleQuestion(id: string): SessionUpdate[] {
    const asked = this.asked.get(id);
    this.asked.delete(id);
    return asked ? [{ type: 'question_resolved', sessionKey: asked.sessionKey, questionId: id }] : [];
  }
}

async function request<T>(send: () => Promise<T>, onError?: (error: unknown) => void): Promise<T> {
  try {
    return await send();
  } catch (error) {
    onError?.(error);
    throw toAdapterError(error);
  }
}

function expiredApproval(approvalId: string, kind: Approval['kind']): SessionUpdate {
  return { type: 'approval_resolved', approvalId, decision: 'expired', kind };
}
