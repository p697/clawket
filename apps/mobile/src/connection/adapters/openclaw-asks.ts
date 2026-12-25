import type {
  AgentAdapter,
  AgentQuestion,
  ManagementOperations,
  PendingApproval,
  SessionUpdate,
} from '@clawket/agent-protocol';
import { requestExpired } from '../../chat/request-deadline';
import type { GatewayClient } from '../protocol';
import { toAdapterError } from './gateway-adapter';
import type { GatewayAdapterEvent } from './gateway-session-update';

type Decision = 'allow-once' | 'allow-always' | 'deny';
type Approval = PendingApproval['approval'];
type Questions = NonNullable<AgentAdapter['questions']>;

/** The conversation a request names, or at least the Agent it comes from. */
type Owner = Readonly<{ sessionKey?: string; agentId?: string }>;

/** What answering takes beyond the question itself. */
type AskedQuestion = Readonly<{
  sessionKey: string;
  /** The question names this conversation, instead of falling back to the main one. */
  named: boolean;
  /** Field ID to option label to the value the Gateway stores, where the two differ. */
  values: ReadonlyMap<string, ReadonlyMap<string, string>>;
}>;

const DECISIONS: readonly Decision[] = ['allow-once', 'allow-always', 'deny'];

/** The Gateway's own words for a request that no longer waits. */
const SETTLED_REASONS: readonly unknown[] = [
  'APPROVAL_NOT_FOUND', 'APPROVAL_ALREADY_RESOLVED', 'QUESTION_NOT_FOUND', 'QUESTION_ALREADY_TERMINAL',
];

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
        const read = this.offered.execList ? readExecApproval(event.payload) : undefined;
        if (!read) return mapped;
        // Without a conversation it stays without one, as before: the open chat shows it.
        return [{ type: 'approval_requested', ...read.owner, approval: read.approval }];
      }
      case 'pluginApprovalRequested': {
        const read = this.offered.plugins ? readPluginApproval(event.payload.record) : undefined;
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

  private home(owner: Owner): string {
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
    return [...exec.map(readExecApproval), ...plugin.map(readPluginApproval)]
      .flatMap((read) => (read && !requestExpired(read.approval.expiresAtMs, Date.now())
        ? [{ sessionKey: this.home(read.owner), approval: read.approval }]
        : []));
  };

  private readonly resolveExec = (id: string, decision: Decision): Promise<void> => this.answer(
    () => this.host.gateway.resolveExecApproval(id, decision),
    () => (this.offered.execList ? [expiredApproval(id, 'exec')] : []),
  );

  private readonly resolvePlugin = (id: string, decision: Decision): Promise<void> => this.answer(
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
    const answers = Object.fromEntries(Object.entries(answer.answers ?? {}).map(([field, chosen]) => (
      [field, chosen.map((label) => asked?.values.get(field)?.get(label) ?? label)]
    )));
    await this.answer(() => gateway.resolveQuestion(id, { answers }), settled);
  }

  /** The Gateway tells a late answer only that it came too late, so say it to everyone who still shows the request. */
  private async answer(send: () => Promise<void>, settled: () => SessionUpdate[]): Promise<void> {
    await request(send, (error) => {
      if (isRecord(error) && isRecord(error.details) && SETTLED_REASONS.includes(error.details.reason)) {
        for (const update of settled()) this.host.emit(update);
      }
    });
  }

  private readQuestion(record: unknown): { sessionKey: string; question: AgentQuestion } | undefined {
    if (!isRecord(record) || (record.status !== undefined && record.status !== 'pending')) return undefined;
    const expiresAtMs = typeof record.expiresAtMs === 'number' ? record.expiresAtMs : null;
    if (requestExpired(expiresAtMs, Date.now())) return undefined;
    const id = text(record.id);
    const rows = Array.isArray(record.questions) ? record.questions : [];
    const fields = rows.flatMap((row) => readField(row) ?? []);
    if (!id || !fields.length || fields.length !== rows.length) return undefined;
    const owner = readOwner(record);
    const sessionKey = this.home(owner);
    this.asked.set(id, {
      sessionKey,
      named: owner.sessionKey !== undefined,
      values: new Map(fields.map(({ field, values }) => [field.id, values])),
    });
    return {
      sessionKey,
      question: {
        id,
        kind: 'form',
        title: fields[0]!.field.title,
        fields: fields.map(({ field }) => field),
        expiresAtMs,
      },
    };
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

function readExecApproval(row: unknown): { owner: Owner; approval: Approval } | undefined {
  if (!isRecord(row) || !isRecord(row.request)) return undefined;
  const id = text(row.id);
  const command = text(row.request.command);
  if (!id || !command) return undefined;
  return {
    owner: readOwner(row.request),
    approval: {
      kind: 'exec',
      id,
      command,
      reason: text(row.request.warningText),
      decisions: readDecisions(row.request.allowedDecisions),
      cwd: text(row.request.cwd),
      host: text(row.request.host),
      expiresAtMs: typeof row.expiresAtMs === 'number' ? row.expiresAtMs : null,
    },
  };
}

function readPluginApproval(row: unknown): { owner: Owner; approval: Approval } | undefined {
  if (!isRecord(row) || !isRecord(row.request)) return undefined;
  const id = text(row.id);
  const title = text(row.request.title);
  if (!id || !title || typeof row.expiresAtMs !== 'number') return undefined;
  return {
    owner: readOwner(row.request),
    approval: {
      kind: 'plugin',
      id,
      pluginId: text(row.request.pluginId) ?? null,
      title,
      description: text(row.request.description),
      detail: text(row.request.detail),
      decisions: readDecisions(row.request.allowedDecisions),
      expiresAtMs: row.expiresAtMs,
    },
  };
}

/** Refusing is always allowed; the Gateway accepts it even when it is not on the list. */
function readDecisions(value: unknown): readonly Decision[] | undefined {
  return Array.isArray(value)
    ? DECISIONS.filter((decision) => decision === 'deny' || value.includes(decision))
    : undefined;
}

/**
 * One question as a form field, or nothing when the phone's form cannot answer
 * it faithfully: it saves drafts on the phone, which a secret must never reach,
 * and it can neither pick a file nor leave an optional field blank. Such a
 * question stays with the computer, as it did before.
 */
function readField(row: unknown): {
  field: NonNullable<AgentQuestion['fields']>[number];
  values: ReadonlyMap<string, string>;
} | undefined {
  if (!isRecord(row) || row.isSecret || row.secretStore || row.resource || row.allowEmpty) return undefined;
  const id = text(row.questionId);
  const title = text(row.question);
  if (!id || !title) return undefined;
  const options = (Array.isArray(row.options) ? row.options : []).filter(isRecord);
  if (options.some((option) => !text(option.label))) return undefined;
  const header = text(row.header);
  return {
    field: {
      id,
      title,
      ...(header ? { header } : {}),
      options: options.map((option) => {
        const description = text(option.description);
        return { label: String(option.label), ...(description ? { description } : {}) };
      }),
      allowCustom: row.isOther === true || options.length === 0,
      ...(row.multiSelect === true ? { multiSelect: true } : {}),
    },
    values: new Map(options.flatMap(({ label, value }) => (
      typeof value === 'string' && value !== label ? [[String(label), value] as const] : []
    ))),
  };
}

function readOwner(record: Record<string, unknown>): Owner {
  const sessionKey = text(record.sessionKey);
  const agentId = text(record.agentId);
  if (sessionKey) return { sessionKey };
  return agentId ? { agentId } : {};
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value : undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
