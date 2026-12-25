/* Which model is chosen, who made it, and what its maker says about it. */
import type { Choice, Model, Picker } from './commands';
import type { Say } from './say';

export type Maker = 'openai' | 'anthropic' | 'google' | 'deepseek' | 'qwen' | 'xai' | 'moonshot' | 'minimax' | 'zhipu';
export interface ModelName {
  id?: string | null;
  name?: string | null;
  provider?: string | null;
}

const PROVIDERS: Readonly<Record<string, Maker>> = {
  openai: 'openai', 'openai-codex': 'openai', 'azure-openai': 'openai',
  anthropic: 'anthropic', google: 'google', 'google-gemini-cli': 'google',
  deepseek: 'deepseek', qwen: 'qwen', 'qwen-portal': 'qwen',
  xai: 'xai', 'x-ai': 'xai', moonshot: 'moonshot', 'moonshotai': 'moonshot',
  kimi: 'moonshot', 'kimi-coding': 'moonshot', minimax: 'minimax',
  'minimax-cn': 'minimax', 'minimax-portal': 'minimax',
  zhipu: 'zhipu', zhipuai: 'zhipu', zai: 'zhipu', 'z-ai': 'zhipu',
};

// Anchored families avoid accidental matches in arbitrary aliases (e.g. my-gpt).
const FAMILIES: readonly [Maker, RegExp][] = [
  ['openai', /^(?:gpt(?:[-\s]?\d|[-\s]oss\b)|chatgpt(?:[-\s]|$)|o[134](?:[-\s]|$))/],
  ['anthropic', /^(?:(?:(?:us|eu|apac|global)\.)?anthropic\.)?claude(?:[-\s]|$)/],
  ['google', /^(?:gemini|gemma)(?:[-\s]|\d|$)/],
  ['deepseek', /^deepseek(?:[-\s.]|$)/],
  ['qwen', /^qwen(?:[-\s]|\d|$)/],
  ['xai', /^grok(?:[-\s]|\d|$)/],
  ['moonshot', /^(?:kimi|moonshot)(?:[-\s]|$)/],
  ['minimax', /^minimax(?:[-\s.]|$)/],
  ['zhipu', /^glm(?:[-\s]|\d|$)/],
];
const providerBrand = (value: string): Maker | undefined => (
  Object.hasOwn(PROVIDERS, value) ? PROVIDERS[value] : undefined
);
const normalize = (value?: string | null) => (value ?? '').trim().toLowerCase();

export function makerOf(model: ModelName): Maker | null {
  const id = normalize(model.id);
  const segments = id.split('/');
  const modelToken = normalize(segments.at(-1));
  const idBrand = FAMILIES.find(([, pattern]) => pattern.test(modelToken))?.[0];
  if (idBrand) return idBrand;

  // Names are weaker evidence. Conflicting names or explicit namespaces are ambiguous.
  const nameBrand = FAMILIES.find(([, pattern]) => pattern.test(normalize(model.name)))?.[0];
  const namespace = segments.length > 1 ? providerBrand(segments.at(-2)!) : undefined;
  const provider = providerBrand(normalize(model.provider));
  const candidates = new Set([nameBrand, namespace, provider].filter(Boolean));
  return candidates.size === 1 ? [...candidates][0]! : null;
}

/** The makers describe their models in English. Only sentences known by their point get a phrase, others are not shown. */
const BLURBS: readonly [RegExp, string][] = [
  [/toughest challenges|hardest and longest/i, 'model.hardest'],
  [/complex (?:work|tasks)? ?and everyday|everyday, complex/i, 'model.everyday'],
  [/efficient for (?:simpler|routine)/i, 'model.light'],
  [/fastest for quick/i, 'model.quickest'],
  [/most capable and intuitive/i, 'model.strongest'],
  [/go-to model for coding/i, 'model.balanced'],
  [/visual understanding and computer use/i, 'model.visual'],
  [/fast and affordable/i, 'model.small'],
  [/previous generation/i, 'model.previous'],
  [/legacy/i, 'model.older'],
];
export function aboutModel(sentence: string | undefined): Say | undefined {
  const code = sentence && BLURBS.find(([point]) => point.test(sentence))?.[1];
  return code ? { say: code } : undefined;
}

/** What would answer now. */
export interface Chosen {
  model?: Model;
  level?: string;
  speed: string;
}

/** A choice together with the Agent's own defaults. A level or speed the model does not have counts as not chosen. */
export function settle(picker: Picker | undefined, choice: Choice): Chosen {
  if (!picker) return { speed: 'standard' };
  const { models, now } = picker;
  const model = models.find(({ id }) => id === choice.model) ?? models.find(({ id }) => id === now.model);
  const own = choice.level !== null && model?.id === now.model ? now.level : undefined;
  const chosen = model?.levels.find(({ id }) => id === choice.level)?.id;
  const speed = choice.speed ?? now.speed;
  return {
    model,
    level: chosen ?? own ?? model?.level,
    speed: model?.speeds.some(({ id }) => id === speed) ? speed : 'standard',
  };
}

/** What to send: only what differs from the default, so a default that changes later takes effect. */
export function asked(picker: Picker | undefined, choice: Choice): Choice {
  if (!picker) return choice;
  const { now } = picker;
  const { model, level, speed } = settle(picker, choice);
  const same = model?.id === now.model;
  const usual = same ? now.level : model?.level;
  const back = choice.level === null && same && now.level !== undefined && now.level !== model?.level;
  return {
    ...(same ? {} : { model: model?.id }),
    ...(choice.level && level === choice.level && level !== usual ? { level } : {}),
    ...(back ? { level: null } : {}),
    ...(speed === now.speed ? {} : { speed }),
  };
}
