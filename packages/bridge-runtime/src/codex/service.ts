import { handleUpgrade, isLinkMethod, upgradeHealth, type LinkUpgradeControl } from '../link-upgrade.js';
import { codexNativeOrigin } from '../native-origin.js';
import { UpdateAdmission } from '../update-admission.js';
import { DeliveredArtifacts } from '../delivered-artifacts.js';
import { sessionActivityKeys } from '../session-activity.js';
import { CodexSessionActivity } from './session-activity.js';
import { SessionCatalogSync } from '../session-catalog.js';
import { readPromptIdentity, recordedPromptStatus } from '../prompt-status.js';
import { InteractionAttention } from '../interaction-attention.js';
import { lastVisiblePreview, sessionPreview } from '../session-preview.js';
import { isDeepStrictEqual } from 'node:util';
import { EventEmitter } from 'node:events';
import { mkdirSync, readFileSync, writeFileSync, renameSync, lstatSync, realpathSync, existsSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, basename } from 'node:path';
import { randomUUID, createHash } from 'node:crypto';
import type { ProjectDescriptor, QueueReceipt, SessionDescriptor, SessionUpdate, SessionHistory, PromptInput, AgentQuestion, ApprovalRequest } from '@clawket/agent-protocol';
import { nativeSettings, nativePermissionSettings, nativeTurnPermissions, matchesNativeSettings, permissionMode, permissionSelectionPatch, type NativeSettings } from './settings.js';
import { fastServiceTier, isFastServiceTier, supportsUltrafast, hasServiceTier } from './speed.js';
import { CodexProfile } from './profile.js';
import { CodexRpc, CodexRpcError } from './rpc.js';
import { checkNativeQueue, enqueueNativeText, isSubmission, queueReceipt, rejected, supportsNativeQueue, type QueueIndex } from './native-queue.js';
import { acquireCodexOwnerLock } from './owner-lock.js';
import { CodexThreadOwners } from './thread-owners.js';
import { codexMessages, codexGeneratedImage, codexTool, codexTurnFailure, codexReplyTimestamp, codexFinalReplyId, codexItemClock, codexItemTimestamp,
  codexToolTiming, codexDesktopItemClock, mergeCodexLiveItems, type CodexItemClock } from './history.js';
import { indexedHistory, provenComplete, type IndexedHistory } from './history-index.js';
import { loadDesktopHistory } from './desktop-history.js';
import { nativeResumeSpeed, rolloutStamp } from './resume-settings.js';
import { desktopTurns, desktopState } from './desktop-state.js';
import { canonicalProject, projectDescriptor, savedCodexProjects } from './projects.js';
import { DECLINED_ELICITATION, plainElicitation, type CodexElicitation } from './elicitation.js';
import { codexDefaults, codexModel, codexTurn, type CodexDefaults, type CodexModel, type CodexTurn } from './projections.js';
import { DesktopIpc, DesktopIpcError, type DesktopSnapshot } from './desktop-ipc.js';
import { descendsFrom, fileHolders, findHolderApp, nodeHolderSystem, requestAppQuit, waitForLockRelease, type HolderApp, type HolderSystem } from './desktop-holder.js';
import { handleRemoteUpdateRequest, isRemoteUpdateMethod, remoteUpdateHealth, type RemoteUpdateControl } from '../remote-update.js';

export interface CodexRequest { type: 'req'; id: string; method: string; params?: Record<string, unknown> }
export interface CodexOptions { bridgeVersion?: string; remoteUpdate?: RemoteUpdateControl; linkUpgrade?: LinkUpgradeControl; project: string; directory: string; command?: string; env?: NodeJS.ProcessEnv; device?: boolean; desktop?: DesktopIpc; holderSystem?: HolderSystem;
  /** Conversations kept in the index. Set: a full index forgets the oldest one it only opened. Absent: 1000, and a full index refuses. */
  maxRecords?: number;
  /** When to find out whether another process holds an imported conversation. `beforeSend`: opening it does not ask, a send does. */
  heldProbe?: 'onOpen' | 'beforeSend' }
/** Answer to a phone asking the desktop app that holds a conversation to quit; expected refusals are results. */
export type HolderRelease = { released: true } | { released: false; reason: 'busy' | 'not_quittable' | 'did_not_quit' };
type Entry = QueueIndex & { permissionsUnconfirmed?: true; archived?: boolean; cwd?: string; native?: boolean; id: string; threadId?: string; title: string; created: number; activity?: number; model?: string; provider?: string; effort?: string; serviceTier?: string | null; speedPreference?: { serviceTier: string | null; provider: string }; preview?: string; keys: Record<string, { hash: string; runId: string }> };
type Run = { desktop?: boolean;
  /** Running in another process and read from native history a step at a time: no writer, no stop, no guidance from here. */
  external?: boolean; id: string; turnId?: string; inputMessageId?: string; inputMessageKey?: string; text: string; started: number; itemId?: string; final?: string; items: Map<string, any>;
  /** Lifecycle clocks of this run's items (bounded); native items stay unchanged. */
  itemClocks?: Map<string, CodexItemClock>;
  /** Desktop: projected at least once, so later items were observed as they appeared. */
  observed?: boolean;
  /** Desktop: start clock of the first paragraph after the latest tool. */
  textClock?: number };
/** Times and states of the turns, newest first, as far as `cursor`. */
type TurnMetadata = { turns: Map<string, any>; cursor?: string; complete: boolean };
const noTurnMetadata = (): TurnMetadata => ({ turns: new Map(), complete: false });
type Consent = { desktop?: boolean; wireId: string | number; entry: Entry; turnId: string; approval: Extract<ApprovalRequest, { kind: 'exec' }>; permissions?: object };
type QuestionGroup = { desktop?: boolean; wireId: string | number; entry: Entry; turnId: string; pending: Map<string, { question: AgentQuestion; nativeId: string }>; answers: Record<string, { answers: string[] }> };
type PendingElicitation = { wireId: string | number; entry: Entry; accept: object };
type MetadataBaseline = Map<Entry, { threadId: string; revision: number; pending: boolean }>;
const ID = /^[a-f0-9-]{36}$/;
const MAX_RECORDS = 1000;
const PERMISSIONS = { approvalPolicy: 'on-request', approvalsReviewer: 'user', permissions: ':workspace' };
/**
 * Native versions whose thread/resume takes the cross-process writer lock: the
 * audited 0.153.3 and every 0.158.0 build or later (owner decision 2026-11-21,
 * verified on 0.171.0-alpha.13). Another process holding a conversation makes
 * resume fail with "already has an active writer"; the lock leaves a live
 * process about a minute after thread/unsubscribe.
 */
export function hasNativeWriterLock(version: string | undefined): boolean {
  if (version === '0.153.3') return true;
  const match = /^(\d+)\.(\d+)\.\d+/.exec(version ?? '');
  return !!match && (Number(match[1]) > 0 || Number(match[2]) >= 158);
}
/**
 * Without a Desktop broker nobody can route to this Bridge, so it holds a
 * conversation only around its own work. One that was merely opened (its model
 * settings were read) is left after 30 seconds. One the phone is chatting in is
 * kept for five idle minutes: native reloads an unloaded conversation slowly
 * (about 20 seconds before the next reply on the owner's Mac, 2026-11-21).
 */
const OPENED_WRITER_RELEASE_MS = 30_000, CHAT_WRITER_RELEASE_MS = 300_000;
/** Native frees the writer lock about a minute after `thread/unsubscribe`; until then this Bridge is still the owner others meet. */
const NATIVE_UNLOAD_MS = 90_000;
/**
 * A turn running in another process (Codex on the computer) sends this Bridge
 * no events. Its history reads as status "interrupted" with no completion time
 * while it runs, and gains each item when that step completes (verified on
 * 0.171.0-alpha.13). A conversation a phone has open is therefore read every
 * two seconds, at most four at once; a quiet minute rechecks that a writer
 * still holds it, since a turn whose process died never completes.
 */
const EXTERNAL_POLL_MS = 2_000, EXTERNAL_LEASE_MS = 60_000, EXTERNAL_RECHECK_MS = 60_000, EXTERNAL_WATCH_LIMIT = 4;
const EXTERNAL_BUSY = 'This conversation is in use by Codex on your computer. Send again when it is idle there.';
/** Opening a free conversation is checked again after this long; a held one on every open. */
const HELD_RECHECK_MS = 30_000, HELD_PROBE_REUSE_MS = 2_000;
/**
 * The ChatGPT app keeps every conversation it opened until it quits (2026-12-02).
 * A phone may ask it to quit, never forcibly, so the conversation continues there
 * (owner decision 2026-12-03). Which app holds a conversation is looked up again
 * after this long; a quit request waits this long for the conversation to be let go.
 */
const HOLDER_APP_REUSE_MS = 15_000, HOLDER_QUIT_WAIT_MS = 20_000;
/**
 * A history known to be short waits this long for the load that completes it, then goes out and is corrected later.
 * A 200 MB conversation without any index took 2.4 seconds; released phones give up on a history after 20.
 */
const HISTORY_LOAD_WAIT_MS = 5_000;
type ExternalWatch = { entry: Entry; expires: number; turnId?: string; held?: boolean; probedAt: number; signature?: string; changedAt: number };
const UNCONFIRMED_PERMISSIONS = 'Codex did not restore the conversation permissions. Select and confirm permissions before sending.';
const permissionSettings = (settings: NativeSettings) => ({ approvalPolicy: settings.approvalPolicy,
  approvalsReviewer: settings.approvalsReviewer, sandboxPolicy: settings.sandboxPolicy, activePermissionProfile: settings.activePermissionProfile });
const requestedPermissionSettings = (previous: NativeSettings | undefined, patch: Record<string, unknown>) => {
  const requested: Record<string, unknown> = { ...(previous ? permissionSettings(previous) : {}), ...patch };
  if (Object.hasOwn(patch, 'permissions')) { delete requested.sandboxPolicy; delete requested.activePermissionProfile; }
  else if (Object.hasOwn(patch, 'sandboxPolicy')) delete requested.activePermissionProfile;
  return requested;
};
// Native catalog/index metadata may lack a model; the wire field is optional string.
const modelName = (value: unknown): string | undefined => typeof value === 'string' ? value : undefined;
const reportedType = (value: any, field: string) => !value || !Object.hasOwn(value, field) ? 'absent'
  : value[field] === null ? 'null' : Array.isArray(value[field]) ? 'array' : typeof value[field];

