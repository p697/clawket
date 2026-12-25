import type { ModelSelectionState, SessionKind, ThinkingLevel } from '@clawket/agent-protocol';

export function inferOpenClawAgentId(key: string, fallback = 'main'): string {
  const match = key.match(/^agent:([^:]+):/);
  return match?.[1] || fallback;
}

export function inferOpenClawSessionKind(session: { readonly key: string; readonly kind?: string; readonly channel?: string }): SessionKind {
  if (/^agent:[^:]+:main$/.test(session.key) || session.key === 'main') return 'main';
  if (session.key.includes(':cron:')) return 'cron';
  if (session.key.includes(':subagent:')) return 'subagent';
  if (session.channel) return 'channel';
  if (session.kind === 'direct') return 'direct';
  if (session.kind === 'group') return 'group';
  return 'other';
}

const CRON_RUN_KEY = /^(agent:[^:]+:cron:[^:]+):run:[^:]+$/u;

/** The stable session key that carries a run's transcript, without the hidden `:run:<id>` suffix. */
export function resolveCronRunSessionKey(sessionKey: string | undefined): string | undefined {
  const key = sessionKey?.trim();
  if (!key) return undefined;
  return CRON_RUN_KEY.exec(key)?.[1] ?? key;
}

export type OpenClawSessionThinking = Pick<ModelSelectionState, 'thinkingLevel' | 'thinkingLevels'>;

/** Depth from none to the most, then `adaptive`, where the model decides each time. */
const OPENCLAW_THINKING_ORDER: readonly ThinkingLevel[] = [
  'off', 'none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra', 'adaptive',
];

function readOpenClawThinkingId(value: unknown): ThinkingLevel | undefined {
  const raw = typeof value === 'string'
    ? value
    : value && typeof value === 'object' ? (value as { id?: unknown }).id : undefined;
  if (typeof raw !== 'string') return undefined;
  const id = raw.trim().toLowerCase();
  return OPENCLAW_THINKING_ORDER.find((level) => level === id);
}

/**
 * The thinking levels an OpenClaw session row or `sessions.patch` result reports
 * for the session's current model (2026.x Gateways): `thinkingLevels` objects,
 * else the `thinkingOptions` labels, in display order, plus the level in effect.
 * Unknown ids are dropped. Rows from older Gateways yield nothing, so their
 * sessions keep the static list and the `/think` command path.
 */
export function readOpenClawSessionThinking(source: unknown): OpenClawSessionThinking {
  if (!source || typeof source !== 'object') return {};
  const row = source as Record<string, unknown>;
  const reported = Array.isArray(row.thinkingLevels) ? row.thinkingLevels
    : Array.isArray(row.thinkingOptions) ? row.thinkingOptions : [];
  const ids = new Set(reported.map(readOpenClawThinkingId));
  const thinkingLevels = OPENCLAW_THINKING_ORDER.filter((level) => ids.has(level));
  if (thinkingLevels.length === 0) return {};
  // Session rows name the stored and effective levels; patch results name the effective one.
  const thinkingLevel = readOpenClawThinkingId(row.effectiveThinkingLevel ?? row.thinkingLevel ?? row.thinkingDefault);
  return { thinkingLevels, ...(thinkingLevel ? { thinkingLevel } : {}) };
}
