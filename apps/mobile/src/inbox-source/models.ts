import {
  AdapterError,
  type BackendKind,
  type Capabilities,
  type ManagementOperations,
  type ModelInfo,
  type ModelSelectionState,
  type ThinkingLevel,
} from '@clawket/agent-protocol';
import type { Choice, Model, Params, Picker, Result } from '@clawket/inbox';

import { resolveProviderModel } from '../components/chat/model-picker-data';
import { runtimeSettingsStatus } from '../connection/runtime-settings-status';
import { SessionPreferencesService } from '../services/session-preferences';
import { SETTLE_LIMIT_MS, type Loan, type SourceBroker } from './broker';
import type { Post } from './post';
import { OFFLINE, refuse, UNCERTAIN, UNSUPPORTED, whyUnchanged, whyUnread } from './refusals';
import type { SendReport } from './report';
import type { Row, Rows } from './rows';

type Operations = NonNullable<ManagementOperations['models']>;
type Handlers = { [C in 'model' | 'models']: (params: Params<C>) => Promise<Result<C>> };

export interface ModelsDeps {
  connectionId: string;
  backend: BackendKind;
  now: () => number;
  up: () => boolean;
  capabilities: () => Capabilities;
  broker: Pick<SourceBroker, 'withActive'>;
  post: Pick<Post, 'row'>;
  rows: Rows;
  report: Pick<SendReport, 'chatModelSelected'>;
  /** Where a message would go may be different now. */
  moved: () => void;
}

const MODEL_BUSY = { say: 'error.modelBusy' };
const MODEL_GONE = { say: 'error.modelGone' };

/** A backend that names no provider names each model once. */
const refOf = (model: ModelInfo): string => (model.provider.trim() ? resolveProviderModel(model) : model.id.trim() || model.name);

function currentOf({ currentModel, currentProvider, models }: ModelSelectionState): ModelInfo | undefined {
  const id = currentModel.trim();
  if (!id) return undefined;
  return models.find((model) => model.id === id && model.provider === currentProvider)
    ?? models.find((model) => model.id === id || refOf(model) === id)
    // It may be one the list does not offer any more.
    ?? { id, name: id, provider: currentProvider };
}

/** What a backend tells of its models, as the page has it. */
function pickerOf(selection: ModelSelectionState, operations: Operations, { thinkingLevels }: Capabilities): Picker {
  const current = currentOf(selection);
  const { fastMode, thinkingLevel } = selection;
  // Not every backend can say which levels another model has. They are known once it is the current one.
  const levelsOf = (model: ModelInfo): readonly ThinkingLevel[] => {
    if (!thinkingLevels || !operations.setThinkingLevel) return [];
    if (model !== current) return model.reasoningLevels ?? [];
    return selection.thinkingLevels ?? model.reasoningLevels ?? operations.listThinkingLevels?.() ?? [];
  };
  const speeds = fastMode?.available ? (fastMode.options ?? ['fast']).flatMap((id) => (id === 'default' ? [] : { id })) : [];
  const modelOf = (model: ModelInfo): Model => ({
    id: refOf(model),
    name: model.name || model.id,
    ...(model.provider ? { provider: model.provider } : {}),
    levels: levelsOf(model).map((id) => ({ id, label: { say: `model.level.${id === 'none' ? 'off' : id}` } })),
    speeds: model === current ? speeds : [],
  });
  const speed = fastMode?.current ?? (fastMode?.enabled ? 'fast' : 'default');
  return {
    models: [...(current && !selection.models.includes(current) ? [current] : []), ...selection.models].map(modelOf),
    now: {
      ...(current ? { model: refOf(current) } : {}),
      ...(thinkingLevel ? { level: thinkingLevel } : {}),
      speed: speed === 'default' ? 'standard' : speed,
    },
  };
}

const ownOf = ({ models, now }: Picker): Model | undefined => models.find(({ id }) => id === now.model);

/** Which model answers, how hard it thinks and how fast. */
export class Models {
  readonly handlers: Handlers = {
    model: (params) => this.model(params),
    models: (params) => this.models(params),
  };
  /** By the id the page has. */
  private readonly known = new Map<string, ModelInfo>();
  /** Changes on their way, by conversation, with the time they began. */
  private readonly changing = new Map<string, number>();
  /**
   * Claude Code only. Its Bridge starts Claude for the list and for every change, so the list the user opened is
   * kept, and a chosen model goes with the user's next message. Until the app is closed.
   */
  private opened: Model[] = [];
  private readonly current = new Map<string, string>();
  private readonly chosen = new Map<string, string>();

