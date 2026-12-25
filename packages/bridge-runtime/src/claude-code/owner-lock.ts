import { OwnerLock, OwnerLockError, type OwnerLockProblem } from '../session-owner.js';
import { ClaudeFault } from './errors.js';

const MESSAGES: Record<Exclude<OwnerLockProblem, 'unverified'>, string> = {
  directory: 'Invalid Claude owner directory',
  create: 'Cannot create Claude owner lock',
  recovering: 'Claude owner recovery is already in progress',
  malformed: 'Invalid Claude owner lock',
  process: 'Invalid Claude owner process',
  held: 'This Claude pairing already has a Bridge owner',
  changed: 'Claude owner changed during recovery',
};

/** One Bridge per pairing state directory. Native conversations use `SessionOwnerLock`. */
export class ClaudeOwnerLock {
  private readonly lock: OwnerLock;
  constructor(directory: string) {
    try { this.lock = new OwnerLock(directory); }
    catch (error) {
      if (!(error instanceof OwnerLockError)) throw error;
      throw error.problem === 'unverified' ? error.cause : new ClaudeFault(MESSAGES[error.problem]);
    }
  }
  close(): void { this.lock.close(); }
}
