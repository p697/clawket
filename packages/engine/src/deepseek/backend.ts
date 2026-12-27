import { homedir } from 'node:os';
import { join } from 'node:path';
import type { ModelSelectionState } from '@clawket/agent-protocol';
import { DshService, inspectDshInstallation, resolveDshExecutable } from '@clawket/bridge-runtime/engine';
import { Refused, type Choice, type Picker, type Skill } from '@clawket/inbox';
import type { BackendEvent, Holding } from '../backend';
import { CodingService, type At } from '../coding/service';
import { refusal } from '../coding/refusals';

interface Options { folder: string; project: string; command?: string; home?: string; env?: NodeJS.ProcessEnv }

export class DeepSeek extends CodingService<DshService> {
  readonly sendsWhenFree = true;
  private readonly known = new Map<string, Picker>();

  constructor(private readonly options: Options) {
    super('deepseek-harness', 'DeepSeek Harness', options.project);
  }

  async start(tell: (event: BackendEvent) => void): Promise<void> {
    this.tell = tell;
    this.look();
  }

  look(): void {
    if (this.current) return;
    let installation: ReturnType<typeof resolveDshExecutable>;
    try { installation = resolveDshExecutable(this.options.command, { path: this.options.env?.PATH }); }
    catch {
      this.standing = { state: 'absent', note: { say: 'seat.absent' }, tip: { say: 'tip.deepseek.open' } };
      return;
    }
    this.use(new DshService({
      directory: join(this.options.folder, this.agent), defaultProject: this.project,
      home: this.options.home ?? process.env.DSH_HOME ?? join(homedir(), '.dsh'),
      executable: installation.executable, helperNode: installation.helperNode,
    }));
    this.standing = { state: 'ready', note: { say: 'seat.installed' } };
    this.tell({ type: 'seat' });
  }

  async check(): Promise<void> {
    this.look();
    if (!this.current) return;
    try {
      const { version } = await inspectDshInstallation(this.options.command);
      this.standing = { state: 'ready', note: { say: 'seat.connected', with: { version } } };
    } catch {
      this.standing = { state: 'failed', note: { say: 'seat.startFailed' }, tip: { say: 'tip.deepseek.update' } };
    }
    this.tell({ type: 'seat' });
  }

  override async stand(session: string): Promise<Holding> {
    const row = (await this.sessions()).find(item => item.key === session);
    return row ? this.holding(row) : { holder: 'unknown' };
  }

  skills(at: At): Promise<Skill[]> { return this.installedSkills(at); }

  async models(at: At, open: boolean): Promise<Picker> {
    const key = at.session ?? '';
    if (!open) return this.known.get(key) ?? { models: [], now: { speed: 'standard' } };
    const result = await this.call<ModelSelectionState>('models.list', { sessionKey: at.session });
    const picker: Picker = {
      models: result.models.map(({ id, name, provider, reasoningLevels }) => ({
        // An account and a provider key may both offer the same model.
        id: JSON.stringify([provider, id]), name, provider, speeds: [],
        levels: (reasoningLevels ?? result.thinkingLevels ?? []).map(id => ({ id })),
      })),
      now: {
        model: result.currentModel ? JSON.stringify([result.currentProvider, result.currentModel]) : undefined,
        speed: 'standard', level: result.thinkingLevel,
      },
    };
    if (!at.session) picker.usual = picker.now.model;
    if (this.known.size >= 200) this.known.clear();
    this.known.set(key, picker);
    return picker;
  }

  async choose(key: string, choice: Choice): Promise<void> {
    if (choice.speed && choice.speed !== 'standard') throw new Refused({ say: 'error.unsupported' });
    let pair: unknown;
    if (choice.model) {
      try { pair = JSON.parse(choice.model); } catch { throw new Refused({ say: 'error.modelGone' }); }
      if (!Array.isArray(pair) || pair.length !== 2 || pair.some(value => typeof value !== 'string' || !value)) {
        throw new Refused({ say: 'error.modelGone' });
      }
    }
    try {
      await this.service.prepareModel(key, {
        ...(Array.isArray(pair) ? { provider: pair[0], model: pair[1] } : {}), level: choice.level,
      });
    } catch (error) { refusal(error, 'change', this.name); }
    const before = this.known.get(key) ?? this.known.get('');
    if (before) this.known.set(key, {
      ...before, now: {
        speed: 'standard', model: choice.model ?? before.now.model,
        level: choice.level === undefined ? before.now.level : choice.level ?? undefined,
      },
    });
  }
}
