import { handleUpgrade, isLinkMethod, upgradeHealth, type LinkUpgradeControl } from '../link-upgrade.js';
import { UpdateAdmission } from '../update-admission.js';
import { DeliveredArtifacts } from '../delivered-artifacts.js';
import { sessionActivityKeys } from '../session-activity.js';
import { SessionCatalogSync } from '../session-catalog.js';
import { InteractionAttention } from '../interaction-attention.js';
import { readPromptIdentity, recordedPromptStatus } from '../prompt-status.js';
import { sessionPreview } from '../session-preview.js';
import { ClaudeFault } from './errors.js';
import { inspectClaudeSignIn, type ClaudeSignIn } from './executable.js';
import { EventEmitter } from 'node:events';
import { createHash, randomUUID } from 'node:crypto';
import { realpathSync, statSync } from 'node:fs';
import { basename } from 'node:path';
import { SessionOwnerLock } from '../session-owner.js';
import { forkSession, getSessionInfo, type query } from '@anthropic-ai/claude-agent-sdk';
import type { ModelSelectionState, ProjectDescriptor, PromptInput, SessionDescriptor, SessionHistory, SessionUpdate } from '@clawket/agent-protocol';
import { ClaudeCatalog } from './catalog.js';
import { claudeHistoryPage } from './history-page.js';
import { ClaudeOwners, type ClaudeOwnerSnapshot } from './owners.js';
import { ClaudeSession, claudePromptContent } from './session.js';
import { ClaudeStore, MAX_RECORDS, type ClaudeRecord } from './store.js';
import { claudeModels, claudeModelValue } from './models.js';
import { ClaudeModelCatalog, type FolderModels } from './model-catalog.js';
import { assertOffered, ClaudeChoiceRefused, modelChoices, nextChoice, type ClaudeChoice, type ClaudeModelChoices } from './model-choice.js';
import { claudeTranscriptStamp } from './preview-tail.js';
import { isFresh } from './freshness.js';
import { claudeSignedOutNotice } from './history.js';
import { handleRemoteUpdateRequest, isRemoteUpdateMethod, remoteUpdateHealth, type RemoteUpdateControl } from '../remote-update.js';

export interface ClaudeRequest { type: 'req'; id: string; method: string; params?: Record<string, unknown> }
/** `clientVersion` names this Clawket to Claude Code; it defaults to `bridgeVersion`, which health also reports. */
export interface ClaudeOptions { bridgeVersion?: string; clientVersion?: string; remoteUpdate?: RemoteUpdateControl; linkUpgrade?: LinkUpgradeControl; project: string; directory: string; executable: string; device?: boolean; ownershipDirectory?: string; inspectSignIn?: (executable: string, clientVersion?: string) => Promise<ClaudeSignIn>;
  // The rest is for the 4.0 engine. A 3.x Bridge sets none of it.
  /** Starts the processes of conversations in place of the SDK's own `query`, to add tools and permission cards. Reading a model list never goes through it. */
  query?: typeof query;
  /** Answers who holds which conversation without starting Claude Code (`claudeHolders`). Then a message asks `claude agents` once, and nothing else does. */
  listOwners?: () => Promise<ClaudeOwnerSnapshot>;
  /** Conversation processes at once; 2 without it. */
  maxSessions?: number;
  /** Conversations in the index; 500 without it. */
  maxRecords?: number }
/**
 * A sign-in answer is reused this long after its check ended, for every phone's health checks. Signed in may stay
 * long because a turn Claude refuses for its sign-in ends it at once; signed out is short, as the user may be signing in now.
 */
const SIGN_IN_TTL_MS: Record<ClaudeSignIn, number> = { 'signed-in': 10 * 60_000, unknown: 60_000, 'signed-out': 10_000 };
const SIGNED_OUT_NOTICE = claudeSignedOutNotice('').id!;
const hash = (value: string) => createHash('sha256').update(value).digest('hex');
const IDLE_SESSION_RELEASE_MS = 30 * 60_000;
/**
 * A continued conversation from the computer keeps its process for two idle
 * minutes: restarting it for every message cost about ten seconds before the
 * reply began (15–17 s against 4–5.5 s, owner's Mac, 2026-11-21). Claude Code
 * has no cross-process guard, so the kept process is reused only while no
 * other process holds the conversation and its transcript is exactly as this
 * process left it; otherwise it is closed and the ordinary checks run again.
 */
const IMPORTED_KEEP_MS = 2 * 60_000;
const transcriptStamp = (info: { lastModified: number; fileSize?: number }) => `${info.lastModified}:${info.fileSize ?? ''}`;
function string(value: unknown, label: string, max = 300): string {
  if (typeof value !== 'string' || !value.trim() || value.length > max) throw new ClaudeFault(`Invalid ${label}`);
  return value;
}
function assertNotWorking(session: ClaudeSession): void {
  if (session.activeRun) throw new ClaudeFault('Claude is still working on this conversation');
}

/** Authenticated transport callers use this allowlist; client paths never choose native files. */
export class ClaudeService extends EventEmitter {
  readonly conversation = this;
  private readonly project: string;
  private readonly store: ClaudeStore;
  private readonly catalog: ClaudeCatalog;
  private readonly owners: ClaudeOwners;
  private readonly clientVersion?: string;
  private readonly folderModels: ClaudeModelCatalog;
  private sessions = new Map<string, ClaudeSession>();
  private idleReleases = new Map<string, ReturnType<typeof setTimeout>>();
  /** Transcript stamp of a kept imported conversation, taken when its last turn settled. */
  private keptStamps = new Map<string, string>();
  /** Imported records whose native transcript no longer exists; they may be removed from the phone's list. */
  private goneNative = new Set<string>();
  private locks = new Map<string, SessionOwnerLock>();
  private probes = new Set<ClaudeSession>();
  private previews = new Map<string, { preview: string; lastActivityAt: number }>();
  private queue: Promise<unknown> = Promise.resolve();
  private stopped = false;
  private readonly updateAdmission = new UpdateAdmission();
  private signIn?: { value: Promise<ClaudeSignIn>; answer?: { state: ClaudeSignIn; at: number } };
  private wasSignedOut = false;

