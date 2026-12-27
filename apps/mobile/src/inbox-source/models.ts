import {
  AdapterError,
  type BackendKind,
  type Capabilities,
  type ManagementOperations,
  type ModelInfo,
  type ModelSelectionState,
  type ThinkingLevel,
} from '@clawket/agent-protocol';
import { permissionModes, PERMISSION_MODE_ORDER } from '@clawket/inbox';
import type { Choice, Model, Params, Picker, Result, Say } from '@clawket/inbox';

import { resolveProviderModel } from '../components/chat/model-picker-data';
import { runtimeSettingsStatus } from '../connection/runtime-settings-status';
import { SessionPreferencesService } from '../services/session-preferences';
import { SETTLE_LIMIT_MS, type Loan, type SourceBroker } from './broker';
import type { Post } from './post';
import { OFFLINE, OTHER, refuse, UNCERTAIN, UNSUPPORTED, whyUnchanged, whyUnread } from './refusals';
import type { SendReport } from './report';
import type { Row, Rows } from './rows';

type Operations = NonNullable<ManagementOperations['models']>;
type Handlers = { [C in 'model' | 'models' | 'permissions']: (params: Params<C>) => Promise<Result<C>> };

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
const LEVEL_GONE = { say: 'error.level' };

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
    permissions: (params) => this.permissions(params),
  };
  /** By the id the page has. */
  private readonly known = new Map<string, ModelInfo>();
  /** Changes on their way, with the time they began. By conversation, or one for all where one model answers them all. */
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
    const { capabilities, connectionId, now } = this.deps;
    if (runtimeSettingsStatus.requiresPermissions(connectionId, session)) return true;
    const isShared = !capabilities().modelPerSession;
    const since = this.changing.get(isShared ? '' : session);
    return runtimeSettingsStatus.version(connectionId, session, isShared) !== undefined
      && !(since !== undefined && now() < since + SETTLE_LIMIT_MS);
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
        picker = await this.write(loan, row, LEVEL_GONE, (operations) => operations.setThinkingLevel?.(key, level as ThinkingLevel));
      } else if (model === undefined) refuse(LEVEL_GONE);
    }
    if (speed !== undefined) {
      picker ??= await this.read(loan, row);
      const { speeds = [] } = ownOf(picker) ?? {};
      if (speed === picker.now.speed) return picker;
      if (speeds.some(({ id }) => id === speed) || (speed === 'standard' && speeds.length)) {
        picker = await this.write(loan, row, UNSUPPORTED, (operations) => (
          speed === 'ultrafast' ? operations.setUltrafastMode?.(key) : operations.setFastMode?.(key, speed === 'fast')));
      } else if (model === undefined) refuse(UNSUPPORTED);
    }
    return picker ?? this.read(loan, row);
  }

  /** The user chose it for the next message. */
  choose({ session }: Row, { level, model, speed }: Choice): Picker {
    if (level) return refuse(LEVEL_GONE);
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
    // Whatever comes back instead of the model, the message stays here and only the user sends it again. That it is
    // offline would let the queue try by itself, and each time the Bridge would start Claude.
    await operations.setSelection!(this.selectionOf(model, 'session', rows.scopeOf(row).key)).catch((error: unknown) => refuse(
      whyUnchanged(error, MODEL_BUSY, MODEL_GONE) ?? (error instanceof AdapterError && error.code === 'server' ? MODEL_GONE : OTHER)));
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

  /** Re-read this exact session before a write. Never infer access from the last model picker. */
  private async permissions({ key, mode }: Params<'permissions'>): Promise<Result<'permissions'>> {
    const { broker, connectionId, post, rows, moved } = this.deps;
    const row = post.row(key);
    const { session } = row;
    const target = rows.scopeOf(row).key;
    if (!this.deps.capabilities().sessionPermissions) return refuse(UNSUPPORTED);
    const choice = PERMISSION_MODE_ORDER.find(id => id === mode);
    if (mode !== undefined && !choice) return refuse(UNSUPPORTED);
    return broker.withActive(connectionId, async loan => {
      const checked = () => {
        const current = post.row(key);
        if (current.session !== session || rows.scopeOf(current).key !== target) return refuse({ say: 'route.gone' });
        if (choice && rows.runTold(current) !== undefined) return refuse(MODEL_BUSY);
        const { capabilities, management } = loan.adapter;
        if (!capabilities.sessionPermissions || !management?.models?.setPermissions) return refuse(UNSUPPORTED);
        return management.models;
      };
      const revision = runtimeSettingsStatus.version(connectionId, session);
      const operations = checked();
      if (!operations.getSelection) return refuse(UNSUPPORTED);
      const state = await operations.getSelection(target).catch(error => refuse(whyUnread(error)));
      const live = checked();
      if (runtimeSettingsStatus.version(connectionId, session) !== revision) return refuse(MODEL_BUSY);
      const permission = state.permissions;
      if (!permission || permission.scope !== 'session') return refuse({ say: 'route.confirmSettings' });
      runtimeSettingsStatus.told(connectionId, session, state, { revision, sessionPermissions: true });
      moved();
      const options = permissionModes(permission, true);
      if (!choice) return options;
      if (!options.modes.some(m => m.id === choice)) return refuse(UNSUPPORTED);
      let pending: number;
      try { pending = runtimeSettingsStatus.begin(connectionId, session); }
      catch { return refuse({ say: 'route.confirmSettings' }); }
      try {
        const updated = await live.setPermissions!(choice, target);
        checked();
        if (runtimeSettingsStatus.version(connectionId, session) !== pending) return refuse(UNCERTAIN);
        const result = updated.permissions;
        if (!result || result.scope !== 'session' || result.mode !== choice || result.requiresConfirmation) {
          runtimeSettingsStatus.requirePermissions(connectionId, session);
          return refuse(UNCERTAIN);
        }
        runtimeSettingsStatus.confirm(connectionId, session, pending, true);
        return permissionModes(result, true);
      } catch (error) {
        const why = whyUnchanged(error, MODEL_BUSY);
        if (runtimeSettingsStatus.version(connectionId, session) === pending) {
          if (!why) runtimeSettingsStatus.requirePermissions(connectionId, session);
          else if (revision === undefined && !permission.requiresConfirmation) runtimeSettingsStatus.confirm(connectionId, session, pending);
        }
        return refuse(why ?? UNCERTAIN);
      } finally { moved(); }
    }, { errand: 'command' });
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
    const revision = runtimeSettingsStatus.version(connectionId, row?.session ?? null, !capabilities.modelPerSession);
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
    const picker = await this.write(loan, row, MODEL_GONE, (operations) => (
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

  /** From the request to an answer that names the settings, nobody knows them. `gone`: the choice is not offered any more. */
  private async write(loan: Loan, row: Row, gone: Say, go: (operations: Operations) => Promise<ModelSelectionState> | undefined): Promise<Picker> {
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
    const changing = capabilities.modelPerSession ? session : '';
    this.changing.set(changing, now());
    try {
      const selection = await (go(operations) ?? refuse(UNSUPPORTED));
      // Not every answer repeats the list.
      const models = selection.models?.length ? selection.models : [...this.known.values()];
      return this.told({ ...selection, models }, operations, capabilities, row, revision);
    } catch (error) {
      const why = whyUnchanged(error, MODEL_BUSY, gone);
      if (why && before === undefined) runtimeSettingsStatus.confirm(connectionId, session, revision);
      return refuse(why ?? UNCERTAIN);
    } finally {
      this.changing.delete(changing);
      moved();
    }
  }

  private told(selection: ModelSelectionState, operations: Operations, capabilities: Capabilities, row?: Row, revision?: number): Picker {
    const { modelPerSession, sessionPermissions } = capabilities;
    runtimeSettingsStatus.told(this.deps.connectionId, row?.session ?? null, selection, { isShared: !modelPerSession, revision, sessionPermissions });
    const current = currentOf(selection);
    for (const model of [...(current ? [current] : []), ...selection.models]) this.known.set(refOf(model), model);
    return pickerOf(selection, operations, capabilities);
  }
}
