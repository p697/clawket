import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import type { ModelSelectionState, ProfileUsage, QueueReceipt, SessionDescriptor, SkillStatusReport } from '@clawket/agent-protocol';
import { CodexService, requestSession, resolveCodexExecutable, type CodexElicitation } from '@clawket/bridge-runtime/engine';
import { Refused, type Choice, type Modes, type Picker, type Quota, type Seat, type Skill } from '@clawket/inbox';
import type { BackendEvent, Evidence, Holding, Last, Outbound, Row } from '../backend';
import { refusal } from '../coding/refusals';
import { CodingService, type At } from '../coding/service';
import { openUrl } from '../platform';

interface Options { folder: string; project: string; command?: string }

export class Codex extends CodingService<CodexService> {
  readonly sendsWhenFree = true;
  private readonly unconfirmed = new Set<string>();
  private readonly pickers = new Map<string, Picker>();

  constructor(private readonly options: Options) {
    super('codex', 'Codex', options.project);
  }

  override get seat(): Seat {
    return { ...super.seat, modes: true };
  }

  async start(tell: (event: BackendEvent) => void): Promise<void> {
    this.tell = tell;
    this.look();
  }

  look(): void {
    if (this.current) return;
    if (!existsSync(resolveCodexExecutable(this.options.command).command)) {
      this.standing = { state: 'absent', note: { say: 'seat.absent' } };
      return;
    }
    const service = new CodexService({
      project: this.project, directory: join(this.options.folder, this.agent), device: true,
      command: this.options.command, maxRecords: 5000, heldProbe: 'beforeSend',
    });
    service.on('elicitation', this.elicitation);
    this.use(service);
    this.tell({ type: 'seat' });
  }

  private readonly elicitation = (q: CodexElicitation): void => {
    this.requests.tool(q, allow => this.service.answerElicitation(q.id, allow));
  };

  override async stop(): Promise<void> {
    this.current?.off('elicitation', this.elicitation);
    this.pickers.clear();
    await super.stop();
  }

  async check(): Promise<void> {
    this.look();
    if (!this.current) return;
    try {
      const { modelReady } = await this.call<{ modelReady: boolean }>('health');
      this.standing = modelReady
        ? { state: 'ready', note: { say: 'seat.online' } }
        : { state: 'signed-out', note: { say: 'seat.signIn' }, tip: { say: 'tip.codex.login' } };
    } catch {
      this.standing = { state: 'failed', note: { say: 'seat.startFailed' } };
    }
    this.tell({ type: 'seat' });
  }

  protected override async sessions(): Promise<SessionDescriptor[]> {
    const rows = await super.sessions();
    const archived = await this.call<SessionDescriptor[]>('sessions.archived');
    return rows.concat(archived.map(item => ({ ...item, archived: true })));
  }

  protected override external(session: string): boolean {
    return !!this.service.activeRun(session)?.external;
  }

  protected override row(item: SessionDescriptor): Row {
    const row = super.row(item);
    if (this.service.nativeRef(item.key)) row.opens = 'ChatGPT';
    return row;
  }

  protected override holding(item: SessionDescriptor): Holding {
    const state = super.holding(item);
    if (this.unconfirmed.has(item.key)) state.unconfirmed = {};
    if (state.holder === 'program') {
      if (item.canQueue) state.queue = true;
      if (item.continuationHolderApp) state.holder = { app: item.continuationHolderApp, quit: item.hasActiveRun ? 'busy' : 'idle' };
    }
    return state;
  }

  override async stand(session: string): Promise<Holding> {
    const state = await super.stand(session);
    if (state.holder !== 'clawket') return state;
    const ref = this.service.nativeRef(session);
    if (!ref) return state;
    const cancel = requestSession('codex', ref.nativeId);
    try {
      // A cooperating idle writer checks once every two seconds. Nobody here signals it or takes its lock.
      for (let i = 0; i < 24; i++) {
        await wait(100);
        const now = await super.stand(session);
        if (now.holder !== 'clawket') return now;
      }
      return state;
    } finally { cancel(); }
  }