  constructor(private readonly options: ClaudeOptions) {
    super();
    // Match fs.promises.realpath in the catalog: Windows short paths must expand
    // identically before storing the authorization scope and per-session cwd.
    this.project = realpathSync.native(options.project);
    if (!statSync(this.project).isDirectory()) throw new ClaudeFault('Claude project must be a directory');
    const scope = { project: this.project, device: options.device === true };
    this.store = new ClaudeStore(options.directory, scope, options.maxRecords);
    this.catalog = new ClaudeCatalog(scope);
    this.clientVersion = options.clientVersion ?? options.bridgeVersion;
    this.owners = new ClaudeOwners(options.executable, this.clientVersion, options.listOwners);
    this.folderModels = new ClaudeModelCatalog(options.executable, cwd => this.probeModels(cwd));
  }

  private readonly artifacts = new DeliveredArtifacts();
  private readonly attention = new InteractionAttention();
  private update(update: SessionUpdate): void {
    if (update.type === 'run_finished' && update.terminalMessage?.id?.startsWith(SIGNED_OUT_NOTICE)) this.signIn = undefined;
    if (update.type === 'run_finished') { const key = update.sessionKey; update = this.artifacts.final(update, [this.store.records.find(row => row.key === key)?.cwd ?? this.project]); }
    const patch = this.attention.accept(update);
    this.emit('update', update);
    if (patch) this.emit('update', patch);
  }
  private record(key: unknown): ClaudeRecord {
    const row = this.store.records.find(record => record.key === key);
    if (!row) throw new ClaudeFault('This native conversation is read-only. Continue it on your computer.');
    return row;
  }
  private serial<T>(work: () => Promise<T>): Promise<T> {
    const next = this.queue.catch(() => {}).then(() => {
      if (this.stopped) throw new ClaudeFault('Claude Bridge is stopped');
      return work();
    });
    this.queue = next;
    return next;
  }
  private async descriptor(record: ClaudeRecord, roster?: ClaudeOwnerSnapshot): Promise<SessionDescriptor> {
    const project = await this.catalog.addProject(record.cwd);
    const snapshot = record.imported ? roster ?? await this.owners.shared() : roster;
    const continuation = record.imported ? this.continuation(record.nativeId!, project.available, snapshot!, record.key) : {};
    const livePreview = this.previews.get(record.key);
    const nativePreview = record.nativeId ? this.catalog.cachedPreview(record.nativeId) : undefined;
    const visible = nativePreview && (!livePreview || nativePreview.lastActivityAt > livePreview.lastActivityAt)
      ? nativePreview : livePreview ?? nativePreview;
    return { connectionId: '', agentId: 'claude-code', key: record.key, kind: 'direct',
      title: record.title || basename(record.cwd), updatedAt: Math.max(record.lastActivityAt ?? record.createdAt, visible?.lastActivityAt ?? 0),
      lastActivityAt: visible?.lastActivityAt ?? record.lastActivityAt ?? null, preview: visible?.preview,
      model: this.sessions.get(record.key)?.currentModel ?? (record.imported && record.nativeId ? this.catalog.cachedModel(record.nativeId) : undefined) ?? record.observedModel ?? record.model,
      project, source: record.imported ? 'native' : 'bridge', ...continuation,
      ...(record.imported && record.nativeId && this.catalog.nativeOrigin(record.nativeId) ? { nativeOrigin: this.catalog.nativeOrigin(record.nativeId) } : {}),
      hasActiveRun: !!this.sessions.get(record.key)?.activeRun || !!(record.imported && snapshot?.known && snapshot.owners.some(owner => owner.sessionId === record.nativeId && owner.status === 'busy')), attention: this.attention.get(record.key),
      allowedActions: { rename: !record.imported, reset: !record.imported, delete: !record.imported || !project.available || this.goneNative.has(record.nativeId!), pin: true } };
  }

  private readonly catalogSync = new SessionCatalogSync(() => this.listSessions(true));
  /** In-process catalog. Partial scans must not drop rows from the engine's last complete list. */
  engineSessions(): Promise<SessionDescriptor[]> { return this.updateAdmission.request(() => this.listSessions(true)); }

  private async listSessions(strict = false): Promise<SessionDescriptor[]> {
    const roster = await this.owners.shared();
    const native = await this.discover(roster, strict);
    const recentOwned = [...this.store.records].filter(record => record.materialized && !!record.nativeId && !this.catalog.hasNativeEntry(record.nativeId))
      .sort((a, b) => (b.lastActivityAt ?? 0) - (a.lastActivityAt ?? 0)).slice(0, 8);
    for (let index = 0; index < recentOwned.length; index += 2) await Promise.all(recentOwned.slice(index, index + 2).map(record =>
      this.catalog.loadPreview(record.nativeId!, record.cwd, record.lastActivityAt ?? record.createdAt)));
    // Imported conversations the last complete scan no longer lists are asked for one by one, a few per list.
    let asked = 0;
    for (const record of this.store.records) {
      if (!record.imported || !record.nativeId) continue;
      if (this.catalog.hasNativeEntry(record.nativeId)) { this.goneNative.delete(record.nativeId); continue; }
      if (asked++ >= 8) break;
      if (await this.nativeGone(record)) this.goneNative.add(record.nativeId); else this.goneNative.delete(record.nativeId);
    }
    const owned = [];
    for (const record of this.store.records) owned.push(await this.descriptor(record, roster));
    return [...owned, ...native];
  }
  /** One `claude auth status` for every phone's health checks; a check still running is joined. */
  private signInState(): Promise<ClaudeSignIn> {
    const known = this.signIn;
    if (known && (!known.answer || isFresh(known.answer.at, SIGN_IN_TTL_MS[known.answer.state]))) return known.value;
    const check: NonNullable<typeof this.signIn> = { value: (this.options.inspectSignIn ?? inspectClaudeSignIn)(this.options.executable, this.clientVersion)
      .catch((): ClaudeSignIn => 'unknown').then(state => {
        check.answer = { state, at: Date.now() };
        // Another account may offer other models.
        if (state === 'signed-in' && this.wasSignedOut) this.folderModels.forget();
        if (state !== 'unknown') this.wasSignedOut = state === 'signed-out';
        return state;
      }) };
    this.signIn = check;
    return check.value;
  }

