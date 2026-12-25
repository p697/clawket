import type { AgentQuestion, ApprovalRequest } from '@clawket/agent-protocol';
import type { Ask, Field, Pick, Text } from '@clawket/inbox';

type Approval = Extract<ApprovalRequest, { kind: 'exec' | 'plugin' }>;
type Decision = NonNullable<Approval['decisions']>[number];

/** The one field of a question that is no form. */
const ONLY_FIELD = 'value';
const DECISIONS: readonly [Decision, Pick][] = [['allow-once', 'once'], ['allow-always', 'always'], ['deny', 'deny']];

const lasts = (until: number | null): { until?: number } => (until === null ? {} : { until });
const choices = (labels: readonly { label: string; description?: string }[]): Field['options'] =>
  labels.map(({ label, description }) => ({ id: label, label, ...(description ? { description } : {}) }));

function fieldsOf(question: AgentQuestion): Field[] {
  const { fields, kind, options = [], placeholder, prefill, title } = question;
  if (kind === 'form') {
    return (fields ?? []).map((field) => ({
      id: field.id,
      title: field.title,
      ...(field.header ? { header: field.header } : {}),
      kind: field.options.length ? 'choice' : 'text',
      options: choices(field.options),
      custom: field.allowCustom,
      ...(field.multiSelect ? { multi: true as const } : {}),
    }));
  }
  const field = { id: ONLY_FIELD, title, ...(placeholder ? { hint: placeholder } : {}), custom: false };
  switch (kind) {
    case 'select':
      return [{ ...field, kind: 'choice', options: choices(options.map((label) => ({ label }))) }];
    case 'confirm':
      return [{ ...field, kind: 'yesno', options: [{ id: 'yes', label: { say: 'ask.yes' } }, { id: 'no', label: { say: 'ask.no' } }] }];
    case 'editor':
      return [{ ...field, kind: 'long', options: [], ...(prefill ? { prefill } : {}) }];
    default:
      return [{ ...field, kind: 'text', options: [], ...(prefill ? { prefill } : {}) }];
  }
}

export function askOfQuestion(question: AgentQuestion): Ask {
  const { expiresAtMs, id, kind, message, title } = question;
  // A form has a title of its own above its fields.
  const above = kind === 'form' ? [title, message].filter(Boolean).join('\n\n') : message;
  return { id, ...lasts(expiresAtMs), type: 'question', ...(above ? { message: above } : {}), fields: fieldsOf(question) };
}

function titleOf({ category, subject }: Extract<Approval, { kind: 'exec' }>): Text {
  if (subject?.kind === 'app') return { say: 'ask.app', with: { name: subject.name } };
  switch (category) {
    case 'file':
      return { say: 'ask.file' };
    case 'network':
      return { say: 'ask.network' };
    case 'permissions':
      return { say: 'ask.permission' };
    default:
      return { say: 'ask.command' };
  }
}

export function askOfApproval(approval: Approval): Ask {
  const { decisions, expiresAtMs, id } = approval;
  const ask = {
    id,
    ...lasts(expiresAtMs),
    type: 'approval' as const,
    picks: DECISIONS.filter(([decision]) => !decisions || decisions.includes(decision)).map(([, pick]) => pick),
  };
  if (approval.kind === 'plugin') {
    const { description, detail, title } = approval;
    return { ...ask, kind: 'app', title, ...(description ? { why: description } : {}), ...(detail ? { detail } : {}) };
  }
  const { category, command, cwd, host, reason, subject } = approval;
  const where = cwd ?? host;
  return {
    ...ask,
    kind: subject?.kind ?? (category === 'permissions' ? 'app' : category ?? 'command'),
    title: titleOf(approval),
    ...(reason ? { why: reason } : {}),
    ...(command ? { detail: command } : {}),
    ...(where ? { where } : {}),
  };
}
