import { join } from 'node:path';
import type { SessionDescriptor } from '@clawket/agent-protocol';
import {
  claudeDesk, claudeHolders, ClaudeService, inspectClaudeInstallation, inspectClaudeSignIn, resolveClaudeExecutable,
  type ClaudeDeskEntry, type ClaudeHolders, type ClaudeOptions,
} from '@clawket/bridge-runtime/engine';
import { Refused, type Choice, type Picker, type Quota } from '@clawket/inbox';
import type { BackendEvent, Holding, Last, Row } from '../backend';
import { refusal } from '../coding/refusals';
import { CodingService, type At } from '../coding/service';
import { openUrl } from '../platform';

interface Options {
  folder: string;
  project: string;
  version: string;
  command?: string;
  query?: ClaudeOptions['query'];
}

/** An installed Claude is available before any check. Only explicit user gestures may run its executable (§13). */
export class ClaudeCode extends CodingService<ClaudeService> {
  readonly sendsWhenFree = false;
  private readonly limits = new Map<string, Quota>();
  private desk = new Map<string, ClaudeDeskEntry>();
  private holders: ClaudeHolders = { known: false, owners: [] };

  constructor(private readonly options: Options) {
    super('claude-code', 'Claude Code', options.project);
  }

  async start(tell: (event: BackendEvent) => void): Promise<void> {
    this.tell = tell;
    this.look();
  }

  look(): void {
    if (this.current) return;
    let executable: string;
    try { executable = resolveClaudeExecutable(this.options.command); }
    catch {
      this.standing = { state: 'absent', note: { say: 'seat.absent' } };
      return;
    }
    this.use(new ClaudeService({
      directory: join(this.options.folder, this.agent), project: this.project,
      clientVersion: this.options.version, executable, device: true, maxRecords: 5000, maxSessions: 6,
      listOwners: async () => (this.holders = await claudeHolders()),
      ...(this.options.query ? { query: this.options.query } : {}),
    }));
    this.service.on('rateLimit', this.rateLimit);
    this.standing = { state: 'ready', note: { say: 'seat.installed' } };
    this.tell({ type: 'seat' });
  }

  override async stop(): Promise<void> {
    this.current?.off('rateLimit', this.rateLimit);
    this.limits.clear();
    await super.stop();
  }

  /** Never ask for a limit. Only show a supported, finite utilization carried by the current reply. */
  private readonly rateLimit = (info: { rateLimitType?: string; utilization?: number; resetsAt?: number }): void => {
    const { rateLimitType: id, utilization, resetsAt } = info;
    if (!id || !['five_hour', 'seven_day', 'seven_day_opus', 'seven_day_sonnet'].includes(id)) return;
    if (typeof utilization !== 'number' || !Number.isFinite(utilization) || utilization < 0 || utilization > 1) return;
    const model = id === 'seven_day_opus' ? 'Opus' : id === 'seven_day_sonnet' ? 'Sonnet' : undefined;
    this.limits.set(id, {
      id, asOf: Date.now(), left: utilization === 1 ? 0 : Math.max(1, Math.round(100 * (1 - utilization))),
      label: model ? { say: 'quota.weekOf', with: { model } } : id === 'five_hour' ? { say: 'quota.hours', with: { count: 5 } } : { say: 'quota.week' },
      ...(model ? { only: true } : {}),
      ...(resetsAt && Number.isSafeInteger(resetsAt) && resetsAt > 0 ? { resets: resetsAt * 1000 } : {}),
    });
    this.tell({ type: 'quota', quota: [...this.limits.values()] });
  };

  async check(): Promise<void> {
    this.look();
    if (!this.current) return;
    try {
      const { executable, version } = await inspectClaudeInstallation(this.options.command, {}, this.options.version);
      const state = await inspectClaudeSignIn(executable, this.options.version);
      this.standing = state === 'signed-out'
        ? { state: 'signed-out', note: { say: 'seat.signIn' }, tip: { say: 'tip.claude.login' } }
        : { state: 'ready', note: { say: state === 'signed-in' ? 'seat.signedIn' : 'seat.connected', with: { version } } };
    } catch {
      this.standing = { state: 'failed', note: { say: 'seat.startFailed' } };
    }
    this.tell({ type: 'seat' });
  }