  async last(session: string): Promise<Last | undefined> {
    const { turns: [turn] } = await this.service.turns(session, { limit: 1 });
    if (turn?.status === 'stopped') return { is: 'stopped' };
    if (turn?.status === 'failed') return { is: 'failed', line: { say: 'stop.jobFailed' } };
    if (turn?.status === 'completed' && turn.reply) return { is: 'reply', text: turn.reply };
  }

  override async evidence(nonce: string, session?: string): Promise<Evidence | undefined> {
    if (session) {
      const result = await this.call<QueueReceipt>('chat.queueReceipt', { sessionKey: session, idempotencyKey: nonce });
      if (result.status === 'queued') return { session, to: 'official' };
    }
    return super.evidence(nonce, session);
  }

  async enqueue(sessionKey: string, message: Outbound): Promise<void> {
    if (message.files.length || message.skill) throw new Refused({ say: 'error.unsupported' });
    const result = await this.call<QueueReceipt>('chat.queue', { sessionKey, message: message.text, idempotencyKey: message.nonce });
    if (result.status === 'rejected') throw new Refused({ say: 'error.notAccepted', with: { app: 'ChatGPT' } });
    if (result.status !== 'queued') throw new Error('Unknown queue receipt');
  }

  async steer(sessionKey: string, runId: string, message: Outbound): Promise<void> {
    if (message.files.length || message.skill) throw new Refused({ say: 'error.unsupported' });
    for (let i = 0; i < 40; i++) {
      const run = this.service.activeRun(sessionKey);
      if (!run || run.runId !== runId) throw new Refused({ say: 'error.justFinished' });
      if (run.external) throw new Refused({ say: 'route.inOtherProgram' });
      if (run.turnId) {
        try { await this.call('chat.steer', { sessionKey, runId, text: message.text }); }
        catch (error) { refusal(error, 'run', this.name); }
        return;
      }
      await wait(50);
    }
    throw new Refused({ say: 'error.busy', with: { agent: this.name } });
  }

  async quit(sessionKey: string): Promise<'gone' | 'busy' | 'stayed'> {
    const answer = await this.call<{ released: boolean; reason?: string }>('sessions.releaseHolder', { sessionKey });
    return answer.released ? 'gone' : answer.reason === 'busy' ? 'busy' : 'stayed';
  }

  async official(session: string): Promise<{ app: string }> {
    const ref = this.service.nativeRef(session);
    if (!ref) throw new Refused({ say: 'error.notInAppYet', with: { app: 'ChatGPT' } });
    if (!await openUrl('codex://threads/' + encodeURIComponent(ref.nativeId))) throw new Refused({ say: 'error.openFailed' });
    return { app: 'ChatGPT' };
  }

  private async selection(sessionKey: string, method = 'models.list', params: Record<string, unknown> = {}): Promise<ModelSelectionState> {
    const result = await this.change<ModelSelectionState>(method, { sessionKey, ...params });
    if (result.permissions?.requiresConfirmation) this.unconfirmed.add(sessionKey);
    else if (result.permissions) this.unconfirmed.delete(sessionKey);
    return result;
  }