  async health(): Promise<object> {
    if (this.stopped) throw new ClaudeFault('Claude Bridge is stopped');
    // Viewing projects/history remains useful when model authentication needs attention.
    const signIn = await this.signInState();
    return { backend: 'claude-code', signIn, ...(signIn === 'signed-out' ? { modelReady: false } : {}), ...(this.options.bridgeVersion ? { bridgeVersion: this.options.bridgeVersion } : {}), ...remoteUpdateHealth(this.options.remoteUpdate), ...upgradeHealth(this.options.linkUpgrade), sessionActivity: 1, sessionCatalogSync: 1, artifacts: true, promptStatus: true, projects: true, vision: true,
      capabilities: { steer: false, thinkingLevels: false, skills: false, sessionBranch: true } };
  }

  async request(frame: ClaudeRequest): Promise<unknown> {
    return this.updateAdmission.request(() => this.requestNow(frame));
  }
  private async requestNow(frame: ClaudeRequest): Promise<unknown> {
    const result = await this.dispatch(frame);
    if (['sessions.create', 'sessions.rename', 'sessions.reset', 'sessions.delete'].includes(frame.method)) this.catalogSync.invalidate();
    if (['sessions.reset', 'sessions.delete'].includes(frame.method) && typeof frame.params?.sessionKey === 'string') this.artifacts.forget(frame.params.sessionKey);
    return result;
  }
  private async dispatch(frame: ClaudeRequest): Promise<unknown> {
    if (this.stopped || !frame || frame.type !== 'req' || typeof frame.id !== 'string'
      || frame.id.length > 200 || !frame.id || typeof frame.method !== 'string'
      || frame.params !== undefined && (!frame.params || typeof frame.params !== 'object' || Array.isArray(frame.params))) {
      throw new ClaudeFault('Invalid Claude request');
    }
    const p = frame.params ?? {};
    if (isLinkMethod(frame.method)) return handleUpgrade(this.options.linkUpgrade, frame.method, frame.params, undefined, () =>
      this.store.hidden.length || [...this.sessions.values()].some(s => s.activeRun || s.settling) ? undefined :
        this.store.records.map(({ key }) => ({ key, nativeId: this.nativeRef(key)?.nativeId })));
    if (isRemoteUpdateMethod(frame.method)) return handleRemoteUpdateRequest(this.options.remoteUpdate, frame.method);
    switch (frame.method) {
      case 'health': return this.health();
      case 'sessions.activity': {
        const keys = sessionActivityKeys(p.keys);
        const roster = keys.length ? await this.owners.shared() : { known: false as const, owners: [] };
        if (this.stopped) throw new ClaudeFault('Claude Bridge is stopped');
        return keys.map(key => {
          const record = this.store.records.find(row => row.key === key);
          const attention = this.attention.get(key);
          if (this.sessions.get(key)?.activeRun) return { key, state: attention === 'input' || attention === 'approval' ? 'waiting' : 'running',
            attention: attention === 'input' || attention === 'approval' ? attention : null };
          let nativeId = record?.nativeId;
          if (!record) { try { nativeId = this.catalog.native(key).sessionId; } catch { return { key, state: 'unknown' }; } }
          if (record && !nativeId) return { key, state: 'idle' };
          if (!roster.known) return { key, state: 'unknown' };
          const owners = roster.owners.filter(owner => owner.sessionId === nativeId);
          return { key, state: owners.some(owner => owner.status === 'busy') ? 'running'
            : owners.some(owner => owner.status === 'waiting') ? 'waiting'
              : owners.some(owner => owner.status === 'unknown') ? 'unknown' : 'idle' };
        });
      }
      case 'chat.promptStatus': {
        const identity = hash(readPromptIdentity(p.idempotencyKey));
        const record = this.store.records.find(row => row.key === p.sessionKey);
        return recordedPromptStatus(record && Object.hasOwn(record.fingerprints, identity) ? record.fingerprints[identity] : undefined);
      }
      case 'agents.list': return [{ connectionId: '', agentId: 'claude-code', name: 'Claude Code', isMain: true, entryMode: 'sessions', mainSessionKey: '' }];
      case 'projects.list': await this.discover({ known: false, owners: [] }); return this.catalog.listProjects();
      case 'sessions.list': return this.listSessions();
      case 'sessions.sync': return this.catalogSync.reply(p);
      case 'sessions.create': return this.serial(async () => {
        this.requireRoom();
        await this.discover({ known: false, owners: [] });
        const prior = this.store.records.find(row => row.imported && row.key === p.fromSession);
        const source = prior ? { sessionId: prior.nativeId!, cwd: prior.cwd, title: prior.title }
          : p.fromSession !== undefined ? this.catalog.native(string(p.fromSession, 'source session')) : undefined;
        if (source && p.projectId !== undefined) throw new ClaudeFault('A Claude branch keeps its original project');
        const project = source ? await this.catalog.addProject(source.cwd) : p.projectId !== undefined ? this.catalog.project(string(p.projectId, 'project')) : await this.catalog.addProject(this.project);
        if (!project.available) throw new ClaudeFault('The selected Claude project no longer exists');
        const row: ClaudeRecord = { key: randomUUID(), cwd: project.path,
          title: p.title === undefined ? '' : string(p.title, 'title'), createdAt: Date.now(), fingerprints: {} };
        if (source) {
          const fork = await forkSession(source.sessionId, { dir: source.cwd, title: row.title || source.title });
          row.nativeId = fork.sessionId; row.materialized = true; row.title ||= source.title.slice(0, 300);
        }
        this.store.records.push(row);
        try { this.store.save(); } catch (error) { this.store.records.pop(); throw error; }
        const descriptor = await this.descriptor(row);
        this.update({ type: 'session_info_update', session: descriptor });
        return descriptor;
      });
      case 'sessions.rename': return this.serial(async () => {
        const record = this.record(p.sessionKey), title = string(p.title, 'title');
        if (record.imported) throw new ClaudeFault('Native conversation titles are managed in Claude');
        const before = record.title; record.title = title;
        try { this.store.save(); } catch (error) { record.title = before; throw error; }
        const descriptor = await this.descriptor(record); this.update({ type: 'session_info_update', session: descriptor });
        return { ok: true };
      });
      case 'sessions.reset': case 'sessions.delete': return this.serial(async () => {
        const record = this.record(p.sessionKey);
        if (record.imported) {
          // A conversation whose transcript or folder is gone from the computer can only be taken off the phone's list.
          if (frame.method !== 'sessions.delete' || !(await this.nativeGone(record))) throw new ClaudeFault('Native conversations cannot be reset or deleted here');
        }
        if (this.sessions.get(record.key)?.activeRun) throw new ClaudeFault('Stop the Claude task before changing this conversation');
        const live = this.sessions.get(record.key);
        if (live) await this.releaseSession(record.key, live);
        const before = JSON.stringify(this.store.records), hiddenBefore = [...this.store.hidden];
        // The transcript stays on the computer; the phone's list must not offer it again as a computer conversation.
        if (record.nativeId && !this.store.hidden.includes(record.nativeId)) this.store.hidden.push(record.nativeId);
        if (frame.method === 'sessions.delete') this.store.records = this.store.records.filter(row => row !== record);
        else {
          // Native transcripts are retained. Retried accepted sends cannot repopulate a reset conversation.
          delete record.nativeId; delete record.materialized; delete record.lastActivityAt;
        }
        try { this.store.save(); } catch (error) { this.store.records = JSON.parse(before); this.store.hidden = hiddenBefore; throw error; }
        this.previews.delete(record.key); if (record.nativeId) this.goneNative.delete(record.nativeId);
        return { ok: true };
      });
      case 'clawket.artifacts.open': return this.artifacts.resolve(p.sessionKey, p.artifactId, cursor => this.history(String(p.sessionKey), cursor));
      case 'clawket.artifacts.read': return this.artifacts.read(p.sessionKey, p.id, p.offset);
      case 'chat.history': return this.history(string(p.sessionKey, 'session'), p.cursor, p.quiet === true);
      case 'chat.send': return this.serial(async () => this.send(await this.continuationRecord(p.sessionKey), p));
      case 'chat.abort': {
        const record = this.record(p.sessionKey), session = this.sessions.get(record.key);
        if (!session?.activeRun) throw new ClaudeFault('Claude run is no longer active');
        await session.interrupt(p.runId === undefined ? session.activeRun.runId : string(p.runId, 'run'));
        return { ok: true, completed: !session.activeRun };
      }
      case 'questions.list': return this.sessions.get(string(p.sessionKey, 'session'))?.interactions.questions() ?? [];
      case 'questions.respond': {
        const session = this.sessions.get(this.record(p.sessionKey).key);
        if (!session) throw new ClaudeFault('Claude question is no longer available');
        const id = string(p.questionId, 'question');
        if (p.cancelled === true) {
          if (!session.activeRun || !session.interactions.questions().some(question => question.id === id)) throw new ClaudeFault('Claude question is no longer pending');
          await session.interrupt(session.activeRun.runId);
        } else session.interactions.answer(id, { answers: p.answers as Record<string, string[]> });
        return { ok: true };
      }
      case 'approvals.list': {
        if (p.sessionKey !== undefined) return this.sessions.get(string(p.sessionKey, 'session'))?.interactions.approvals() ?? [];
        return [...this.sessions.values()].flatMap(session => session.interactions.approvals());
      }
      case 'approvals.resolve': {
        const id = string(p.id, 'approval');
        const session = [...this.sessions.values()].find(item => item.interactions.approvals().some(approval => approval.id === id));
        if (!session) throw new ClaudeFault('Claude approval is no longer available');
        session.interactions.approve(id, string(p.decision, 'decision'));
        return { ok: true };
      }
      case 'models.list': return this.listModels(p.sessionKey);
      case 'models.select': return this.serial(async () => {
        if (p.sessionKey === undefined || p.sessionKey === null) throw new ClaudeFault('Choose a conversation before changing its Claude model');
        const record = await this.continuationRecord(p.sessionKey);
        const session = await this.session(record);
        try {
          if (p.scope !== 'session') throw new ClaudeFault('Claude model changes are session scoped');
          const model = string(p.model, 'model');
          // A refused choice came from a list that may be out of date.
          try { await session.setModel(model); } catch (error) { this.folderModels.forget(record.cwd); throw error; }
          record.model = model; this.store.save();
          return { ...await this.liveModels(record, session), ok: true, scope: 'session' };
        } finally {
          if (record.imported && !session.activeRun && !session.settling) {
            // A process started only to change the model is closed at once. One kept after a turn stays, with the transcript as it now is.
            if (this.keptStamps.has(record.key) && this.sessions.get(record.key) === session) await this.keepImported(record, session);
            else await this.releaseSession(record.key, session);
          }
        }
      });
      default: throw new ClaudeFault('Unsupported Claude method');
    }
  }

