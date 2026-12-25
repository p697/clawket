import { OwnerLockError, SessionOwnerLock, sessionOwner, sessionWanted } from '../session-owner.js';

const WANTED_POLL_MS = 2_000;
/**
 * Windows ends a Bridge without letting it clean up and reports no start time
 * here, so its lock would turn whatever program gets its process number later
 * into an owner that refuses the conversation for good. Bridges without this
 * lock never refused; there, a live owner is only a name.
 */
const provesOwner = () => process.platform !== 'win32';

/**
 * The conversations this process's App Server has loaded, told to Clawket's
 * other processes (docs/rules/session-owners.md). Codex versions with their own
 * writer lock keep a second writer out themselves, so the record only names the
 * owner; for the others it is the only guard between two Clawket processes.
 */
export class CodexThreadOwners {
  private readonly held = new Map<string, { lock: SessionOwnerLock; native: boolean }>();
  /** Left here, but native has not unloaded them yet. */
  private readonly leaving = new Map<SessionOwnerLock, ReturnType<typeof setTimeout>>();
  private poll?: ReturnType<typeof setInterval>;

  /** `onWanted` is called for an idle conversation another Clawket process is waiting for. */
  constructor(private readonly isIdle: (threadId: string) => boolean, private readonly onWanted: (threadId: string) => void) {}

  /** Before native loads an existing conversation. False when another Clawket process has it. */
  claim(threadId: string, nativeLock: boolean): boolean {
    if (this.held.has(threadId)) return true;
    if (nativeLock) {
      // Native does not know an owner whose Codex version takes no native lock.
      const owner = sessionOwner('codex', threadId);
      return !owner || owner.native || !provesOwner();
    }
    try { this.held.set(threadId, { lock: new SessionOwnerLock('codex', threadId), native: false }); }
    catch (error) {
      // Unusable local files name no owner: continue as Bridges without this lock do.
      return !(provesOwner() && error instanceof OwnerLockError && error.contended);
    }
    return true;
  }

  /** Whether native has the conversation loaded, or may have it after an unknown outcome. */
  has(threadId: string | undefined): boolean { return !!threadId && this.held.has(threadId); }

  /** Native has loaded the conversation, or may have: an existing one after `claim`, a new one or a branch. */
  loaded(threadId: string, nativeLock: boolean): void {
    if (!this.held.has(threadId)) {
      try { this.held.set(threadId, { lock: new SessionOwnerLock('codex', threadId, { native: nativeLock }), native: nativeLock }); }
      catch { return; /* It is loaded already; without the record others only cannot name this process. */ }
    }
    if (!nativeLock || this.poll) return;
    this.poll = setInterval(() => {
      for (const [id, { native }] of this.held) if (native && this.isIdle(id) && sessionWanted('codex', id)) this.onWanted(id);
    }, WANTED_POLL_MS);
    this.poll.unref?.();
  }

  /** The conversation was left. Native may need `unloadMs` more before another process can load it. */
  release(threadId: string | undefined, unloadMs = 0): void {
    const entry = threadId && this.held.get(threadId);
    if (!entry) return;
    this.held.delete(threadId);
    if (!this.held.size) this.stopPolling();
    if (!unloadMs) { entry.lock.close(); return; }
    const timer = setTimeout(() => { this.leaving.delete(entry.lock); entry.lock.close(); }, unloadMs);
    timer.unref?.();
    this.leaving.set(entry.lock, timer);
  }

  /** The App Server is gone, and everything it had loaded with it. */
  close(): void {
    this.stopPolling();
    for (const { lock } of this.held.values()) lock.close();
    this.held.clear();
    for (const [lock, timer] of this.leaving) { clearTimeout(timer); lock.close(); }
    this.leaving.clear();
  }

  private stopPolling(): void { if (this.poll) clearInterval(this.poll); this.poll = undefined; }
}