  protected override async sessions(): Promise<SessionDescriptor[]> {
    const [rows, desk] = await Promise.all([super.sessions(), claudeDesk()]);
    this.desk = desk;
    const prior = new Set([...desk.values()].flatMap(d => d.priorNativeIds));
    return rows.filter(row => {
      const native = this.service.nativeRef(row.key);
      return !native || !prior.has(native.nativeId) || desk.has(native.nativeId);
    });
  }

  protected override canCopy(item: SessionDescriptor): boolean {
    return item.source === 'native' && super.canCopy(item);
  }

  protected override holding(item: SessionDescriptor): Holding {
    const base = super.holding(item);
    if (base.folderGone || base.holder === 'clawket' || this.service.isLive(item.key)) return base;
    const native = this.service.nativeRef(item.key);
    if (!native) return base;
    const copy = this.canCopy(item) ? { branches: true as const } : {};
    if (!this.holders.known) return { ...copy, holder: 'unknown' };
    const owner = this.holders.owners.find(row => row.sessionId === native.nativeId);
    if (!owner) return copy;
    // Never ask Claude or a terminal to quit. A copy is a separate user action.
    return { ...copy, holder: owner.from === 'claude-desktop' ? { app: 'Claude' } : owner.from === 'cli' ? 'terminal' : 'program' };
  }

  override async stand(session: string): Promise<Holding> {
    this.holders = await claudeHolders();
    return super.stand(session);
  }

  private desktop(session: string): ClaudeDeskEntry | undefined {
    const native = this.service.nativeRef(session);
    return native && this.desk.get(native.nativeId);
  }

  protected override row(item: SessionDescriptor): Row {
    const row = super.row(item);
    const entry = this.desktop(item.key);
    if (entry) {
      row.opens = 'Claude';
      if (entry.title) row.title = entry.title;
      if (entry.archived) row.archived = true;
      if (entry.lastActivityAt && entry.lastActivityAt > row.at) row.at = entry.lastActivityAt;
    }
    const id = this.service.nativeRef(item.key)?.nativeId;
    const owner = id && this.holders.owners.find(holder => holder.sessionId === id);
    if (owner && !this.service.isLive(item.key) && owner.status === 'busy') row.running = true;
    return row;
  }

  async last(session: string): Promise<Last | undefined> {
    const entry = this.desktop(session);
    const summary = entry?.summary;
    if (entry && !entry.turnOpen && summary?.detail && entry.lastReplyId && summary.replyId === entry.lastReplyId
      && (this.descriptors.get(session)?.lastActivityAt ?? 0) <= entry.lastActivityAt + 20_000) {
      return {
        is: 'summary', line: summary.detail, ...(summary.needs ? { need: summary.needs } : {}),
        ...(summary.state === 'blocked' ? { blocked: true } : {}),
      };
    }
    const { messages } = await this.page(session, { quiet: true });
    const last = messages.slice().reverse().find(m => (m.role === 'assistant' || m.role === 'user') && m.text.trim());
    if (last) return { is: last.role === 'user' ? 'prompt' : 'reply', text: last.text };
  }

  async models(at: At, open: boolean): Promise<Picker> {
    const { models, now, usual } = await this.service.modelChoices({ key: at.session, cwd: at.folder }, open);
    return {
      models: models.map(({ id, name, about, levels }) => ({ id, name, about, levels: levels.map(id => ({ id })), speeds: [] })),
      usual, now: { ...now, speed: 'standard' },
    };
  }

  async choose(session: string, choice: Choice): Promise<void> {
    if (choice.speed && choice.speed !== 'standard') throw new Refused({ say: 'error.unsupported' });
    try { await this.service.prepareModel(session, { model: choice.model, level: choice.level }); }
    catch (error) { refusal(error, 'change', this.name); }
  }

  async official(session: string): Promise<{ app: string }> {
    const id = this.desktop(session)?.id;
    if (!id) throw new Refused({ say: 'error.notInAppYet', with: { app: 'Claude' } });
    if (!await this.service.release(session)) throw new Refused({ say: 'error.busy', with: { agent: this.name } });
    if (!await openUrl('claude://claude.ai/epitaxy/' + encodeURIComponent(id))) throw new Refused({ say: 'error.openFailed' });
    return { app: 'Claude' };
  }
}