  private modelSelection(models: FolderModels['models'], current: string | undefined, selected: string | undefined): ModelSelectionState {
    return { currentModel: claudeModelValue(models, current, selected), currentProvider: 'anthropic', currentBaseUrl: '', models: claudeModels(models) };
  }
  private async liveModels(record: ClaudeRecord, session: ClaudeSession): Promise<ModelSelectionState> {
    const models = await session.models();
    return this.modelSelection(models, session.currentModel ?? record.observedModel ?? record.model, record.model);
  }
  /**
   * Looking at the model choices starts no process for the conversation. Its own process answers when it has one;
   * otherwise its folder's list does, and the current model comes from what is recorded about the conversation.
   */
  private async listModels(key: unknown): Promise<ModelSelectionState> {
    const record = this.store.records.find(row => row.key === key);
    if (record && this.sessions.has(record.key)) {
      // In turn with sends and releases, so the process is not closed during the read.
      const answer = await this.serial(async () => {
        const live = this.sessions.get(record.key);
        return live && this.liveModels(record, live);
      });
      if (answer) return answer;
    }
    const place = await this.modelPlace(key), folder = await this.folderModels.folder(place.cwd);
    return this.modelSelection(folder.models, await place.current(folder.defaultModel), record?.model);
  }
  /** The folder a model list is read in, and what is recorded about the model the conversation uses. */
  private async modelPlace(key: unknown, folder = this.project): Promise<{ record?: ClaudeRecord; cwd: string; current(usual?: string): Promise<string | undefined> }> {
    const record = this.store.records.find(row => row.key === key);
    const native = key === undefined || key === null || record ? undefined : this.catalog.native(string(key, 'session'));
    const nativeId = record?.nativeId ?? native?.sessionId, own = record?.cwd ?? native?.cwd;
    const { available, path } = await this.catalog.addProject(own ?? folder), cwd = own ?? path;
    if (!available) throw new ClaudeFault('The Claude project no longer exists');
    const transcript = async () => nativeId && (!record || record.materialized) ? this.catalog.readModel(nativeId, cwd) : undefined;
    return { record, cwd, current: async usual => record && !record.imported ? record.observedModel ?? record.model ?? await transcript() ?? usual
      : await transcript() ?? record?.model };
  }
  /** A session process that lives only for this answer and never receives a message. */
  private async probeModels(cwd: string): Promise<FolderModels> {
    if (this.stopped) throw new ClaudeFault('Claude Bridge is stopped');
    const probe = new ClaudeSession({ key: 'model-catalog', cwd, executable: this.options.executable, clientVersion: this.clientVersion });
    this.probes.add(probe);
    try { return { models: await probe.models(), defaultModel: probe.currentModel }; }
    finally { await probe.close(); this.probes.delete(probe); }
  }