  constructor(private readonly deps: ModelsDeps) {}

  /** Nobody can tell which settings a message would be answered with. One that is being changed waits for its turn anyway. */
  isUnconfirmed(session: string): boolean {
    const { connectionId, now } = this.deps;
    if (runtimeSettingsStatus.requiresPermissions(connectionId, session)) return true;
    const since = this.changing.get(session);
    return runtimeSettingsStatus.version(connectionId, session) !== undefined && !(since !== undefined && now() < since + SETTLE_LIMIT_MS);
  }

  /** Settings of a conversation that exists. The loan is this change's alone. */
  async change(loan: Loan, row: Row, { level, model, speed }: Choice): Promise<Picker> {
    // No backend can be told to go back to what the model does by itself.
    if (level === null) return refuse(UNSUPPORTED);
    let picker: Picker | undefined;
    if (model !== undefined) {
      // One model answers every conversation: it is not written again as it is.
      const isShared = !loan.adapter.capabilities.modelPerSession;
      if (isShared || !this.known.has(model)) picker = await this.read(loan, row);
      if (!isShared || picker?.now.model !== model) picker = await this.select(loan, row, this.known.get(model) ?? refuse(MODEL_GONE));
    }
    const { key } = this.deps.rows.scopeOf(row);
    // With another model comes what that model has. A level or a speed it does not have counts as not chosen.
    if (level !== undefined) {
      picker ??= await this.read(loan, row);
      if (ownOf(picker)?.levels.some(({ id }) => id === level)) {
        picker = await this.write(loan, row, (operations) => operations.setThinkingLevel?.(key, level as ThinkingLevel));
      } else if (model === undefined) refuse({ say: 'error.level' });
    }
    if (speed !== undefined) {
      picker ??= await this.read(loan, row);
      const { speeds = [] } = ownOf(picker) ?? {};
      if (speed === picker.now.speed) return picker;
      if (speeds.some(({ id }) => id === speed) || (speed === 'standard' && speeds.length)) {
        picker = await this.write(loan, row, (operations) => (
          speed === 'ultrafast' ? operations.setUltrafastMode?.(key) : operations.setFastMode?.(key, speed === 'fast')));
      } else if (model === undefined) refuse(UNSUPPORTED);
    }
    return picker ?? this.read(loan, row);
  }

  /** The user chose it for the next message. */
  choose({ session }: Row, { level, model, speed }: Choice): Picker {
    if (level) return refuse({ say: 'error.level' });
    if (speed !== undefined && speed !== 'standard') return refuse(UNSUPPORTED);
    if (model !== undefined) {
      if (!this.known.has(model)) return refuse(MODEL_GONE);
      this.chosen.set(session, model);
    }
    return this.shown(session);
  }

  /** Right before a message of the user goes out, so that the model chosen for it answers. */
  async apply(loan: Loan, row: Row): Promise<void> {
    const { rows } = this.deps;
    const { session } = row;
    const ref = this.chosen.get(session);
    const model = ref === undefined ? undefined : this.known.get(ref);
    if (!model || rows.standing(row).route.how !== 'send') return;
    const operations = loan.adapter.management?.models ?? refuse(UNSUPPORTED);
    // Without an answer the message stays here. Choosing the same model once more changes nothing.
    await operations.setSelection!(this.selectionOf(model, 'session', rows.scopeOf(row).key)).catch((error: unknown) => refuse(
      whyUnchanged(error, MODEL_BUSY) ?? (error instanceof AdapterError && error.code !== 'server' ? OFFLINE : MODEL_GONE)));
    if (this.chosen.get(session) === ref) this.chosen.delete(session);
    this.current.set(session, ref!);
  }

  private async models({ agent, key, open }: Params<'models'>): Promise<Picker> {
    const { backend, broker, capabilities, connectionId, post, up } = this.deps;
    if (agent !== backend || !capabilities().models) return refuse(UNSUPPORTED);
    if (key !== undefined) post.row(key);
    if (!up()) return refuse(OFFLINE);
    const session = key === undefined ? '' : post.row(key).session;
    if (backend === 'claude-code' && open !== true) return this.shown(session);
    const picker = await broker.withActive(connectionId, (loan) => this.read(loan, key === undefined ? undefined : post.row(key)), { errand: 'command' });
    if (backend !== 'claude-code') return picker;
    const { model } = picker.now;
    this.opened = picker.models;
    if (model) this.current.set(session, model);
    // One the new list does not have would be refused with the message.
    if (!picker.models.some(({ id }) => id === this.chosen.get(session))) this.chosen.delete(session);
    return this.shown(session);
  }

