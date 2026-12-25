import { readOpenClawSessionThinking, type Choice, type Model, type Picker } from '@clawket/inbox';
import type { Json } from '../store/files';
import { json, list, text } from './read';

/** What one assistant can answer with, as the Gateway said last. */
export interface Catalog {
  models: Json[];
  assistant: Json;
}

const nameOf = ({ id, provider }: Json): string => `${String(provider)}/${String(id)}`;
/** The model that a conversation answers with. */
const answering = ({ model, modelProvider }: Json): string | undefined => (text(model) && text(modelProvider) ? `${String(modelProvider)}/${String(model)}` : undefined);

export function usualOf({ assistant, models }: Catalog): string | undefined {
  const first = models.find(({ tags }) => list(tags).includes('default'));
  return text(json(assistant.model).primary) ?? (first && nameOf(first));
}

/** Only levels that the Gateway reports: it refuses all others, and an older one reports none. */
function levelsOf(row: Json): Pick<Model, 'level' | 'levels'> {
  const labels = new Map(list(row.thinkingLevels).map(json).map(({ id, label }) => [id, text(label)]));
  const levels = (readOpenClawSessionThinking(row).thinkingLevels ?? []).map((id) => {
    const label = labels.get(id);
    return { id, ...(label && label !== id ? { label } : {}) };
  });
  const usual = text(row.thinkingDefault);
  return { levels, ...(levels.some(({ id }) => id === usual) ? { level: usual } : {}) };
}

function speedsOf({ serviceTiers, supportsFastMode }: Json): Model['speeds'] {
  const tiers = list(serviceTiers).map((tier) => text(tier) ?? text(json(tier).id));
  return [
    ...(supportsFastMode === true || tiers.some((tier) => tier === 'fast' || tier === 'priority') ? [{ id: 'fast' as const }] : []),
    ...(tiers.includes('ultrafast') ? [{ id: 'ultrafast' as const }] : []),
  ];
}

/** `row`: the conversation it is for. `rows`: all of them, because an older catalog has no levels, but its conversations do. */
export function pickerOf(catalog: Catalog, row: Json | undefined, rows: Iterable<Json>): Picker {
  const usual = usualOf(catalog);
  const now = (row && answering(row)) ?? usual;
  const known = new Map<string, Json>();
  for (const other of rows) {
    const model = answering(other);
    if (model && list(other.thinkingLevels).length > 0 && !known.has(model)) known.set(model, other);
  }
  if (usual && list(catalog.assistant.thinkingLevels).length > 0) known.set(usual, catalog.assistant);
  if (now && row && list(row.thinkingLevels).length > 0) known.set(now, row);
  const seen = new Set<string>();
  const models = catalog.models.flatMap((model): (Model & { isOwn: boolean })[] => {
    const id = nameOf(model);
    const canChoose = model.available !== false && model.manualSelectionAllowed !== false;
    if (!text(model.id) || !text(model.provider) || seen.has(id) || (!canChoose && id !== usual && id !== now)) return [];
    seen.add(id);
    return [{
      id,
      name: (text(model.name) ?? String(model.id)).replace(/ \((?:legacy alias|GA)\)$/i, ''),
      provider: String(model.provider),
      ...levelsOf(id === now && known.has(id) ? known.get(id)! : list(model.thinkingLevels).length > 0 ? model : known.get(id) ?? {}),
      speeds: speedsOf(model),
      isOwn: list(model.tags).includes('configured'),
    }];
  });
  const { fastMode, thinkingLevel } = row ?? {};
  const level = text(thinkingLevel) ?? models.find(({ id }) => id === now)?.level;
  return {
    // Those of the user's own settings first.
    models: [...models.filter(({ isOwn }) => isOwn), ...models.filter(({ isOwn }) => !isOwn)].map(({ isOwn: _, ...model }) => model),
    ...(usual ? { usual } : {}),
    now: { ...(now ? { model: now } : {}), ...(level ? { level } : {}), speed: fastMode === 'ultrafast' ? 'ultrafast' : fastMode === true ? 'fast' : 'standard' },
  };
}

/**
 * A choice as a conversation stores it. The usual model is stored as none, so that a new default takes effect. With
 * another model the level and the speed begin at its own defaults. `row`: what is stored so far.
 */
export function patchOf({ level, model, speed }: Choice, usual: string | undefined, row: Json = {}): Json {
  const stored = (name: string): boolean => row[name] !== undefined && row[name] !== null;
  const isUsual = model === usual;
  return {
    ...(model === undefined || (isUsual && !answering(row)) ? {} : { model: isUsual ? null : model }),
    ...(model !== undefined && stored('thinkingLevel') ? { thinkingLevel: null } : {}),
    ...(model !== undefined && stored('fastMode') ? { fastMode: null } : {}),
    ...(level === undefined || (level === null && !stored('thinkingLevel')) ? {} : { thinkingLevel: level }),
    ...(speed === undefined || (speed === 'standard' && !stored('fastMode')) ? {} : { fastMode: speed === 'ultrafast' ? speed : speed === 'fast' }),
  };
}

export const assistantOf = (answer: Json, person: string): Json => json(list(answer.agents).find((agent) => json(agent).id === person));