  /** The folder is gone, or the SDK no longer finds the transcript. An unreadable answer is not proof. */
  private async nativeGone(record: ClaudeRecord): Promise<boolean> {
    if (!(await this.catalog.addProject(record.cwd)).available) return true;
    try { return (await getSessionInfo(record.nativeId!, { dir: record.cwd })) === undefined; } catch { return false; }
  }

  private continuation(nativeId: string, available: boolean, roster: ClaudeOwnerSnapshot, key: string): Pick<SessionDescriptor, 'canContinue' | 'continuationBlockedReason'> {
    if (!available) return { canContinue: false, continuationBlockedReason: 'project_unavailable' };
    if (this.sessions.has(key)) return { canContinue: true };
    if (!roster.known) return { canContinue: false, continuationBlockedReason: 'ownership_unknown' };
    if (roster.owners.some(owner => owner.sessionId === nativeId)) return { canContinue: false, continuationBlockedReason: 'in_use' };
    return { canContinue: true };
  }

  private async publishBlocked(record: ClaudeRecord, reason: NonNullable<SessionDescriptor['continuationBlockedReason']>): Promise<void> {
    if (record.imported) this.update({ type: 'session_info_update', session: { ...await this.descriptor(record), canContinue: false, continuationBlockedReason: reason } });
  }

  private requireRoom(): void {
    if (this.store.records.length >= (this.options.maxRecords ?? MAX_RECORDS)) throw new ClaudeFault('Claude conversation limit reached');
  }
  private async continuationRecord(key: unknown): Promise<ClaudeRecord> {
    const existing = this.store.records.find(row => row.key === key);
    if (existing) return existing;
    const id = string(key, 'session');
    const descriptor = (await this.discover()).find(row => row.key === id);
    if (!descriptor) throw new ClaudeFault('Unknown Claude session');
    this.update({ type: 'session_info_update', session: descriptor });
    if (!descriptor.canContinue) throw new ClaudeFault('This conversation is unavailable for continuation. Check its status or continue in a new session.');
    this.requireRoom();
    const native = this.catalog.native(id);
    const record: ClaudeRecord = { key: id, nativeId: native.sessionId, imported: true, materialized: true,
      cwd: native.cwd, title: native.title.slice(0, 300), createdAt: Date.now(), lastActivityAt: descriptor.updatedAt ?? undefined, fingerprints: {} };
    this.store.records.push(record);
    try { this.store.save(); } catch (error) { this.store.records.pop(); throw error; }
    return record;
  }

  /**
   * An owned process keeps the login and settings it started with, and occupies
   * one of the two process slots. Half an hour after its last turn it is closed;
   * the next send resumes the same conversation in a fresh process.
   */
  private armIdleRelease(key: string, session: ClaudeSession, delayMs = IDLE_SESSION_RELEASE_MS): void {
    const pending = this.idleReleases.get(key); if (pending) clearTimeout(pending);
    if (this.stopped) return;
    const timer = setTimeout(() => {
      this.idleReleases.delete(key);
      void this.serial(async () => {
        if (this.sessions.get(key) !== session) return;
        if (session.activeRun || session.settling) { this.armIdleRelease(key, session, delayMs); return; }
        await this.releaseSession(key, session);
      }).catch(() => {});
    }, delayMs);
    timer.unref?.();
    this.idleReleases.set(key, timer);
  }

  private async releaseSession(key: string, session: ClaudeSession): Promise<void> {
    if (this.sessions.get(key) !== session) return;
    const idle = this.idleReleases.get(key); if (idle) { clearTimeout(idle); this.idleReleases.delete(key); }
    this.keptStamps.delete(key);
    await session.close();
    this.sessions.delete(key);
    this.owners.forget();
    this.locks.get(key)?.close(); this.locks.delete(key);
  }

  /** `shown` is for display only. Without it this decides whether a conversation can be continued here, on an answer read now. */
  private async discover(shown?: ClaudeOwnerSnapshot | (() => Promise<ClaudeOwnerSnapshot>), strict = false): Promise<SessionDescriptor[]> {
    try {
      const result = await this.catalog.discover();
      if (strict && !result.complete) throw new ClaudeFault('Claude conversation catalog could not be refreshed completely');
      if (result.truncated) this.update({ type: 'error', code: 'unsupported', message: 'Claude history discovery reached its safety limit. Some older conversations are not shown.' });
      const ownedKeys = new Set([...this.store.records.flatMap(record => record.nativeId ? [record.nativeId] : []), ...this.store.hidden].map(id => `native:${hash(id).slice(0, 32)}`));
      // With `listOwners` that answer comes from files: the start that follows asks Claude Code itself, and one message is one question.
      const snapshot = typeof shown === 'function' ? await shown() : shown ?? await (this.options.listOwners ? this.owners.shared() : this.owners.snapshot());
      return result.sessions.filter(session => !ownedKeys.has(session.key)).map(session => ({ ...session,
        ...this.continuation(this.catalog.native(session.key).sessionId, session.project?.available === true, snapshot, session.key),
        hasActiveRun: snapshot.known && snapshot.owners.some(owner => owner.sessionId === this.catalog.native(session.key).sessionId && owner.status === 'busy'),
      }));
    }
    catch {
      if (strict) throw new ClaudeFault('Claude conversation catalog could not be refreshed completely');
      this.update({ type: 'error', code: 'server', message: 'Claude native history could not be refreshed. Existing Clawket chats remain available.' });
      await this.catalog.addProject(this.project);
      return [];
    }
  }