  private async model({ key, level, model, speed }: Params<'model'>): Promise<Picker> {
    const { backend, broker, connectionId, post, rows } = this.deps;
    const allowed = (): Row => {
      const row = post.row(key);
      return rows.may(row, 'model') ? row : refuse(UNSUPPORTED);
    };
    const row = allowed();
    const choice: Choice = { level, model, speed };
    if (backend === 'claude-code') return this.choose(row, choice);
    return broker.withActive(connectionId, (loan) => this.change(loan, allowed(), choice), { errand: 'command' });
  }

  private shown(session: string): Picker {
    const model = this.chosen.get(session) ?? this.current.get(session);
    return { models: this.opened, now: { ...(model ? { model } : {}), speed: 'standard' } };
  }

  private async read(loan: Loan, row?: Row): Promise<Picker> {
    const { connectionId, rows } = this.deps;
    const { capabilities, management } = loan.adapter;
    const operations = management?.models;
    if (!capabilities.models || !operations?.getSelection) return refuse(UNSUPPORTED);
    const revision = row && runtimeSettingsStatus.version(connectionId, row.session);
    try {
      const selection = await operations.getSelection(row && capabilities.modelPerSession ? rows.scopeOf(row).key : undefined);
      const models = selection.models?.length ? selection.models : await loan.adapter.management?.models?.list?.() ?? [];
      const picker = this.told({ ...selection, models }, operations, capabilities, row, revision);
      if (revision !== undefined) this.deps.moved();
      return picker;
    } catch (error) {
      return refuse(whyUnread(error));
    }
  }

  private async select(loan: Loan, row: Row, model: ModelInfo): Promise<Picker> {
    const { connectionId, report, rows } = this.deps;
    const { modelPerSession } = loan.adapter.capabilities;
    const ref = resolveProviderModel(model);
    report.chatModelSelected({
      provider_model: ref,
      model_id: model.id,
      model_name: model.name || model.id,
      provider: model.provider || 'unknown',
      source: 'chat_model_picker',
      session_key_present: true,
    });
    const picker = await this.write(loan, row, (operations) => (
      operations.setSelection?.(this.selectionOf(model, modelPerSession ? 'session' : 'global', rows.scopeOf(row).key))));
    void SessionPreferencesService.recordRecentModel(connectionId, ref).catch(() => undefined);
    return picker;
  }

  private selectionOf(model: ModelInfo, scope: 'session' | 'global', key: string): Parameters<NonNullable<Operations['setSelection']>>[0] {
    const provider = model.provider.trim();
    return {
      model: model.id.trim() || model.name.trim(),
      ...(provider ? { provider } : {}),
      scope,
      ...(scope === 'session' ? { sessionKey: key } : {}),
    };
  }

  /** From the request to an answer that names the settings, nobody knows them. */
  private async write(loan: Loan, row: Row, go: (operations: Operations) => Promise<ModelSelectionState> | undefined): Promise<Picker> {
    const { connectionId, moved, now } = this.deps;
    const { session } = row;
    const { capabilities, management } = loan.adapter;
    const operations = management?.models ?? refuse(UNSUPPORTED);
    const before = runtimeSettingsStatus.version(connectionId, session);
    let revision: number;
    try {
      revision = runtimeSettingsStatus.begin(connectionId, session);
    } catch {
      return refuse({ say: 'route.confirmSettings' });
    }
    this.changing.set(session, now());
    try {
      const selection = await (go(operations) ?? refuse(UNSUPPORTED));
      // Not every answer repeats the list.
      const models = selection.models?.length ? selection.models : [...this.known.values()];
      return this.told({ ...selection, models }, operations, capabilities, row, revision);
    } catch (error) {
      const why = whyUnchanged(error, MODEL_BUSY);
      if (why && before === undefined) runtimeSettingsStatus.confirm(connectionId, session, revision);
      return refuse(why ?? UNCERTAIN);
    } finally {
      this.changing.delete(session);
      moved();
    }
  }

  private told(selection: ModelSelectionState, operations: Operations, capabilities: Capabilities, row?: Row, revision?: number): Picker {
    const { connectionId } = this.deps;
    if (row) runtimeSettingsStatus.told(connectionId, row.session, selection, { revision, sessionPermissions: capabilities.sessionPermissions });
    const current = currentOf(selection);
    for (const model of [...(current ? [current] : []), ...selection.models]) this.known.set(refOf(model), model);
    return pickerOf(selection, operations, capabilities);
  }
}
