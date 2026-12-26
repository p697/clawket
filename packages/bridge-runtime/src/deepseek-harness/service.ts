import { handleUpgrade, isLinkMethod, upgradeHealth, type LinkUpgradeControl } from '../link-upgrade.js';
import { EventEmitter } from 'node:events';
import { createHash, randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { mkdirSync, realpathSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import type { ApprovalRequest, ModelSelectionState, ProjectDescriptor, SessionDescriptor, SessionHistory, SessionUpdate } from '@clawket/agent-protocol';
import { DeliveredArtifacts } from '../delivered-artifacts.js';
import { InteractionAttention } from '../interaction-attention.js';
import { readPromptIdentity, recordedPromptStatus } from '../prompt-status.js';
import { handleRemoteUpdateRequest, isRemoteUpdateMethod, remoteUpdateHealth, type RemoteUpdateControl } from '../remote-update.js';
import { sessionActivityKeys } from '../session-activity.js';
import { SessionCatalogSync } from '../session-catalog.js';
import { sessionPreview } from '../session-preview.js';
import { UpdateAdmission } from '../update-admission.js';
import { AcpConnection, AcpError, type AcpConfigOption, type AcpPermissionOutcome, type AcpPermissionRequest, type AcpUpdate } from './acp.js';
import { DshCatalog, type DshNativeEntry } from './catalog.js';
import { DshFault } from './errors.js';
import { dshHistory } from './log.js';
import { dshCurrentModel, dshEffortLevels, dshModelForTurn, dshModelValue, dshSelection, dshUsableModel, dshUsableOptions } from './models.js';
import { DshProfile } from './profile.js';
import { dshSignIn, sameSignIn, type DshSignIn } from './sign-in.js';
import { DshStore, type DshRecord } from './store.js';

export interface DshRequest { type: 'req'; id: string; method: string; params?: Record<string, unknown> }
export interface DshOptions {
  bridgeVersion?: string;
  remoteUpdate?: RemoteUpdateControl; linkUpgrade?: LinkUpgradeControl;
  /** `$DSH_HOME`, normally `~/.dsh`. */
  home: string;
  /** Bridge state directory. */
  directory: string;
  executable: string;
  helperNode?: string;
  /** Folder for conversations started on the phone without a project. */
  defaultProject: string;
  /** Test seams. */
  acp?: () => AcpConnection;
  signIn?: () => DshSignIn;
  idleCloseMs?: number;
  watchIntervalMs?: number;
  lockHolders?: (paths: string[]) => Promise<Set<string> | undefined>;
}

const AGENT_ID = 'deepseek-harness';
const IDLE_CLOSE_MS = 5_000;
/** The ACP process stays for quick follow-ups, then is stopped to free memory. */
const PROCESS_IDLE_MS = 10 * 60_000;
const CATALOG_RETRY_MS = 60_000;
const WATCH_MS = 1_500;
/** How long a conversation the phone opened is followed while the computer holds it. */
const WATCH_LIFETIME_MS = 10 * 60_000;
const KEYFRAME_MS = 1_500;
const KEYFRAME_MAX_CHARS = 64_000;
const PAGE = 100;
const MAX_HISTORY = 10_000;

const hash = (value: string) => createHash('sha256').update(value).digest('hex');
function string(value: unknown, label: string, max = 300): string {
  if (typeof value !== 'string' || !value.trim() || value.length > max) throw new DshFault(`Invalid ${label}`);
  return value;
}

type Run = { id: string; text: string; started: number; keyframeAt: number; cancelling: boolean; model?: string;
  tools: Map<string, { title: string; rawInput?: unknown }> };
type Approval = { approval: Extract<ApprovalRequest, { kind: 'exec' }>; options: AcpPermissionRequest['options']; settle(outcome: AcpPermissionOutcome): void };
type Open = { nativeId: string; key: string; cwd: string; options: AcpConfigOption[]; /** Sign-in the options were read under. */ signIn: DshSignIn; run?: Run; approvals: Map<string, Approval>;
  closeTimer?: ReturnType<typeof setTimeout>; closing?: Promise<void>; context?: { used: number; size: number } };
type DshChoice = { model?: string; provider?: string; level?: string | null };
type Blocked = NonNullable<SessionDescriptor['continuationBlockedReason']>;

/** `lsof` answers which processes keep a conversation's lock file open; this never takes the lock. */
export async function lsofLockHolders(paths: string[]): Promise<Set<string> | undefined> {
  if (!paths.length || process.platform === 'win32') return paths.length ? undefined : new Set();
  return new Promise(resolve => execFile('lsof', ['-Fpn', '--', ...paths], { timeout: 5_000, maxBuffer: 4 * 1024 * 1024 }, (error, stdout) => {
    // lsof exits 1 when no listed file is open.
    if (error && !(typeof (error as { code?: unknown }).code === 'number' && (error as { code: number }).code === 1 && !stdout)) {
      if (!stdout) { resolve(undefined); return; }
    }
    const holders = new Set<string>();
    let pid = '';
    for (const line of stdout.split('\n')) {
      if (line.startsWith('p')) pid = line.slice(1);
      else if (line.startsWith('n') && pid) holders.add(`${pid}\0${line.slice(1)}`);
    }
    resolve(holders);
  }));
}

/**
 * DeepSeek Harness over its official ACP automation profile. One Clawket-owned
 * `dsh --profile acp` child carries every phone conversation; native history is
 * read from `$DSH_HOME` and never written except by dsh itself. A conversation is
 * held (dsh's flock lease) only while a turn runs or an approval waits, so the
 * desktop app can open it at any other time.
 */
export class DshService extends EventEmitter {
  readonly conversation = this;
  readonly catalog: DshCatalog;
  readonly store: DshStore;
  readonly profile: DshProfile;
  private acp?: AcpConnection;
  private acpPid?: number;
  private acpSignIn?: DshSignIn;
  private catalogRetryAt = 0;
  private open = new Map<string, Open>();
  private blocked = new Map<string, { reason: Blocked; at: number }>();
  private watchers = new Map<string, { timer: ReturnType<typeof setInterval>; until: number; stamp: string }>();
  private previews = new Map<string, { preview: string; lastActivityAt: number }>();
  private queue: Promise<unknown> = Promise.resolve();
  private processTimer?: ReturnType<typeof setTimeout>;
  private stopped = false;
  private readonly updateAdmission = new UpdateAdmission();
  private readonly artifacts = new DeliveredArtifacts();
  private readonly attention = new InteractionAttention();
  private readonly catalogSync = new SessionCatalogSync(() => this.listSessions(true));

  constructor(private readonly options: DshOptions) {
    super();
    this.catalog = new DshCatalog(options.home, options.helperNode);
    this.store = new DshStore(options.directory, { home: options.home });
    this.profile = new DshProfile({ home: options.home, catalog: this.catalog, store: this.store,
      selection: () => dshSelection(this.usableCatalog()), usableModel: (model, provider) => this.usableModel(model, provider).model, defaultProject: () => this.defaultProjectPath() });
  }

  // ── plumbing ──────────────────────────────────────────────────────────

  private update(update: SessionUpdate): void {
    if (update.type === 'run_finished') { const key = update.sessionKey; update = this.artifacts.final(update, [this.cwdOf(key) ?? this.options.defaultProject]); }
    const patch = this.attention.accept(update);
    this.emit('update', update);
    if (patch) this.emit('update', patch);
  }
  private cwdOf(key: string): string | undefined {
    return this.store.record(key)?.cwd ?? (this.catalog.has(key) ? this.catalog.entry(key).cwd : undefined);
  }
  private serial<T>(work: () => Promise<T>): Promise<T> {
    const next = this.queue.catch(() => {}).then(() => {
      if (this.stopped) throw new DshFault('DeepSeek Harness Bridge is stopped');
      return work();
    });
    this.queue = next;
    return next;
  }
  private defaultProjectPath(): string {
    mkdirSync(this.options.defaultProject, { recursive: true, mode: 0o700 });
    return realpathSync.native(this.options.defaultProject);
  }
  private nativeOf(key: string): string | undefined {
    const record = this.store.record(key);
    if (record) return record.nativeId;
    return this.catalog.has(key) ? key : undefined;
  }
  private keyOf(nativeId: string): string { return this.store.byNative(nativeId)?.key ?? nativeId; }

  private async connection(): Promise<AcpConnection> {
    if (this.stopped) throw new DshFault('DeepSeek Harness Bridge is stopped');
    if (this.processTimer) { clearTimeout(this.processTimer); this.processTimer = undefined; }
    const signIn = this.signIn();
    // dsh reads `.env` only at launch, so an idle process from before a sign-in change is replaced.
    if (this.acp?.alive && !this.open.size && !sameSignIn(this.acpSignIn, signIn)) { const old = this.acp; this.acp = undefined; old.close(); }
    if (this.acp?.alive) { await this.acp.start(); return this.acp; }
    this.acpSignIn = signIn;
    const acp = this.options.acp?.() ?? new AcpConnection({ executable: this.options.executable, env: { DSH_HOME: this.options.home } });
    this.acp = acp;
    acp.permissionHandler = request => this.permission(request);
    acp.on('update', (sessionId: string, update: AcpUpdate) => this.receive(sessionId, update));
    acp.on('exit', () => {
      if (this.acp !== acp) return;
      this.acp = undefined;
      for (const open of [...this.open.values()]) {
        if (open.closeTimer) clearTimeout(open.closeTimer);
        this.cancelApprovals(open);
        if (open.run) this.finish(open, open.run, 'error');
      }
      this.open.clear();
    });
    acp.on('stderr', (text: string) => this.emit('diagnostic', { reason: 'acp_stderr', text }));
    try { await acp.start(); }
    catch (error) { if (this.acp === acp) this.acp = undefined; acp.close(); throw error; }
    return acp;
  }
  private armProcessIdle(): void {
    if (this.open.size || !this.acp || this.processTimer) return;
    this.processTimer = setTimeout(() => {
      this.processTimer = undefined;
      if (!this.open.size && this.acp) { const acp = this.acp; this.acp = undefined; acp.close(); }
    }, PROCESS_IDLE_MS);
    this.processTimer.unref?.();
  }

  /** Launched in the home directory with this process's environment, as `AcpConnection` starts dsh. */
  private signIn(): DshSignIn {
    return this.options.signIn?.() ?? dshSignIn({ home: this.options.home, env: process.env, launchDirectory: homedir() });
  }
  /**
   * Only a new conversation (`created`) reports dsh's own defaults as current
   * values. Any other one reports its own choices, which never carry over to the
   * next conversation, so the defaults already known are kept.
   */
  private rememberCatalog(options: AcpConfigOption[] | undefined, signIn: DshSignIn, created = false): void {
    if (!Array.isArray(options) || !options.length) return;
    // Lists saved before the sign-in was recorded hold some conversation's choice.
    const known = this.store.catalogSignIn ? this.store.catalog as AcpConfigOption[] : [];
    this.store.catalog = options.filter(option => option && (option.id === 'model' || option.id === 'reasoning_effort'))
      .map(option => created ? option : { ...option, currentValue: known.find(row => row.id === option.id)?.currentValue });
    this.store.catalogSignIn = signIn;
    try { this.store.save(); } catch { /* Catalog is a cache. */ }
  }
  private usable(open: Open): AcpConfigOption[] {
    const signIn = this.signIn();
    return dshUsableOptions(open.options, signIn, sameSignIn(open.signIn, signIn));
  }
  private usableCatalog(): AcpConfigOption[] {
    const signIn = this.signIn();
    return dshUsableOptions(this.store.catalog as AcpConfigOption[], signIn, sameSignIn(this.store.catalogSignIn, signIn));
  }
  private usableModel(model: string, provider?: string): { model: string; provider?: string } {
    const signIn = this.signIn();
    return dshUsableModel(this.store.catalog as AcpConfigOption[], signIn, sameSignIn(this.store.catalogSignIn, signIn), model, provider);
  }

  /**
   * Asks dsh for its models again after the user signed in or out. ACP reports
   * them only for an open conversation, and opening one appends to its log, so
   * only a conversation the phone created is used. Without one, the cached list
   * stays filtered until the next message brings the new one.
   */
  private async refreshCatalog(): Promise<void> {
    const stale = () => {
      const signIn = this.signIn();
      return this.store.catalog.length > 0 && (signIn.key || signIn.account) && !sameSignIn(this.store.catalogSignIn, signIn);
    };
    if (!stale() || Date.now() < this.catalogRetryAt) return;
    await this.serial(async () => {
      if (!stale() || Date.now() < this.catalogRetryAt) return;
      const records = this.store.records.filter(record => record.nativeId && record.key !== record.nativeId && !this.open.get(record.nativeId)?.run)
        .sort((a, b) => b.createdAt - a.createdAt).slice(0, 2);
      for (const record of records) {
        const watched = this.watchers.has(record.key);
        try { await this.closeOpen(await this.ensureOpen(record)); } catch { continue; }
        if (watched && this.catalog.has(record.nativeId!)) this.watch(record.key, record.nativeId!);
        if (!stale()) return;
      }
      this.catalogRetryAt = Date.now() + CATALOG_RETRY_MS;
    });
  }

  // ── ownership ─────────────────────────────────────────────────────────

  /** Opens a conversation through dsh, which refuses one another process holds. */
  private async ensureOpen(record: DshRecord): Promise<Open> {
    const existing = record.nativeId ? this.open.get(record.nativeId) : undefined;
    if (existing) {
      if (existing.closeTimer) { clearTimeout(existing.closeTimer); existing.closeTimer = undefined; }
      if (existing.closing) { await existing.closing; return this.ensureOpen(record); }
      // Its options predate a sign-in change; opening it again reads the new ones.
      if (!existing.run && !sameSignIn(existing.signIn, this.signIn())) { await this.closeOpen(existing); return this.ensureOpen(record); }
      return existing;
    }
    try { if (!statSync(record.cwd).isDirectory()) throw new Error('not a directory'); }
    catch { this.markBlocked(record.key, 'project_unavailable'); throw new DshFault('The folder of this conversation no longer exists on the computer.'); }
    const signIn = this.signIn();
    const created = !record.nativeId;
    const acp = await this.connection();
    let result: { sessionId?: unknown; configOptions?: AcpConfigOption[] };
    try {
      if (record.nativeId) result = await acp.request('session/resume', { sessionId: record.nativeId, cwd: record.cwd, mcpServers: [] }, 60_000) as typeof result;
      else {
        result = await acp.request('session/new', { cwd: record.cwd, mcpServers: [] }, 60_000) as typeof result;
        if (typeof result?.sessionId !== 'string' || !result.sessionId) throw new DshFault('DeepSeek Harness did not create the conversation');
        record.nativeId = result.sessionId;
        this.store.save();
      }
    } catch (error) {
      if (error instanceof AcpError && error.leaseHeld) {
        this.markBlocked(record.key, 'in_use');
        throw new DshFault('This conversation is open in DeepSeek Harness on the computer. Continue it there, or quit DeepSeek Harness on the computer and try again.');
      }
      if (record.nativeId) this.markBlocked(record.key, 'ownership_unknown');
      throw error instanceof DshFault && !(error instanceof AcpError) ? error : new DshFault('DeepSeek Harness could not open this conversation.');
    }
    this.blocked.delete(record.key);
    const open: Open = { nativeId: record.nativeId!, key: record.key, cwd: record.cwd, options: result?.configOptions ?? [], signIn, approvals: new Map() };
    this.open.set(open.nativeId, open);
    this.rememberCatalog(open.options, signIn, created);
    this.stopWatching(record.key);
    return open;
  }

  private markBlocked(key: string, reason: Blocked): void {
    this.blocked.set(key, { reason, at: Date.now() });
    void this.descriptorFor(key).then(descriptor => descriptor && this.update({ type: 'session_info_update', session: descriptor })).catch(() => {});
  }

  /** A settled conversation is handed back at once so the desktop can open it. */
  private scheduleClose(open: Open, delayMs = this.options.idleCloseMs ?? IDLE_CLOSE_MS): void {
    if (open.closeTimer) clearTimeout(open.closeTimer);
    open.closeTimer = setTimeout(() => {
      open.closeTimer = undefined;
      if (open.run || open.approvals.size || this.open.get(open.nativeId) !== open) return;
      void this.closeOpen(open);
    }, delayMs);
    open.closeTimer.unref?.();
  }
  private closeOpen(open: Open): Promise<void> {
    if (open.closeTimer) { clearTimeout(open.closeTimer); open.closeTimer = undefined; }
    return open.closing ??= (async () => {
      try { await this.acp?.request('session/close', { sessionId: open.nativeId }, 30_000); } catch { /* the process may be gone */ }
      if (this.open.get(open.nativeId) === open) this.open.delete(open.nativeId);
      open.closing = undefined;
      this.armProcessIdle();
    })();
  }

  // ── live turn ─────────────────────────────────────────────────────────

  private receive(sessionId: string, update: AcpUpdate): void {
    const open = this.open.get(sessionId);
    if (!open) return;
    const run = open.run;
    const sessionKey = open.key;
    switch (update.sessionUpdate) {
      case 'agent_message_chunk': {
        const content = update.content as { type?: unknown; text?: unknown } | undefined;
        if (!run || content?.type !== 'text' || typeof content.text !== 'string') return;
        run.text += content.text;
        const now = Date.now();
        if (run.text.length <= KEYFRAME_MAX_CHARS && now - run.keyframeAt >= KEYFRAME_MS) {
          run.keyframeAt = now;
          this.update({ type: 'agent_message_chunk', sessionKey, runId: run.id, text: run.text, textMode: 'snapshot' });
        } else this.update({ type: 'agent_message_chunk', sessionKey, runId: run.id, text: content.text, textMode: 'delta' });
        return;
      }
      case 'agent_thought_chunk': {
        const content = update.content as { type?: unknown; text?: unknown } | undefined;
        if (run && content?.type === 'text' && typeof content.text === 'string' && content.text) this.update({ type: 'agent_thought_chunk', sessionKey, runId: run.id, text: content.text });
        return;
      }
      case 'tool_call': {
        if (!run || typeof update.toolCallId !== 'string') return;
        const title = typeof update.title === 'string' && update.title ? update.title : 'tool';
        const known = run.tools.has(update.toolCallId);
        run.tools.set(update.toolCallId, { title, rawInput: update.rawInput });
        if (!known) this.update({ type: 'tool_call', sessionKey, runId: run.id, toolCallId: update.toolCallId, title,
          kind: typeof update.kind === 'string' ? update.kind : title, rawInput: update.rawInput, status: 'running', startedAtMs: Date.now() });
        return;
      }
      case 'tool_call_update': {
        if (!run || typeof update.toolCallId !== 'string' || !run.tools.has(update.toolCallId)) return;
        const status = update.status === 'completed' ? 'success' : update.status === 'failed' ? 'error' : undefined;
        if (!status) return;
        const output = Array.isArray(update.content) ? update.content.flatMap(item => {
          const inner = (item as { content?: { type?: unknown; text?: unknown } }).content;
          return inner?.type === 'text' && typeof inner.text === 'string' ? [inner.text] : [];
        }).join('\n').slice(0, 32_000) : undefined;
        this.update({ type: 'tool_call_update', sessionKey, runId: run.id, toolCallId: update.toolCallId, status,
          ...(output !== undefined ? { rawOutput: output } : {}), finishedAtMs: Date.now() });
        return;
      }
      case 'usage_update':
        if (typeof update.used === 'number' && typeof update.size === 'number') open.context = { used: update.used, size: update.size };
        return;
      case 'config_option_update':
        if (Array.isArray(update.configOptions)) { open.options = update.configOptions as AcpConfigOption[]; open.signIn = this.signIn(); this.rememberCatalog(open.options, open.signIn); }
        return;
      default:
    }
  }

  private async permission(request: AcpPermissionRequest): Promise<AcpPermissionOutcome> {
    const open = this.open.get(request.sessionId);
    if (!open?.run || open.approvals.size >= 16) return { outcome: 'cancelled' };
    const tool = open.run.tools.get(request.toolCall.toolCallId);
    const raw = (request.toolCall.rawInput ?? tool?.rawInput) as Record<string, unknown> | undefined;
    const title = tool?.title ?? request.toolCall.title ?? 'tool';
    const command = typeof raw?.command === 'string' ? raw.command
      : typeof raw?.file_path === 'string' ? `${basename(raw.file_path)}\n${raw.file_path}` : JSON.stringify(raw ?? {}, null, 2);
    if (command.length > 64_000) return { outcome: 'cancelled' };
    const allow = request.options.find(option => option.kind === 'allow_once');
    const reject = request.options.find(option => option.kind === 'reject_once');
    if (!allow || !reject) return { outcome: 'cancelled' };
    const id = randomUUID();
    const approval: Approval['approval'] = { kind: 'exec', id, command,
      category: title === 'bash' || title === 'pwsh' ? 'command' : /^(write|edit|str_replace_editor)$/.test(title) ? 'file' : 'permissions',
      reason: typeof raw?.justification === 'string' && raw.justification.trim() ? raw.justification.slice(0, 2_000) : `Allow ${title}?`,
      decisions: ['allow-once', 'deny'], expiresAtMs: null };
    if (open.closeTimer) { clearTimeout(open.closeTimer); open.closeTimer = undefined; }
    return new Promise<AcpPermissionOutcome>(resolve => {
      const settle = (outcome: AcpPermissionOutcome) => {
        if (!open.approvals.delete(id)) return;
        resolve(outcome);
        this.update({ type: 'approval_resolved', approvalId: id, kind: 'exec',
          decision: outcome.outcome === 'selected' && outcome.optionId === allow.optionId ? 'allow-once' : 'deny' });
      };
      open.approvals.set(id, { approval, options: request.options, settle });
      this.update({ type: 'approval_requested', sessionKey: open.key, approval });
    });
  }
  private cancelApprovals(open: Open): void { for (const item of [...open.approvals.values()]) item.settle({ outcome: 'cancelled' }); }

  private finish(open: Open, run: Run, stopReason: 'end_turn' | 'cancelled' | 'error' | 'max_tokens'): void {
    if (open.run !== run) return;
    open.run = undefined;
    this.cancelApprovals(open);
    const timestampMs = Date.now();
    this.update({ type: 'run_finished', sessionKey: open.key, runId: run.id, stopReason,
      ...(run.text ? { message: { role: 'assistant', content: run.text, ...(run.model ? { model: run.model } : {}) } } : {}) });
    const preview = sessionPreview(run.text);
    if (preview) this.previews.set(open.key, { preview, lastActivityAt: timestampMs });
    void this.descriptorFor(open.key).then(descriptor => descriptor && this.update({ type: 'session_info_update', session: descriptor })).catch(() => {});
    if (this.open.get(open.nativeId) === open) this.scheduleClose(open);
  }

  private startRun(acp: AcpConnection, open: Open, runId: string, text: string): void {
    const run: Run = { id: runId, text: '', started: Date.now(), keyframeAt: 0, cancelling: false, tools: new Map(),
      model: dshCurrentModel(open.options)?.model };
    open.run = run;
    this.update({ type: 'run_started', sessionKey: open.key, runId });
    acp.request('session/prompt', { sessionId: open.nativeId, prompt: [{ type: 'text', text }] }, 0).then(result => {
      const reason = (result as { stopReason?: unknown } | undefined)?.stopReason;
      this.finish(open, run, reason === 'end_turn' ? 'end_turn' : reason === 'cancelled' ? 'cancelled'
        : reason === 'max_tokens' || reason === 'max_turn_requests' ? 'max_tokens' : 'error');
    }, error => {
      if (open.run === run) this.update({ type: 'error', sessionKey: open.key, code: 'server', message: dshPromptFailure(error) });
      this.finish(open, run, run.cancelling ? 'cancelled' : 'error');
    });
  }

  // ── descriptors ───────────────────────────────────────────────────────

  private continuation(key: string, nativeId: string | undefined, available: boolean, held: boolean): Pick<SessionDescriptor, 'canContinue' | 'continuationBlockedReason'> {
    if (!available) return { canContinue: false, continuationBlockedReason: 'project_unavailable' };
    if (nativeId && this.open.has(nativeId)) return { canContinue: true };
    if (held) return { canContinue: false, continuationBlockedReason: 'in_use' };
    const blocked = this.blocked.get(key);
    // A refusal is fresh evidence for a while; the phone can always ask again.
    if (blocked && Date.now() - blocked.at < 60_000) return { canContinue: false, continuationBlockedReason: blocked.reason };
    return { canContinue: true };
  }

  private async descriptorFor(key: string, holders?: Set<string>): Promise<SessionDescriptor | undefined> {
    const record = this.store.record(key);
    const nativeId = record ? record.nativeId : this.catalog.has(key) ? key : undefined;
    const entry = nativeId && this.catalog.has(nativeId) ? this.catalog.entry(nativeId) : undefined;
    if (!record && !entry) return undefined;
    return this.describe(key, record, entry, holders);
  }

  private async describe(key: string, record: DshRecord | undefined, entry: DshNativeEntry | undefined, holders?: Set<string>): Promise<SessionDescriptor> {
    const cwd = entry?.cwd ?? record!.cwd;
    const project = await this.catalog.addProject(cwd);
    const nativeId = entry?.id ?? record?.nativeId;
    const open = nativeId ? this.open.get(nativeId) : undefined;
    const lockPath = entry ? join(dirname(entry.path), 'session.lock') : undefined;
    const held = !open && !!lockPath && !!holders && [...holders].some(item => item.endsWith(`\0${lockPath}`) && !item.startsWith(`${this.acp?.pid ?? -1}\0`));
    const summary = nativeId ? this.catalog.cachedSummary(nativeId) : undefined;
    const live = this.previews.get(key);
    const native = summary?.preview ? { preview: sessionPreview(summary.preview), lastActivityAt: summary.lastActivityAt } : undefined;
    const visible = native?.preview && (!live || (native.lastActivityAt ?? 0) >= live.lastActivityAt) ? native : live;
    const updatedAt = Math.max(entry?.mtimeMs ?? record?.createdAt ?? 0, live?.lastActivityAt ?? 0);
    return {
      connectionId: '', agentId: AGENT_ID, key, kind: 'direct',
      title: entry?.title || summary?.title || record?.title || basename(cwd),
      updatedAt: Math.round(updatedAt),
      lastActivityAt: visible?.lastActivityAt ?? summary?.lastActivityAt ?? (entry ? Math.round(entry.mtimeMs) : null),
      ...(visible?.preview ? { preview: visible.preview } : {}),
      ...(() => { const model = (open ? dshCurrentModel(open.options)?.model : undefined) ?? summary?.model ?? entry?.model ?? record?.model; return model ? { model } : {}; })(),
      project, source: entry && !record?.nativeId ? 'native' : record && record.key !== record.nativeId ? 'bridge' : 'native',
      ...this.continuation(key, nativeId, project.available, held),
      hasActiveRun: !!open?.run || (held && summary?.turnOpen === true),
      attention: this.attention.get(key),
      allowedActions: { rename: false, reset: false, delete: !!record && !record.nativeId, pin: true },
    };
  }

  /** A missing catalog must never be mistaken for an empty inbox. */
  engineSessions(): Promise<SessionDescriptor[]> { return this.updateAdmission.request(() => this.listSessions(true)); }

  private async listSessions(strict = false): Promise<SessionDescriptor[]> {
    let result;
    try { result = await this.catalog.discover(); }
    catch (error) {
      if (strict) throw new DshFault('DeepSeek Harness history could not be refreshed completely');
      this.update({ type: 'error', code: 'server', message: 'DeepSeek Harness history could not be read. Chats started from the phone remain available.' });
      result = { entries: [], truncated: false };
    }
    if (result.truncated) this.update({ type: 'error', code: 'unsupported', message: 'DeepSeek Harness history reached its safety limit. Some older conversations are not shown.' });
    // Only the most recent conversations are checked against the desktop's locks; dsh itself still decides on send.
    const recent = result.entries.slice(0, 60);
    const holders = await (this.options.lockHolders ?? lsofLockHolders)(recent.map(entry => join(dirname(entry.path), 'session.lock'))).catch(() => undefined);
    // Previews come from the log; decode a few recent ones per listing, two at a time.
    const missing = recent.filter(entry => !this.catalog.cachedSummary(entry.id)).slice(0, 12);
    for (let index = 0; index < missing.length; index += 2) {
      await Promise.all(missing.slice(index, index + 2).map(entry => this.catalog.log(entry.id).catch(() => undefined)));
    }
    const rows: SessionDescriptor[] = [];
    const listed = new Set<string>();
    for (const record of this.store.records) {
      if (record.nativeId && record.key === record.nativeId) continue;
      const entry = record.nativeId && this.catalog.has(record.nativeId) ? this.catalog.entry(record.nativeId) : undefined;
      rows.push(await this.describe(record.key, record, entry, holders));
      if (record.nativeId) listed.add(record.nativeId);
    }
    for (const entry of result.entries) {
      if (listed.has(entry.id)) continue;
      // The desktop keeps an empty "new chat" on disk; it is not a conversation yet.
      const tokens = entry.tokens ? entry.tokens.input + entry.tokens.output + entry.tokens.cacheRead : 0;
      if (!entry.title && !tokens && !this.store.record(entry.id) && !this.catalog.cachedSummary(entry.id)?.preview) continue;
      rows.push(await this.describe(entry.id, this.store.record(entry.id), entry, holders));
    }
    return rows;
  }

  // ── requests ──────────────────────────────────────────────────────────

  async health(): Promise<object> {
    if (this.stopped) throw new DshFault('DeepSeek Harness Bridge is stopped');
    return { backend: AGENT_ID, ...(this.options.bridgeVersion ? { bridgeVersion: this.options.bridgeVersion } : {}), ...remoteUpdateHealth(this.options.remoteUpdate), ...upgradeHealth(this.options.linkUpgrade),
      sessionActivity: 1, sessionCatalogSync: 1, profileVersion: 1, artifacts: true, promptStatus: true, projects: true, vision: false,
      capabilities: { steer: false, thinkingLevels: true, skills: true, sessionBranch: false } };
  }

  async request(frame: DshRequest): Promise<unknown> {
    return this.updateAdmission.request(async () => {
      const result = await this.dispatch(frame);
      if (['sessions.create', 'sessions.delete'].includes(frame.method)) this.catalogSync.invalidate();
      return result;
    });
  }

  private async dispatch(frame: DshRequest): Promise<unknown> {
    if (this.stopped || !frame || frame.type !== 'req' || typeof frame.id !== 'string' || !frame.id || frame.id.length > 200
      || typeof frame.method !== 'string' || frame.params !== undefined && (!frame.params || typeof frame.params !== 'object' || Array.isArray(frame.params))) {
      throw new DshFault('Invalid DeepSeek Harness request');
    }
    const p = frame.params ?? {};
    if (isLinkMethod(frame.method)) return handleUpgrade(this.options.linkUpgrade, frame.method, frame.params, undefined, () =>
      [...this.open.values()].some(s => s.run) ? undefined :
        this.store.records.map(({ key, nativeId }) => ({ key, nativeId })));
    if (isRemoteUpdateMethod(frame.method)) return handleRemoteUpdateRequest(this.options.remoteUpdate, frame.method);
    switch (frame.method) {
      case 'health': return this.health();
      case 'agents.list': return [{ connectionId: '', agentId: AGENT_ID, name: 'DeepSeek Harness', isMain: true, entryMode: 'sessions', mainSessionKey: '' }];
      case 'projects.list': await this.catalog.discover().catch(() => undefined); await this.catalog.addProject(this.defaultProjectPath()); return this.catalog.listProjects();
      case 'sessions.list': return this.listSessions();
      case 'sessions.sync': return this.catalogSync.reply(p);
      case 'sessions.activity': {
        const keys = sessionActivityKeys(p.keys);
        return keys.map(key => {
          const nativeId = this.nativeOf(key);
          const open = nativeId ? this.open.get(nativeId) : undefined;
          const attention = this.attention.get(key);
          if (open?.run) return { key, state: attention === 'approval' ? 'waiting' : 'running', attention: attention === 'approval' ? 'approval' : null };
          if (!nativeId) return { key, state: 'idle' };
          const summary = this.catalog.cachedSummary(nativeId);
          return { key, state: summary ? summary.turnOpen ? 'running' : 'idle' : 'unknown' };
        });
      }
      case 'chat.promptStatus': {
        const identity = hash(readPromptIdentity(p.idempotencyKey));
        const record = this.store.record(String(p.sessionKey));
        return recordedPromptStatus(record && Object.hasOwn(record.fingerprints, identity) ? record.fingerprints[identity] : undefined);
      }
      case 'sessions.create': return this.serial(async () => {
        if (p.fromSession !== undefined) throw new DshFault('DeepSeek Harness conversations cannot be branched yet');
        const project = p.projectId !== undefined ? this.catalog.project(string(p.projectId, 'project')) : await this.catalog.addProject(this.defaultProjectPath());
        if (!project.available) throw new DshFault('The selected folder no longer exists on the computer');
        const defaults = this.store.defaults;
        const record: DshRecord = { key: randomUUID(), cwd: project.path, createdAt: Date.now(), fingerprints: {},
          ...(p.title !== undefined ? { title: string(p.title, 'title') } : {}),
          ...(defaults.model ? { model: defaults.model } : {}), ...(defaults.provider ? { provider: defaults.provider } : {}), ...(defaults.effort ? { effort: defaults.effort } : {}) };
        this.store.records.push(record);
        try { this.store.save(); } catch (error) { this.store.records.pop(); throw error; }
        const descriptor = await this.describe(record.key, record, undefined);
        this.update({ type: 'session_info_update', session: descriptor });
        return descriptor;
      });
      case 'sessions.delete': return this.serial(async () => {
        const record = this.store.record(string(p.sessionKey, 'session'));
        if (!record || record.nativeId) throw new DshFault('Conversations that exist on the computer are managed in DeepSeek Harness');
        this.store.records = this.store.records.filter(row => row !== record);
        this.store.save();
        return { ok: true };
      });
      case 'sessions.rename': case 'sessions.reset': throw new DshFault('Rename and reset are managed in DeepSeek Harness on the computer');
      case 'clawket.artifacts.open': return this.artifacts.resolve(p.sessionKey, p.artifactId, cursor => this.history(String(p.sessionKey), cursor));
      case 'clawket.artifacts.read': return this.artifacts.read(p.sessionKey, p.id, p.offset);
      case 'chat.history': return this.history(string(p.sessionKey, 'session'), p.cursor);
      case 'chat.send': return this.serial(() => this.send(p));
      case 'chat.abort': {
        const nativeId = this.nativeOf(string(p.sessionKey, 'session'));
        const open = nativeId ? this.open.get(nativeId) : undefined;
        if (!open?.run) throw new DshFault('DeepSeek Harness is no longer working on this conversation');
        if (p.runId !== undefined && p.runId !== open.run.id) throw new DshFault('DeepSeek Harness run is no longer active');
        open.run.cancelling = true;
        this.cancelApprovals(open);
        this.acp?.notify('session/cancel', { sessionId: open.nativeId });
        return { ok: true, completed: false };
      }
      case 'questions.list': return [];
      case 'approvals.list': {
        const opens = p.sessionKey !== undefined ? [this.open.get(this.nativeOf(string(p.sessionKey, 'session')) ?? '')].filter(Boolean) as Open[] : [...this.open.values()];
        return opens.flatMap(open => [...open.approvals.values()].map(item => item.approval));
      }
      case 'approvals.resolve': {
        const id = string(p.id, 'approval');
        const decision = string(p.decision, 'decision');
        if (decision !== 'allow-once' && decision !== 'deny') throw new DshFault('Only one-time approval is supported');
        for (const open of this.open.values()) {
          const item = open.approvals.get(id);
          if (!item) continue;
          const option = item.options.find(row => row.kind === (decision === 'allow-once' ? 'allow_once' : 'reject_once'));
          item.settle(option ? { outcome: 'selected', optionId: option.optionId } : { outcome: 'cancelled' });
          return { ok: true };
        }
        throw new DshFault('This approval is no longer pending');
      }
      case 'models.list': return this.models(p.sessionKey);
      case 'models.select': return this.serial(() => this.selectModel(p));
      case 'skills.list': {
        const { skills } = await this.profile.skills(this.profile.projectIdFor(p.sessionKey ? this.cwdOf(String(p.sessionKey)) : undefined));
        // Same report shape as Pi; dsh loads a skill named by `/<name>` at the start of a prompt.
        return { workspaceDir: '', managedSkillsDir: '', skills: skills.map(skill => ({ name: skill.name, description: skill.description, invocation: `/${skill.name} `,
          source: 'deepseek-harness', bundled: false, filePath: '', baseDir: '', skillKey: skill.name, always: false, disabled: false, blockedByAllowlist: false,
          eligible: true, deletable: false, requirements: {}, missing: {}, configChecks: [], install: [] })) };
      }
      case 'profile.projects': return this.profile.projects();
      case 'profile.defaults': await this.refreshCatalog(); return this.profile.defaults();
      case 'profile.defaults.set': return this.profile.setDefaults(p as { model: string | null; thinking: string | null; version: string });
      case 'profile.usage': return this.profile.usage();
      case 'profile.skills': return this.profile.skills(string(p.projectId, 'project', 100), p.forceReload === true);
      case 'profile.skills.set': throw new DshFault('DeepSeek Harness skills are turned on and off by adding or removing their folders on the computer');
      case 'profile.instructions': return this.profile.instructions(string(p.projectId, 'project', 100));
      case 'profile.document': return this.profile.document(string(p.id, 'document', 200));
      case 'profile.document.set': return this.profile.saveDocument(p as { id: string; content: string; version: string });
      case 'profile.mcp': return this.profile.mcp();
      case 'profile.plugins': return this.profile.plugins(typeof p.projectId === 'string' ? p.projectId : '');
      default: throw new DshFault('Unsupported DeepSeek Harness method');
    }
  }

  private recordFor(key: unknown): DshRecord {
    const id = string(key, 'session', 200);
    const record = this.store.record(id);
    if (record) return record;
    if (!this.catalog.has(id)) throw new DshFault('Unknown DeepSeek Harness conversation');
    return this.store.adopt(id, this.catalog.entry(id).cwd);
  }

  private async send(p: Record<string, unknown>): Promise<{ runId: string }> {
    const idempotencyKey = string(p.idempotencyKey, 'message identity', 200);
    if (typeof p.text !== 'string' || !p.text.trim() || p.text.length > 200_000) throw new DshFault('A DeepSeek Harness message must contain text');
    if (Array.isArray(p.attachments) && p.attachments.length) throw new DshFault('Images and files are not supported for DeepSeek Harness yet');
    if (p.skillId !== undefined) throw new DshFault('Unsupported DeepSeek Harness prompt');
    if (!this.catalog.has(String(p.sessionKey)) && !this.store.record(String(p.sessionKey))) await this.catalog.discover();
    const record = this.recordFor(p.sessionKey);
    const identity = hash(idempotencyKey), fingerprint = hash(p.text);
    const accepted = record.fingerprints[identity];
    if (accepted) {
      if (accepted.hash !== fingerprint) throw new DshFault('This message identity was already used for different content');
      return { runId: accepted.runId };
    }
    if (Object.keys(record.fingerprints).length >= 1_000) {
      // Keep the newest receipts; older ones can no longer be retried by the phone.
      for (const key of Object.keys(record.fingerprints).slice(0, 200)) delete record.fingerprints[key];
    }
    const created = !record.nativeId;
    const open = await this.ensureOpen(record);
    if (open.run) throw new DshFault('DeepSeek Harness is still working on this conversation');
    const acp = await this.connection();
    // Choices made before the first message, or the phone's thinking level, apply before the turn.
    try {
      // A model on a DeepSeek route without a credential, dsh's own default included, moves to the other route.
      const signIn = this.signIn();
      const model = dshModelForTurn(open.options, signIn, sameSignIn(open.signIn, signIn), created && record.model ? { model: record.model, provider: record.provider } : undefined);
      if (model) open.options = await this.setOption(acp, open, 'model', model);
      const effort = typeof p.thinkingLevel === 'string' ? p.thinkingLevel : created ? record.effort : undefined;
      if (effort && dshEffortLevels(open.options).levels.includes(effort as never) && dshEffortLevels(open.options).current !== effort) {
        open.options = await this.setOption(acp, open, 'reasoning_effort', effort);
      }
      // dsh records the effort in the conversation; the Bridge keeps it too for reads while the conversation is closed.
      if (effort && record.effort !== effort) record.effort = effort;
    } catch (error) { this.scheduleClose(open); throw error instanceof DshFault ? error : new DshFault('DeepSeek Harness could not apply the selected model'); }
    const runId = randomUUID();
    record.fingerprints[identity] = { hash: fingerprint, runId, clientKey: idempotencyKey };
    if (!record.title && record.key !== record.nativeId) record.title = p.text.trim().slice(0, 80);
    try { this.store.save(); }
    catch (error) { delete record.fingerprints[identity]; this.scheduleClose(open); throw error; }
    const preview = sessionPreview(p.text);
    if (preview) this.previews.set(record.key, { preview, lastActivityAt: Date.now() });
    // A failure after durable acceptance stays uncertain; it is never resent automatically.
    this.startRun(acp, open, runId, p.text);
    return { runId };
  }

  private async setOption(acp: AcpConnection, open: Open, configId: string, value: string): Promise<AcpConfigOption[]> {
    const result = await acp.request('session/set_config_option', { sessionId: open.nativeId, configId, value }, 30_000) as { configOptions?: AcpConfigOption[] };
    const options = Array.isArray(result?.configOptions) ? result.configOptions : open.options;
    this.rememberCatalog(options, open.signIn);
    return options;
  }

  /** What the first message of a conversation will use. */
  private newSelection(chosen: { model?: string; provider?: string; effort?: string }): ModelSelectionState {
    return dshSelection(this.usableCatalog(), { ...(chosen.model ? this.usableModel(chosen.model, chosen.provider) : {}), effort: chosen.effort });
  }
  private defaultSelection(): ModelSelectionState {
    const defaults = this.store.defaults;
    return this.newSelection({ model: defaults.model ?? undefined, provider: defaults.provider ?? undefined, effort: defaults.effort ?? undefined });
  }

  private async models(sessionKey: unknown): Promise<ModelSelectionState> {
    await this.refreshCatalog();
    if (sessionKey === undefined || sessionKey === null || sessionKey === '') return this.defaultSelection();
    const key = string(sessionKey, 'session', 200);
    const nativeId = this.nativeOf(key);
    const open = nativeId ? this.open.get(nativeId) : undefined;
    if (open) return dshSelection(this.usable(open));
    const record = this.store.record(key);
    // Defaults were copied into the record when it was created; a later change does not reach it.
    if (!nativeId) return record ? this.newSelection(record) : this.defaultSelection();
    let model: string | undefined, provider: string | undefined;
    try { ({ model, provider } = (await this.catalog.log(nativeId)).summary); } catch { /* dsh's own projection may still name it */ }
    // A conversation without a reply has no model in its log.
    model ??= this.catalog.has(nativeId) ? this.catalog.entry(nativeId).model : undefined;
    // The catalog's current model belongs to another conversation; this one reports its own.
    const options: AcpConfigOption[] = this.usableCatalog().map(option => option.id === 'model' ? { ...option, currentValue: undefined } : option);
    return dshSelection(options, { ...(model ? this.usableModel(model, provider) : {}), effort: record?.effort });
  }

  private async selectModel(p: Record<string, unknown>): Promise<ModelSelectionState & { ok: true; scope: 'session' }> {
    if (p.scope !== undefined && p.scope !== 'session') throw new DshFault('DeepSeek Harness model changes apply to one conversation');
    const record = this.recordFor(p.sessionKey);
    const model = string(p.model, 'model');
    const provider = typeof p.provider === 'string' && p.provider ? p.provider : undefined;
    const open = await this.choose(record, { model, provider });
    return { ...(open ? dshSelection(this.usable(open)) : this.newSelection(record)), ok: true, scope: 'session' };
  }

  /** Sets a model, a thinking level or both. All of it is checked before any of it changes, so a refusal changes nothing. */
  private async choose(record: DshRecord, { model, provider, level }: DshChoice): Promise<Open | undefined> {
    const open = record.nativeId ? await this.ensureOpen(record) : undefined;
    try {
      if (open?.run) throw new DshFault('Wait for DeepSeek Harness to finish before changing models');
      const options = open ? this.usable(open) : this.usableCatalog();
      const value = model === undefined ? undefined : dshModelValue(options, model, provider);
      // dsh cannot unset a level, so going back to its default means setting that one.
      const effort = level === null ? open && dshEffortLevels(this.usableCatalog()).current : level;
      if (level === null && open && !effort) throw new DshFault('DeepSeek Harness has not reported its usual thinking level yet. Choose a level instead.');
      if (effort !== undefined && !dshEffortLevels(options).levels.includes(effort as never)) throw new DshFault('This thinking level is not available for this DeepSeek Harness model');
      if (open) {
        const acp = await this.connection();
        if (value) open.options = await this.setOption(acp, open, 'model', value);
        if (effort && dshEffortLevels(open.options).current !== effort) open.options = await this.setOption(acp, open, 'reasoning_effort', effort);
      } else if (model !== undefined) {
        // Applied when the first message creates the conversation.
        record.model = model; if (provider) record.provider = provider;
      }
      if (level !== undefined) record.effort = effort;
      if (!open || level !== undefined) this.store.save();
      return open;
    } finally { if (open && !open.run) this.scheduleClose(open); }
  }

  // From here to `prepareModel`: called by the 4.0 engine, by no 3.x Bridge (docs/rules/claude-pi-deepseek.md, Hooks for the 4.0 engine).

  /** The dsh conversation behind a session key. Undefined before its first message. */
  nativeRef(key: string): { nativeId: string; cwd: string } | undefined {
    const nativeId = this.nativeOf(key), cwd = this.cwdOf(key);
    return nativeId && cwd ? { nativeId, cwd } : undefined;
  }

  /** Makes a folder the user chose usable as `projectId` in `sessions.create`. */
  async addProject(path: string): Promise<ProjectDescriptor> {
    const project = await this.catalog.addProject(path);
    if (!project.available) throw new DshFault('The selected folder no longer exists on the computer');
    return project;
  }

  /**
   * Sets the model and thinking level of the next message, or neither. A
   * conversation without messages keeps them until dsh creates it; any other one
   * is changed at once, as `models.select` does. `level: null` is dsh's own
   * default, and is refused in an existing conversation while dsh never named it.
   */
  prepareModel(key: string, choice: DshChoice): Promise<void> {
    return this.updateAdmission.request(() => this.serial(async () => {
      if (!this.catalog.has(key) && !this.store.record(key)) await this.catalog.discover();
      const record = this.recordFor(key);
      if (choice.model !== undefined || choice.level !== undefined) await this.choose(record, choice);
    }));
  }

  private async history(key: string, cursor: unknown): Promise<SessionHistory> {
    const artifactEpoch = this.artifacts.epoch;
    const record = this.store.record(key);
    const nativeId = record ? record.nativeId : key;
    if (!nativeId) return { key, messages: [], hasActiveRun: false };
    if (!this.catalog.has(nativeId)) await this.catalog.discover();
    if (!this.catalog.has(nativeId)) {
      if (record) return { key, messages: [], hasActiveRun: !!this.open.get(nativeId)?.run };
      throw new DshFault('Unknown DeepSeek Harness conversation');
    }
    const { log, summary, entry } = await this.catalog.log(nativeId);
    const all = dshHistory(log.events);
    if (all.length > MAX_HISTORY) throw new DshFault('This DeepSeek Harness conversation exceeds the mobile history limit. Open it on your computer.');
    const end = cursor === undefined ? all.length : Number(cursor);
    if (!Number.isSafeInteger(end) || end < 0 || end > all.length) throw new DshFault('Invalid DeepSeek Harness history cursor');
    const start = Math.max(0, end - PAGE);
    const messages = this.artifacts.project(key, all.slice(start, end), [entry.cwd], artifactEpoch, cursor);
    const fingerprints = record ? Object.values(record.fingerprints) : [];
    for (const message of messages) {
      const accepted = message.role === 'user' ? fingerprints.find(item => item.clientKey && message.text && hash(message.text) === item.hash) : undefined;
      if (accepted) message.idempotencyKey = accepted.clientKey;
    }
    const open = this.open.get(nativeId);
    const run = open?.run;
    if (!open && cursor === undefined) this.watch(key, nativeId);
    return { key, messages, pagination: 'cursor', ...(start ? { nextCursor: String(start) } : {}), sessionId: nativeId,
      hasActiveRun: !!run || !open && summary.turnOpen,
      ...(run ? { activeRun: { runId: run.id, text: run.text, startedAtMs: run.started, sessionAbortable: true } } : {}) };
  }

  /** While the phone looks at a conversation the computer is running, it follows the log. */
  private watch(key: string, nativeId: string): void {
    const existing = this.watchers.get(key);
    const until = Date.now() + WATCH_LIFETIME_MS;
    if (existing) { existing.until = until; return; }
    const entry = this.catalog.entry(nativeId);
    const watcher = { until, stamp: `${entry.mtimeMs}:${entry.size}`, timer: setInterval(() => {
      if (Date.now() > watcher.until || this.open.has(nativeId) || this.stopped) { this.stopWatching(key); return; }
      void (async () => {
        let info;
        try { info = statSync(this.catalog.entry(nativeId).path); } catch { return; }
        const stamp = `${info.mtimeMs}:${info.size}`;
        if (stamp === watcher.stamp) return;
        watcher.stamp = stamp;
        const history = await this.history(key, undefined);
        this.update({ type: 'history_reconciled', sessionKey: key, history });
        const descriptor = await this.descriptorFor(key);
        if (descriptor) this.update({ type: 'session_info_update', session: descriptor });
      })().catch(() => {});
    }, this.options.watchIntervalMs ?? WATCH_MS) };
    watcher.timer.unref?.();
    this.watchers.set(key, watcher);
  }
  private stopWatching(key: string): void {
    const watcher = this.watchers.get(key);
    if (watcher) { clearInterval(watcher.timer); this.watchers.delete(key); }
  }

  prepareForUpdate(): boolean { return this.updateAdmission.prepare(() => [...this.open.values()].some(open => !!open.run)); }

  async stop(): Promise<void> {
    if (this.stopped) return;
    this.stopped = true;
    for (const key of [...this.watchers.keys()]) this.stopWatching(key);
    if (this.processTimer) clearTimeout(this.processTimer);
    for (const open of this.open.values()) {
      if (open.closeTimer) clearTimeout(open.closeTimer);
      this.cancelApprovals(open);
      if (open.run) { open.run.cancelling = true; try { this.acp?.notify('session/cancel', { sessionId: open.nativeId }); } catch { /* gone */ } }
    }
    for (const open of [...this.open.values()]) {
      try { await this.acp?.request('session/close', { sessionId: open.nativeId }, 15_000); } catch { /* gone */ }
    }
    this.open.clear();
    this.acp?.close(); this.acp = undefined;
    await this.queue.catch(() => {});
    this.store.close(); this.artifacts.clear();
  }
}

/** Fixed categories only: provider diagnostics never reach the phone. */
export function dshPromptFailure(error: unknown): string {
  const details = error instanceof AcpError ? `${error.message} ${error.details ?? ''}` : error instanceof Error ? error.message : '';
  if (/api.?key|credential|unauthori[sz]ed|401|sign.?in|authenticat/i.test(details)) return 'DeepSeek Harness has no usable sign-in on the computer. Sign in or add an API key in the DeepSeek Harness app, then send again.';
  if (/insufficient|balance|402/i.test(details)) return 'The DeepSeek account has insufficient balance.';
  if (/stopped|not running/i.test(details)) return 'DeepSeek Harness stopped while replying. Send again to continue.';
  return 'DeepSeek Harness could not finish this reply. Check the computer, then send again.';
}