  /** Remember the transcript as this process left it, and keep the process for a short while. */
  private async keepImported(record: ClaudeRecord, session: ClaudeSession): Promise<void> {
    if (this.sessions.get(record.key) !== session || session.activeRun) return;
    let info: Awaited<ReturnType<typeof getSessionInfo>>;
    try { info = await getSessionInfo(record.nativeId!, { dir: record.cwd }); } catch { info = undefined; }
    if (this.sessions.get(record.key) !== session || session.activeRun) return;
    if (!info || !Number.isFinite(info.lastModified)) { await this.releaseSession(record.key, session); return; }
    this.keptStamps.set(record.key, transcriptStamp(info));
    this.armIdleRelease(record.key, session, IMPORTED_KEEP_MS);
  }
  /**
   * `reuse`: nobody else holds the conversation and nothing was written to it since this process's last turn. `held`
   * comes with `listOwners` only, where one message asks Claude Code once: its answer when that is why there is no reuse.
   */
  private async keptUnchanged(record: ClaudeRecord): Promise<{ reuse: boolean; held?: ClaudeOwnerSnapshot }> {
    const stamp = this.keptStamps.get(record.key), once = !!this.options.listOwners;
    const untouched = async () => {
      const info = await getSessionInfo(record.nativeId!, { dir: record.cwd });
      return !!info && transcriptStamp(info) === stamp;
    };
    try {
      if (!stamp || once && !(await untouched())) return { reuse: false };
      const roster = await this.owners.snapshot();
      // The kept process is itself listed as the conversation's one owner.
      const alone = roster.known && roster.owners.filter(owner => owner.sessionId === record.nativeId).length <= 1;
      return alone ? { reuse: await untouched() } : { reuse: false, ...(once ? { held: roster } : {}) };
    } catch { return { reuse: false }; }
  }

  private async session(record: ClaudeRecord): Promise<ClaudeSession> {
    const existing = this.sessions.get(record.key);
    let held: ClaudeOwnerSnapshot | undefined;
    if (existing) {
      // A turn that is still closing natively is this process's own work, exactly as a running one.
      if (!record.imported || existing.activeRun || existing.settling) return existing;
      const kept = await this.keptUnchanged(record);
      if (kept.reuse) return existing;
      held = kept.held;
      // Touched or held elsewhere, or never kept after a turn: start over through the ordinary checks.
      await this.releaseSession(record.key, existing);
    }
    const limit = this.options.maxSessions ?? 2;
    if (this.sessions.size >= limit) {
      const resting = [...this.sessions].filter(([, session]) => !session.activeRun);
      const idle = resting.find(([, session]) => !session.settling) ?? resting[0];
      if (!idle) throw new ClaudeFault(`${limit === 2 ? 'Two' : limit} Claude tasks are already running. Wait for one to finish.`);
      await this.releaseSession(idle[0], idle[1]);
    }
    if (!(await this.catalog.addProject(record.cwd)).available) {
      await this.publishBlocked(record, 'project_unavailable');
      throw new ClaudeFault('The Claude project no longer exists');
    }
    if (!record.materialized) {
      record.nativeId = randomUUID();
      this.store.save();
    }
    // Shared across device/project pairings and Preview/Production, before checking native owners.
    let lock: SessionOwnerLock;
    try {
      lock = new SessionOwnerLock('claude-code', record.nativeId!, { root: this.options.ownershipDirectory });
    } catch {
      await this.publishBlocked(record, 'in_use');
      throw new ClaudeFault('This conversation is in use by another Clawket Bridge.');
    }
    this.locks.set(record.key, lock);
    try {
      if (record.materialized) {
        const roster = held ?? await this.owners.snapshot();
        const state = this.continuation(record.nativeId!, true, roster, record.key);
        if (!state.canContinue) {
          await this.publishBlocked(record, state.continuationBlockedReason!);
          throw new ClaudeFault(roster.known
            ? 'This conversation is still open in Claude. Close that conversation on your computer, then try again.'
            : 'Could not verify whether this conversation is open in Claude. Try again when its status is available.');
        }
        const info = await getSessionInfo(record.nativeId!, { dir: record.cwd });
        if (!info) throw new ClaudeFault('Claude could not find this conversation. An uncertain message will not be resent.');
      }
      if (this.stopped) throw new ClaudeFault('Claude Bridge is stopped');
      const session = new ClaudeSession({ key: record.key, cwd: record.cwd, executable: this.options.executable, clientVersion: this.clientVersion,
        model: record.model, effort: record.effort, ...(record.materialized ? { resume: record.nativeId } : { sessionId: record.nativeId }) }, this.options.query);
      session.on('update', (update: SessionUpdate) => this.update(update));
      // Only conversation processes are observed. A model-list probe is never a source of account data.
      if (this.options.listOwners) session.on('rateLimit', info => this.emit('rateLimit', info));
      session.on('closed', () => { void this.serial(() => this.releaseSession(record.key, session)).catch(() => {}); });
      session.on('model', () => {
        if (session.currentModel) {
          record.observedModel = session.currentModel;
          try { this.store.save(); }
          catch { this.update({ type: 'error', sessionKey: record.key, code: 'server', message: 'Claude model metadata could not be saved.' }); }
          void this.descriptor(record).then(descriptor => this.update({ type: 'session_info_update', session: descriptor })).catch(() => {});
        }
      });
      // The reply ended: the list shows it at once. The process may still be closing the turn.
      const noteReply = (result?: { text?: string; timestampMs?: number }) => {
        const preview = sessionPreview(result?.text);
        if (preview) {
          record.lastActivityAt = result?.timestampMs ?? Date.now();
          this.previews.set(record.key, { preview, lastActivityAt: record.lastActivityAt });
        }
        try { this.store.save(); }
        catch { this.update({ type: 'error', sessionKey: record.key, code: 'server', message: 'Claude session metadata could not be saved. Check local storage.' }); }
        void this.descriptor(record).then(descriptor => this.update({ type: 'session_info_update', session: descriptor })).catch(() => {});
      };
      let noted: unknown;
      session.on('replied', (result?: { text?: string; timestampMs?: number }) => { this.owners.forget(); noted = result?.timestampMs; noteReply(result); });
      session.on('settled', (result?: { text?: string; timestampMs?: number }) => {
        this.owners.forget();
        if (result?.timestampMs === undefined || result.timestampMs !== noted) noteReply(result);
        // An imported conversation gives the native writer back two idle minutes after its turn, so the computer can resume it.
        if (record.imported) void this.serial(() => this.keepImported(record, session)).catch(() => {});
        else this.armIdleRelease(record.key, session);
      });
      this.sessions.set(record.key, session);
      try { await session.start(); }
      catch (error) {
        this.sessions.delete(record.key); await session.close();
        // A missing sign-in is one reason not to start; the next health check asks again.
        this.signIn = undefined; this.owners.forget();
        throw error;
      }
      this.folderModels.started(record.cwd);
      this.armIdleRelease(record.key, session);
      return session;
    } catch (error) { lock.close(); this.locks.delete(record.key); throw error; }
  }