  private async picker(at: At, selected?: ModelSelectionState): Promise<Picker> {
    const defaults = await this.service.readConfig(at.folder ?? this.project);
    const provider = selected?.currentProvider || defaults.provider || 'openai';
    const catalog = await this.service.modelCatalog(provider);
    const usual = defaults.model ?? catalog.find(m => m.isDefault)?.id;
    const model = selected?.currentModel || usual;
    const level = selected ? selected.thinkingLevel : defaults.effort ?? catalog.find(m => m.id === model)?.defaultEffort;
    const speed = selected ? selected.fastMode?.current ?? (selected.fastMode?.enabled ? 'fast' : 'standard') : defaults.speed;
    const picker: Picker = {
      usual, now: { model, level, speed: !speed || speed === 'default' ? 'standard' : speed },
      models: catalog.map(m => ({
        id: m.id, name: m.name, provider, about: m.description,
        levels: m.efforts.map(id => ({ id })), level: m.defaultEffort,
        speeds: m.speeds.map(({ id }) => ({ id, more: true })),
      })),
    };
    if (this.pickers.size >= 200) this.pickers.clear();
    this.pickers.set(at.session ?? at.folder ?? this.project, picker);
    return picker;
  }

  async models(at: At, open: boolean): Promise<Picker> {
    if (!open) return this.pickers.get(at.session ?? at.folder ?? this.project) ?? { models: [], now: { speed: 'standard' } };
    return this.picker(at, at.session ? await this.selection(at.session) : undefined);
  }

  async choose(session: string, choice: Choice): Promise<void> {
    let state = await this.selection(session);
    const at = { session, folder: this.descriptors.get(session)?.project?.path };
    const picker = await this.picker(at, state);
    const model = picker.models.find(m => m.id === (choice.model || state.currentModel));
    if (!model) throw new Refused({ say: 'error.modelGone' });
    const level = choice.level === null ? model.level : choice.level;
    if (level !== undefined && !model.levels.some(l => l.id === level)) throw new Refused({ say: 'error.level' });
    if (choice.speed && choice.speed !== 'standard' && !model.speeds.some(s => s.id === choice.speed)) throw new Refused({ say: 'error.unsupported' });
    if (choice.model && state.currentModel !== choice.model) {
      state = await this.selection(session, 'models.select', { model: choice.model, provider: state.currentProvider, scope: 'session' });
    }
    if (level && level !== state.thinkingLevel) state = await this.selection(session, 'models.thinking', { level });
    if (choice.speed) {
      state = await this.selection(session, 'models.fast', choice.speed === 'ultrafast' ? { speed: choice.speed } : { enabled: choice.speed === 'fast' });
    }
    await this.picker(at, state);
  }

  async permissions(session: string, mode?: string): Promise<Modes> {
    const { permissions } = mode === undefined ? await this.selection(session) : await this.selection(session, 'models.permissions', { mode });
    if (!permissions?.available) throw new Refused({ say: 'error.unsupported' });
    return {
      now: permissions.mode ?? undefined,
      modes: (permissions.availableModes ?? []).map(id => ({
        id, name: { say: id === 'full-access' ? 'ask.fullAccess' : id === 'read-only' ? 'ask.readOnly' : 'ask.workspace' },
        ...(id === 'full-access' ? { full: true } : {}),
      })),
    };
  }

  async skills(at: At): Promise<Skill[]> {
    const { skills } = await this.call<SkillStatusReport>('skills.list', { sessionKey: at.session });
    return skills.flatMap(({ invocation, name, skillKey, description }) =>
      invocation ? [{ id: skillKey, name, about: description, kind: 'skill', insert: invocation }] : []);
  }

  async quota(): Promise<Quota[]> {
    const { quotas } = await this.call<ProfileUsage>('profile.usage');
    const main = quotas.find(q => q.id === 'codex') ?? quotas[0];
    return (main?.windows ?? []).map(({ minutes, usedPercent, resetsAt }) => ({
      id: main.id + '-' + minutes,
      label: minutes === 10080 ? { say: 'quota.week' }
        : minutes >= 1440 ? { say: 'quota.days', with: { count: Math.round(minutes / 1440) } }
        : { say: 'quota.hours', with: { count: Math.round(minutes / 60) } },
      left: usedPercent >= 100 ? 0 : Math.max(1, Math.round(100 - usedPercent)),
      ...(resetsAt ? { resets: resetsAt * 1000 } : {}),
    }));
  }
}
