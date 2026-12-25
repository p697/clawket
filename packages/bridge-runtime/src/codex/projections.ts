import { codexFinalReplyId } from './history.js';
import { fastServiceTier, isFastServiceTier, supportsUltrafast } from './speed.js';

/** One turn, as far as a list needs it. */
export interface CodexTurn {
  id: string;
  /** `unfinished`: it is running, here or in another process, or its process ended before it did. */
  status: 'completed' | 'failed' | 'stopped' | 'unfinished';
  /** The final reply of a completed turn. */
  reply?: string;
}

/** Another process's running turn reads as "interrupted" without a completion time (docs/rules/codex.md). */
export function codexTurn(turn: any): CodexTurn {
  if (typeof turn?.id !== 'string' || !turn.id) throw new Error('Invalid native turn');
  const status = turn.status === 'completed' || turn.status === 'failed' ? turn.status
    : turn.status === 'interrupted' && turn.completedAt != null ? 'stopped' : 'unfinished';
  const items: any[] = status === 'completed' && Array.isArray(turn.items) ? turn.items : [];
  const finalId = codexFinalReplyId(items), reply = finalId && items.find(item => item.id === finalId)?.text;
  return { id: turn.id, status, ...(reply ? { reply } : {}) };
}

type Speed = 'fast' | 'ultrafast';

/** What a new conversation in a folder uses when nothing is chosen. Absent: Codex's own default. */
export interface CodexDefaults { model?: string; provider?: string; effort?: string; speed?: Speed }

/** Only these four: the configuration can hold commands, addresses and secrets. */
export function codexDefaults(config: any): CodexDefaults {
  if (!config || typeof config !== 'object' || Array.isArray(config)) throw new Error('Invalid native configuration');
  const text = (value: unknown) => typeof value === 'string' && value.trim() ? value : undefined;
  const model = text(config.model), provider = text(config.model_provider), effort = text(config.model_reasoning_effort);
  const speed: Speed | undefined = config.service_tier === 'ultrafast' ? 'ultrafast' : isFastServiceTier(config.service_tier) ? 'fast' : undefined;
  return { ...(model ? { model } : {}), ...(provider ? { provider } : {}), ...(effort ? { effort } : {}), ...(speed ? { speed } : {}) };
}

export interface CodexModel {
  id: string; name: string; description?: string; isDefault: boolean;
  efforts: string[]; defaultEffort?: string;
  speeds: { id: Speed; /** Codex's own words on what it brings and costs. */ description?: string }[];
}

/**
 * The catalog is the same for every provider and does not say whose endpoint
 * honours a service tier, so speeds are offered for OpenAI only.
 */
export function codexModel(model: any, provider: string): CodexModel {
  const words = (value: unknown) => typeof value === 'string' && value.trim() ? { description: value } : {};
  const speed = (id: Speed, tier: string) => ({ id, ...words(Array.isArray(model.serviceTiers) ? model.serviceTiers.find((row: any) => row?.id === tier)?.description : undefined) });
  const fast = provider === 'openai' ? fastServiceTier(model) : undefined;
  return { id: model.model, name: model.displayName || model.model, ...words(model.description), isDefault: model.isDefault === true,
    efforts: (model.supportedReasoningEfforts ?? []).map((row: any) => row.reasoningEffort),
    ...(model.defaultReasoningEffort ? { defaultEffort: model.defaultReasoningEffort } : {}),
    speeds: [...(fast ? [speed('fast', fast)] : []), ...(provider === 'openai' && supportsUltrafast(model) ? [speed('ultrafast', 'ultrafast')] : [])] };
}