  private async send(record: ClaudeRecord, raw: Record<string, unknown>): Promise<{ runId: string }> {
    const idempotencyKey = string(raw.idempotencyKey, 'message identity', 200);
    if (typeof raw.text !== 'string' || raw.text.length > 200_000
      || raw.attachments !== undefined && !Array.isArray(raw.attachments)
      || raw.thinkingLevel !== undefined || raw.skillId !== undefined) throw new ClaudeFault('Unsupported Claude prompt');
    const input = { text: raw.text, attachments: raw.attachments, idempotencyKey } as PromptInput;
    claudePromptContent(input);
    const key = hash(idempotencyKey), fingerprint = hash(JSON.stringify({ text: input.text, attachments: input.attachments ?? [] }));
    const accepted = record.fingerprints[key];
    if (accepted) {
      if (accepted.hash !== fingerprint) throw new ClaudeFault('This message identity was already used for different content');
      return { runId: accepted.runId };
    }
    if (Object.keys(record.fingerprints).length >= 1_000) throw new ClaudeFault('This conversation reached its message limit. Create a new chat.');
    const session = await this.session(record);
    try {
      if (this.stopped) throw new ClaudeFault('Claude Bridge is stopped');
      // A waiting choice must not touch a process that works. Applying one takes a while, and the turn can go on meanwhile.
      assertNotWorking(session);
      if (record.next) { await this.applyNext(record, session); assertNotWorking(session); }
      const runId = randomUUID();
      const previous = { activity: record.lastActivityAt, materialized: record.materialized, title: record.title };
      record.fingerprints[key] = { hash: fingerprint, runId, clientKey: idempotencyKey };
      record.lastActivityAt = Date.now(); record.materialized = true;
      if (!record.title && !record.imported) record.title = input.text.trim().slice(0, 80);
      try { this.store.save(); }
      catch (error) {
        delete record.fingerprints[key]; record.lastActivityAt = previous.activity; record.materialized = previous.materialized; record.title = previous.title;
        throw error;
      }
      const preview = sessionPreview(input.text, !!input.attachments?.some(item => item.type === 'image'));
      if (preview) this.previews.set(record.key, { preview, lastActivityAt: record.lastActivityAt });
      void this.descriptor(record).then(descriptor => this.update({ type: 'session_info_update', session: descriptor })).catch(() => {});
      // A failure after durable acceptance remains uncertain. Never remove this fingerprint and retry silently.
      session.send(runId, input);
      return { runId };
    } finally { if (record.imported && !session.activeRun && !session.settling) await this.releaseSession(record.key, session); }
  }

  /** The user's choice goes along with this message, before it is recorded: one that Claude Code refuses holds nothing back but itself. */
  private async applyNext(record: ClaudeRecord, session: ClaudeSession): Promise<void> {
    let applied: ClaudeChoice = {}, refused: ClaudeChoiceRefused | undefined;
    try { applied = await session.choose(record.next!); }
    catch (error) {
      // The turn went on meanwhile. It keeps its process, and the next message brings the choice again.
      assertNotWorking(session);
      // Nobody can tell what this process uses now. The next message starts another one.
      if (!(error instanceof ClaudeChoiceRefused) || !error.restored) await this.releaseSession(record.key, session);
      if (!(error instanceof ClaudeChoiceRefused)) throw error;
      refused = error;
      // The list that offered it is out of date.
      if (error.what === 'model') this.folderModels.forget(record.cwd);
    }
    delete record.next;
    if (applied.model !== undefined) record.model = applied.model;
    if (applied.effort !== undefined) record.effort = applied.effort;
    this.store.save();
    if (refused) throw refused;
  }

