import type { AgentQuestion, PendingApproval } from '@clawket/agent-protocol';

export type OpenClawDecision = 'allow-once' | 'allow-always' | 'deny';
type Approval = PendingApproval['approval'];

/** The conversation a request names, or at least the Agent it comes from. */
export type OpenClawOwner = Readonly<{ sessionKey?: string; agentId?: string }>;

export type OpenClawQuestion = Readonly<{
  owner: OpenClawOwner;
  question: AgentQuestion;
  /** Field ID to option label to the value the Gateway stores, where the two differ. */
  values: ReadonlyMap<string, ReadonlyMap<string, string>>;
}>;

const DECISIONS: readonly OpenClawDecision[] = ['allow-once', 'allow-always', 'deny'];

/** The Gateway's own words for a request that no longer waits. */
const SETTLED_REASONS: readonly unknown[] = [
  'APPROVAL_NOT_FOUND', 'APPROVAL_ALREADY_RESOLVED', 'QUESTION_NOT_FOUND', 'QUESTION_ALREADY_TERMINAL',
];

/** `error`: how the Gateway refused an answer. True when the request had been answered, or was over. */
export const isSettledOpenClawAsk = (error: unknown): boolean =>
  isRecord(error) && isRecord(error.details) && SETTLED_REASONS.includes(error.details.reason);

/** A command that waits for an approval, as the list or the event tells it. */
export function readOpenClawExecApproval(row: unknown): { owner: OpenClawOwner; approval: Approval } | undefined {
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

export function readOpenClawPluginApproval(row: unknown): { owner: OpenClawOwner; approval: Approval } | undefined {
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
function readDecisions(value: unknown): readonly OpenClawDecision[] | undefined {
  return Array.isArray(value)
    ? DECISIONS.filter((decision) => decision === 'deny' || value.includes(decision))
    : undefined;
}

/** A question that waits, with its answers as a form. Nothing when a form cannot show all of it, or it is over. */
export function readOpenClawQuestion(record: unknown, now: number): OpenClawQuestion | undefined {
  if (!isRecord(record) || (record.status !== undefined && record.status !== 'pending')) return undefined;
  const expiresAtMs = typeof record.expiresAtMs === 'number' ? record.expiresAtMs : null;
  if (expiresAtMs !== null && expiresAtMs <= now) return undefined;
  const id = text(record.id);
  const rows = Array.isArray(record.questions) ? record.questions : [];
  const fields = rows.flatMap((row) => readField(row) ?? []);
  if (!id || !fields.length || fields.length !== rows.length) return undefined;
  return {
    owner: readOwner(record),
    question: { id, kind: 'form', title: fields[0]!.field.title, fields: fields.map(({ field }) => field), expiresAtMs },
    values: new Map(fields.map(({ field, values }) => [field.id, values])),
  };
}

/** What the user chose, by field, as the Gateway stores it. */
export const openClawAnswers = (
  values: OpenClawQuestion['values'] | undefined,
  answers: Readonly<Record<string, readonly string[]>>,
): Record<string, string[]> => Object.fromEntries(Object.entries(answers).map(([field, chosen]) => (
  [field, chosen.map((label) => values?.get(field)?.get(label) ?? label)]
)));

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

function readOwner(record: Record<string, unknown>): OpenClawOwner {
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