/** Device pairing discovers local projects; native writes retain the authoritative owner. */
export class CodexService extends EventEmitter {
  readonly conversation = this;
  private readonly catalogSync = new SessionCatalogSync(() => this.listSessions(true));
  private readonly project: string;
  private readonly releaseOwnerLock: () => void;
  private rpc: CodexRpc;
  private sessionActivity?: CodexSessionActivity;
  private profile!: CodexProfile;
  private records: Entry[] = [];
  private metadataState = new WeakMap<Entry, { revision: number; pending: boolean }>();
  private missingActiveRecords = new Set<Entry>();
  private archiveVerification?: Promise<void>;
  private missingArchiveProbe?: { signature: string; expiresAt: number; nextCursor?: string };
  private native = new Map<string, any>();
  private archivedNative = new Map<string, any>();
  private listReads = 0;
  /** Native IDs of conversations a run changed, with the number of list reads begun by its end: only a later one names the file it ended in. */
  private readonly changedSinceList = new Map<string, number>();
  private nativePreviews = new Map<string, { version: string; preview?: string; lastActivityAt: number | null; checkedAt: number; failed?: boolean }>();
  private loaded = new Set<string>();
  private readonly threadOwners = new CodexThreadOwners(
    threadId => { const r = this.records.find(row => row.threadId === threadId); return !!r && !this.runs.has(r.id) && !this.queues.has(r.id) && !this.desktop?.ready; },
    threadId => { const r = this.records.find(row => row.threadId === threadId); if (r) this.leaveIdle(r); });
  private freshThreads = new Map<Entry, { rpc: CodexRpc; recordId: string; threadId: string; cwd: string }>();
  private effectiveSettings = new Map<string, NativeSettings>();
  private settingsWaiters = new Map<string, { patch: Record<string, unknown>; resolve: (s: NativeSettings) => void; reject: (e: Error) => void; timer: ReturnType<typeof setTimeout> }>();
  private desktopHistory = new Map<string, { thread: any; cursor: string | null; complete: boolean }>();
  private desktopHistoryVersions = new WeakMap<Entry, object>();
  private historyMetadata = new Map<string, TurnMetadata>();
  private recovery?: Promise<void>;
  private nextRecoveryAt = 0;
  private recoveryFailures = 0;
  private writerReleases = new Map<string, ReturnType<typeof setTimeout>>();
  private externalWatches = new Map<string, ExternalWatch>();
  private readonly queueUnsupported = new WeakSet<CodexRpc>();
  private readonly queueProbes = new Map<Entry, { ready: boolean }>();
  /** Imported conversations another process was last seen holding (a refused resume). Memory only. */
  private readonly heldElsewhere = new Set<string>();
  private readonly heldProbes = new Map<string, { at: number; pending: boolean; rpc: CodexRpc; result: Promise<boolean | undefined> }>();
  /** The desktop app found holding a conversation in `heldElsewhere`, by record ID. Memory only. */
  private readonly heldApps = new Map<string, { app: HolderApp; at: number }>();
  private readonly holderLookups = new Map<string, Promise<void>>();
  private holderRelease?: Promise<HolderRelease>;
  private externalTimer?: ReturnType<typeof setInterval>;
  private externalPolling = false;
  private accountRecycleAt = 0;
  private healthFailureAt = -Infinity;
  private accountRecycle?: Promise<void>;
  private runs = new Map<string, Run>();
  // Bounded lookup for follower start replies; settled entries stay here, so only `pendingStarts` means busy.
  private starts = new Map<string, Promise<any>>();
  private readonly pendingStarts = new Set<string>();
  private queues = new Map<string, Promise<unknown>>();
  private approvals = new Map<string, Consent>();
  private questions = new Map<string, QuestionGroup>();
  private elicitations = new Map<string, PendingElicitation>();
  private items = new Map<string, any>();
  private stopped = false;
  private readonly updateAdmission = new UpdateAdmission();
  private disconnected = false;
  private catalog: any[] = [];
  private projects = new Map<string, ProjectDescriptor>();
  private desktop?: DesktopIpc;
  private desktopFollowers = new Map<string, Set<string>>();
  private publishTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private publishedRevision = new Map<string, number>();
  private rawRequests = new Map<string, any>();
  constructor(private readonly options: CodexOptions) {
    super();
    this.project = realpathSync(options.project);
    this.rememberProject(this.project);
    if (!lstatSync(this.project).isDirectory()) throw new Error('Codex project must be a directory');
    mkdirSync(options.directory, { recursive: true, mode: 0o700 });
    this.releaseOwnerLock = acquireCodexOwnerLock(join(options.directory, 'owner.lock'));
    try {
      if (existsSync(this.indexPath)) {
        if (lstatSync(this.indexPath).size > 8 * 1024 * 1024) throw new Error('Codex index too large');
        const stored = JSON.parse(readFileSync(this.indexPath, 'utf8'));
        if (stored.project !== this.project || !Array.isArray(stored.sessions) || stored.sessions.length > (options.maxRecords ?? MAX_RECORDS)) throw new Error('Invalid Codex session index');
        this.records = stored.sessions;
        for (const r of this.records) if (!r || !(ID.test(r.id) || (options.device && r.native && /^native:[a-f0-9-]{36}$/.test(r.id))) || (r.threadId && !ID.test(r.threadId)) || typeof r.title !== 'string' || !Number.isFinite(r.created) || !r.keys || typeof r.keys !== 'object' || Array.isArray(r.keys)) throw new Error('Invalid Codex session index');
      }
      if (new Set(this.records.map(r => r.id)).size !== this.records.length) throw new Error('Duplicate Codex sessions');
      for (const r of this.records) { if (r.cwd && !options.device && r.cwd !== this.project) throw new Error('Project authorization mismatch'); this.rememberProject(r.cwd ?? this.project); }
      {
        this.desktop = options.desktop ?? new DesktopIpc();
        this.desktop.followProtected = id => this.records.some(record => record.threadId === id
          && (this.runs.has(record.id) || this.queues.has(record.id)
            || [...this.approvals.values()].some(consent => consent.entry === record)
            || [...this.questions.values()].some(group => group.entry === record)));
        this.desktop.on('follow', (id: string, following: boolean, source: string) => {
          if (!this.validDesktopFollower(source)) return;
          if (following) {
            try { if (this.addDesktopFollower(id, source)) void this.publishDesktop(id).catch(() => {}); }
            catch { /* A full subscription set never evicts an existing follower. */ }
          } else {
            const followers = this.desktopFollowers.get(id);
            followers?.delete(source); if (!followers?.size) this.retireDesktopFollowers(id);
          }
        });
        this.desktop.on('client-offline', (source: string) => {
          if (!this.validDesktopFollower(source)) return;
          for (const [id, followers] of this.desktopFollowers) {
            followers.delete(source); if (!followers.size) this.retireDesktopFollowers(id);
          }
        });
        this.desktop.on('offline', () => this.retireDesktopFollowers());
        this.desktop.on('diagnostic', diagnostic => this.emit('desktopDiagnostic', diagnostic));
        this.desktop.handler = { accepts: (method, p) => this.acceptDesktop(method, p), request: (method, p, source) => this.desktopRequest(method, p, source) };
        this.desktop.on('unsupported', (id: string) => { const r = this.records.find(row => row.threadId === id); if (r && !this.desktop?.isObservationOnly?.(id)) this.update({ type: 'error', sessionKey: r.id, code: 'unsupported', message: 'This Codex Desktop version cannot be followed safely. Continue on your computer.' }); });
        this.sessionActivity = new CodexSessionActivity(this.desktop, activity => {
          if (!this.loaded.has(activity.key)) this.emit('update', { type: 'session_activity_update', activity });
        });
        this.desktop.on('snapshot', (id: string, snapshot: DesktopSnapshot) => {
          if (!this.desktop?.isObservationOnly?.(id)) this.desktopSnapshot(id, snapshot);
        });
        void this.desktop.connect().catch(() => {});
      }
      this.rpc = this.createRpc();
      this.profile = this.createProfile();
    } catch (error) { this.releaseOwnerLock(); throw error; }
  }
  private createProfile(): CodexProfile {
    const rpc = this.rpc;
    const current = () => !this.stopped && !this.disconnected && this.rpc === rpc;
    return new CodexProfile({
      request: async (method, params) => {
        if (!current()) throw new Error('Reconnect and refresh before continuing');
        const result = await rpc.request(method, params);
        if (!current()) throw new Error('Reconnect and refresh before continuing');
        return result;
      },
      projects: async () => {
        if (!current()) throw new Error('Reconnect and refresh before continuing');
        if (this.options.device) await this.discover();
        if (!current()) throw new Error('Reconnect and refresh before continuing');
        return [...this.projects.values()];
      },
      models: () => this.refreshModels(),
      current,
    });
  }
  private createRpc(): CodexRpc {
    const rpc = new CodexRpc(this.options.command ?? 'codex', this.project, this.options.env);
    rpc.on('notification', frame => { if (this.rpc === rpc) this.notification(frame.method, frame.params ?? {}, frame.emittedAtMs); });
    rpc.on('request', frame => { if (this.rpc === rpc) { try { this.interaction(frame); } catch { rpc.refuse(frame.id); } } });
    rpc.on('diagnostic', diagnostic => { if (this.rpc === rpc) this.emit('diagnostic', diagnostic); });
    rpc.on('gap', () => {
      if (this.rpc !== rpc || this.stopped) return;
      this.invalidateDesktopHistory();
      for (const r of this.records) if (this.runs.has(r.id)) this.update({ type: 'error', sessionKey: r.id,
        code: 'frame_too_large', message: 'A large Codex response could not be loaded. Your task was not stopped; refresh its history.' });
    });
    // Nothing it had loaded can still be written, whether or not this Bridge is ever used again.
    rpc.on('exit', () => { if (this.rpc === rpc) this.threadOwners.close(); });
    rpc.on('closed', () => {
      if (this.rpc !== rpc || this.stopped) return;
      this.disconnected = true; this.queueProbes.clear(); this.loaded.clear(); this.freshThreads.clear(); this.effectiveSettings.clear(); this.invalidateDesktopHistory(); this.retireDesktopFollowers();
      this.nextRecoveryAt = Date.now() + 1000;
      for (const waiter of this.settingsWaiters.values()) { clearTimeout(waiter.timer); waiter.reject(new Error('Codex settings could not be confirmed; reconnect before sending.')); }
      this.settingsWaiters.clear();
      // The process that asked is gone; its request IDs mean nothing to the next one.
      for (const id of [...this.elicitations.keys()]) this.settleElicitation(id, 'expired');
      for (const record of this.records) if (this.runs.has(record.id)) this.update({ type: 'error', sessionKey: record.id,
        runId: this.runs.get(record.id)!.id, code: 'gateway_offline', message: 'Codex disconnected. The task outcome is unknown; reconnecting without resending your message.' });
    });
    return rpc;
  }
  private async recover(): Promise<void> {
    if (!this.disconnected) return;
    if (this.recovery) return this.recovery;
    if (Date.now() < this.nextRecoveryAt) throw new Error('Codex is reconnecting; try again shortly.');
    this.recovery = (async () => {
      await this.rpc.stop();
      this.threadOwners.close();
      if (this.stopped) throw new Error('Codex Bridge stopped');
      this.rpc = this.createRpc();
      await this.rpc.request('account/read', { refreshToken: false });
      if (this.stopped) throw new Error('Codex Bridge stopped');
      this.disconnected = false; this.recoveryFailures = 0;
      this.profile.clear(); this.profile = this.createProfile();
      // Read-only reconciliation: never resume/replay a task merely because our child restarted.
      for (const r of this.records) {
        const run = this.runs.get(r.id); if (!run || run.desktop || !run.turnId || !r.threadId) continue;
        try {
          const result = await this.rpc.request('thread/turns/list', { threadId: r.threadId, limit: 3, itemsView: 'summary', sortDirection: 'desc' });
          const turn = result.data?.find((t: any) => t.id === run.turnId);
          if (turn && ['completed', 'interrupted', 'failed'].includes(turn.status)) {
            run.final = (turn.items ?? []).filter((i: any) => i.type === 'agentMessage').map((i: any) => i.text ?? '').join('\n\n');
            this.finish(r, turn.status === 'interrupted' ? 'cancelled' : turn.status === 'failed' ? 'error' : 'end_turn', turn);
          }
        } catch { /* Retain unknown task state until native evidence is available. */ }
      }
    })().catch(error => {
      this.disconnected = true;
      this.nextRecoveryAt = Date.now() + Math.min(30000, 1000 * 2 ** Math.min(++this.recoveryFailures, 5));
      throw error;
    }).finally(() => { this.recovery = undefined; });
    return this.recovery;
  }
  private rememberSettings(r: Entry, settings: NativeSettings): void {
    if (settings.cwd !== (r.cwd ?? this.project)) return;
    const previous = this.effectiveSettings.get(r.id);
    const waiter = this.settingsWaiters.get(r.id);
    const permissionWrite = waiter && ['permissions', 'sandboxPolicy', 'approvalPolicy', 'approvalsReviewer'].some(key => Object.hasOwn(waiter.patch, key))
      && matchesNativeSettings(settings, requestedPermissionSettings(previous, waiter.patch));
    if (this.rpc.nativeVersion === '0.160.0' && !r.native && this.loaded.has(r.id) && previous && !permissionWrite
      && !matchesNativeSettings(settings, permissionSettings(previous))) r.permissionsUnconfirmed = true;
    this.effectiveSettings.set(r.id, settings);
    r.model = settings.model; r.provider = settings.modelProvider; r.effort = settings.effort ?? undefined; r.serviceTier = settings.serviceTier;
    this.save();
    if (waiter && matchesNativeSettings(settings, waiter.patch)) { clearTimeout(waiter.timer); this.settingsWaiters.delete(r.id); waiter.resolve(settings); }
  }
  private async confirmConfiguredPermissions(r: Entry, expected = this.effectiveSettings.get(r.id), requested?: Record<string, unknown>): Promise<Record<string, unknown> | undefined> {
    // Independently reread 0.160's saved future configuration on the existing
    // writer. This does not attest a captured turn's actual execution permissions.
    // Never probe a cold or imported thread.
    if (this.rpc.nativeVersion !== '0.160.0' || r.native || !this.loaded.has(r.id)) return;
    const rpc = this.rpc, recordId = r.id, threadId = r.threadId, cwd = r.cwd ?? this.project, fresh = this.freshThreads.get(r);
    const current = () => this.rpc === rpc && !this.stopped && !this.disconnected && this.loaded.has(r.id)
      && this.records.includes(r) && r.id === recordId && !r.native && r.threadId === threadId
      && (r.cwd ?? this.project) === cwd && !this.runs.has(r.id)
      && this.effectiveSettings.get(r.id) === expected
      && (!fresh || (this.freshThreads.get(r) === fresh && fresh.rpc === rpc && fresh.recordId === r.id
        && fresh.threadId === threadId && fresh.cwd === cwd));
    let response: any;
    let failureCategory = 'context_unavailable';
    try {
      if (!threadId || !expected || !current()) throw new Error(UNCONFIRMED_PERMISSIONS);
      // Native cannot resume a newly-started thread before its first persisted
      // input. Metadata checks only this exact current-process creation; its
      // permissions still require the complete confirmed start/settings snapshot.
      failureCategory = 'request_failed';
      response = fresh ? await rpc.request('thread/read', { threadId, includeTurns: false })
        : await rpc.request('thread/resume', { threadId, excludeTurns: true });
      failureCategory = 'context_changed';
      if (!current()) throw new Error(UNCONFIRMED_PERMISSIONS);
      failureCategory = 'response_invalid';
      const configured = nativePermissionSettings(fresh ? { ...expected, sandbox: expected.sandboxPolicy } : response);
      const valid = response?.thread?.id === threadId && response.thread.cwd === cwd
        && response.thread.status?.type === 'idle' && configured?.cwd === cwd;
      // A resume snapshot must not overwrite newer settings or fields it omits.
      if (!valid) throw new Error(UNCONFIRMED_PERMISSIONS);
      failureCategory = 'permission_mismatch';
      if (!matchesNativeSettings(configured!, permissionSettings(expected))) throw new Error(UNCONFIRMED_PERMISSIONS);
      failureCategory = 'requested_permission_mismatch';
      // Full settings ACK confirmation already covers mixed model/mode writes.
      // This independent view confirms only permissions, without filling omitted fields from the cache.
      const requestedPermissions = requested && Object.fromEntries(Object.entries(requested)
        .filter(([key]) => ['permissions', 'sandboxPolicy', 'approvalPolicy', 'approvalsReviewer', 'activePermissionProfile'].includes(key)));
      if (requestedPermissions && !matchesNativeSettings(configured!, requestedPermissions)) throw new Error(UNCONFIRMED_PERMISSIONS);
      failureCategory = 'permission_mismatch';
      const binding = nativeTurnPermissions(configured!);
      if (!binding) throw new Error(UNCONFIRMED_PERMISSIONS);
      return binding;
    } catch {
      const mode = (value: ReturnType<typeof nativePermissionSettings>) => {
        const mode = permissionMode(value); return mode === 'custom' || mode === null ? 'unknown' : mode;
      };
      try { this.emit('permissionDiagnostic', { failureCategory,
        expectedPermissionMode: mode(expected), observedPermissionMode: mode(nativePermissionSettings(response)),
        sameThreadId: !!threadId && response?.thread?.id === threadId,
        sameProjectCwd: response?.cwd === cwd && response?.thread?.cwd === cwd,
        idleThreadReported: response?.thread?.status?.type === 'idle',
        responseFieldTypes: Object.fromEntries(['cwd', 'approvalPolicy', 'approvalsReviewer', 'sandbox', 'activePermissionProfile',
          'model', 'modelProvider', 'reasoningEffort', 'serviceTier', 'collaborationMode', 'thread'].map(field => [field, reportedType(response, field)])),
        threadFieldTypes: Object.fromEntries(['id', 'cwd', 'status'].map(field => [field, reportedType(response?.thread, field)])),
      }); } catch { /* Metadata logging cannot change rejection or native ownership. */ }
      if (this.rpc === rpc && this.records.includes(r) && r.threadId === threadId) { r.permissionsUnconfirmed = true; this.save(); }
      // This failed before input receipt/dispatch, including a timed-out metadata probe.
      throw new Error(UNCONFIRMED_PERMISSIONS);
    }
  }
  private async confirmedSettings(r: Entry, patch: Record<string, unknown>, dispatch: () => Promise<unknown>): Promise<void> {
    if (this.settingsWaiters.has(r.id)) throw new Error('A settings change is already pending');
    const previous = this.effectiveSettings.get(r.id);
    const invalidateUnconfirmed = () => {
      // A native notification received during this operation is authoritative,
      // even when it differs from the requested value or the RPC ACK is lost.
      // Keep that readback available without claiming the write succeeded.
      if (this.effectiveSettings.get(r.id) === previous) this.effectiveSettings.delete(r.id);
    };
    let rejectWait: (error: Error) => void = () => {};
    const confirmation = new Promise<NativeSettings>((resolve, reject) => {
      rejectWait = reject;
      const timer = setTimeout(() => { this.settingsWaiters.delete(r.id); invalidateUnconfirmed();
        reject(new Error('Codex has not confirmed these settings. Refresh before sending a message.')); }, 10000);
      this.settingsWaiters.set(r.id, { patch, resolve, reject, timer });
    });
    void confirmation.catch(() => {});
    try {
      await dispatch();
      const effective = await confirmation;
      if (!matchesNativeSettings(effective, patch)) {
        throw new Error('Codex applied different settings. Your computer or organization may restrict this option; refresh to see the effective settings.');
      }
    } catch (error) {
      const waiter = this.settingsWaiters.get(r.id);
      if (waiter) { clearTimeout(waiter.timer); this.settingsWaiters.delete(r.id); rejectWait(error as Error); }
      if ((error as { outcome?: string })?.outcome === 'uncertain') invalidateUnconfirmed();
      throw error;
    }
  }
  private acceptDesktop(method: string, p: any): boolean {
    const r = this.records.find(row => row.threadId === p.conversationId);
    return !!r && this.loaded.has(r.id) && this.runs.get(r.id)?.desktop !== true && (!p.hostId || p.hostId === 'local') && [
      'thread-owner-discovery', 'thread-follower-load-complete-history', 'thread-follower-update-thread-settings', 'thread-follower-start-turn', 'thread-follower-steer-turn', 'thread-follower-interrupt-turn',
      'thread-follower-command-approval-decision', 'thread-follower-file-approval-decision', 'thread-follower-permissions-request-approval-response', 'thread-follower-submit-user-input',
    ].includes(method);
  }
  private desktopRequest(method: string, p: any, sourceClientId?: string): Promise<any> {
    return this.updateAdmission.request(() => this.desktopRequestNow(method, p, sourceClientId));
  }
  private async desktopRequestNow(method: string, p: any, sourceClientId?: string): Promise<any> {
    const r = this.records.find(row => row.threadId === p.conversationId)!;
    const call = (method: string, params: object) => this.request({ type: 'req', id: randomUUID(), method, params: { sessionKey: r.id, ...params } });
    if (method === 'thread-owner-discovery') return { supportsUntrustedAppInput: false };
    if (method === 'thread-follower-load-complete-history') {
      if (!this.validDesktopFollower(sourceClientId)) throw new Error('Invalid Desktop follower');
      if (!this.addDesktopFollower(r.threadId!, sourceClientId)) throw new Error('Conversation is not owned here');
      return { revision: await this.publishDesktop(r.threadId!, true) };
    }
    if (method === 'thread-follower-update-thread-settings') {
      const settings = p.threadSettings;
      if (!settings || typeof settings !== 'object' || Array.isArray(settings)
        || Object.keys(settings).some(k => !['model', 'effort', 'collaborationMode', 'serviceTier', 'approvalPolicy', 'approvalsReviewer', 'sandboxPolicy', 'permissions'].includes(k))) throw new Error('Unsupported settings');
      if (Object.hasOwn(settings, 'serviceTier') && !hasServiceTier(settings)) throw new Error('Invalid speed setting');
      if (Object.hasOwn(settings, 'permissions') && (typeof settings.permissions !== 'string' || !settings.permissions.trim()
        || settings.permissions.length > 200 || Object.hasOwn(settings, 'sandboxPolicy'))) throw new Error('Unsupported permissions');
      if (p.activeTurnId != null) throw new Error('Active task settings must be changed on the owning computer');
      const condition = p.condition;
      if (condition != null && (typeof condition !== 'object' || Array.isArray(condition)
        || Object.keys(condition).some(k => !['ifEffortEquals', 'ifModelEquals'].includes(k))
        || !Object.hasOwn(condition, 'ifEffortEquals')
        || (condition.ifEffortEquals !== null && typeof condition.ifEffortEquals !== 'string')
        || (condition.ifModelEquals != null && typeof condition.ifModelEquals !== 'string'))) throw new Error('Unsupported settings condition');
      return this.serial(r, async () => {
        if (this.runs.has(r.id)) throw new Error('Task still running');
        if (condition != null) {
          const effective = this.effectiveSettings.get(r.id);
          if (!effective || effective.effort !== condition.ifEffortEquals
            || (condition.ifModelEquals != null && effective.model !== condition.ifModelEquals)) return { ok: true, applied: false };
        }
        await this.nativeSettings(r, settings); return { ok: true, applied: true };
      });
    }
    if (method === 'thread-follower-start-turn') {
      const request = p.turnStart?.request;
      if (!request || request.threadId !== r.threadId || !Array.isArray(request.input) || request.input.some((i: any) => i.type !== 'text') || (request.cwd && request.cwd !== (r.cwd ?? this.project))) throw new Error('Unsupported desktop turn');
      const overrides = Object.fromEntries(['model', 'effort', 'serviceTier', 'collaborationMode', 'approvalPolicy', 'approvalsReviewer', 'sandboxPolicy', 'permissions'].filter(k => Object.hasOwn(request, k)).map(k => [k, request[k]]));
      if (Object.hasOwn(overrides, 'permissions') && (typeof overrides.permissions !== 'string' || !overrides.permissions.trim()
        || overrides.permissions.length > 200 || Object.hasOwn(overrides, 'sandboxPolicy'))) throw new Error('Unsupported permissions');
      const text = request.input.map((i: any) => i.text ?? '').join('\n');
      const result = await this.prompt(r, { text, idempotencyKey: request.clientUserMessageId || randomUUID() }, overrides);
      const accepted = this.starts.get(result.runId);
      if (!accepted) throw new Error('Check the conversation before retrying this request');
      return { result: await accepted };
    }
    const run = this.runs.get(r.id);
    if (method === 'thread-follower-interrupt-turn' || method === 'thread-follower-steer-turn') {
      if (!run?.turnId || p.expectedTurnId !== run.turnId) throw new Error('The task has changed');
      if (method === 'thread-follower-interrupt-turn') { await call('chat.abort', { runId: run.id }); return { interruptedTurnId: run.turnId, ok: true }; }
      if (!Array.isArray(p.input) || p.input.some((i: any) => i.type !== 'text')) throw new Error('Unsupported guidance');
      return { result: await call('chat.steer', { runId: run.id, text: p.input.map((i: any) => i.text).join('\n') }) };
    }
    if (method === 'thread-follower-submit-user-input') {
      const group = [...this.questions.values()].find(g => g.entry === r && !g.desktop && g.wireId === p.requestId);
      if (!group) throw new Error('Question has already resolved');
      const answers = Object.fromEntries(Object.entries(p.response?.answers ?? {}).map(([id, value]: [string, any]) => [id, value?.answers]));
      return call('questions.respond', { questionId: group.pending.keys().next().value, answers });
    }
    const consent = [...this.approvals.values()].find(c => c.entry === r && !c.desktop && c.wireId === p.requestId);
    if (method === 'thread-follower-permissions-request-approval-response') {
      if (!consent?.permissions || p.response?.scope !== 'turn') throw new Error('Only the requested one-time permissions are supported');
      const granted = p.response.permissions;
      const denied = granted && typeof granted === 'object' && !Array.isArray(granted) && Object.keys(granted).length === 0;
      if (!denied && !isDeepStrictEqual(granted, consent.permissions)) throw new Error('Permission grants do not match this request');
      return call('approvals.resolve', { id: consent.approval.id, decision: denied ? 'deny' : 'allow-once' });
    }
    if (!consent || consent.permissions || !['accept', 'decline'].includes(p.decision)) throw new Error('Unsupported approval response');
    return call('approvals.resolve', { id: consent.approval.id, decision: p.decision === 'accept' ? 'allow-once' : 'deny' });
  }
  private validDesktopFollower(source: unknown): source is string {
    return typeof source === 'string' && source.length > 0 && source.length <= 256 && source.trim() === source;
  }
  private addDesktopFollower(id: string, source: string): boolean {
    const r = this.records.find(row => row.threadId === id);
    if (!r || !this.loaded.has(r.id) || this.runs.get(r.id)?.desktop) return false;
    const followers = this.desktopFollowers.get(id) ?? new Set<string>();
    if (!followers.has(source) && followers.size >= 128) throw new Error('Too many Desktop followers');
    followers.add(source); this.desktopFollowers.set(id, followers); return true;
  }
  private announceDesktopOwnership(r: Entry, rpc: CodexRpc, threadId: string): void {
    if (this.stopped || this.disconnected || this.rpc !== rpc || !this.records.includes(r)
      || r.threadId !== threadId || !this.loaded.has(r.id) || this.runs.get(r.id)?.desktop
      || this.desktopFollowers.has(threadId)) return;
    // A subscriber may have announced before this process acquired the native
    // writer. Ask existing followers to renew; this control does not load history.
    try { this.desktop?.broadcast('thread-stream-following-status-requested', { hostId: 'local', conversationId: threadId }); }
    catch { /* Subscription discovery cannot invalidate successful native acquisition. */ }
  }
  private retireDesktopFollowers(id?: string): void {
    if (id === undefined) {
      this.desktopFollowers.clear();
      for (const timer of this.publishTimers.values()) clearTimeout(timer);
      this.publishTimers.clear(); return;
    }
    this.desktopFollowers.delete(id);
    const timer = this.publishTimers.get(id); if (timer) clearTimeout(timer);
    this.publishTimers.delete(id);
  }
  private scheduleDesktop(r: Entry): void {
    if (!r.threadId || !this.desktopFollowers.has(r.threadId) || this.publishTimers.has(r.threadId)) return;
    const id = r.threadId;
    this.publishTimers.set(id, setTimeout(() => { this.publishTimers.delete(id); void this.publishDesktop(id).catch(() => {}); }, 500));
  }
  private invalidateDesktopHistory(r?: Entry): void {
    if (r) {
      if (r.threadId) this.desktopHistory.delete(r.threadId);
      this.desktopHistoryVersions.set(r, {});
    } else {
      this.desktopHistory.clear(); this.desktopHistoryVersions = new WeakMap();
    }
  }
  private publishing = new Map<string, { followers?: Set<string>; promise: Promise<number> }>();
  private publishDesktop(threadId: string, complete = false): Promise<number> {
    const followers = this.desktopFollowers.get(threadId);
    const currentMembership = () => !followers || this.desktopFollowers.get(threadId) === followers;
    const ensureMembership = () => { if (!currentMembership()) throw new Error('Desktop subscription changed; refresh this conversation'); };
    const existing = this.publishing.get(threadId);
    if (existing) {
      if (existing.followers !== followers) return existing.promise.catch(() => {}).then(() => {
        ensureMembership(); return this.publishDesktop(threadId, complete);
      });
      return complete ? existing.promise.then(() => { ensureMembership(); return this.publishDesktop(threadId, true); }) : existing.promise;
    }
    const work = (async () => {
      const r = this.records.find(row => row.threadId === threadId);
      if (!r || !this.loaded.has(r.id) || this.runs.get(r.id)?.desktop) throw new Error('Conversation is not owned here');
      const rpc = this.rpc, recordId = r.id, cwd = r.cwd ?? this.project;
      const ensureOwnership = () => {
        ensureMembership();
        if (this.stopped || this.disconnected || this.rpc !== rpc || !this.records.includes(r)
          || r.id !== recordId || r.threadId !== threadId || (r.cwd ?? this.project) !== cwd
          || !this.loaded.has(recordId) || this.runs.get(recordId)?.desktop) throw new Error('Conversation ownership changed');
      };
      // Native item/lifecycle changes retire a pending read, including when the
      // 500ms publication joined that same promise. Re-prepare at most once.
      for (let attempt = 0; attempt < 2; attempt += 1) {
        ensureOwnership();
        const version = this.desktopHistoryVersions.get(r) ?? {};
        this.desktopHistoryVersions.set(r, version);
        const changed = () => {
          if (this.desktopHistoryVersions.get(r) === version) return false;
          if (attempt === 0) return true;
          this.scheduleDesktop(r);
          throw new Error('Conversation changed while its history was loading; refresh the conversation');
        };
        let history = this.desktopHistory.get(threadId);
        if (!history || (complete && !history.complete)) {
          try { history = await loadDesktopHistory(rpc, threadId, cwd, complete); }
          catch (error) { ensureOwnership(); if (changed()) continue; throw error; }
          ensureOwnership();
          if (changed()) continue;
          this.desktopHistory.set(threadId, history);
        }
        // Settings and active items are projected after the final await, never
        // from a pre-read snapshot that a native notification already replaced.
        const settings = this.effectiveSettings.get(recordId);
        if (!settings) throw new Error('Native effective settings unavailable; refresh the conversation');
        const thread = { ...history.thread, turns: [...history.thread.turns] };
        const active = this.runs.get(recordId);
        if (active?.turnId) {
          const index = thread.turns.findIndex((turn: any) => turn.id === active.turnId);
          const old = index < 0 ? undefined : thread.turns[index];
          const items = new Map((old?.items ?? []).map((item: any) => [item.id, item]));
          let liveBytes = 0;
          for (const [id, item] of [...active.items].slice(-128)) {
            const size = Buffer.byteLength(JSON.stringify(item));
            if (size <= 256000 && liveBytes + size <= 1024 * 1024) { items.set(id, item); liveBytes += size; }
          }
          const turn = { ...old, id: active.turnId, status: 'inProgress', startedAt: active.started / 1000, itemsView: 'summary', items: [...items.values()] };
          if (index < 0) thread.turns.push(turn); else thread.turns[index] = turn;
        }
        const pendingIds = new Set([...this.approvals.values()].filter(c => c.entry === r).map(c => `${r.id}:${typeof c.wireId}:${c.wireId}`));
        for (const [id, group] of this.questions) if (group.entry === r) pendingIds.add(id);
        const requests = [...pendingIds].flatMap(id => this.rawRequests.has(id) ? [this.rawRequests.get(id)] : []);
        for (const id of this.rawRequests.keys()) if (id.startsWith(r.id + ':') && !pendingIds.has(id)) this.rawRequests.delete(id);
        const state = desktopState(thread, requests, settings, history.cursor);
        const revision = (this.publishedRevision.get(threadId) ?? 0) + 1;
        ensureOwnership();
        if (changed()) continue;
        this.desktop!.broadcast('thread-stream-state-changed', { hostId: 'local', conversationId: threadId, change: { type: 'snapshot', revision, conversationState: state } });
        this.publishedRevision.set(threadId, revision); return revision;
      }
      throw new Error('Conversation changed while its history was loading; refresh the conversation');
    })().finally(() => this.publishing.delete(threadId));
    this.publishing.set(threadId, { followers, promise: work }); return work;
  }
  // Only the synchronous projection of one list may reuse a filesystem
  // observation. Each row still owns its descriptor, and writes check anew.
  private projectDetails(path: string, batch?: Map<string, ProjectDescriptor>) {
    let descriptor = batch?.get(path);
    if (!descriptor) {
      descriptor = projectDescriptor(path);
      batch?.set(path, descriptor);
    }
    return { ...descriptor, name: this.projects.get(descriptor.id)?.name ?? descriptor.name };
  }
  private rememberProject(path: string): void {
    const project = projectDescriptor(canonicalProject(path));
    const saved = this.projects.get(project.id); this.projects.set(project.id, { ...project, name: saved?.name ?? project.name });
  }
  private metadataBaseline(): MetadataBaseline {
    return new Map(this.records.filter(r => r.threadId).map(r => [r, {
      threadId: r.threadId!, revision: this.metadataState.get(r)?.revision ?? 0,
      pending: this.metadataState.get(r)?.pending ?? false,
    }]));
  }
  private async changeMetadata<T>(r: Entry, operation: () => Promise<T>): Promise<T> {
    this.metadataState.set(r, { revision: (this.metadataState.get(r)?.revision ?? 0) + 1, pending: true });
    try { return await operation(); }
    finally { this.metadataState.set(r, { revision: (this.metadataState.get(r)?.revision ?? 0) + 1, pending: false }); }
  }
  private reconcileMetadata(found: Map<string, any>, archived: boolean, baseline: MetadataBaseline): void {
    const changed: Array<{ record: Entry; title: string; archived: boolean | undefined }> = [];
    for (const [r, before] of baseline) {
      const state = this.metadataState.get(r);
      if (before.pending || state?.pending || before.revision !== (state?.revision ?? 0)
        || r.threadId !== before.threadId || !this.records.includes(r)) {
        // A delayed pre-mutation page cannot reintroduce a deleted/reset native
        // row or compete with the newer locally confirmed management result.
        found.delete(`native:${before.threadId}`); continue;
      }
      const native = found.get(`native:${before.threadId}`);
      // Positive membership in an explicitly filtered native catalog establishes
      // archive state. Absence, a partial page or another project proves nothing.
      if (!native || native.id !== before.threadId || native.cwd !== (r.cwd ?? this.project)) continue;
      const title = typeof native.name === 'string' && native.name.trim() ? native.name.trim().slice(0, 200) : r.title;
      this.metadataState.set(r, { revision: before.revision + 1, pending: false });
      if (r.title === title && (r.archived === true) === archived) continue;
      changed.push({ record: r, title: r.title, archived: r.archived });
      r.title = title; r.archived = archived;
    }
    if (!changed.length) return;
    try { this.save(); }
    catch (error) {
      for (const previous of changed) { previous.record.title = previous.title; previous.record.archived = previous.archived; }
      throw error;
    }
    for (const { record } of changed) {
      this.invalidateDesktopHistory(record);
      this.update({ type: 'session_info_update', session: this.descriptor(record) });
    }
  }
  private verifyMissingArchives(): Promise<void> {
    if (this.archiveVerification) return this.archiveVerification;
    const baseline = new Map([...this.metadataBaseline()].filter(([r, before]) => !before.pending
      && !r.archived && !!r.activity && !this.runs.has(r.id) && this.missingActiveRecords.has(r) && !this.native.has(`native:${before.threadId}`)));
    if (!baseline.size) { this.missingArchiveProbe = undefined; return Promise.resolve(); }
    const signature = createHash('sha256').update(JSON.stringify([...baseline].map(([r, b]) => [b.threadId, r.cwd ?? this.project, b.revision]).sort())).digest('hex');
    if (this.missingArchiveProbe?.signature === signature && this.missingArchiveProbe.expiresAt > Date.now()) return Promise.resolve();
    const initialCursor = this.missingArchiveProbe?.signature === signature ? this.missingArchiveProbe.nextCursor : undefined;
    const work = (async () => {
      const cwds = [...new Set([...baseline.keys()].map(r => r.cwd ?? this.project))];
      const wanted = new Set([...baseline.values()].map(b => b.threadId));
      const found = new Map<string, any>(), cursors = new Set<string>(initialCursor ? [initialCursor] : []); let cursor = initialCursor;
      try {
        // One shared two-page budget across all missing projects, not per cwd.
        // ThreadList has no ID filter; only positive archived membership counts.
        for (let page = 0; page < 2; page += 1) {
          const result = await this.rpc.request('thread/list', { archived: true, cwd: cwds.length === 1 ? cwds[0] : cwds,
            limit: 100, modelProviders: [], sourceKinds: ['cli', 'vscode', 'appServer', 'exec', 'unknown'], sortKey: 'updated_at', useStateDbOnly: true,
            ...(cursor ? { cursor } : {}) });
          if (!Array.isArray(result.data)) throw new Error('Invalid archived conversation catalog');
          for (const thread of result.data) if (wanted.has(thread.id) && cwds.includes(thread.cwd)) found.set(`native:${thread.id}`, thread);
          cursor = result.nextCursor ?? undefined;
          if (!cursor || found.size === wanted.size) break;
          if (typeof cursor !== 'string' || cursors.has(cursor)) throw new Error('Invalid archive cursor');
          cursors.add(cursor);
        }
      } catch {
        // An unavailable/incomplete check keeps the existing metadata unknown;
        // it must neither hide a conversation nor make the active catalog fail.
        this.missingArchiveProbe = { signature, expiresAt: Date.now() + 30_000, nextCursor: initialCursor }; return;
      }
      this.reconcileMetadata(found, true, baseline);
      this.missingArchiveProbe = { signature, expiresAt: Date.now() + 30_000, nextCursor: cursor };
    })();
    this.archiveVerification = work;
    void work.finally(() => { if (this.archiveVerification === work) this.archiveVerification = undefined; }).catch(() => {});
    return work;
  }
  private discovery?: Promise<{ complete: boolean; entries: Map<string, any> }>;
  private discover(): Promise<{ complete: boolean; entries: Map<string, any> }> {
    if (this.discovery) return this.discovery;
    this.discovery = (async () => {
      const baseline = this.metadataBaseline(), read = ++this.listReads;
      const found = new Map<string, any>();
      let complete = true;
      const cursors = new Set<string>(); let cursor: string | undefined;
      if (this.options.device) for (const project of savedCodexProjects(this.options.env)) this.projects.set(project.id, project);
      do {
        const result = await this.rpc.request('thread/list', { ...(this.options.device ? {} : { cwd: this.project }), archived: false, limit: 100, modelProviders: [], sourceKinds: ['cli', 'vscode', 'appServer', 'exec', 'unknown'], sortKey: 'updated_at', useStateDbOnly: true, ...(cursor ? { cursor } : {}) });
        if (!Array.isArray(result.data)) throw new Error('Invalid Codex conversation catalog');
        const seenPaths = new Set<string>();
        for (const t of result.data) {
          if (!t || typeof t.cwd !== 'string' || typeof t.id !== 'string' || !ID.test(t.id)) { complete = false; continue; }
          if (this.options.device || t.cwd === this.project) {
            if (found.has(`native:${t.id}`)) complete = false;
            if (!seenPaths.has(t.cwd)) {
              this.rememberProject(t.cwd);
              seenPaths.add(t.cwd);
            }
            found.set(`native:${t.id}`, t);
          }
        }
        if (found.size > 10000) throw new Error('Codex catalog exceeds 10,000 conversations; use a project-scoped connection');
        cursor = result.nextCursor || undefined;
        if (cursor) { if (typeof cursor !== 'string' || cursors.has(cursor)) throw new Error('Invalid Codex catalog cursor'); cursors.add(cursor); }
      } while (cursor);
      if (complete) {
        this.reconcileMetadata(found, false, baseline);
        // Missing membership is useful only from an uninvalidated complete read.
        // It triggers a bounded positive check, never an archive inference.
        this.missingActiveRecords = new Set([...baseline].filter(([r, before]) => !before.pending
          && !this.metadataState.get(r)?.pending && before.revision === (this.metadataState.get(r)?.revision ?? 0)
          && r.threadId === before.threadId && this.records.includes(r) && !found.has(`native:${before.threadId}`)).map(([r]) => r));
        this.native = found;
      } else {
        this.missingActiveRecords.clear();
        for (const [r, before] of baseline) {
          const state = this.metadataState.get(r);
          if (before.pending || state?.pending || before.revision !== (state?.revision ?? 0)
            || r.threadId !== before.threadId || !this.records.includes(r)) found.delete(`native:${before.threadId}`);
          // An explicit reset/delete remains authoritative even if a later scan
          // is incomplete; retained lookups must not undo that known mutation.
          if (r.threadId !== before.threadId || !this.records.includes(r)) this.native.delete(`native:${before.threadId}`);
        }
        for (const [key, entry] of found) {
          if (this.native.has(key) || this.native.size < 10_000) this.native.set(key, entry);
          else found.delete(key);
        }
      }
      for (const [id, before] of this.changedSinceList) if (before < read && found.has(`native:${id}`)) this.changedSinceList.delete(id);
      return { complete, entries: found };
    })().finally(() => { this.discovery = undefined; });
    return this.discovery;
  }
  private async refreshNativePreviews(): Promise<void> {
    // Roster freshness needs the newest conversations, not a full-history scan of a large device catalog.
    const recent = [...this.native.entries()].sort((a, b) => (b[1].recencyAt ?? b[1].updatedAt ?? 0) - (a[1].recencyAt ?? a[1].updatedAt ?? 0)).slice(0, 12);
    for (let index = 0; index < recent.length; index += 3) await Promise.all(recent.slice(index, index + 3).map(async ([key, thread]) => {
      const version = `${thread.updatedAt ?? ''}:${thread.recencyAt ?? ''}`;
      const cached = this.nativePreviews.get(key);
      if (cached?.version === version && (!cached.failed || Date.now() - cached.checkedAt < 30_000)) return;
      try {
        // A preview needs only visible messages. Full turns can contain tens of MiB
        // of tool output and trip the stdio frame limit, taking health down with it.
        const page = await this.rpc.request('thread/turns/list', { threadId: thread.id, limit: 3, itemsView: 'summary', sortDirection: 'desc' });
        const turns = Array.isArray(page.data) ? [...page.data].reverse().map((turn: any) => ({ ...turn,
          items: Array.isArray(turn.items) ? turn.items.filter((item: any) => item.type !== 'plan') : [] })) : [];
        const messages = turns.flatMap((turn: any) => codexMessages([turn])
          .filter(message => message.role === 'user' || message.role === 'assistant')
          .map(message => message.role === 'assistant' && typeof turn.completedAt === 'number'
            ? { ...message, timestampMs: turn.completedAt * 1000 } : message));
        // Native plans are protocol items, not an assistant chat reply.
        const visible = lastVisiblePreview(messages);
        this.nativePreviews.set(key, { version, preview: visible?.preview, lastActivityAt: visible?.lastActivityAt ?? null, checkedAt: Date.now() });
      } catch {
        // Retry transient native errors after a short pause, without polling a broken thread on every roster refresh.
        this.nativePreviews.set(key, { version, preview: undefined, lastActivityAt: null, checkedAt: Date.now(), failed: true });
      }
    }));
    for (const key of this.nativePreviews.keys()) if (!this.native.has(key)) this.nativePreviews.delete(key);
  }
  private async desktopTurn(r: Entry, params: object): Promise<any> {
    try { this.desktop!.follow(r.threadId!); }
    catch (error) {
      // Subscription writes do not dispatch a prompt. A failure here cannot
      // turn a recorded but unsent input into an unknown native execution.
      throw new DesktopIpcError('rejected', error instanceof Error ? error.message : 'Codex could not observe this conversation. Refresh before sending again.');
    }
    const run = this.runs.get(r.id)!; run.desktop = true;
    try {
      const result = await this.desktop!.request('thread-follower-start-turn', { conversationId: r.threadId, turnStart: { request: params, context: { inheritThreadSettings: true } } });
      if (!result?.result?.turn?.id) throw new DesktopIpcError('uncertain', 'Desktop did not confirm a native turn identity');
      return result.result;
    } catch (error) {
      try {
        await this.assertReleasedNative(r, error, true);
        run.desktop = false;
        await this.thread(r, true);
        if (!this.effectiveSettings.has(r.id)) throw new DesktopIpcError('rejected', 'This Codex version cannot confirm safe conversation settings. Update Codex before continuing.');
      } catch (preparationError) {
        // The Desktop explicitly did not dispatch this prompt. A failed local
        // ownership/settings preparation must not leave it permanently running.
        // Only the subsequent turn/start can make prompt execution uncertain.
        if (error instanceof DesktopIpcError && (error.outcome === 'no-owner' || error.reason === 'broker-unavailable')) {
          throw new DesktopIpcError('rejected', preparationError instanceof Error ? preparationError.message : 'Codex could not prepare this conversation. Refresh before sending again.');
        }
        throw preparationError;
      }
      return this.rpc.request('turn/start', params);
    }
  }
  private async assertReleasedNative(r: Entry, error: unknown, allowAtomicResume = false): Promise<void> {
    const snapshot = this.desktop!.snapshots.get(r.threadId!);
    // CLI-only hosts and current Codex Desktop have no broker. Native versions
    // with the cross-process writer lock acquire it atomically in thread/resume
    // itself, for imported conversations as well as our own. A broker connect
    // failure is not no-owner evidence; it permits attempting that native
    // acquisition, never guessing ownership.
    const atomicResume = allowAtomicResume && error instanceof DesktopIpcError && error.reason === 'broker-unavailable'
      && (!r.native || hasNativeWriterLock(this.rpc.nativeVersion));
    if (!(error instanceof DesktopIpcError) || (error.outcome !== 'no-owner' && !atomicResume) || (snapshot?.fresh ? desktopTurns(snapshot.state) : []).some((t: any) => ['inProgress', 'running', 'active'].includes(t.status))) throw error;
    const metadata = await this.rpc.request('thread/read', { threadId: r.threadId, includeTurns: false });
    if (metadata.thread?.cwd !== (r.cwd ?? this.project)) throw new Error('Conversation belongs to another project');
    if (atomicResume && !hasNativeWriterLock(this.rpc.nativeVersion)) throw error;
    const latest = await this.rpc.request('thread/turns/list', { threadId: r.threadId, limit: 1, itemsView: 'summary', sortDirection: 'desc' });
    if (!Array.isArray(latest.data) || latest.data.some((t: any) => !['completed', 'interrupted', 'failed'].includes(t?.status))) throw new DesktopIpcError('uncertain', 'A native task may still be running. Continue it on your computer.');
  }
  private async assertArchivable(r: Entry): Promise<void> {
    if (this.runs.has(r.id)) throw new Error('Wait for this task to finish before archiving');
    if (!r.threadId) throw new Error('Conversation has no native identity');
    if (!this.loaded.has(r.id)) {
      try {
        await this.desktop!.request('thread-owner-discovery', { conversationId: r.threadId });
        const snapshot = this.desktop!.snapshots.get(r.threadId);
        if (!snapshot?.fresh || desktopTurns(snapshot.state).some((t: any) => !['completed', 'interrupted', 'failed'].includes(t.status))) {
          throw new DesktopIpcError('rejected', 'Check this conversation on your computer before archiving; its owner may have active work.');
        }
      } catch (error) { await this.assertReleasedNative(r, error); }
    }
    const metadata = await this.rpc.request('thread/read', { threadId: r.threadId, includeTurns: false });
    if (metadata.thread?.cwd !== (r.cwd ?? this.project) || metadata.thread?.status?.type === 'active') throw new Error('Conversation is unavailable or has active work');
  }
  private async nativeSettings(r: Entry, settings: Record<string, unknown>): Promise<void> {
    const permissionWrite = ['permissions', 'sandboxPolicy', 'approvalPolicy', 'approvalsReviewer'].some(key => Object.hasOwn(settings, key));
    const effective = this.effectiveSettings.get(r.id);
    const confirmPermissions = async () => {
      if (!permissionWrite) return;
      await this.confirmConfiguredPermissions(r, this.effectiveSettings.get(r.id), requestedPermissionSettings(effective, settings));
      if (this.rpc.nativeVersion === '0.160.0' && !r.native && this.loaded.has(r.id)
        && ['permissions', 'sandboxPolicy'].some(key => Object.hasOwn(settings, key))) { delete r.permissionsUnconfirmed; this.save(); }
    };
    // Cached explicit instructions cannot prove a null request has selected the
    // native preset. Accept preset normalization only after native dispatch.
    if (effective && matchesNativeSettings(effective, settings, false)) {
      await confirmPermissions();
      return;
    }
    if (!this.loaded.has(r.id)) {
      try {
        this.desktop!.follow(r.threadId!);
        await this.confirmedSettings(r, settings, async () => {
          const result = await this.desktop!.request('thread-follower-update-thread-settings', { conversationId: r.threadId, threadSettings: settings });
          if (result?.applied === false) throw new DesktopIpcError('rejected', 'The native owner did not apply the settings. Refresh and try again.');
        });
        return;
      } catch (error) {
        await this.assertReleasedNative(r, error, true);
        await this.thread(r, true, typeof settings.permissions === 'string' ? settings : undefined);
      }
    }
    const current = this.effectiveSettings.get(r.id);
    if (current && matchesNativeSettings(current, settings, false)) {
      await confirmPermissions();
      return;
    }
    await this.confirmedSettings(r, settings, () => this.rpc.request('thread/settings/update', { threadId: r.threadId, ...settings }));
    await confirmPermissions();
    this.scheduleDesktop(r);
  }
  /**
   * Desktop item clocks: Codex Desktop's native lifecycle maps first, then this
   * Bridge's sighting of a new item or a settling call after the run's first
   * snapshot. Items of that caught-up snapshot, and clocks evicted from the
   * bounded map, are never re-dated by a later sighting.
   */
  private desktopItemClock(run: Run, turn: any, item: any, seen: { first: boolean; settled: boolean; wasSettled: boolean }): CodexItemClock {
    const clocks = run.itemClocks ??= new Map();
    const known = clocks.get(item.id), native = codexDesktopItemClock(turn, item);
    const startedAtMs = native?.startedAtMs ?? known?.startedAtMs ?? (seen.first && run.observed ? Date.now() : undefined);
    const completedAtMs = native?.completedAtMs ?? known?.completedAtMs
      ?? (seen.settled && run.observed && (seen.first || !seen.wasSettled) ? Math.max(Date.now(), startedAtMs ?? 0) : undefined);
    const clock = codexItemClock(startedAtMs, completedAtMs) ?? codexItemClock(startedAtMs) ?? {};
    // Only dated items take a slot, so re-reading a long turn never churns the map.
    if (clock.startedAtMs !== undefined || clock.completedAtMs !== undefined) {
      if (!known && clocks.size >= 512) clocks.delete(clocks.keys().next().value!);
      clocks.set(item.id, clock);
    }
    return clock;
  }
  private projectDesktopItems(r: Entry, run: Run, items: any[], turn?: any): void {
    const identity = { turnId: run.turnId, inputMessageId: run.inputMessageId, inputMessageKey: run.inputMessageKey };
    const messages: string[] = [];
    // Phone text after a tool is one tail dated by its first paragraph.
    let tailClock: number | undefined, tailOpen = false;
    const publishText = (beforeTool = false) => {
      const text = messages.join('\n\n').slice(-128000);
      // An earlier tool can appear after this follower already saw later text.
      // Its boundary must not replay a shorter prefix as a new live paragraph.
      if (beforeTool && (text === '' || run.text.startsWith(text + '\n\n'))) return;
      if (text !== run.text) { run.text = text; this.update({ type: 'agent_message_chunk', sessionKey: r.id, runId: run.id, ...identity, text, textMode: 'snapshot',
        ...(tailClock !== undefined ? { timestampMs: tailClock } : {}) }); }
    };
    for (const item of items) {
      if (typeof item.id !== 'string') continue;
      const old = run.items.get(item.id); run.items.set(item.id, item); this.items.set(item.id, item);
      if (['agentMessage', 'assistantMessage'].includes(item.type)) {
        const clock = this.desktopItemClock(run, turn, item, { first: !old, settled: false, wasSettled: false });
        messages.push(String(item.text ?? item.message ?? ''));
        if (!tailOpen) { tailOpen = true; tailClock = clock.startedAtMs; }
        continue;
      }
      const tool = codexTool(item); if (!tool) continue;
      const previousTool = old && codexTool(old);
      const settled = (status?: string) => status === 'success' || status === 'error';
      const timing = codexToolTiming(item, tool.status, this.desktopItemClock(run, turn, item,
        { first: !old, settled: settled(tool.status), wasSettled: settled(previousTool?.status) }));
      if (!old) {
        // Mobile commits the current text at a new tool boundary. Replaying
        // a caught-up snapshot must publish only the preceding words first.
        publishText(true);
        this.update({ type: 'tool_call', sessionKey: r.id, runId: run.id, ...identity, toolCallId: item.id, title: tool.name, rawInput: tool.input, status: tool.status,
          ...(timing.startedAtMs !== undefined ? { startedAtMs: timing.startedAtMs } : {}) });
      }
      tailOpen = false; tailClock = undefined;
      // Match history's projected state and output. Initial unknown updates
      // also correct older clients that ignore tool_call's additive status.
      if ((tool.status !== 'running' || previousTool) && (!previousTool || previousTool.status !== tool.status || previousTool.output !== tool.output)) this.update({ type: 'tool_call_update', sessionKey: r.id, runId: run.id, ...identity, toolCallId: item.id, status: tool.status, rawOutput: tool.output, ...timing });
    }
    publishText();
    // Map insertion order reflects first sighting, not native position: an
    // expanded snapshot can reveal the original input after we saw its tail.
    // Keep that authoritative order for subsequent paged-history overlays.
    run.items = new Map(mergeCodexLiveItems(items.filter(item => typeof item.id === 'string'), run.items)
      .map(item => [item.id, item]));
    run.textClock = tailClock; run.observed = true;
  }
  private desktopSnapshot(threadId: string, snapshot: DesktopSnapshot): void {
    const r = this.records.find(e => e.threadId === threadId);
    // Once our App Server owns this thread, its notifications are the only
    // effective-state authority. Delayed Desktop echoes cannot replace it.
    if (this.stopped || !r || !snapshot.fresh || this.loaded.has(r.id)) return;
    const settings = nativeSettings(snapshot.state.latestThreadSettings);
    if (settings) this.rememberSettings(r, settings);
    r.model = snapshot.state.latestModel ?? r.model; r.effort = snapshot.state.latestReasoningEffort ?? r.effort; r.provider = snapshot.state.modelProvider ?? r.provider;
    if (hasServiceTier(snapshot.state.latestThreadSettings)) r.serviceTier = snapshot.state.latestThreadSettings.serviceTier;
    const turns = desktopTurns(snapshot.state);
    const active = turns.filter((t: any) => ['inProgress', 'running', 'active'].includes(t.status));
    // Parallel active turns require an explicit native target; never guess one.
    if (active.length > 1) { this.update({ type: 'error', sessionKey: r.id, code: 'unsupported', message: 'This conversation has parallel active tasks. Choose the task in Codex Desktop.' }); return; }
    const turn = active[0];
    const terminalFor = (turnId: string) => turns.find((t: any) => (t.turnId ?? t.id) === turnId && ['completed', 'interrupted', 'failed'].includes(t.status));
    const finishDesktopTurn = (run: Run, terminal: any) => {
      if (Array.isArray(terminal.items) && terminal.items.length) this.projectDesktopItems(r, run, terminal.items, terminal);
      run.final = run.text;
      this.finish(r, terminal.status === 'interrupted' ? 'cancelled' : terminal.status === 'failed' ? 'error' : 'end_turn', terminal);
    };
    let run = this.runs.get(r.id);
    if (run && !run.desktop) return; // An idle desktop echo cannot take a local writer.
    if (turn) {
      const turnId = turn.turnId ?? turn.id;
      if (typeof turnId !== 'string' || !turnId) return;
      if (run?.turnId && run.turnId !== turnId) {
        const terminal = terminalFor(run.turnId);
        if (!terminal) {
          this.update({ type: 'error', sessionKey: r.id, code: 'unsupported', message: 'The previous task outcome is unconfirmed. Check this conversation in Codex Desktop.' });
          return;
        }
        finishDesktopTurn(run, terminal);
        run = undefined;
      }
      if (!run) { run = { id: `desktop:${turnId}`, desktop: true, turnId, text: '', started: codexItemTimestamp(turn.turnStartedAtMs) ?? Date.now(), items: new Map() }; this.runs.set(r.id, run); this.update({ type: 'run_started', sessionKey: r.id, runId: run.id }); }
      if (run.turnId !== turnId) { run.inputMessageId = undefined; run.inputMessageKey = undefined; }
      run.turnId = turnId;
      const items = Array.isArray(turn.items) ? turn.items : [];
      const completeItems = turn.itemsView === 'full' || turn.itemsPagination?.hasLoadedOldest === true;
      const originalInput = completeItems && items.find((item: any) => item.type === 'userMessage');
      if (!run.inputMessageId && typeof originalInput?.id === 'string' && originalInput.id.length > 0 && originalInput.id.length <= 256) {
        run.inputMessageId = originalInput.id;
        if (typeof originalInput.clientId === 'string' && Object.hasOwn(r.keys, originalInput.clientId) && r.keys[originalInput.clientId].runId === run.id) run.inputMessageKey = originalInput.clientId;
        this.update({ type: 'run_started', sessionKey: r.id, runId: run.id, turnId, inputMessageId: run.inputMessageId, inputMessageKey: run.inputMessageKey });
      }
      this.projectDesktopItems(r, run, items, turn);
    } else if (run?.turnId) {
      const terminal = terminalFor(run.turnId);
      if (terminal) finishDesktopTurn(run, terminal);
    }
    const pending = snapshot.state.requests.filter((q: any) => q.completed !== true);
    for (const [id, consent] of this.approvals) if (consent.desktop && consent.entry === r && !pending.some((q: any) => q.id === consent.wireId)) { this.approvals.delete(id); this.update({ type: 'approval_resolved', approvalId: id, decision: 'expired' }); }
    for (const [id, group] of this.questions) if (group.desktop && group.entry === r && !pending.some((q: any) => q.id === group.wireId)) { this.questions.delete(id); for (const key of group.pending.keys()) this.update({ type: 'question_resolved', sessionKey: r.id, questionId: key }); }
    for (const request of pending) {
      if ([...this.approvals.values()].some(c => c.desktop && c.entry === r && c.wireId === request.id) || this.questions.has(`${r.id}:${typeof request.id}:${request.id}`)) continue;
      try { this.interaction({ ...request, params: { ...request.params, threadId, turnId: request.params?.turnId ?? turn?.turnId ?? turn?.id } }, true); }
      catch { this.update({ type: 'error', sessionKey: r.id, code: 'unsupported', message: 'Answer this request in Codex Desktop; its format is not supported on mobile.' }); }
    }
    this.update({ type: 'session_info_update', session: this.descriptor(r) });
  }
  private get indexPath(): string { return join(this.options.directory, 'sessions.json'); }
  private save(): void {
    const data = JSON.stringify({ project: this.project, sessions: this.records });
    if (Buffer.byteLength(data) > 8 * 1024 * 1024) throw new Error('Codex session index limit reached');
    writeFileSync(this.indexPath + '.pending', data, { mode: 0o600 }); renameSync(this.indexPath + '.pending', this.indexPath);
  }
  private create(title = '', cwd = this.project): Entry {
    this.makeRoom('Project session limit reached');
    const record: Entry = { cwd, id: randomUUID(), title: title.slice(0, 200), created: Date.now(), keys: {} };
    this.records.push(record); this.save(); return record;
  }
  /** Refuses when the index is full, unless `maxRecords` allows forgetting a conversation that was only opened: it stays listed and returns under the same key. */
  private makeRoom(refusal: string): void {
    if (this.records.length < (this.options.maxRecords ?? MAX_RECORDS)) return;
    const spare = this.options.maxRecords === undefined ? [] : this.records.filter(r => r.native && this.native.has(r.id)
      && !Object.keys(r.keys).length && !r.queueReceipts && !r.speedPreference && !r.permissionsUnconfirmed
      && !this.loaded.has(r.id) && !this.runs.has(r.id) && !this.queues.has(r.id) && !this.externalWatches.has(r.threadId!)
      // Without its record, a conversation this process may still have loaded would never be left again.
      && !this.threadOwners.has(r.threadId));
    if (!spare.length) throw new Error(refusal);
    const oldest = spare.reduce((a, b) => (b.activity ?? b.created) < (a.activity ?? a.created) ? b : a);
    this.records = this.records.filter(r => r !== oldest);
    this.heldElsewhere.delete(oldest.id); this.heldApps.delete(oldest.id); this.heldProbes.delete(oldest.id); this.queueProbes.delete(oldest);
  }
  private record(key: unknown): Entry {
    let record = this.records.find(r => r.id === key);
    const native = this.native.get(String(key)) ?? this.archivedNative.get(String(key));
    if (!record && native && this.options.device) {
      record = { id: String(key), archived: this.archivedNative.has(String(key)), threadId: native.id, native: true, cwd: native.cwd, title: native.name || native.preview?.slice(0, 80) || '', created: native.createdAt * 1000 || Date.now(), activity: native.updatedAt * 1000 || Date.now(), model: modelName(native.model), provider: native.modelProvider, keys: {} };
      this.makeRoom('Conversation index limit reached');
      this.desktop?.follow(native.id);
      this.records.push(record);
      try { this.save(); } catch (error) { this.records.pop(); throw error; }
    }
    if (!record) throw new Error('This session is read-only. Create a branch to continue.');
    return record;
  }
  private serial<T>(record: Entry, fn: () => Promise<T>): Promise<T> {
    const next = (this.queues.get(record.id) ?? Promise.resolve()).catch(() => {}).then(async () => {
      if (this.disconnected && !this.stopped) await this.recover();
      if (this.stopped || this.disconnected) throw new Error('Codex Bridge is unavailable. Restart it on your computer.');
      this.record(record.id); return fn();
    });
    this.queues.set(record.id, next);
    void next.finally(() => { if (this.queues.get(record.id) === next) this.queues.delete(record.id); }).catch(() => {});
    return next;
  }
  private readonly artifacts = new DeliveredArtifacts();
  private readonly attention = new InteractionAttention();
  private update(update: SessionUpdate): void {
    if (update.type === 'run_finished') { const key = update.sessionKey; update = this.artifacts.final(update, [this.records.find(row => row.id === key)?.cwd ?? this.native.get(key)?.cwd ?? this.project]); }
    const patch = this.attention.accept(update);
    if (update.type === 'run_started') {
      const record = this.records.find(row => row.id === update.sessionKey);
      if (record) this.emit('update', { type: 'session_info_update', session: this.descriptor(record) });
    }
    this.emit('update', update);
    if (patch) this.emit('update', patch);
  }
  private descriptor(r: Entry, batch?: Map<string, ProjectDescriptor>): SessionDescriptor {
    const active = this.runs.has(r.id), held = r.native && this.heldElsewhere.has(r.id);
    const holder = held && this.heldApps.get(r.id)?.app.name;
    return {
      connectionId: '', agentId: 'codex', key: r.id, kind: 'direct', title: r.title || basename(r.cwd ?? this.project),
      updatedAt: r.activity ?? r.created, lastActivityAt: r.activity ?? null, preview: r.preview, model: modelName(r.model),
      modelProvider: r.provider, sessionId: r.threadId, hasActiveRun: active, attention: this.attention.get(r.id),
      project: this.options.device ? this.projectDetails(r.cwd ?? this.project, batch) : undefined,
      canContinue: r.native ? !!this.options.device && !held : undefined,
      ...(held ? { continuationBlockedReason: 'in_use' as const } : {}),
      ...(held && this.queueProbes.get(r)?.ready && this.queueEligible(r) ? { canQueue: true } : {}),
      ...(holder ? { continuationHolderApp: holder } : {}),
      source: r.native ? 'native' : 'bridge', archived: r.archived === true,
      allowedActions: { rename: true, reset: !r.native && !active, delete: !r.native && !active, pin: true, archive: !!r.threadId },
    };
  }
  private async thread(r: Entry, released = false, permissionSelection?: Record<string, unknown>): Promise<void> {
    if (r.permissionsUnconfirmed && !permissionSelection) throw new Error('Codex did not restore the conversation permissions. Select and confirm permissions before sending.');
    if (this.loaded.has(r.id)) return;
    const rpc = this.rpc;
    const resume = !!r.threadId && !!r.activity;
    const requestedEffort = resume ? undefined : r.effort;
    const requestedSpeed = resume ? undefined : r.speedPreference;
    // Every persisted ID can acquire another owner after a Bridge restart, including our own creations.
    if (resume && !released) {
      try { await this.desktop!.request('thread-owner-discovery', { conversationId: r.threadId });
        throw new DesktopIpcError('rejected', 'This conversation is owned by Codex Desktop. Refresh it before changing settings.');
      } catch (error) { await this.assertReleasedNative(r, error, true); }
    }
    if (this.runs.get(r.id)?.desktop) throw new Error('This task is controlled by Codex Desktop');
    let speed: Record<string, unknown> = {};
    let restoredPermissions: { resume: Record<string, unknown>; expected: Record<string, unknown> } | undefined;
    if (resume) {
      const metadata = await this.rpc.request('thread/read', { threadId: r.threadId, includeTurns: false });
      if (metadata.thread?.id !== r.threadId || metadata.thread?.cwd !== (r.cwd ?? this.project)) throw new Error('Conversation belongs to another project');
      const persisted = await nativeResumeSpeed(metadata.thread, this.options.env);
      if (persisted.kind === 'unknown' && persisted.needsNewerNode) throw new Error('This older conversation is stored compressed. Update Node.js on your computer to 22.15 or later, restart Clawket there, then send again.');
      if (persisted.kind === 'unknown') throw new Error('The previous speed setting cannot be verified safely. Open this conversation on your computer before continuing.');
      if (persisted.kind === 'native') {
        speed = { serviceTier: persisted.serviceTier };
        // Anonymous permissions restored here are compared with native's answer below, before anything is sent.
        if (!permissionSelection && (!persisted.permissions || (persisted.permissions.anonymous && !hasNativeWriterLock(this.rpc.nativeVersion)))) {
          r.permissionsUnconfirmed = true; this.save();
          throw new Error('The previous conversation permissions cannot be verified safely. Select and confirm permissions before sending.');
        }
        restoredPermissions = persisted.permissions;
      }
      else if (!r.native && r.speedPreference && r.speedPreference.provider === metadata.thread.modelProvider) {
        speed = { serviceTier: r.speedPreference.serviceTier };
      }
    }
    if (permissionSelection) restoredPermissions = { resume: permissionSelection, expected: permissionSelection };
    // Codex refuses a second writer only from some versions on; between Clawket's own processes none may load it twice.
    if (resume && !this.threadOwners.claim(r.threadId!, hasNativeWriterLock(rpc.nativeVersion))) throw new CodexRpcError(EXTERNAL_BUSY, 'rejected', 'native_writer_busy');
    // Audited cold resume drops service tier and anonymous permission profiles.
    // Restore fresh native evidence, never an old Bridge permission preference.
    const expectedPermissions = restoredPermissions?.expected ?? (!resume ? PERMISSIONS : undefined);
    const requiredConfirmation = r.permissionsUnconfirmed === true;
    if (expectedPermissions) { r.permissionsUnconfirmed = true; this.save(); }
    let result: any;
    try {
      result = await this.rpc.request(resume ? 'thread/resume' : 'thread/start', {
        cwd: r.cwd ?? this.project, ...(resume ? { threadId: r.threadId, excludeTurns: true } : { ...PERMISSIONS, ...(r.model ? { model: r.model } : {}) }),
        ...speed,
        ...restoredPermissions?.resume,
      });
    } catch (error) {
      // Native refused before loading the conversation, so no setting changed: drop
      // the guard this attempt raised. Another process holding the conversation is
      // that refusal, never a permissions question. Unknown outcomes keep the guard.
      if (error instanceof CodexRpcError && error.outcome === 'rejected') {
        if (expectedPermissions && !requiredConfirmation && r.permissionsUnconfirmed) { delete r.permissionsUnconfirmed; this.save(); }
        if (resume && this.rpc === rpc && error.code === 'native_writer_busy') this.setHeld(r, true, error.matchesRequestedWriter);
        else if (resume) this.retireQueue(r);
      }
      // After an unknown outcome native may have loaded it, so this process stays its owner while that App Server lives.
      if (resume && !(error instanceof CodexRpcError && error.outcome === 'uncertain')) this.threadOwners.release(r.threadId);
      else if (resume && this.rpc === rpc && !this.disconnected) this.threadOwners.loaded(r.threadId!, hasNativeWriterLock(rpc.nativeVersion));
      throw error;
    }
    if (!ID.test(result.thread?.id) || result.thread.cwd !== (r.cwd ?? this.project)) throw new Error('Codex returned a different project');
    r.threadId = result.thread.id; r.model = result.model ?? result.thread.model; r.provider = result.modelProvider ?? result.thread.modelProvider;
    r.effort = result.reasoningEffort ?? undefined;
    if (hasServiceTier(result)) r.serviceTier = result.serviceTier;
    this.loaded.add(r.id); this.threadOwners.loaded(result.thread.id, hasNativeWriterLock(rpc.nativeVersion));
    this.save(); this.armWriterRelease(r, OPENED_WRITER_RELEASE_MS); this.setHeld(r, false);
    // 0.153.3 cold resume initializes normal collaboration mode in native core. Newer native
    // responses expose it explicitly; unknown shapes cannot publish an invented Desktop state.
    const effective = nativeSettings(result, true, !resume || this.rpc.nativeVersion === '0.153.3');
    if (effective) this.rememberSettings(r, effective);
    if (expectedPermissions && (!effective || !matchesNativeSettings(effective, expectedPermissions))) {
      r.permissionsUnconfirmed = true; this.save();
      throw new Error('Codex did not restore the conversation permissions. Select and confirm permissions before sending.');
    }
    if (expectedPermissions && !requiredConfirmation) { delete r.permissionsUnconfirmed; this.save(); }
    if (effective && requestedEffort && requestedEffort !== effective.effort) await this.nativeSettings(r, { effort: requestedEffort });
    if (effective && requestedSpeed?.provider === effective.modelProvider && requestedSpeed.serviceTier !== effective.serviceTier) {
      await this.nativeSettings(r, { serviceTier: requestedSpeed.serviceTier });
    }
    if (!resume && rpc.nativeVersion === '0.160.0' && this.rpc === rpc && !this.stopped && !this.disconnected
      && !r.native && this.records.includes(r) && this.loaded.has(r.id) && r.threadId === result.thread.id
      && (r.cwd ?? this.project) === result.thread.cwd && this.effectiveSettings.has(r.id)) {
      this.freshThreads.set(r, { rpc, recordId: r.id, threadId: result.thread.id, cwd: result.thread.cwd });
    }
    this.announceDesktopOwnership(r, rpc, result.thread.id);
  }
  private async refreshModels(): Promise<any[]> {
    const models = new Map<string, any>();
    const cursors = new Set<string>();
    let cursor: string | undefined;
    for (let page = 0; page < 20; page++) {
      const result = await this.rpc.request('model/list', { limit: 100, includeHidden: false, ...(cursor ? { cursor } : {}) });
      if (!Array.isArray(result?.data) || result.data.some((m: any) => !m || typeof m.model !== 'string' || !m.model.trim())) throw new Error('Invalid Codex model catalog');
      for (const model of result.data) if (!model.hidden) models.set(model.model, model);
      if (models.size > 2000) throw new Error('Codex model catalog is too large');
      if (result.nextCursor == null) {
        this.catalog = [...models.values()];
        return this.catalog;
      }
      if (typeof result.nextCursor !== 'string' || !result.nextCursor || cursors.has(result.nextCursor)) throw new Error('Invalid Codex model catalog cursor');
      cursor = result.nextCursor;
      cursors.add(result.nextCursor);
    }
    throw new Error('Codex model catalog pagination did not finish');
  }
  /** In-process catalog. Partial scans must not drop rows from the engine's last complete list. */
  engineSessions(): Promise<SessionDescriptor[]> { return this.readNative(() => this.listSessions(true)); }

