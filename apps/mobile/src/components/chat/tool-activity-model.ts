import { formatSpan, stepDuration, toolKind } from '../../chat/turn-model';
import type { UiMessage } from '../../types/chat';
import { resolveToolDetail, unwrapToolCall } from '../../utils/tool-display';

type Translate = (key: string, options?: Record<string, unknown>) => string;

/**
 * A finished step's own time. OpenClaw reports a duration; the Agent
 * backends' live events carry only the start and finish this phone saw.
 */
export function stepDurationMs(message: UiMessage): number | undefined {
  return stepDuration({
    name: message.toolName ?? '',
    status: message.toolStatus ?? 'unknown',
    durationMs: message.toolDurationMs,
    startedAtMs: message.toolStartedAt,
    finishedAtMs: message.toolFinishedAt,
  });
}

/** The tool a message actually ran, with OpenClaw's generic `tool_call` wrapper opened. */
export function effectiveTool(message: UiMessage): { name: string; args?: string } {
  return unwrapToolCall(message.toolName?.trim() ?? '', message.toolArgs);
}

/** "38 s", "2 min 40 s", "1 h 5 min": the shared compact elapsed time. */
export function formatActivityDuration(ms: number, t: Translate): string {
  return formatSpan(ms, t);
}

/** A localized template split around one inline value, so the value can take its own style. */
export type TemplateParts = Readonly<{ before: string; value: string; after: string }>;

export function splitTemplate(template: (placeholder: string) => string, value: string): TemplateParts {
  const placeholder = '\u0000';
  const rendered = template(placeholder);
  const index = rendered.indexOf(placeholder);
  if (index < 0) return { before: rendered, value: '', after: '' };
  return { before: rendered.slice(0, index), value, after: rendered.slice(index + placeholder.length) };
}

const LIVE_COPY: Partial<Record<ReturnType<typeof toolKind>, string>> = {
  command: 'Running {{detail}}',
  read: 'Reading {{detail}}',
  edit: 'Editing {{detail}}',
  search: 'Searching {{detail}}',
  web: 'Opening {{detail}}',
};

/** Longest inline detail inside a pill; the rest ellipsizes with the pill. */
const PILL_DETAIL_LIMIT = 48;

function clip(value: string): string {
  const single = value.replace(/\s+/g, ' ').trim();
  return single.length > PILL_DETAIL_LIMIT ? `${single.slice(0, PILL_DETAIL_LIMIT - 1)}…` : single;
}

/** The step a live pill names: its verb, and the command, path or query it acts on (null when unknown). */
export function describeLiveStep(message: UiMessage, t: Translate): TemplateParts | null {
  const { name, args } = effectiveTool(message);
  const detail = resolveToolDetail(name, args);
  const template = LIVE_COPY[toolKind(name)];
  if (!template || !detail) return null;
  return splitTemplate((placeholder) => t(template, { ns: 'chat', detail: placeholder }), clip(detail));
}