  /** Ownership to show with a conversation's history. Older pages and a conversation this Bridge itself runs need no check of their own. */
  private shownOwners(key: string, cursor: unknown): Promise<ClaudeOwnerSnapshot> {
    let nativeId = this.store.records.find(row => row.key === key)?.nativeId;
    if (!nativeId) { try { nativeId = this.catalog.native(key).sessionId; } catch { /* Not a conversation from the computer. */ } }
    return nativeId && cursor === undefined && !this.sessions.has(key) ? this.owners.shownFor(nativeId) : this.owners.shared();
  }
  /** `quiet` reads ahead of the user opening it: files only, no owner question, no update, and its attachments stay out of the cache an open conversation uses. */
  private async history(key: string, cursor: unknown, quiet = false): Promise<SessionHistory> {
    const artifacts = quiet ? new DeliveredArtifacts() : this.artifacts, artifactEpoch = artifacts.epoch;
    const deliver = (messages: SessionHistory['messages'], cwd: string) => {
      try { return artifacts.project(key, messages, [cwd], artifactEpoch, cursor); }
      finally { if (quiet) artifacts.clear(); }
    };
    const record = this.store.records.find(row => row.key === key);
    if (!record) {
      if (quiet) { if (!this.catalog.has(key)) await this.catalog.discover(); }
      else {
        const descriptors = await this.discover(() => this.shownOwners(key, cursor));
        const descriptor = descriptors.find(row => row.key === key);
        if (descriptor) this.update({ type: 'session_info_update', session: descriptor });
      }
      const page = await this.catalog.history(key, cursor);
      return { ...page, messages: deliver(page.messages, this.catalog.native(key).cwd) };
    }
    if (record.imported && !quiet) this.update({ type: 'session_info_update', session: await this.descriptor(record, await this.shownOwners(key, cursor)) });
    let page = record.materialized ? await claudeHistoryPage(record.nativeId!, record.cwd, cursor) : { messages: [] };
    // Claude Code writes a finished reply to the transcript about 0.1 s after its last word. A read in that
    // moment would show the conversation without the reply the phone has just been given.
    const live = this.sessions.get(key);
    for (let attempt = 0; attempt < 8 && cursor === undefined && record.materialized; attempt++) {
      const turn = live?.settlingMessageId;
      if (!turn) break;
      const asked = page.messages.findIndex(message => message.id === turn);
      if (asked >= 0 && page.messages.slice(asked + 1).some(message => message.role === 'assistant')) break;
      await new Promise(resolve => setTimeout(resolve, 75));
      page = await claudeHistoryPage(record.nativeId!, record.cwd, cursor);
    }
    const activeRun = live?.activeRun;
    const rendered = deliver(page.messages, record.cwd);
    for (const message of rendered) {
      const accepted = Object.values(record.fingerprints).find(item => item.runId === message.id);
      if (message.role === 'user' && accepted) message.idempotencyKey = accepted.clientKey;
    }
    return { key, messages: rendered, hasActiveRun: !!activeRun,
      ...(activeRun ? { activeRun } : {}), ...(page.nextCursor ? { nextCursor: page.nextCursor } : {}) };
  }

  // From here to `modelChoices`: called by the 4.0 engine, by no 3.x Bridge (docs/rules/claude-pi-deepseek.md, Claude hooks for the 4.0 engine).

  /** The Claude Code conversation behind a session key, continued here or not. Undefined before its first message. */
  nativeRef(key: string): { nativeId: string; cwd: string } | undefined {
    const record = this.store.records.find(row => row.key === key);
    if (record) return record.materialized ? { nativeId: record.nativeId!, cwd: record.cwd } : undefined;
    try { const native = this.catalog.native(key); return { nativeId: native.sessionId, cwd: native.cwd }; } catch { return undefined; }
  }
  /** Makes a folder the user chose usable as `projectId` in `sessions.create`. */
  async addProject(path: string): Promise<ProjectDescriptor> {
    const project = await this.catalog.addProject(path);
    if (!project.available) throw new ClaudeFault('The selected Claude project no longer exists');
    return project;
  }
  /** Whether a Claude Code process of this service has the conversation open, working or not. */
  isLive(key: string): boolean { return this.sessions.has(key); }
  /** The reply has ended and its process is still finishing the turn. A message sent now waits inside it. */
  isSettling(key: string): boolean { return this.sessions.get(key)?.settling === true; }
  /**
   * Closes this service's own process of a conversation, so that the official app can open it. False while a turn runs
   * or is finishing. It ends background commands that process still has, so only a user's tap may cause it.
   */
  release(key: string): Promise<boolean> {
    return this.serial(async () => {
      const session = this.sessions.get(key);
      if (!session) return true;
      if (session.activeRun || session.settling) return false;
      await this.releaseSession(key, session);
      return true;
    });
  }
  /** Equal stamps: the stored conversation has not changed since. Undefined while a turn runs here and when nothing proves it, so read it again. */
  historyStamp(key: string): string | undefined {
    const session = this.sessions.get(key), native = session?.activeRun || session?.settling ? undefined : this.nativeRef(key);
    return native && claudeTranscriptStamp(native.nativeId, native.cwd);
  }
  /**
   * Keeps the model and thinking level for the conversation's next message and starts nothing. `level: null` is the
   * model's own default, whatever level the user's settings hold. That message takes the choice along; if Claude Code
   * does not accept it there, `chat.send` throws `ClaudeChoiceRefused`, nothing is sent and the earlier choice counts again.
   */
  prepareModel(key: string, choice: { model?: string; level?: string | null }): Promise<void> {
    return this.updateAdmission.request(() => this.serial(async () => {
      const record = await this.continuationRecord(key), before = record.next, next = nextChoice(record, choice);
      const folder = await this.folderModels.cached(record.cwd);
      if (next && folder) assertOffered(folder.models, next, await (await this.modelPlace(key)).current(folder.defaultModel));
      if (next) record.next = next; else delete record.next;
      try { this.store.save(); } catch (error) { record.next = before; throw error; }
    }));
  }
  /**
   * Model choices for a conversation, or for a new one in `cwd`. Only `open`, for a list the user has just opened, may
   * start Claude Code: one process per folder, whose complete answer holds until the executable or the settings change.
   * Otherwise this answers what was read before, or nothing.
   */
  modelChoices(at: { key?: string; cwd?: string }, open = false): Promise<ClaudeModelChoices> {
    return this.updateAdmission.request(async () => {
      const place = await this.modelPlace(at.key, at.cwd);
      const known = await this.folderModels.cached(place.cwd);
      const folder = open && !known?.defaultModel ? await this.folderModels.folder(place.cwd) : known;
      if (!folder) return { models: [], now: {} };
      const { record } = place, next = record?.next;
      const model = next?.model ?? (at.key === undefined ? undefined : this.sessions.get(at.key)?.currentModel ?? await place.current(folder.defaultModel));
      return modelChoices(folder, model, next?.effort === undefined ? record?.effort : next.effort, record?.model);
    });
  }

  prepareForUpdate(): boolean { return this.updateAdmission.prepare(() => [...this.sessions.values()].some(session => !!session.activeRun)); }

  async stop(): Promise<void> {
    if (this.stopped) return;
    this.stopped = true; this.artifacts.clear();
    for (const timer of this.idleReleases.values()) clearTimeout(timer); this.idleReleases.clear();
    for (const probe of this.probes) await probe.close();
    for (const session of this.sessions.values()) await session.close();
    await this.queue.catch(() => {});
    this.sessions.clear();
    for (const lock of this.locks.values()) lock.close();
    this.locks.clear(); this.store.close(); this.artifacts.clear();
  }
}