  private async listSessions(strict = false): Promise<SessionDescriptor[]> {
    const discovered = await this.discover();
    if (strict && !discovered.complete) throw new Error('Codex conversation catalog could not be refreshed completely');
    await this.verifyMissingArchives();
    await this.refreshNativePreviews();
    const elsewhere = await this.runningElsewhere();
    const marked = (row: SessionDescriptor): SessionDescriptor => row.sessionId && !row.hasActiveRun && elsewhere.has(row.sessionId) ? { ...row, hasActiveRun: true } : row;
    const origin = (originator: unknown) => { const nativeOrigin = codexNativeOrigin(originator); return nativeOrigin ? { nativeOrigin } : {}; };
    const indexed = new Set(this.records.map(r => r.threadId));
    const batch = new Map<string, ProjectDescriptor>();
    return [...this.records.filter(r => !r.archived).map((r): SessionDescriptor => {
      const native = r.threadId ? this.nativePreviews.get(`native:${r.threadId}`) : undefined;
      // An imported conversation keeps the label of the client it began in.
      const started = r.native && r.threadId ? origin(discovered.entries.get(`native:${r.threadId}`)?.originator) : {};
      return { ...(native && !this.runs.has(r.id) && (r.preview === undefined || (r.native && !Object.keys(r.keys).length) || (native.lastActivityAt ?? 0) > (r.activity ?? 0))
        ? { ...this.descriptor(r, batch), preview: native.preview, lastActivityAt: native.lastActivityAt,
          updatedAt: Math.max(r.activity ?? r.created, native.lastActivityAt ?? 0) } : this.descriptor(r, batch)), ...started };
    }), ...[...discovered.entries].filter(([, t]) => !indexed.has(t.id)).map(([key, t]): SessionDescriptor => {
      const visible = this.nativePreviews.get(key);
      return { connectionId: '', agentId: 'codex', key, kind: 'direct', title: t.name || t.preview?.slice(0, 80) || basename(t.cwd), updatedAt: t.updatedAt * 1000, lastActivityAt: visible?.lastActivityAt ?? (t.recencyAt ?? t.updatedAt) * 1000, preview: visible?.preview, model: modelName(t.model), modelProvider: t.modelProvider, hasActiveRun: t.status?.type === 'active', project: this.options.device ? this.projectDetails(t.cwd, batch) : undefined, canContinue: this.options.device === true, source: 'native', sessionId: t.id, allowedActions: { rename: this.options.device === true, reset: false, delete: false, pin: true, archive: this.options.device === true }, ...origin(t.originator) };
    })].map(marked);
  }
  /**
   * Conversations a turn is running in on the computer right now, for the list.
   * The native writer-lock files name what some process holds; of those, an
   * unfinished turn started within twelve hours counts as running. A lock file
   * can outlive a crashed process, so a conversation the observer found
   * unheld is left out. Read-only, at most eight conversations a list.
   */
  private async runningElsewhere(): Promise<Set<string>> {
    const running = new Set<string>();
    if (this.desktop?.ready || !hasNativeWriterLock(this.rpc.nativeVersion)) return running;
    let held: string[];
    try { held = readdirSync(this.lockDirectory); }
    catch { return running; }
    const rpc = this.rpc, now = Date.now() / 1000;
    for (const name of held.slice(0, 64)) {
      if (running.size >= 8) break;
      const threadId = name.endsWith('.lock') ? name.slice(0, -5) : '';
      if (!ID.test(threadId)) continue;
      const r = this.records.find(row => row.threadId === threadId);
      if ((r && (this.loaded.has(r.id) || (this.runs.has(r.id) && !this.runs.get(r.id)!.external))) || this.externalWatches.get(threadId)?.held === false) continue;
      try {
        const latest = (await rpc.request('thread/turns/list', { threadId, limit: 1, itemsView: 'summary', sortDirection: 'desc' })).data?.[0];
        if (latest?.status === 'interrupted' && latest.completedAt == null && Number.isFinite(latest.startedAt) && now - latest.startedAt < 12 * 3600) running.add(threadId);
      } catch { /* Unreadable here: not shown as running. */ }
    }
    return running;
  }
  async health(): Promise<object> {
    try { return await this.healthNow(); }
    catch (error) {
      // A failed phone handshake leaves no other trace on this computer. One line a minute.
      if (!this.stopped && Date.now() - this.healthFailureAt >= 60_000) { this.healthFailureAt = Date.now(); this.emit('diagnostic', { reason: 'health_failed', pendingCount: 0 }); }
      throw error;
    }
  }
  private async healthNow(): Promise<object> {
    if (this.stopped) throw new Error('Codex process is unavailable. Restart the Bridge.');
    await this.recover();
    const catalog = this.catalog.length ? this.catalog : await this.refreshModels();
    const account = await this.readAccount();
    return { backend: 'codex', ...(this.options.bridgeVersion ? { bridgeVersion: this.options.bridgeVersion } : {}), ...remoteUpdateHealth(this.options.remoteUpdate), ...upgradeHealth(this.options.linkUpgrade), sessionActivity: 1, profileVersion: 1, sessionCatalogSync: 1, sessionCatalogPageIndex: 1, artifacts: true, ...(this.holderReleaseAvailable ? { sessionHolderRelease: 1 } : {}), ...(this.queueAvailable ? { sessionQueue: 1 } : {}), modelReady: !!account && (account.requiresOpenaiAuth !== true || !!account.account), model: catalog.find(m => m.isDefault)?.model ?? '', vision: true, project: basename(this.project), projects: !!this.options.device, fastMode: true, sessionPermissions: true, sessionArchive: true, promptStatus: true, desktopConnected: this.desktop?.ready === true };
  }
  /**
   * A long-lived App Server keeps the login it started with. After the user
   * signs in again on the computer, its account read is rejected until the
   * process restarts, although conversations and history stay readable. That is
   * an authentication state: it must not fail every phone handshake.
   */
  private async readAccount(): Promise<any | undefined> {
    const rpc = this.rpc;
    try { return await rpc.request('account/read', { refreshToken: false }); }
    catch (error) {
      if (!(error instanceof CodexRpcError) || error.outcome !== 'rejected') throw error;
      if (!this.accountRecycle) {
        if (this.rpc !== rpc) return this.rpc.request('account/read', { refreshToken: false });
        this.emit('diagnostic', { reason: 'account_read_rejected', pendingCount: 0 });
        // Only an idle owned child is replaced, at most once per ten minutes: a
        // rejected read never interrupts a task or its pending start.
        const idle = !this.runs.size && !this.pendingStarts.size && !this.settingsWaiters.size;
        if (this.stopped || !idle || Date.now() - this.accountRecycleAt < 600_000) return undefined;
        this.accountRecycleAt = Date.now();
        this.accountRecycle = (async () => {
          this.emit('diagnostic', { reason: 'account_recycle', pendingCount: 0 });
          await rpc.stop();
          this.nextRecoveryAt = 0;
          await this.recover();
        })().finally(() => { this.accountRecycle = undefined; });
      }
      await this.accountRecycle;
      try { return await this.rpc.request('account/read', { refreshToken: false }); }
      catch (retryError) {
        if (retryError instanceof CodexRpcError && retryError.outcome === 'rejected') return undefined;
        throw retryError;
      }
    }
  }
  async request(frame: CodexRequest): Promise<unknown> {
    return this.updateAdmission.request(() => this.requestNow(frame));
  }
  private async requestNow(frame: CodexRequest): Promise<unknown> {
    const result = await this.dispatch(frame);
    if (['sessions.create', 'sessions.rename', 'sessions.reset', 'sessions.delete', 'sessions.archive'].includes(frame.method)) this.catalogSync.invalidate();
    return result;
  }
  private async dispatch(frame: CodexRequest): Promise<unknown> {
    if (frame.type !== 'req' || typeof frame.id !== 'string' || frame.id.length > 200 || !frame.id || typeof frame.method !== 'string' || (frame.params !== undefined && (!frame.params || typeof frame.params !== 'object' || Array.isArray(frame.params)))) throw new Error('Invalid Codex request');
    const p = frame.params ?? {};
    if (isLinkMethod(frame.method)) return handleUpgrade(this.options.linkUpgrade, frame.method, frame.params, undefined, () =>
      this.runs.size || this.queues.size || this.records.some(row => row.permissionsUnconfirmed) ? undefined :
        this.records.map(({ id }) => ({ key: id, nativeId: this.nativeRef(id)?.nativeId })));
    if (isRemoteUpdateMethod(frame.method)) return handleRemoteUpdateRequest(this.options.remoteUpdate, frame.method);
    switch (frame.method) {
      case 'health': return this.health();
      case 'profile.projects': await this.recover(); return this.profile.projects();
      case 'profile.defaults': await this.recover(); return this.profile.defaults();
      case 'profile.defaults.set': await this.recover(); return this.profile.setDefaults(p);
      case 'profile.usage': await this.recover(); return this.profile.usage();
      case 'profile.skills': {
        if (p.forceReload !== undefined && typeof p.forceReload !== 'boolean') throw new Error('Invalid skill refresh');
        await this.recover(); return this.profile.skills(p.projectId, p.forceReload === true);
      }
      case 'profile.skills.set': await this.recover(); return this.profile.setSkillEnabled(p.id, p.enabled);
      case 'profile.instructions': await this.recover(); return this.profile.instructions(p.projectId);
      case 'profile.document': await this.recover(); return this.profile.document(p.id);
      case 'profile.document.set': await this.recover(); return this.profile.saveDocument(p);
      case 'profile.mcp': await this.recover(); return this.profile.mcp();
      case 'profile.plugins': await this.recover(); return this.profile.plugins(p.projectId);
      case 'agents.list': return [{ connectionId: '', agentId: 'codex', name: this.options.device ? 'Codex' : `Codex · ${basename(this.project)}`, isMain: true, mainSessionKey: '', entryMode: 'sessions' }];
      case 'projects.list': {
        if (!this.options.device) throw new Error('Project browsing is unavailable');
        await this.discover(); return [...this.projects.values()];
      }
      case 'sessions.activity': {
        const keys = sessionActivityKeys(p.keys);
        return this.sessionActivity!.query(keys.map(key => {
          const record = this.records.find(row => row.id === key && !row.archived);
          const native = this.native.get(key);
          const attention = record ? this.attention.get(record.id) : null;
          if (record && !record.threadId) return { key, local: { key, state: 'idle' as const } };
          if (record && this.loaded.has(record.id)) return { key, local: { key,
            state: this.disconnected ? 'unknown' as const : attention === 'input' || attention === 'approval' ? 'waiting' as const
              : this.runs.has(record.id) ? 'running' as const : 'idle' as const,
            attention: attention === 'input' || attention === 'approval' ? attention : null } };
          return { key, threadId: record?.threadId ?? native?.id };
        }));
      }
      case 'sessions.list': return this.listSessions();
      case 'sessions.sync': return this.catalogSync.reply(p);
      case 'sessions.create': {
        if (p.title !== undefined && typeof p.title !== 'string') throw new Error('Invalid title');
        if (!p.fromSession) {
          const project = p.projectId === undefined ? projectDescriptor(this.project) : this.projects.get(String(p.projectId));
          if (!project?.available) throw new Error('Project is unavailable; refresh the project list');
          return this.descriptor(this.create(p.title as string, canonicalProject(project.path)));
        }
        const owned = this.records.find(r => r.id === p.fromSession);
        if (owned && this.runs.has(owned.id)) throw new Error('Wait for this task to finish before branching');
        if (owned && !owned.native) await this.serial(owned, () => this.thread(owned));
        const native = this.native.get(String(p.fromSession));
        const threadId = owned?.threadId ?? native?.id;
        if (!threadId || native?.status?.type === 'active') throw new Error('Source conversation is unavailable or still running');
        const cwd = owned?.cwd ?? native?.cwd ?? this.project;
        const rpc = this.rpc;
        // Once Codex has made the copy it is there, whatever this answers.
        this.makeRoom('Project session limit reached');
        const result = await this.rpc.request('thread/fork', { ...PERMISSIONS, threadId, cwd, excludeTurns: true });
        if (!ID.test(result.thread?.id) || result.thread.cwd !== cwd) throw new Error('Invalid Codex branch');
        const r = this.create(p.title as string, cwd); r.threadId = result.thread.id; r.model = result.model; r.provider = result.modelProvider; r.effort = result.reasoningEffort; if (hasServiceTier(result)) r.serviceTier = result.serviceTier; r.activity = Date.now(); this.loaded.add(r.id); this.threadOwners.loaded(result.thread.id, hasNativeWriterLock(rpc.nativeVersion)); this.save(); const effective = nativeSettings(result, true, this.rpc.nativeVersion === '0.153.3'); if (effective) this.rememberSettings(r, effective);
        this.announceDesktopOwnership(r, rpc, result.thread.id); return this.descriptor(r);
      }
      case 'sessions.rename': return this.serial(this.record(p.sessionKey), async () => {
        const r = this.record(p.sessionKey); if (typeof p.title !== 'string' || !p.title.trim() || p.title.length > 200) throw new Error('Invalid title');
        const title = p.title.trim();
        return this.changeMetadata(r, async () => {
          if (r.threadId && (r.activity || this.loaded.has(r.id))) await this.rpc.request('thread/name/set', { threadId: r.threadId, name: title });
          r.title = title; this.save(); this.invalidateDesktopHistory(r); this.scheduleDesktop(r);
          this.update({ type: 'session_info_update', session: this.descriptor(r) }); return { ok: true };
        });
      });
      case 'sessions.archived': {
        const baseline = this.metadataBaseline();
        const found = new Map<string, any>(); let cursor: string | undefined;
        const seen = new Set<string>();
        do {
          const result = await this.rpc.request('thread/list', { ...(this.options.device ? {} : { cwd: this.project }), archived: true,
            limit: 100, modelProviders: [], sourceKinds: ['cli', 'vscode', 'appServer', 'exec', 'unknown'], sortKey: 'updated_at', useStateDbOnly: true, ...(cursor ? { cursor } : {}) });
          if (!Array.isArray(result.data)) throw new Error('Invalid archived conversation list');
          for (const thread of result.data) if (ID.test(thread.id) && typeof thread.cwd === 'string' && (this.options.device || thread.cwd === this.project)) found.set(`native:${thread.id}`, thread);
          if (found.size > 10000) throw new Error('Too many archived conversations; use a project-scoped connection');
          cursor = result.nextCursor ?? undefined;
          if (cursor) { if (typeof cursor !== 'string' || seen.has(cursor)) throw new Error('Invalid archive cursor'); seen.add(cursor); }
        } while (cursor);
        this.reconcileMetadata(found, true, baseline);
        this.archivedNative = found;
        const indexed = new Set(this.records.map(r => r.threadId));
        const batch = new Map<string, ProjectDescriptor>();
        return [...this.records.filter(r => r.archived).map(r => this.descriptor(r, batch)),
          ...[...found.entries()].filter(([, t]) => !indexed.has(t.id)).map(([key, t]) => ({
            connectionId: '', agentId: 'codex', key, sessionId: t.id, kind: 'direct', source: 'native', archived: true, ...(codexNativeOrigin(t.originator) ? { nativeOrigin: codexNativeOrigin(t.originator) } : {}),
            title: t.name || t.preview?.slice(0, 80) || basename(t.cwd), updatedAt: t.updatedAt * 1000,
            project: this.options.device ? this.projectDetails(t.cwd, batch) : undefined, canContinue: false,
            allowedActions: { rename: this.options.device === true, reset: false, delete: false, pin: false, archive: this.options.device === true },
          }))];
      }
      case 'sessions.releaseHolder': return this.releaseHolder(this.record(p.sessionKey));
      case 'sessions.archive': return this.serial(this.record(p.sessionKey), async () => {
        const r = this.record(p.sessionKey);
        if (typeof p.archived !== 'boolean' || !r.threadId) throw new Error('Choose an existing conversation to archive or restore');
        const archived = p.archived;
        if (this.runs.has(r.id)) throw new Error('Wait for this task to finish before archiving');
        return this.changeMetadata(r, async () => {
          if (archived) await this.assertArchivable(r);
          await this.rpc.request(archived ? 'thread/archive' : 'thread/unarchive', { threadId: r.threadId });
          r.archived = archived; this.loaded.delete(r.id); this.freshThreads.delete(r); this.effectiveSettings.delete(r.id);
          this.threadOwners.release(r.threadId);
          this.invalidateDesktopHistory(r); this.retireDesktopFollowers(r.threadId); this.save();
          this.desktop?.broadcast(archived ? 'thread-archived' : 'thread-unarchived', { hostId: 'local', conversationId: r.threadId });
          this.update({ type: 'session_info_update', session: this.descriptor(r) }); return { ok: true };
        });
      });
      case 'sessions.reset': case 'sessions.delete': return this.serial(this.record(p.sessionKey), async () => {
        const r = this.record(p.sessionKey); if (r.native) throw new Error('Native conversation metadata is read-only'); if (this.runs.has(r.id)) throw new Error('Stop the task and wait for it to finish first');
        return this.changeMetadata(r, async () => {
          if (r.threadId && (r.activity || this.loaded.has(r.id))) { await this.assertArchivable(r); await this.rpc.request('thread/archive', { threadId: r.threadId }); }
          this.invalidateDesktopHistory(r);
          if (r.threadId) this.retireDesktopFollowers(r.threadId);
          this.threadOwners.release(r.threadId);
          if (frame.method === 'sessions.delete') { this.records = this.records.filter(row => row !== r); }
          else { r.threadId = undefined; r.model = undefined; r.provider = undefined; r.preview = undefined; r.activity = undefined; r.effort = undefined; r.serviceTier = undefined; r.speedPreference = undefined; }
          this.loaded.delete(r.id); this.freshThreads.delete(r); this.effectiveSettings.delete(r.id); delete r.permissionsUnconfirmed; this.save(); return { ok: true };
        });
      });
      case 'clawket.artifacts.open': return this.artifacts.resolve(p.sessionKey, p.artifactId, cursor => this.history(String(p.sessionKey), cursor));
      case 'clawket.artifacts.read': return this.artifacts.read(p.sessionKey, p.id, p.offset);
      case 'chat.history': return p.quiet === true ? this.historyAhead(p.sessionKey, p.cursor) : this.history(p.sessionKey, p.cursor);
      case 'chat.queue': return this.queuePrompt(p);
      case 'chat.queueReceipt': {
        const key = readPromptIdentity(p.idempotencyKey);
        const r = this.records.find(row => row.id === p.sessionKey);
        return (r && queueReceipt(r, key)) ?? { status: 'unknown' };
      }
      case 'chat.promptStatus': {
        const r = this.records.find(record => record.id === p.sessionKey);
        if (!r && !this.native.has(String(p.sessionKey)) && !this.archivedNative.has(String(p.sessionKey))) throw new Error('Session unavailable; refresh the conversation list');
        const identity = readPromptIdentity(p.idempotencyKey);
        return recordedPromptStatus(r && Object.hasOwn(r.keys, identity) ? r.keys[identity] : undefined);
      }
      case 'chat.send': return this.prompt(this.record(p.sessionKey), p as unknown as PromptInput);
      case 'chat.abort': {
        const r = this.record(p.sessionKey), run = this.runs.get(r.id);
        if (!run) return { ok: true };
        if ((p.runId && p.runId !== run.id) || !run.turnId) throw new Error('Task changed or is still starting');
        if (run.external) throw new Error('This task is running in Codex on your computer. Stop it there.');
        await (run.desktop ? this.desktop!.request('thread-follower-interrupt-turn', { conversationId: r.threadId, mode: 'user-stop', expectedTurnId: run.turnId }) : this.rpc.request('turn/interrupt', { threadId: r.threadId, turnId: run.turnId })); return { ok: true };
      }
      case 'chat.steer': {
        const r = this.record(p.sessionKey), run = this.runs.get(r.id);
        if (!run?.turnId || run.id !== p.runId || typeof p.text !== 'string' || !p.text.trim() || p.text.length > 128000) throw new Error('Task is no longer running');
        const input = [{ type: 'text', text: p.text, text_elements: [] }];
        if (run.external) throw new Error('This task is running in Codex on your computer. Guide it there.');
        await (run.desktop ? this.desktop!.request('thread-follower-steer-turn', { conversationId: r.threadId, expectedTurnId: run.turnId, input }) : this.rpc.request('turn/steer', { threadId: r.threadId, expectedTurnId: run.turnId, input })); return { ok: true };
      }
      case 'approvals.list': this.record(p.sessionKey); return [...this.approvals.values()].filter(a => a.entry.id === p.sessionKey).map(a => ({ sessionKey: a.entry.id, approval: a.approval }));
      case 'approvals.resolve': {
        const consent = this.approvals.get(String(p.id));
        if (!consent || this.runs.get(consent.entry.id)?.turnId !== consent.turnId) throw new Error('Approval is no longer pending');
        if (!['allow-once', 'deny'].includes(String(p.decision))) throw new Error('Only one-time approval is supported');
        const response = consent.permissions ? { permissions: p.decision === 'allow-once' ? consent.permissions : {}, scope: 'turn' } : { decision: p.decision === 'allow-once' ? 'accept' : 'decline' };
        if (consent.desktop) {
          const method = consent.permissions ? 'thread-follower-permissions-request-approval-response' : consent.approval.category === 'file' ? 'thread-follower-file-approval-decision' : 'thread-follower-command-approval-decision';
          await this.desktop!.request(method, { conversationId: consent.entry.threadId, requestId: consent.wireId, ...(consent.permissions ? { response } : response) });
        } else this.rpc.respond(consent.wireId, response);
        this.approvals.delete(String(p.id)); this.scheduleDesktop(consent.entry); this.update({ type: 'approval_resolved', approvalId: String(p.id), decision: String(p.decision) }); return { ok: true };
      }
      case 'questions.list': this.record(p.sessionKey); return [...this.questions.values()].filter(g => g.entry.id === p.sessionKey).flatMap(g => [...g.pending.values()].map(q => q.question));
      case 'questions.respond': {
        this.record(p.sessionKey);
        const group = [...this.questions.values()].find(g => g.entry.id === p.sessionKey && g.pending.has(String(p.questionId)));
        if (!group || this.runs.get(group.entry.id)?.turnId !== group.turnId) throw new Error('Question is no longer pending');
        const row = group.pending.get(String(p.questionId))!;
        if (p.cancelled === true && row.question.kind === 'form') {
          await this.request({ type: 'req', id: frame.id + '-cancel', method: 'chat.abort', params: { sessionKey: p.sessionKey } });
          return { ok: true }; // Wait for native resolution; no empty answer masquerades as cancellation.
        }
        if (row.question.kind === 'form') {
          if (!p.answers || typeof p.answers !== 'object' || Array.isArray(p.answers)) throw new Error('Answer every question');
          const answers = p.answers as Record<string, unknown>;
          const fields = row.question.fields!;
          if (Object.keys(answers).length !== fields.length) throw new Error('Answer every question');
          const validated: Record<string, { answers: string[] }> = Object.create(null);
          for (const field of fields) {
            const values = answers[field.id];
            if (!Array.isArray(values) || values.length !== 1 || typeof values[0] !== 'string' || !values[0].trim() || values[0].length > 64000 || (!field.allowCustom && !field.options.some(o => o.label === values[0]))) throw new Error('Invalid answer');
            validated[field.id] = { answers: values };
          }
          group.answers = validated;
        } else {
          if (p.cancelled !== true && (typeof p.value !== 'string' || p.value.length > 64000)) throw new Error('Invalid answer');
          group.answers[row.nativeId] = { answers: p.cancelled === true ? [] : [p.value as string] };
        }
        if (group.pending.size === 1) {
          if (group.desktop) await this.desktop!.request('thread-follower-submit-user-input', { conversationId: group.entry.threadId, requestId: group.wireId, response: { answers: group.answers } });
          else this.rpc.respond(group.wireId, { answers: group.answers });
          this.questions.delete(`${group.entry.id}:${typeof group.wireId}:${group.wireId}`);
        }
        group.pending.delete(String(p.questionId)); this.scheduleDesktop(group.entry); this.update({ type: 'question_resolved', sessionKey: group.entry.id, questionId: String(p.questionId) }); return { ok: true };
      }
      case 'models.list': {
        if (p.sessionKey) return this.sessionModels(frame, p);
        const catalog = await this.refreshModels();
        return this.modelSelection(catalog);
      }
      case 'models.select': case 'models.thinking': case 'models.fast': case 'models.permissions': return this.sessionModels(frame, p);
      case 'skills.list': {
        const entry = p.sessionKey === undefined ? undefined
          : this.records.find(r => r.id === p.sessionKey) ?? this.native.get(String(p.sessionKey));
        if (p.sessionKey !== undefined && !entry) throw new Error('Session unavailable; refresh the conversation list');
        const cwd = canonicalProject(entry?.cwd ?? this.project);
        const result = await this.rpc.request('skills/list', { cwds: [cwd] });
        return { workspaceDir: basename(cwd), managedSkillsDir: '', skills: (result.data ?? []).filter((d: any) => d.cwd === cwd).flatMap((d: any) => d.skills ?? []).filter((s: any) => s.enabled !== false).slice(0, 500).map((s: any) => ({ name: s.name, description: s.description ?? '', invocation: `$${s.name} `, source: 'codex', bundled: false, filePath: '', baseDir: '', skillKey: s.name, always: false, disabled: false, blockedByAllowlist: false, eligible: true, deletable: false, requirements: {}, missing: {}, configChecks: [], install: [] })) };
      }
      default: throw new Error('Unsupported Codex operation');
    }
  }
  private sessionModels(frame: CodexRequest, p: Record<string, any>): Promise<unknown> {
    return this.serial(this.record(p.sessionKey), async () => {
      const r = this.record(p.sessionKey);
      if (this.loaded.has(r.id) && !this.effectiveSettings.has(r.id)) {
        const response = await this.rpc.request('thread/resume', { threadId: r.threadId, excludeTurns: true });
        // Only the guarded cold-resume path proves 0.153's default mode. Do not
        // invent it for an unrelated uncertain write on an already-live thread.
        const recovered = nativeSettings(response, true, r.permissionsUnconfirmed === true && this.rpc.nativeVersion === '0.153.3');
        if (recovered) this.rememberSettings(r, recovered);
      }
      if (!r.threadId || !r.activity) {
        if (!r.permissionsUnconfirmed || frame.method === 'models.permissions') {
          await this.thread(r, false, frame.method === 'models.permissions' ? permissionSelectionPatch(p.mode, r.cwd ?? this.project) : undefined);
        }
      }
      else if (!this.loaded.has(r.id)) {
        this.desktop?.follow(r.threadId);
        const snapshot = this.desktop?.snapshots.get(r.threadId);
        if (snapshot?.fresh) this.desktopSnapshot(r.threadId, snapshot);
        else this.effectiveSettings.delete(r.id);
        if (frame.method === 'models.list' && !this.effectiveSettings.has(r.id) && !r.permissionsUnconfirmed) {
          try {
            await this.desktop!.request('thread-owner-discovery', { conversationId: r.threadId });
            const current = this.desktop?.snapshots.get(r.threadId);
            if (current?.fresh) this.desktopSnapshot(r.threadId, current);
          } catch (error) {
            // Preparing the picker may load a released thread, but never guesses
            // that a missing broker or an unanswered owner has released it.
            if (error instanceof DesktopIpcError && (error.outcome === 'no-owner' || error.reason === 'broker-unavailable')) {
              await this.assertReleasedNative(r, error, true);
              await this.thread(r, true);
            }
          }
        }
      }
      const catalog = await this.refreshModels();
      if (frame.method !== 'models.list') {
        if (this.runs.has(r.id)) throw new Error('Wait for this task to finish before changing its settings');
        const selected = catalog.find(m => m.model === r.model);
        let patch: Record<string, unknown>;
        if (frame.method === 'models.select') {
          const target = catalog.find(m => m.model === p.model);
          if (p.scope !== 'session' || p.provider !== r.provider || !target) throw new Error('Choose an available model for this session');
          patch = { model: p.model, effort: target.defaultReasoningEffort };
          if (r.provider === 'openai' && r.serviceTier === 'ultrafast' && !supportsUltrafast(target)) patch.serviceTier = null;
        } else if (frame.method === 'models.thinking') {
          if (typeof p.level !== 'string' || !selected?.supportedReasoningEfforts?.some((e: any) => e.reasoningEffort === p.level)) throw new Error('This model does not support that reasoning level');
          patch = { effort: p.level };
        } else if (frame.method === 'models.permissions') {
          patch = permissionSelectionPatch(p.mode, r.cwd ?? this.project);
        } else {
          if (r.provider !== 'openai') throw new Error('This provider does not advertise a supported Fast mode');
          if (Object.hasOwn(p, 'speed')) {
            if (p.speed !== 'ultrafast' || Object.hasOwn(p, 'enabled') || !supportsUltrafast(selected)) throw new Error('This model does not offer the requested speed');
            patch = { serviceTier: 'ultrafast' };
          } else {
            if (typeof p.enabled !== 'boolean') throw new Error('Choose whether Fast mode is enabled');
            const tier = fastServiceTier(selected);
            if (p.enabled && !tier) throw new Error('This model does not offer Fast mode');
            patch = { serviceTier: p.enabled ? tier! : null };
          }
        }
        await this.nativeSettings(r, patch);
        if (frame.method === 'models.permissions') { delete r.permissionsUnconfirmed; this.save(); }
        if (Object.hasOwn(patch, 'serviceTier')) {
          const effective = this.effectiveSettings.get(r.id)!;
          r.speedPreference = { serviceTier: effective.serviceTier, provider: effective.modelProvider }; this.save();
        }
      }
      return this.modelSelection(catalog, r);
    });
  }
  private modelSelection(catalog: any[], r?: Entry) {
    const models = catalog.map(m => ({ id: m.model, name: m.displayName, provider: r?.provider ?? 'openai', input: m.inputModalities ?? ['text', 'image'], reasoning: m.supportedReasoningEfforts?.length > 0, reasoningLevels: m.supportedReasoningEfforts?.map((e: any) => e.reasoningEffort) }));
    if (r?.model && !models.some(m => m.id === r.model)) models.unshift({ id: r.model, name: r.model, provider: r.provider ?? '', input: ['text'], reasoning: false, reasoningLevels: [] });
    // Native catalogs do not identify which custom endpoint honors service tiers.
    // Preserve its effective value, but never advertise acceleration from a
    // shared OpenAI model catalog for an arbitrary third-party provider.
    const speedModel = r?.provider === 'openai' ? catalog.find(m => m.model === r.model) : undefined;
    const fastTier = fastServiceTier(speedModel);
    const ultrafast = supportsUltrafast(speedModel);
    const effective = r ? this.effectiveSettings.get(r.id) : undefined;
    const tier = effective?.serviceTier;
    const fast = isFastServiceTier(tier) || (!!fastTier && tier === fastTier);
    const fastMode = r ? {
      enabled: effective ? fast || tier === 'ultrafast' : null,
      available: !!effective && (!!fastTier || ultrafast),
      ...(ultrafast && effective ? {
        options: fastTier ? ['default', 'fast', 'ultrafast'] : ['default', 'ultrafast'],
        current: tier === 'ultrafast' ? 'ultrafast' : fast ? 'fast' : tier == null || tier === 'default' ? 'default' : null,
      } : {}),
    } : undefined;
    const canSelectPermissions = !!effective || r?.permissionsUnconfirmed === true;
    const permissions = r ? { mode: permissionMode(effective), available: canSelectPermissions, availableModes: canSelectPermissions ? ['workspace', 'read-only', 'full-access'] : [], scope: 'session', requiresConfirmation: r.permissionsUnconfirmed === true } : undefined;
    return { ok: true, scope: 'session', permissions, fastMode, thinkingLevel: effective?.effort ?? undefined, currentModel: r?.model ?? '', currentProvider: r?.provider ?? '', currentBaseUrl: '', models,
      ...(r?.permissionsUnconfirmed ? { note: 'Codex did not restore the conversation permissions. Select and confirm permissions before sending.' } : {}) };
  }
  private keepTurnMetadata(threadId: string, metadata = noTurnMetadata()): TurnMetadata {
    this.historyMetadata.delete(threadId);
    if (this.historyMetadata.size >= 8) this.historyMetadata.delete(this.historyMetadata.keys().next().value!);
    this.historyMetadata.set(threadId, metadata);
    return metadata;
  }
  private async historyTurnMetadata(threadId: string, wanted: string[], cached: TurnMetadata): Promise<Map<string, any>> {
    // Item pages may contain old turns. Walk metadata only, retaining cursors so
    // scrolling does not repeatedly parse recent transcripts or lose old dates.
    const cursors = new Set<string>();
    for (let page = 0; page < 20 && !cached.complete && wanted.some(id => !cached.turns.has(id)); page++) {
      const result = await this.rpc.request('thread/turns/list', { threadId, limit: 100, itemsView: 'notLoaded', sortDirection: 'desc', ...(cached.cursor ? { cursor: cached.cursor } : {}) });
      if (!Array.isArray(result.data)) throw new Error('Invalid native turn metadata');
      for (const turn of result.data) if (typeof turn.id === 'string') {
        cached.turns.set(turn.id, { id: turn.id, status: turn.status, error: turn.error, startedAt: turn.startedAt, completedAt: turn.completedAt });
        if (cached.turns.size > 1000) cached.turns.delete(cached.turns.keys().next().value!);
      }
      const next = result.nextCursor;
      if (next && (typeof next !== 'string' || next === cached.cursor || cursors.has(next))) throw new Error('Invalid native turn metadata cursor');
      if (next) cursors.add(next);
      cached.cursor = next || undefined; cached.complete = !next;
    }
    return cached.turns;
  }
  private async history(key: unknown, cursor: unknown): Promise<SessionHistory> {
    const artifactEpoch = this.artifacts.epoch;
    const owned = this.options.device && this.native.has(String(key)) ? this.record(key) : this.records.find(r => r.id === key), native = this.native.get(String(key));
    if (!owned && !native) throw new Error('Session unavailable; refresh the conversation list');
    if (owned && (!owned.threadId || !owned.activity)) return { key: owned.id, messages: [], hasActiveRun: false };
    const threadId = owned?.threadId ?? native.id;
    if (owned && !this.loaded.has(owned.id)) { this.desktop?.follow(threadId); const snapshot = this.desktop?.snapshots.get(threadId); if (snapshot?.fresh) this.desktopSnapshot(threadId, snapshot); }
    const read = (epoch: number, turns?: TurnMetadata) => this.historyPage(String(key), cursor, threadId, owned, owned?.cwd ?? native?.cwd ?? this.project,
      { epoch, turns });
    if (!owned) return read(artifactEpoch);
    if (cursor === undefined) return this.historyHead(owned, threadId, () => read(artifactEpoch), turns => read(this.artifacts.epoch, turns));
    // A conversation seen held is checked before answering, so a recheck reads fresh ownership.
    const held = this.askWhoHolds(owned);
    if (this.heldElsewhere.has(owned.id)) await held;
    return read(artifactEpoch);
  }
  /** Looks out for a turn of another process and, when it is due or already under way, finds out who holds the conversation. Never fails. */
  private askWhoHolds(r: Entry): Promise<boolean | undefined> | undefined {
    this.watchExternalRun(r);
    const last = this.heldProbes.get(r.id);
    return (this.checkHeld(r) ?? (last?.pending ? last.result : undefined))?.catch(() => undefined);
  }
  /** Whether native can show a conversation completely as it now lies on the disk. */
  private async indexed(threadId: string): Promise<IndexedHistory> {
    const path = await this.rpc.request('thread/read', { threadId, includeTurns: false }).then(result => result.thread?.path, () => undefined);
    return typeof path === 'string' ? indexedHistory({ id: threadId, path }, this.options.env) : {};
  }
  /**
   * The newest page of a conversation somebody opened. Asking who holds it loads it, and the page goes first when native
   * provably has all of it already. Otherwise loading is also what completes it, except for what an earlier file lacks.
   */
  private async historyHead(r: Entry, threadId: string, read: () => Promise<SessionHistory>, again: (turns: TurnMetadata) => Promise<SessionHistory>): Promise<SessionHistory> {
    if (this.options.heldProbe === 'beforeSend') return this.provenHistory(r, threadId, read);
    const due = this.heldCheckDue(r) || !!this.heldProbes.get(r.id)?.pending;
    const proof = due && !this.heldElsewhere.has(r.id) ? await this.indexed(threadId) : {};
    let page: SessionHistory, asked: Promise<boolean | undefined> | undefined;
    if (provenComplete(proof)) {
      // Asked before the page is handed out, so that a send which follows it finds the question already there.
      try { page = await read(); } finally { asked = this.askWhoHolds(r); }
    } else {
      asked = this.askWhoHolds(r);
      // One seen held is asked about first, so that a recheck reads fresh ownership.
      if (asked && this.heldElsewhere.has(r.id)) { await asked; return read(); }
      // Native answers from a short index even while it is loading the conversation. An answer means that it has loaded it, or cannot.
      if (asked && proof.newest === false && await this.within(asked, HISTORY_LOAD_WAIT_MS) !== undefined) return read();
      page = await read();
    }
    if (asked) void asked.then(() => this.correctHistory(r, threadId, page, again)).catch(() => {});
    return page;
  }
  private async within<T>(answer: Promise<T>, ms: number): Promise<T | undefined> {
    let timer: NodeJS.Timeout | undefined;
    try { return await Promise.race([answer, new Promise<undefined>(resolve => { timer = setTimeout(resolve, ms, undefined); timer.unref?.(); })]); }
    finally { clearTimeout(timer); }
  }
  /** Loading a conversation may complete it. Whoever has it open is told when that changed the page they were given. */
  private async correctHistory(r: Entry, threadId: string, shown: SessionHistory, read: (turns: TurnMetadata) => Promise<SessionHistory>): Promise<void> {
    // A run brings its own updates, and its end a new reading.
    const superseded = () => this.stopped || this.disconnected || !this.records.includes(r) || r.threadId !== threadId || this.runs.has(r.id);
    let history: SessionHistory, turns: TurnMetadata;
    do {
      await this.queues.get(r.id)?.catch(() => {});
      if (superseded()) return;
      // Kept apart until it counts: whoever scrolls back meanwhile goes on from the metadata of the page shown.
      turns = noTurnMetadata();
      history = await read(turns);
      // Never between a send and the start of its run, where it would read as the end of the send.
    } while (this.queues.has(r.id));
    if (superseded() || isDeepStrictEqual([history.messages, history.nextCursor], [shown.messages, shown.nextCursor])) return;
    this.keepTurnMetadata(threadId, turns);
    this.update({ type: 'history_reconciled', sessionKey: r.id, history });
  }
  /**
   * The newest page for a caller that is never asked to correct it later: complete, or marked `incomplete`. Loading the
   * conversation and leaving it again is the mildest request that completes its index; reading it whole does not.
   */
  private async provenHistory(r: Entry, threadId: string, read: () => Promise<SessionHistory>): Promise<SessionHistory> {
    let completed: boolean | undefined;
    if (this.heldElsewhere.has(r.id)) completed = await this.askWhoHolds(r) === false;
    else {
      if (!this.loaded.has(r.id) && (await this.indexed(threadId)).newest !== true) completed = await this.completeIndex(r);
      this.watchExternalRun(r);
    }
    // Looked at after the page, because another process may have written, or started a new file, while it was read. What
    // this process has loaded, it indexes itself.
    const look = async () => {
      const own = this.loaded.has(r.id), page = await read(), { newest, earlier } = await this.indexed(threadId);
      return { page, newest: own || newest, earlier };
    };
    let seen = await look();
    if (seen.newest !== true && completed === undefined) { completed = await this.completeIndex(r); seen = await look(); }
    return (seen.newest ?? completed) && seen.earlier ? seen.page : { ...seen.page, incomplete: true };
  }
  /** Whether native has just indexed the whole newest file. It has not when another process holds the conversation. */
  private async completeIndex(r: Entry): Promise<boolean> {
    if (!this.canAskWhoHolds(r)) return false;
    const last = this.heldProbes.get(r.id);
    // Native keeps what it loaded for longer than this, and nobody else can write meanwhile.
    if (last?.rpc === this.rpc && !last.pending && Date.now() - last.at < HELD_RECHECK_MS && await last.result.catch(() => undefined) === false) return true;
    return await this.probeHeld(r).catch(() => undefined) === false;
  }
  /**
   * The newest page before anybody opens the conversation. It is answered only when native provably has all of it, by the
   * process that is already running: nothing is imported, loaded, followed, asked or published, and its attachments and
   * turn metadata stay out of the caches open conversations use.
   */
  private async historyAhead(key: unknown, cursor: unknown): Promise<SessionHistory> {
    const owned = this.records.find(r => r.id === key), native = this.native.get(String(key));
    if (!owned && !native) throw new Error('Session unavailable; refresh the conversation list');
    if (owned && (!owned.threadId || !owned.activity)) return { key: owned.id, messages: [], hasActiveRun: false };
    const threadId = owned?.threadId ?? native.id;
    // While a turn runs, its page is a matter of updates, which nobody follows here.
    const available = async () => !this.stopped && !this.disconnected && !(owned && this.runs.has(owned.id)) && provenComplete(await this.indexed(threadId));
    if (cursor === undefined && await available()) {
      const page = await this.historyPage(String(key), undefined, threadId, owned, owned?.cwd ?? native?.cwd ?? this.project);
      if (await available()) return page;
    }
    throw new Error('This conversation cannot be read ahead now');
  }
  /** Without `kept` nothing about the page is kept for an open conversation, and with `turns` its metadata only there. */
  private async historyPage(key: string, cursor: unknown, threadId: string, owned: Entry | undefined, cwd: string, kept?: { epoch: number; turns?: TurnMetadata }): Promise<SessionHistory> {
    let page: { kind?: 'items'; native?: string; end?: number } = {};
    if (cursor !== undefined) {
      if (typeof cursor !== 'string' || cursor.length > 4096) throw new Error('Invalid history cursor');
      try { page = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')); } catch { throw new Error('Invalid history cursor'); }
      if (!page || typeof page !== 'object' || (page.kind !== undefined && page.kind !== 'items') || (page.native !== undefined && typeof page.native !== 'string') || (page.end !== undefined && (!Number.isSafeInteger(page.end) || page.end < 0))) throw new Error('Invalid history cursor');
    }
    const metadata = await this.rpc.request('thread/read', { threadId, includeTurns: false });
    if (metadata.thread?.cwd !== cwd) throw new Error('Session belongs to another project');
    const legacyCursor = cursor !== undefined && page.kind !== 'items';
    let result: any, turns: any[];
    if (legacyCursor) {
      // Cursors issued before item pagination remain readable across Bridge upgrades.
      result = await this.rpc.request('thread/turns/list', { threadId, limit: 10, itemsView: 'full', sortDirection: 'desc', ...(page.native ? { cursor: page.native } : {}) });
      turns = [...(result.data ?? [])].reverse();
    } else {
      let limit = 32;
      for (;;) {
        try { result = await this.rpc.request('thread/items/list', { threadId, limit, sortDirection: 'desc', ...(page.native ? { cursor: page.native } : {}) }); break; }
        catch (error) { if ((error as { code?: string }).code !== 'frame_too_large' || limit === 1) throw error; limit = Math.max(1, Math.floor(limit / 2)); }
      }
      if (!Array.isArray(result.data)) throw new Error('Invalid native item history');
      const known = kept ? kept.turns ?? (cursor === undefined ? undefined : this.historyMetadata.get(threadId)) ?? this.keepTurnMetadata(threadId) : noTurnMetadata();
      const metadataByTurn = await this.historyTurnMetadata(threadId, [...new Set<string>(result.data.map((row: any) => row.turnId))], known);
      const grouped = new Map<string, any>();
      for (const row of [...result.data].reverse()) {
        if (typeof row.turnId !== 'string' || !row.item || typeof row.item.id !== 'string') throw new Error('Invalid native history item');
        if (!grouped.has(row.turnId)) grouped.set(row.turnId, { ...(metadataByTurn.get(row.turnId) as object ?? {}), id: row.turnId, items: [], itemClocks: new Map() });
        const turn = grouped.get(row.turnId);
        turn.items.push(row.item);
        const clock = codexItemClock(row.startedAtMs, row.completedAtMs);
        if (clock) turn.itemClocks.set(row.item.id, clock);
      }
      turns = [...grouped.values()];
    }
    const active = owned ? this.runs.get(owned.id) : undefined;
    const liveTurn = active?.turnId && turns.find(t => t.id === active.turnId);
    if (liveTurn && active && page.native === undefined) {
      liveTurn.items = mergeCodexLiveItems(liveTurn.items ?? [], active.items);
      liveTurn.itemClocks ??= new Map();
      // Persisted native clocks win; live clocks cover items not yet recorded.
      for (const [id, clock] of active.itemClocks ?? []) if (!liveTurn.itemClocks.has(id)) liveTurn.itemClocks.set(id, clock);
    }
    // An older item page may begin midway through the first turn. Its last
    // phase-less paragraph is not evidence of that turn's final reply.
    const unconfirmedLegacyTurnId = !legacyCursor && page.native ? result.data[0]?.turnId : undefined;
    const artifacts = kept ? this.artifacts : new DeliveredArtifacts();
    let messages: SessionHistory['messages'];
    try { messages = artifacts.project(key, codexMessages(turns, { unconfirmedLegacyTurnId }), [cwd], kept?.epoch, cursor); }
    finally { if (artifacts !== this.artifacts) artifacts.clear(); }
    const end = page.end ?? messages.length;
    if (end > messages.length) throw new Error('History changed; refresh this conversation');
    let start = end, bytes = 0;
    while (start > Math.max(0, end - 40)) { const size = Buffer.byteLength(JSON.stringify(messages[start - 1])); if (bytes + size > 7 * 1024 * 1024) break; bytes += size; start--; }
    if (start === end && end) throw new Error('This message exceeds the history transfer limit');
    const identity = legacyCursor ? {} : { kind: 'items' };
    const next = start ? { ...identity, native: page.native, end: start } : result.nextCursor ? { ...identity, native: result.nextCursor } : undefined;
    const run = owned ? this.runs.get(owned.id) : undefined;
    return { key, messages: messages.slice(start, end), nextCursor: next ? Buffer.from(JSON.stringify(next)).toString('base64url') : undefined, sessionId: threadId, thinkingLevel: owned?.effort, hasActiveRun: !!run, activeRun: run ? { runId: run.id, text: run.text, startedAtMs: run.started, messageTimestampMs: run.desktop ? run.textClock : run.itemId ? run.itemClocks?.get(run.itemId)?.startedAtMs : undefined, sessionAbortable: !!run.turnId, turnId: run.turnId, inputMessageId: run.inputMessageId, inputMessageKey: run.inputMessageKey } : undefined };
  }
  private prompt(r: Entry, input: PromptInput, desktopOverrides?: Record<string, unknown>): Promise<{ runId: string }> {
    return this.serial(r, async () => {
      if (typeof input.text !== 'string' || input.text.length > 128000 || typeof input.idempotencyKey !== 'string' || !input.idempotencyKey || input.idempotencyKey.length > 200) throw new Error('Invalid prompt');
      const images = input.attachments ?? [];
      if (!Array.isArray(images) || images.length > 6 || images.some(a => !a || a.type !== 'image' || !/^image\/(png|jpeg|webp|gif)$/.test(a.mimeType) || typeof a.content !== 'string' || !/^[A-Za-z0-9+/]*={0,2}$/.test(a.content))) throw new Error('Codex supports image attachments only');
      if (!input.text.trim() && !images.length) throw new Error('Enter a message or attach an image');
      const hash = createHash('sha256').update(JSON.stringify(input)).digest('hex');
      if (r.queueReceipts && queueReceipt(r, input.idempotencyKey)) throw new Error('Prompt key already used for a queued message');
      const previous = Object.hasOwn(r.keys, input.idempotencyKey) ? r.keys[input.idempotencyKey] : undefined;
      if (previous) { if (previous.hash !== hash) throw new Error('Prompt key already used for different content'); return { runId: previous.runId }; }
      if (this.runs.get(r.id)?.external) throw new Error(EXTERNAL_BUSY);
      if (this.runs.has(r.id)) throw new Error('This session is busy. Stop it or send guidance.');
      if (!projectDescriptor(r.cwd ?? this.project).available) throw new Error('The working directory no longer exists');
      // Native is immutable provenance, not current ownership. A successful,
      // authorized resume makes this App Server the owner until it exits.
      if (r.archived) throw new Error('Restore this conversation before sending a message');
      if (r.permissionsUnconfirmed) throw new Error('Codex did not restore the conversation permissions. Select and confirm permissions before sending.');
      let desktopOwned = !!r.threadId && !!r.activity && !this.loaded.has(r.id);
      if (desktopOwned) {
        // An indexed idle chat may have retired its observation. Admission is
        // required before receipt; local-owned turns need no Desktop slot.
        this.desktop!.follow(r.threadId!);
        try {
          await this.desktop!.connect();
          // Broker reachability does not establish a thread owner. Prove the
          // route or complete safe local preparation before recording receipt.
          await this.desktop!.request('thread-owner-discovery', { conversationId: r.threadId });
        }
        catch (error) {
          // A send need not be preceded by opening the model picker. Use the
          // same pre-dispatch ownership proof and native lock as cold settings.
          await this.assertReleasedNative(r, error, true);
          await this.thread(r, true);
          desktopOwned = false;
        }
      } else await this.thread(r);
      if (!desktopOwned && !this.effectiveSettings.has(r.id)) throw new Error('This Codex version cannot confirm safe conversation settings. Update Codex and reconnect before sending.');
      // A Desktop permission/model override and its turn dispatch form one
      // serialized operation. Another client cannot change settings between
      // native confirmation and the turn that requested those settings.
      const requiresTurnPermissions = !desktopOwned && !r.native && this.rpc.nativeVersion === '0.160.0';
      if (desktopOverrides && Object.keys(desktopOverrides).length) await this.nativeSettings(r, desktopOverrides);
      const turnPermissions = desktopOwned ? undefined : await this.confirmConfiguredPermissions(r);
      if (requiresTurnPermissions && !turnPermissions) throw new Error(UNCONFIRMED_PERMISSIONS);
      const model = this.catalog.find(m => m.model === r.model);
      if (images.length && model && !model.inputModalities?.includes('image')) throw new Error('This model does not support images');
      if (!desktopOwned && input.thinkingLevel && !model?.supportedReasoningEfforts?.some((e: any) => e.reasoningEffort === input.thinkingLevel)) throw new Error('This model does not support that reasoning level');
      // Owner discovery/settings may deliver a fresh active Desktop snapshot.
      // Preserve that exact turn instead of replacing it with our pending send.
      if (this.runs.get(r.id)?.external) throw new Error(EXTERNAL_BUSY);
      if (this.runs.has(r.id)) throw new Error('This session is busy. Stop it or send guidance.');
      if (Object.keys(r.keys).length >= 10000) throw new Error('Start a new conversation to continue');
      const runId = randomUUID();
      const previousMetadata = { preview: r.preview, activity: r.activity, title: r.title, effort: r.effort };
      Object.defineProperty(r.keys, input.idempotencyKey, { value: { hash, runId }, enumerable: true, configurable: true });
      r.preview = sessionPreview(input.text, !!input.attachments?.length); r.activity = Date.now(); if (!r.title) r.title = input.text.trim().slice(0, 80); r.effort = input.thinkingLevel ?? r.effort;
      try { this.save(); } catch (error) { delete r.keys[input.idempotencyKey]; Object.assign(r, previousMetadata); throw error; }
      this.invalidateDesktopHistory(r);
      this.runs.set(r.id, { id: runId, text: '', started: Date.now(), items: new Map() }); this.update({ type: 'run_started', sessionKey: r.id, runId });
      // Desktop stores the request input before native serde can supply defaults.
      const params = { threadId: r.threadId, input: [{ type: 'text', text: input.text, text_elements: [] }, ...images.map(a => ({ type: 'image', url: `data:${a.mimeType};base64,${a.content}` }))], ...(desktopOwned ? {} : { model: r.model, effort: r.effort, ...(r.serviceTier !== undefined ? { serviceTier: r.serviceTier } : {}), ...turnPermissions }), clientUserMessageId: input.idempotencyKey };
      // Retire before dispatch, including rejected/unknown acknowledgements; no fresh fallback or replay.
      this.freshThreads.delete(r);
      const accepted = desktopOwned ? this.desktopTurn(r, params) : this.rpc.request('turn/start', params);
      if (this.starts.size >= 256) this.starts.delete(this.starts.keys().next().value!);
      this.starts.set(runId, accepted);
      this.pendingStarts.add(runId);
      const settled = () => { this.pendingStarts.delete(runId); };
      void accepted.then(settled, settled);
      void accepted.then(result => {
        const run = this.runs.get(r.id); if (run?.id !== runId) return;
        run.turnId = result.turn?.id;
        // A fast Desktop failure can reach the follower before the start ACK.
        // Reconcile only that confirmed turn; never dispatch or infer a new one.
        const snapshot = run.desktop && r.threadId ? this.desktop?.snapshots.get(r.threadId) : undefined;
        const terminal = run.turnId && snapshot?.fresh && desktopTurns(snapshot.state).find((turn: any) =>
          (turn.turnId ?? turn.id) === run.turnId && ['completed', 'interrupted', 'failed'].includes(turn.status));
        if (terminal) {
          run.final = (terminal.items ?? []).filter((item: any) => item.type === 'agentMessage').map((item: any) => item.text ?? '').join('\n\n');
          this.finish(r, terminal.status === 'interrupted' ? 'cancelled' : terminal.status === 'failed' ? 'error' : 'end_turn', terminal);
        }
      }).catch(error => {
        const current = this.runs.get(r.id);
        if (current?.id !== runId) return;
        // Notifications may already prove the turn started before its RPC acknowledgement was lost.
        if (current.turnId) return;
        if (error?.outcome === 'rejected') this.finish(r, 'error');
        else this.update({ type: 'error', sessionKey: r.id, runId, code: 'timeout', message: 'Codex has not confirmed this request. Check the conversation before sending it again.' });
      });
      return { runId };
    });
  }
  private notification(method: string, p: any, emittedAtMs?: unknown): void {
    const r = this.records.find(row => row.threadId === p.threadId); if (!r) return;
    if (method === 'turn/started' && typeof p.turn?.id === 'string' && p.turn.id) this.freshThreads.delete(r);
    if (method === 'thread/settings/updated' && this.loaded.has(r.id)) {
      const settings = nativeSettings(p.threadSettings);
      if (settings) this.rememberSettings(r, settings);
      this.scheduleDesktop(r); return;
    }
    if (method === 'serverRequest/resolved') {
      for (const [id, consent] of this.approvals) if (consent.entry === r && consent.wireId === p.requestId) {
        this.approvals.delete(id); this.update({ type: 'approval_resolved', approvalId: id, decision: 'expired' });
      }
      const group = this.questions.get(`${r.id}:${typeof p.requestId}:${p.requestId}`);
      if (group?.entry === r) {
        this.questions.delete(`${r.id}:${typeof p.requestId}:${p.requestId}`);
        for (const id of group.pending.keys()) this.update({ type: 'question_resolved', sessionKey: r.id, questionId: id });
      }
      for (const [id, asked] of this.elicitations) if (asked.entry === r && asked.wireId === p.requestId) this.settleElicitation(id, 'expired');
      this.scheduleDesktop(r); return;
    }
    const run = this.runs.get(r.id);
    if (this.loaded.has(r.id) && !run?.desktop && (method === 'item/started' || method === 'item/completed')
      && typeof p.item?.id === 'string') {
      // A persisted item may arrive after the turn's terminal notification.
      this.invalidateDesktopHistory(r); this.scheduleDesktop(r);
    }
    if (!run || run.desktop) return;
    this.scheduleDesktop(r);
    if (method === 'turn/started') {
      const id = p.turn?.id;
      if (typeof id === 'string' && id.length > 0 && id.length <= 256) {
        if (!run.turnId || run.turnId === id) this.invalidateDesktopHistory(r);
        if (!run.turnId) run.turnId = id;
      }
      return;
    }
    if (p.turnId && run.turnId && p.turnId !== run.turnId) return;
    const base = { sessionKey: r.id, runId: run.id, turnId: run.turnId, inputMessageId: run.inputMessageId, inputMessageKey: run.inputMessageKey };
    // Older producers omit lifecycle clocks; emission/receipt is observation only.
    const observedAt = (nativeAtMs?: unknown) => codexItemTimestamp(nativeAtMs) ?? codexItemTimestamp(emittedAtMs) ?? Date.now();
    // The first sighting fixes an item's start; later notifications cannot advance it.
    const itemClock = (id: string, startedAtMs?: unknown, completion?: { atMs: unknown }): CodexItemClock => {
      const clocks = run.itemClocks ??= new Map();
      let clock = clocks.get(id);
      if (!clock) {
        if (clocks.size >= 512) clocks.delete(clocks.keys().next().value!);
        clock = { startedAtMs: observedAt(startedAtMs) };
        clocks.set(id, clock);
      }
      if (completion && clock.completedAtMs === undefined) clock.completedAtMs = Math.max(observedAt(completion.atMs), clock.startedAtMs ?? 0);
      return clock;
    };
    if (method === 'item/agentMessage/delta' && typeof p.delta === 'string') {
      if (typeof p.itemId !== 'string') return;
      if (run.itemId !== p.itemId) { run.itemId = p.itemId; if (run.text) run.text += '\n\n'; }
      const item = run.items.get(p.itemId) ?? { id: p.itemId, type: 'agentMessage', text: '' };
      item.text = (item.text + p.delta).slice(-128000); run.items.set(p.itemId, item);
      run.text = (run.text + p.delta).slice(-128000); this.update({ type: 'agent_message_chunk', ...base, text: run.text, textMode: 'snapshot', timestampMs: itemClock(p.itemId).startedAtMs });
    }
    if (method === 'item/reasoning/summaryTextDelta' && typeof p.delta === 'string') this.update({ type: 'agent_thought_chunk', ...base, text: p.delta });
    if (method === 'item/started' || method === 'item/completed') {
      const item = p.item; if (!item || typeof item.id !== 'string') return;
      const clock = method === 'item/started' ? itemClock(item.id, p.startedAtMs) : itemClock(item.id, undefined, { atMs: p.completedAtMs });
      // Only the original owned input's receipt proves the main run anchor.
      if (!run.inputMessageId && item.type === 'userMessage' && typeof item.clientId === 'string'
        && Object.hasOwn(r.keys, item.clientId) && r.keys[item.clientId].runId === run.id
        && run.turnId && item.id.length > 0 && item.id.length <= 256) {
        run.inputMessageId = item.id; run.inputMessageKey = item.clientId;
        // Same-run enrichment does not represent another native start. Send it
        // immediately, even when the next item is a long-running tool.
        this.update({ type: 'run_started', sessionKey: r.id, runId: run.id, turnId: run.turnId, inputMessageId: item.id, inputMessageKey: run.inputMessageKey });
      }
      if (this.items.size >= 512) this.items.delete(this.items.keys().next().value!);
      this.items.set(item.id, item);
      if (run.items.size >= 512 && !run.items.has(item.id)) run.items.delete(run.items.keys().next().value!);
      // Native search/image-view items omit status in started notifications. Keep
      // confirmed lifecycle only in this run's overlay, not native storage.
      run.items.set(item.id, ['webSearch', 'imageView'].includes(item.type) && item.status === undefined
        ? { ...item, status: method === 'item/started' ? 'inProgress' : 'completed' } : item);
      if (item.type === 'agentMessage' && method === 'item/completed') run.final = String(item.text ?? '').slice(-128000);
      const tool = codexTool(run.items.get(item.id));
      if (tool && method === 'item/started') this.update({ type: 'tool_call', ...base, toolCallId: item.id, title: tool.name, kind: tool.name, rawInput: tool.input, status: tool.status,
        ...(clock.startedAtMs !== undefined ? { startedAtMs: clock.startedAtMs } : {}) });
      if (tool && method === 'item/completed') this.update({ type: 'tool_call_update', ...base, toolCallId: item.id, status: tool.status, rawOutput: tool.output,
        ...codexToolTiming(run.items.get(item.id), tool.status, clock) });
    }
    if (method === 'turn/completed' && p.turn?.id === run.turnId && ['completed', 'interrupted', 'failed'].includes(p.turn.status)) {
      this.finish(r, p.turn.status === 'interrupted' ? 'cancelled' : p.turn.status === 'failed' ? 'error' : 'end_turn', p.turn);
    }
  }
  private interaction(frame: any, desktop = false): void {
    const p = frame.params ?? {}, r = this.records.find(row => row.threadId === p.threadId), run = r && this.runs.get(r.id);
    if (!desktop && frame.method === 'mcpServer/elicitation/request' && r && run && this.elicit(frame, r, run)) return;
    if (!r || !run?.turnId || p.turnId !== run.turnId || this.approvals.size + this.questions.size + this.elicitations.size >= 32) { if (!desktop) this.rpc.refuse(frame.id); return; }
    const remember = () => { if (!desktop) { if (this.rawRequests.size >= 64) this.rawRequests.delete(this.rawRequests.keys().next().value!); this.rawRequests.set(`${r.id}:${typeof frame.id}:${frame.id}`, frame); this.scheduleDesktop(r); } };
    if (['item/commandExecution/requestApproval', 'item/fileChange/requestApproval', 'item/permissions/requestApproval'].includes(frame.method)) {
      const id = randomUUID(), item = this.items.get(p.itemId);
      const category = frame.method.includes('fileChange') ? 'file' : frame.method.includes('permissions') ? 'permissions' : p.networkApprovalContext ? 'network' : 'command';
      const command = category === 'file' ? JSON.stringify(item?.changes ?? { grantRoot: p.grantRoot }) : category === 'permissions' ? JSON.stringify(p.permissions) : p.command ?? JSON.stringify(p.networkApprovalContext ?? {});
      const approval: Consent['approval'] = { kind: 'exec', id, category, command, reason: p.reason, cwd: p.cwd ?? r.cwd ?? this.project, decisions: ['allow-once', 'deny'], expiresAtMs: null };
      if (typeof command !== 'string' || !command.trim() || command === '{}' || command.length > 128000) { if (!desktop) this.rpc.refuse(frame.id); return; }
      remember(); this.approvals.set(id, { desktop, wireId: frame.id, entry: r, turnId: run.turnId, approval, permissions: category === 'permissions' ? p.permissions : undefined });
      this.update({ type: 'approval_requested', sessionKey: r.id, approval }); return;
    }
    if (['item/tool/requestUserInput', 'tool/requestUserInput'].includes(frame.method) && Array.isArray(p.questions) && p.questions.length > 0 && p.questions.length <= 10 && !p.questions.some((q: any) => q.isSecret)) {
      if (this.questions.has(`${r.id}:${typeof frame.id}:${frame.id}`)) return;
      const fields = p.questions.map((q: any) => {
        if (!q || typeof q.id !== 'string' || !q.id || ['__proto__', 'constructor', 'prototype'].includes(q.id) || typeof q.question !== 'string' || (q.options != null && (!Array.isArray(q.options) || q.options.length > 20 || q.options.some((o: any) => typeof o.label !== 'string' || !o.label)))) throw new Error('Unsupported question format');
        return { id: q.id, title: q.question.slice(0, 2000), header: q.header, options: (q.options ?? []).map((o: any) => ({ label: o.label, description: o.description })), allowCustom: q.isOther === true || !q.options?.length };
      });
      if (new Set(fields.map((f: any) => f.id)).size !== fields.length) { if (!desktop) this.rpc.refuse(frame.id); return; }
      const id = randomUUID();
      const question: AgentQuestion = { id, kind: 'form', title: fields[0].title, fields, expiresAtMs: null };
      remember(); this.questions.set(`${r.id}:${typeof frame.id}:${frame.id}`, { desktop, wireId: frame.id, entry: r, turnId: run.turnId, pending: new Map([[id, { question, nativeId: fields[0].id }]]), answers: Object.create(null) });
      this.update({ type: 'question_requested', sessionKey: r.id, question }); return;
    }
    if (!desktop) this.rpc.refuse(frame.id);
    else throw new Error('Unsupported native request');
  }
  /** Whether a listener took the request over; without one it is refused as every unknown request is. */
  private elicit(frame: any, r: Entry, run: Run): boolean {
    const p = frame.params, request = plainElicitation(p);
    // Native cannot always name the turn a tool asked in; one it does name must be this one.
    if (!request || !this.listenerCount('elicitation') || run.desktop || !run.turnId || (p.turnId != null && p.turnId !== run.turnId)
      || this.approvals.size + this.questions.size + this.elicitations.size >= 32) return false;
    const { accept, ...shown } = request, id = randomUUID();
    this.elicitations.set(id, { wireId: frame.id, entry: r, accept });
    this.emit('elicitation', { id, key: r.id, ...shown } satisfies CodexElicitation);
    return true;
  }
  /** The user's answer to an `elicitation`. Throws once it is settled. However it ends, an `approval_resolved` update names it. */
  answerElicitation(id: string, allow: boolean): void {
    const asked = this.elicitations.get(id);
    if (!asked) throw new Error('Approval is no longer pending');
    this.rpc.respond(asked.wireId, allow ? asked.accept : DECLINED_ELICITATION);
    this.settleElicitation(id, allow ? 'allow-once' : 'deny');
  }
  private settleElicitation(id: string, decision: 'allow-once' | 'deny' | 'expired'): void {
    this.elicitations.delete(id); this.update({ type: 'approval_resolved', approvalId: id, decision });
  }
  private finish(r: Entry, stopReason: 'end_turn' | 'cancelled' | 'error', nativeTurn?: any): void {
    const run = this.runs.get(r.id); if (!run) return;
    this.runs.delete(r.id);
    if (r.threadId) this.changedSinceList.set(r.threadId, this.listReads);
    this.invalidateDesktopHistory(r);
    for (const [id, c] of this.approvals) if (c.entry === r) { this.approvals.delete(id); this.update({ type: 'approval_resolved', approvalId: id, decision: 'expired' }); }
    for (const [id, group] of this.questions) if (group.entry === r) { this.questions.delete(id); for (const q of group.pending.keys()) this.update({ type: 'question_resolved', sessionKey: r.id, questionId: q }); }
    for (const [id, asked] of this.elicitations) if (asked.entry === r) {
      try { this.rpc.respond(asked.wireId, DECLINED_ELICITATION); } catch { /* The process that asked is gone. */ }
      this.settleElicitation(id, 'expired');
    }
    const reply = sessionPreview(run.final);
    if (reply) { r.preview = reply; r.activity = Date.now(); }
    this.save(); this.scheduleDesktop(r);
    const generated = [...run.items.values()].flatMap(item => codexGeneratedImage(item)?.attachments ?? []);
    const terminalMessage = stopReason === 'error' ? codexTurnFailure({ id: run.turnId ?? `run:${run.id}`, status: 'failed', ...nativeTurn }) : undefined;
    const finalItems = nativeTurn?.items?.length ? nativeTurn.items : [...run.items.values()];
    const finalReplyId = codexFinalReplyId(finalItems);
    const lastAgentId = finalItems.filter((item: any) => item.type === 'agentMessage').at(-1)?.id;
    const timestampMs = stopReason === 'end_turn' && nativeTurn?.id === run.turnId
      && (generated.length || (finalReplyId !== undefined && finalReplyId === lastAgentId)) ? codexReplyTimestamp(nativeTurn) : undefined;
    this.update({ type: 'run_finished', sessionKey: r.id, runId: run.id, stopReason, ...(terminalMessage ? { terminalMessage,
      message: { role: 'assistant', content: terminalMessage.text } } : run.final || generated.length ? { message: { role: 'assistant', content: run.final ?? '', ...(timestampMs !== undefined ? { timestampMs } : {}), ...(generated.length ? { attachments: generated } : {}), model: r.model, provider: r.provider } } : {}) });
    this.update({ type: 'session_info_update', session: this.descriptor(r) });
    this.armWriterRelease(r, CHAT_WRITER_RELEASE_MS);
  }
  private get queueAvailable(): boolean {
    return !this.stopped && !this.disconnected && !this.queueUnsupported.has(this.rpc) && !!this.options.device && !this.desktop?.ready
      && supportsNativeQueue(this.rpc.nativeVersion);
  }
  private queueEligible(r: Entry): boolean {
    return this.queueAvailable && r.native === true && !!r.threadId && r.id === `native:${r.threadId}`
      && !!r.activity && !!r.cwd && !r.archived && !r.permissionsUnconfirmed && !this.loaded.has(r.id)
      && this.heldElsewhere.has(r.id) && projectDescriptor(r.cwd).available;
  }
  /** Read-only and off the critical path of both history and older clients' holder controls. */
  private probeQueue(r: Entry): void {
    if (this.queueProbes.has(r) || !this.queueEligible(r) || !r.threadId || !r.cwd) return;
    const probe = { ready: false }, rpc = this.rpc;
    this.queueProbes.set(r, probe);
    void checkNativeQueue(rpc, r.threadId, r.cwd).then(reason => {
      if (this.queueProbes.get(r) !== probe) return;
      if (reason === 'unsupported') return this.disableQueue(rpc);
      if (reason || !this.queueEligible(r)) { this.queueProbes.delete(r); return; }
      probe.ready = true;
      this.update({ type: 'session_info_update', session: this.descriptor(r) });
    });
  }
  private disableQueue(rpc: CodexRpc): void {
    if (this.rpc !== rpc) return;
    this.queueUnsupported.add(rpc);
    for (const entry of this.queueProbes.keys()) this.retireQueue(entry);
  }
  private async queuePrompt(p: Record<string, unknown>): Promise<QueueReceipt> {
    if (!isSubmission(p)) return rejected('invalid');
    // Do not import a session, obtain a writer or create a run on behalf of a queue request.
    const r = this.records.find(row => row.id === p.sessionKey);
    if (!r) return rejected('unavailable');
    return this.serial(r, async () => {
      const previous = queueReceipt(r, p.idempotencyKey, p.message);
      if (previous) return previous;
      if (Object.hasOwn(r.keys, p.idempotencyKey)) return rejected('conflict');
      if (!this.queueAvailable) return rejected('unsupported');
      const rpc = this.rpc, probe = this.queueProbes.get(r), threadId = r.threadId, cwd = r.cwd;
      const current = () => !this.holderRelease && this.rpc === rpc && this.queueProbes.get(r) === probe
        && this.records.includes(r) && r.threadId === threadId && r.cwd === cwd && this.queueEligible(r)
        && (!this.runs.has(r.id) || this.runs.get(r.id)?.external === true);
      if (!probe?.ready || !threadId || !cwd || !current()) return rejected('unavailable');
      const reason = await checkNativeQueue(rpc, threadId, cwd);
      if (!current()) return rejected('unavailable');
      if (reason) {
        if (reason === 'unsupported') this.disableQueue(rpc);
        else this.retireQueue(r);
        return rejected(reason);
      }
      const result = await enqueueNativeText(rpc, threadId, r, () => {
        if (this.stopped || this.rpc !== rpc) throw new Error('Retired Codex queue writer');
        this.save();
      }, p);
      if (result.status === 'rejected' && result.reason === 'unsupported') this.disableQueue(rpc);
      else if (result.status !== 'rejected' && current()) this.watchExternalRun(r);
      return result;
    });
  }
  private retireQueue(r: Entry): void {
    const ready = this.queueProbes.get(r)?.ready;
    this.queueProbes.delete(r);
    if (ready && this.records.includes(r)) this.update({ type: 'session_info_update', session: this.descriptor(r) });
  }
  private setHeld(r: Entry, held: boolean, matchesRequestedWriter = false): void {
    if (!r.native) return;
    const changed = this.heldElsewhere.has(r.id) !== held;
    if (held) {
      this.heldElsewhere.add(r.id);
      if (matchesRequestedWriter) this.probeQueue(r);
      else this.retireQueue(r);
    } else { this.heldElsewhere.delete(r.id); this.heldApps.delete(r.id); this.queueProbes.delete(r); }
    if (changed && this.records.includes(r)) this.update({ type: 'session_info_update', session: this.descriptor(r) });
  }
  /**
   * Without a Desktop broker, a process holding an imported conversation (Codex in
   * the ChatGPT app keeps every conversation it opened) refuses this Bridge's
   * resume. Find out when a phone opens it, so the phone offers a copy before
   * anything is typed instead of refusing the send.
   */
  private checkHeld(r: Entry): Promise<boolean | undefined> | undefined { return this.heldCheckDue(r) ? this.probeHeld(r) : undefined; }
  private heldCheckDue(r: Entry): boolean {
    if (!r.native || this.runs.has(r.id) || !this.canAskWhoHolds(r)) return false;
    // Asking loads a free conversation, which keeps others out for about a minute. Once known as held it is asked again, so that it can clear.
    if (this.heldElsewhere.has(r.id)) return true;
    const last = this.heldProbes.get(r.id);
    return this.options.heldProbe !== 'beforeSend' && !(last && Date.now() - last.at < HELD_RECHECK_MS);
  }
  private canAskWhoHolds(r: Entry): boolean {
    return !this.stopped && !this.disconnected && !!r.threadId && !!r.activity && !this.loaded.has(r.id) && !this.desktop?.ready && hasNativeWriterLock(this.rpc.nativeVersion);
  }
  /**
   * Whether another process holds the conversation: proven only by a refused
   * resume; one that succeeds is left again at once. Concurrent askers share one
   * probe. Undefined when it cannot tell (an unknown outcome concludes nothing).
   * Asked only of native versions with the writer lock.
   */
  private probeHeld(r: Entry): Promise<boolean | undefined> {
    const last = this.heldProbes.get(r.id);
    if (last && (last.pending || Date.now() - last.at < HELD_PROBE_REUSE_MS)) return last.result;
    const rpc = this.rpc, threadId = r.threadId;
    const result = this.serial(r, async (): Promise<boolean | undefined> => {
      const run = this.runs.get(r.id);
      if (this.rpc !== rpc || !threadId || r.threadId !== threadId || this.loaded.has(r.id) || (run && !run.external)) return undefined;
      try {
        if (!this.threadOwners.claim(threadId, true)) throw new CodexRpcError(EXTERNAL_BUSY, 'rejected', 'native_writer_busy');
        await rpc.request('thread/resume', { threadId, excludeTurns: true });
      } catch (error) {
        if (this.rpc !== rpc || this.stopped || this.disconnected || r.threadId !== threadId) return undefined;
        if (!(error instanceof CodexRpcError && error.outcome === 'rejected' && error.code === 'native_writer_busy')) {
          if (error instanceof CodexRpcError && error.outcome === 'uncertain') this.threadOwners.loaded(threadId, true);
          this.retireQueue(r);
          return undefined;
        }
        this.threadOwners.release(threadId);
        this.setHeld(r, true, error.matchesRequestedWriter);
        this.lookUpHolderApp(r);
        return true;
      }
      this.setHeld(r, false);
      // Until native unloads it, other processes are refused because of this one.
      this.threadOwners.loaded(threadId, true); this.threadOwners.release(threadId, NATIVE_UNLOAD_MS);
      await rpc.request('thread/unsubscribe', { threadId }).catch(() => {});
      return false;
    });
    const probe = { at: Date.now(), pending: true, rpc, result };
    this.heldProbes.set(r.id, probe);
    void result.catch(() => undefined).finally(() => { probe.pending = false; probe.at = Date.now(); });
    return result;
  }
  private get holderSystem(): HolderSystem { return this.options.holderSystem ?? nodeHolderSystem; }
  private get lockDirectory(): string { return join(this.options.env?.CODEX_HOME || process.env.CODEX_HOME || join(homedir(), '.codex'), 'thread-writer-locks'); }
  /** A phone can ask the desktop app holding a conversation to quit: macOS device pairings, without a Desktop broker. */
  private get holderReleaseAvailable(): boolean {
    return this.holderSystem.platform === 'darwin' && !!this.options.device && !this.desktop?.ready && hasNativeWriterLock(this.rpc.nativeVersion);
  }
  /** Which desktop app holds a conversation another process refused us, so the phone can name it and offer to quit it. */
  private lookUpHolderApp(r: Entry): void {
    const threadId = r.threadId, known = this.heldApps.get(r.id);
    if (!threadId || !this.holderReleaseAvailable || this.holderLookups.has(r.id) || (known && Date.now() - known.at < HOLDER_APP_REUSE_MS)) return;
    const lookup = findHolderApp(join(this.lockDirectory, `${threadId}.lock`), this.holderSystem).catch(() => undefined).then(app => {
      if (!this.heldElsewhere.has(r.id) || r.threadId !== threadId) return;
      const previous = this.heldApps.get(r.id)?.app.name;
      if (app) this.heldApps.set(r.id, { app, at: Date.now() }); else this.heldApps.delete(r.id);
      if (previous !== app?.name && this.records.includes(r)) this.update({ type: 'session_info_update', session: this.descriptor(r) });
    }).finally(() => this.holderLookups.delete(r.id));
    this.holderLookups.set(r.id, lookup);
  }
  /**
   * A phone asks the desktop app that holds an imported conversation to quit,
   * so the conversation continues here (owner decision 2026-12-03; the phone
   * states plainly that the app quits). Only an allowed app's own Codex child
   * counts as that app. An unfinished turn in any conversation the app holds
   * refuses the request, and the app is asked as its own Quit command would ask,
   * never forced. Requests run one at a time.
   */
  private releaseHolder(r: Entry): Promise<HolderRelease> {
    if (!r.native || !r.threadId || !this.holderReleaseAvailable) throw new Error('Quitting the app on the computer is unavailable for this conversation');
    const release = (this.holderRelease ?? Promise.resolve()).catch(() => undefined).then(() => this.releaseHolderNow(r));
    this.holderRelease = release;
    void release.catch(() => undefined).finally(() => { if (this.holderRelease === release) this.holderRelease = undefined; });
    return release;
  }
  private async releaseHolderNow(r: Entry): Promise<HolderRelease> {
    const threadId = r.threadId!, lockPath = join(this.lockDirectory, `${threadId}.lock`), system = this.holderSystem;
    const outcome = (result: HolderRelease): HolderRelease => {
      this.emit('diagnostic', { reason: result.released ? 'holder_release_released' : `holder_release_${result.reason}`, pendingCount: 0 });
      return result;
    };
    this.heldProbes.delete(r.id);
    const held = await this.probeHeld(r);
    if (held === false) return outcome({ released: true });
    if (held === undefined) return outcome({ released: false, reason: 'did_not_quit' });
    const app = await findHolderApp(lockPath, system).catch(() => undefined);
    if (!app) {
      if (this.heldApps.delete(r.id) && this.records.includes(r)) this.update({ type: 'session_info_update', session: this.descriptor(r) });
      return outcome({ released: false, reason: 'not_quittable' });
    }
    this.heldApps.set(r.id, { app, at: Date.now() });
    const busy = await this.holderAppBusy(app);
    if (busy !== false) return outcome({ released: false, reason: busy ? 'busy' : 'did_not_quit' });
    if (!await requestAppQuit(app, system) || !await waitForLockRelease(lockPath, HOLDER_QUIT_WAIT_MS, system)) return outcome({ released: false, reason: 'did_not_quit' });
    this.heldProbes.delete(r.id);
    return outcome(await this.probeHeld(r) === false ? { released: true } : { released: false, reason: 'did_not_quit' });
  }
  /**
   * Whether the app is running a turn in any conversation it holds: an
   * unfinished latest turn started within twelve hours (a running turn reads
   * as interrupted without a completion time from another process). Undefined
   * when it cannot tell, which refuses the quit.
   */
  private async holderAppBusy(app: HolderApp): Promise<boolean | undefined> {
    let names: string[];
    try { names = readdirSync(this.lockDirectory).filter(name => name.endsWith('.lock') && ID.test(name.slice(0, -5))); }
    catch { return undefined; }
    if (names.length > 64) return undefined;
    const holders = await fileHolders(names.map(name => join(this.lockDirectory, name)), this.holderSystem);
    if (!holders) return undefined;
    const rpc = this.rpc, now = Date.now() / 1000, ours = new Map<number, boolean>();
    for (const [path, pids] of holders) {
      let held = false;
      for (const pid of pids) {
        if (!ours.has(pid)) ours.set(pid, await descendsFrom(pid, app.pid, this.holderSystem));
        held ||= ours.get(pid)!;
      }
      if (!held) continue;
      try {
        const latest = (await rpc.request('thread/turns/list', { threadId: basename(path, '.lock'), limit: 1, itemsView: 'summary', sortDirection: 'desc' })).data?.[0];
        if (latest && latest.completedAt == null && (latest.status === 'inProgress' || latest.status === 'interrupted')
          && !(Number.isFinite(latest.startedAt) && now - latest.startedAt >= 12 * 3600)) return true;
      } catch (error) {
        // A conversation without its first message has nothing on disk and runs nothing.
        if (!(error instanceof CodexRpcError && error.code === 'native_thread_unloaded')) return undefined;
      }
    }
    return false;
  }
  /** A phone is reading this conversation: keep an eye on a turn another process may be running in it. */
  private watchExternalRun(r: Entry): void {
    if (this.stopped || !r.threadId || !r.activity || this.loaded.has(r.id) || this.desktop?.ready || !hasNativeWriterLock(this.rpc.nativeVersion)) return;
    const run = this.runs.get(r.id); if (run && !run.external) return;
    const now = Date.now(), current = this.externalWatches.get(r.threadId);
    if (current) { current.expires = now + EXTERNAL_LEASE_MS; return; }
    if (this.externalWatches.size >= EXTERNAL_WATCH_LIMIT) {
      // Make room only from conversations nobody reads any more and where nothing is running.
      const idle = [...this.externalWatches].find(([, watch]) => watch.expires <= now && !this.runs.get(watch.entry.id)?.external);
      if (!idle) return;
      this.externalWatches.delete(idle[0]);
    }
    this.externalWatches.set(r.threadId, { entry: r, expires: now + EXTERNAL_LEASE_MS, probedAt: 0, changedAt: now });
    if (!this.externalTimer) { this.externalTimer = setInterval(() => { void this.pollExternalRuns(); }, EXTERNAL_POLL_MS); this.externalTimer.unref?.(); }
    void this.pollExternalRuns();
  }
  private async pollExternalRuns(): Promise<void> {
    if (this.externalPolling || this.stopped || this.disconnected) return;
    this.externalPolling = true;
    try {
      for (const [threadId, watch] of [...this.externalWatches]) {
        try { await this.readExternalRun(threadId, watch); }
        catch { /* An unreadable step is read again on the next round; nothing is concluded from it. */ }
      }
    } finally {
      this.externalPolling = false;
      if (!this.externalWatches.size && this.externalTimer) { clearInterval(this.externalTimer); this.externalTimer = undefined; }
    }
  }
  private async readExternalRun(threadId: string, watch: ExternalWatch): Promise<void> {
    const r = watch.entry, rpc = this.rpc, now = Date.now();
    const current = () => !this.stopped && !this.disconnected && this.rpc === rpc && this.externalWatches.get(threadId) === watch;
    const local = this.runs.get(r.id);
    // Our own writer, a local run or a Desktop broker supersede reading from history.
    if (!this.records.includes(r) || r.threadId !== threadId || this.loaded.has(r.id) || (local && !local.external) || this.desktop?.ready
      || (watch.expires <= now && !local?.external)) { this.externalWatches.delete(threadId); return; }
    const listed = await rpc.request('thread/turns/list', { threadId, limit: 3, itemsView: 'summary', sortDirection: 'desc' });
    if (!current() || !Array.isArray(listed.data)) return;
    const turns: any[] = [...listed.data].reverse(), latest = turns.at(-1);
    if (!latest || typeof latest.id !== 'string') return;
    const unfinished = ['inProgress', 'running', 'active'].includes(latest.status) || (latest.status === 'interrupted' && latest.completedAt == null);
    if (!unfinished) {
      // The turn this Bridge was reading has its native outcome now.
      if (local?.external && turns.some(turn => turn.id === local.turnId)) {
        const terminal = turns.find(turn => turn.id === local.turnId);
        const items = await this.externalItems(rpc, threadId, terminal.id);
        if (!current()) return;
        this.desktopSnapshot(threadId, { state: { turns: turns.map(turn => turn === terminal ? { ...turn, itemsView: items.complete ? 'full' : 'summary', items: items.rows } : turn), requests: [] }, source: 'native-history', fresh: true });
      }
      watch.turnId = undefined; watch.held = undefined; watch.signature = undefined;
      return;
    }
    // An unfinished turn runs only while some process holds the conversation.
    if (watch.turnId !== latest.id || watch.held === undefined || (now - watch.changedAt >= EXTERNAL_RECHECK_MS && now - watch.probedAt >= EXTERNAL_RECHECK_MS)) {
      watch.turnId = latest.id; watch.probedAt = now;
      // Nobody holding it means the turn's process is gone; the probe leaves the conversation again at once.
      watch.held = await this.probeHeld(r).catch(() => undefined);
      if (!current()) return;
    }
    if (watch.held === undefined) return;
    const items = await this.externalItems(rpc, threadId, latest.id);
    if (!current()) return;
    if (!watch.held) {
      if (local?.external) this.desktopSnapshot(threadId, { state: { turns: turns.map(turn => turn === latest ? { ...turn, status: 'interrupted', itemsView: items.complete ? 'full' : 'summary', items: items.rows } : turn), requests: [] }, source: 'native-history', fresh: true });
      return;
    }
    const signature = `${latest.id}:${items.rows.length}:${items.rows.at(-1)?.id ?? ''}`;
    if (signature !== watch.signature) { watch.signature = signature; watch.changedAt = now; }
    this.desktopSnapshot(threadId, { state: { turns: turns.map(turn => turn === latest ? { ...turn, turnId: turn.id, status: 'inProgress',
      // Native turn clocks are Unix seconds; the run's elapsed time starts where the turn did.
      ...(Number.isSafeInteger(turn.startedAt) && turn.startedAt > 0 ? { turnStartedAtMs: turn.startedAt * 1000 } : {}),
      itemsView: items.complete ? 'full' : 'summary', items: items.rows } : turn), requests: [] }, source: 'native-history', fresh: true });
    const run = this.runs.get(r.id);
    if (run?.desktop && run.turnId === latest.id) run.external = true;
  }
  /** The newest items of one turn, oldest first; `complete` when the turn's first item is among them. */
  private async externalItems(rpc: CodexRpc, threadId: string, turnId: string): Promise<{ rows: any[]; complete: boolean }> {
    const rows: any[] = []; let cursor: string | undefined;
    for (let page = 0; page < 4; page++) {
      const result = await rpc.request('thread/items/list', { threadId, turnId, limit: 50, sortDirection: 'desc', ...(cursor ? { cursor } : {}) });
      if (!Array.isArray(result.data)) throw new Error('Invalid native item history');
      for (const row of result.data) if (row?.item && typeof row.item === 'object') rows.push(row.item);
      cursor = typeof result.nextCursor === 'string' && result.nextCursor ? result.nextCursor : undefined;
      if (!cursor) return { rows: rows.reverse(), complete: true };
    }
    return { rows: rows.reverse(), complete: false };
  }
  /**
   * Leave an idle conversation so native unloads it and frees its writer lock:
   * Codex on the computer can then continue what the phone opened or answered.
   * A connected Desktop broker routes to this owner instead, and keeps it loaded.
   */
  private armWriterRelease(r: Entry, delayMs: number): void {
    const pending = this.writerReleases.get(r.id); if (pending) clearTimeout(pending);
    if (this.stopped) return;
    const timer = setTimeout(() => {
      this.writerReleases.delete(r.id);
      this.leaveIdle(r, () => this.armWriterRelease(r, delayMs));
    }, delayMs);
    timer.unref?.();
    this.writerReleases.set(r.id, timer);
  }
  /** `busy` is called instead when work or a question is pending. */
  private leaveIdle(r: Entry, busy?: () => void): void {
    const rpc = this.rpc;
    // A resume with an unknown outcome can have loaded it without this Bridge using it.
    const here = () => this.loaded.has(r.id) || this.threadOwners.has(r.threadId);
    if (this.stopped || this.disconnected || !here() || !this.records.includes(r)) return;
    void this.serial(r, async () => {
      if (this.rpc !== rpc || !here() || !r.threadId || !r.activity) return;
      if (this.desktop?.ready || !hasNativeWriterLock(rpc.nativeVersion)) return;
      const waiting = this.settingsWaiters.has(r.id) || [...this.approvals.values()].some(c => c.entry === r) || [...this.questions.values()].some(g => g.entry === r);
      if (this.runs.has(r.id) || waiting) { busy?.(); return; }
      this.loaded.delete(r.id); this.freshThreads.delete(r); this.effectiveSettings.delete(r.id);
      this.threadOwners.release(r.threadId, NATIVE_UNLOAD_MS);
      await rpc.request('thread/unsubscribe', { threadId: r.threadId });
    }).catch(() => { /* The next send reads native state again. */ });
  }
  // From here to `historyStamp`: called by the 4.0 engine, by no 3.x Bridge (docs/rules/codex.md, Codex hooks for the 4.0 engine).
  /** Persisted permission guards. Listing them starts no native process. */
  unconfirmedSessions(): string[] {
    return this.records.filter(row => row.permissionsUnconfirmed === true).map(row => row.id);
  }
  /** The Codex conversation behind a session key, imported or not. Undefined before its first message. */
  nativeRef(key: string): { nativeId: string; cwd: string } | undefined {
    const r = this.records.find(row => row.id === key);
    if (r) return r.threadId && r.activity ? { nativeId: r.threadId, cwd: r.cwd ?? this.project } : undefined;
    const thread = this.native.get(key) ?? this.archivedNative.get(key);
    return thread && { nativeId: thread.id, cwd: thread.cwd };
  }
  /** `external`: another process runs it, so it can be neither stopped nor guided from here. Guidance also needs the turn ID. */
  activeRun(key: string): { runId: string; turnId?: string; external: boolean } | undefined {
    const run = this.runs.get(key);
    return run && { runId: run.id, turnId: run.turnId, external: run.external === true };
  }
  /** Newest first. Read-only: it neither loads nor imports the conversation. */
  turns(key: string, page: { limit: number; cursor?: string }): Promise<{ turns: CodexTurn[]; cursor?: string }> {
    return this.readNative(async () => {
      const threadId = this.nativeRef(key)?.nativeId;
      if (!threadId && !this.records.some(r => r.id === key)) throw new Error('Session unavailable; refresh the conversation list');
      if (!threadId) return { turns: [] };
      const result = await this.rpc.request('thread/turns/list', { threadId, limit: page.limit, itemsView: 'summary', sortDirection: 'desc', ...(page.cursor ? { cursor: page.cursor } : {}) });
      if (!Array.isArray(result?.data)) throw new Error('Invalid native turn list');
      return { turns: result.data.map(codexTurn), ...(typeof result.nextCursor === 'string' && result.nextCursor ? { cursor: result.nextCursor } : {}) };
    });
  }
  readConfig(cwd: string): Promise<CodexDefaults> {
    return this.readNative(async () => codexDefaults((await this.rpc.request('config/read', { includeLayers: false, cwd }))?.config));
  }
  /** `provider` as `readConfig` or a conversation names it; Codex's own default is OpenAI. */
  modelCatalog(provider = 'openai'): Promise<CodexModel[]> {
    return this.readNative(async () => (await this.refreshModels()).map(model => codexModel(model, provider)));
  }
  /** Makes a folder the user chose usable as `projectId` in `sessions.create`. */
  addProject(path: string): ProjectDescriptor {
    if (!this.options.device) throw new Error('Project browsing is unavailable');
    const project = projectDescriptor(canonicalProject(path));
    if (!project.available) throw new Error('Project is unavailable; refresh the project list');
    this.rememberProject(project.path);
    return this.projects.get(project.id)!;
  }
  /** Equal stamps: the stored history has not changed since. As fresh as the last session list, so undefined from the start of a run until the first list after it, and when nothing proves it. */
  historyStamp(key: string): string | undefined {
    const nativeId = this.runs.has(key) ? undefined : this.nativeRef(key)?.nativeId;
    if (!nativeId || this.changedSinceList.has(nativeId)) return undefined;
    const thread = this.native.get(`native:${nativeId}`) ?? this.archivedNative.get(`native:${nativeId}`);
    return thread ? rolloutStamp(thread) : undefined;
  }
  private readNative<T>(operation: () => Promise<T>): Promise<T> {
    return this.updateAdmission.request(async () => { await this.recover(); return operation(); });
  }
  // A turn another process runs is not this Bridge's work and does not hold back an update.
  prepareForUpdate(): boolean { return this.updateAdmission.prepare(() => [...this.runs.values()].some(run => !run.external) || this.pendingStarts.size > 0); }

  async stop(): Promise<void> {
    if (this.stopped) return; this.stopped = true; this.freshThreads.clear(); this.artifacts.clear(); this.elicitations.clear();
    for (const timer of this.writerReleases.values()) clearTimeout(timer); this.writerReleases.clear();
    if (this.externalTimer) clearInterval(this.externalTimer); this.externalTimer = undefined; this.externalWatches.clear();
    this.invalidateDesktopHistory();
    this.retireDesktopFollowers();
    for (const waiter of this.settingsWaiters.values()) { clearTimeout(waiter.timer); waiter.reject(new Error('Codex Bridge stopped')); }
    this.settingsWaiters.clear(); this.sessionActivity?.stop(); this.desktop?.stop();
    this.profile.clear(); await this.rpc.stop(); this.artifacts.clear();
    this.threadOwners.close(); this.releaseOwnerLock();
  }
}
