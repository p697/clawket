import { randomBytes } from 'node:crypto';
import { isAbsolute, join } from 'node:path';
import { registration } from './letter';
import type { Device, DeviceKind, PushReg, Scope } from '@clawket/inbox';
import { fromBase64Url } from '@clawket/link';
import { covers, isScope, type Receiver } from './permissions';
import { VersionedFile, isJson, type Json, type Trouble } from './store/files';
import { uncertain } from './store/receipts';
import { gatewayOrigin } from './target';

export interface Replacement {
  agent: string;
  fp: string;
  project?: string;
  write?: boolean;
  approve?: boolean;
  moves?: { key: string; nativeId: string }[];
  suspended?: boolean;
  endpoint?: string;
}

const isId = (v: unknown): v is string => typeof v === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,199}$/.test(v);

/** One-to-one only. No paths, messages, titles or arbitrary metadata. */
export function isMoves(value: unknown): value is NonNullable<Replacement['moves']> {
  if (!Array.isArray(value) || value.length > 256) return false;
  const keys = new Set<string>(), native = new Set<string>();
  for (const row of value) {
    if (!isJson(row) || Object.keys(row).length !== 2 || !isId(row.key) || !isId(row.nativeId)
      || keys.has(row.key) || native.has(row.nativeId)) return false;
    keys.add(row.key);
    native.add(row.nativeId);
  }
  return true;
}

export interface DeviceRecord {
  id: string;
  /** Its public key, base64url. */
  key: string;
  name: string;
  kind: DeviceKind;
  write: boolean;
  scope: Scope;
  added: number;
  seen?: number;
  via: 'code' | 'upgrade' | 'local';
  push?: PushReg;
  previous?: { kid: string; key: string; until: number }[];
  /** Fingerprints of the 3.x pairings it joined through. */
  from?: string[];
  /** Original grants. Only the fingerprints currently covered leave this computer. */
  replacements?: Replacement[];
  restricted?: boolean;
  noOpenClawApproval?: boolean;
}

/** So that neither its key nor its old pairings bring it back without a new code. */
interface Removed {
  key: string;
  from?: string[];
  at: number;
}

/** The two ways to this computer. Absent: the owner has not chosen, and the first invitation turns them on. */
export interface Switches {
  lan?: boolean;
  away?: boolean;
}

interface Saved extends Switches {
  devices: DeviceRecord[];
  removed: Removed[];
  /** Where the local listener was last. Devices keep the address, so it is taken again. */
  port?: number;
}

const isKey = (value: unknown): value is string => typeof value === 'string' && fromBase64Url(value)?.length === 32;
const isText = (value: unknown): value is string => typeof value === 'string';
const isTexts = (value: unknown): boolean => value === undefined || (Array.isArray(value) && value.every(isText));
const isMaybe = (value: unknown, type: 'boolean' | 'number'): boolean => value === undefined || typeof value === type;

const isRecord = (value: unknown): value is DeviceRecord =>
  isJson(value) && isText(value.id) && value.id !== '' && isKey(value.key) && isText(value.name) && isText(value.kind)
  && typeof value.write === 'boolean' && isScope(value.scope) && typeof value.added === 'number' && isMaybe(value.seen, 'number')
  && isText(value.via) && isTexts(value.from)
  && isMaybe(value.restricted, 'boolean') && isMaybe(value.noOpenClawApproval, 'boolean')
  && (value.replacements === undefined || (Array.isArray(value.replacements)
    && value.replacements.every(v => isJson(v) && isText(v.agent) && isText(v.fp)
      && (v.project === undefined || (isText(v.project) && isAbsolute(v.project)))
      && (v.endpoint === undefined || (isText(v.endpoint) && gatewayOrigin(v.agent, v.endpoint) === v.endpoint))
      && isMaybe(v.suspended, 'boolean') && isMaybe(v.write, 'boolean') && isMaybe(v.approve, 'boolean') && (v.moves === undefined || isMoves(v.moves)))))
  && (value.push === undefined || (isJson(value.push) && (value.push.on === false || !!registration(value.push))))
  && (value.previous === undefined || (Array.isArray(value.previous) && value.previous.every(v =>
    isJson(v) && isText(v.kid) && fromBase64Url(v.kid)?.length === 8 && isKey(v.key) && typeof v.until === 'number')));
const isRemoved = (value: unknown): value is Removed => isJson(value) && isKey(value.key) && isTexts(value.from);

/** One entry nobody can read could be a removal or a narrower scope. So all of it is good, or the last good copy is. */
const fits = ({ devices, removed, lan, away, port }: Json): boolean =>
  Array.isArray(devices) && devices.every(isRecord) && Array.isArray(removed) && removed.every(isRemoved)
  && isMaybe(lan, 'boolean') && isMaybe(away, 'boolean') && isMaybe(port, 'number');

/** What nobody waits for is written this long after the first change: when a device was last here. */
const LATER = 60_000;

/** `devices.json`: who may reach this computer, and by which ways. */
export class Devices {
  private readonly file: VersionedFile;
  private saved: Saved;
  private timer: NodeJS.Timeout | undefined;

  constructor(home: string) {
    this.file = new VersionedFile(join(home, 'devices.json'), { v: 2, min: 1 }, fits);
    const { devices = [], removed = [], lan, away, port } = (this.file.data ?? {}) as Partial<Saved>;
    this.saved = { devices, removed, lan, away, port };
  }

  get troubles(): readonly Trouble[] {
    return this.file.troubles;
  }

  get all(): readonly DeviceRecord[] {
    return this.saved.devices;
  }

  get switches(): Switches {
    return { lan: this.saved.lan, away: this.saved.away };
  }

  get port(): number | undefined {
    return this.saved.port;
  }

  byId(id: string): DeviceRecord | undefined {
    return this.saved.devices.find((device) => device.id === id);
  }

  byKey(key: string): DeviceRecord | undefined {
    return this.saved.devices.find((device) => device.key === key);
  }

  /** A narrowed project or a lost right must not hide the still-working 3.x connection. */
  covered(who: Receiver): Replacement[] {
    const record = this.byId(who.id);
    return (record?.replacements ?? []).filter(({ agent, fp, project, write, approve, suspended }) => {
      if (suspended || write === undefined || !record?.from?.includes(fp)
        || (!who.write && write) || (approve && who.noOpenClawApproval)) return false;
      return covers(who.scope, { agent, folder: project });
    });
  }

  /** A retry may update the Bridge index. It never changes who was admitted or which rights were granted. */
  replace(id: string, fp: string, latest: Replacement): void {
    const entry = this.byId(id);
    if (!entry) return;
    const replacements = [...(entry.replacements ?? []).filter(one => one.fp !== fp), latest];
    const next = { devices: this.saved.devices.map(one => one === entry ? { ...one, replacements } : one) };
    if (latest.suspended) this.enforce(next);
    else this.write(next);
  }

  /** The owner took away this key, or a device that joined through this 3.x pairing. */
  wasRemoved({ key, from }: { key?: string; from?: string }): boolean {
    return this.saved.removed.some((one) => one.key === key || (from !== undefined && one.from?.includes(from)));
  }

  /**
   * The owner lets a device in with exactly these rights, also one that is here or was removed. Throws when the
   * disk does not take it, and then nothing has changed.
   */
  admit(device: Omit<DeviceRecord, 'id' | 'added'>): DeviceRecord {
    const known = this.byKey(device.key);
    const record: DeviceRecord = known
      ? {
        ...known, write: device.write, scope: device.scope,
        ...(device.via === 'upgrade' && {
          from: device.from, replacements: device.replacements, noOpenClawApproval: known.noOpenClawApproval || device.noOpenClawApproval,
        }),
        ...(device.via === 'code' && { via: 'code' as const, noOpenClawApproval: false }),
      }
      : { ...device, id: this.freshId(), added: Date.now() };
    this.write({
      devices: known ? this.saved.devices.map((one) => (one === known ? record : one)) : [...this.saved.devices, record],
      removed: this.saved.removed.filter((one) => one.key !== device.key),
    });
    return record;
  }

  /** Counts at once. Rejected with `error.uncertain` when the disk is behind: the change holds, but not yet over a restart. */
  change(id: string, change: Partial<Pick<DeviceRecord, 'name' | 'write' | 'scope' | 'push' | 'previous'>>): void {
    this.enforce({ devices: this.saved.devices.map((one) => (one.id === id ? { ...one, ...change, ...(change.scope && { restricted: true }) } : one)) });
  }

  /** Counts at once, like `change`. */
  remove(id: string): void {
    const gone = this.byId(id);
    if (!gone) return;
    this.enforce({
      devices: this.saved.devices.filter((one) => one !== gone),
      removed: [
        ...this.saved.removed.filter((one) => one.key !== gone.key),
        { key: gone.key, ...(gone.from && { from: gone.from }), at: Date.now() },
      ],
    });
  }

  turn(switches: Switches): void {
    this.enforce(switches);
  }

  seen(id: string): void {
    this.saved = { ...this.saved, devices: this.saved.devices.map((one) => (one.id === id ? { ...one, seen: Date.now() } : one)) };
    this.soon();
  }

  listensAt(port: number): void {
    if (port === this.saved.port) return;
    this.saved = { ...this.saved, port };
    this.soon();
  }

  /** Writes what was left for later. Nothing is written afterwards. */
  end(): void {
    if (this.timer) this.flush();
    clearTimeout(this.timer);
    this.file.end();
  }

  private freshId(): string {
    for (;;) {
      const id = randomBytes(4).toString('hex');
      if (!this.byId(id)) return id;
    }
  }

  /** On disk first. */
  private write(change: Partial<Saved>): void {
    const next = { ...this.saved, ...change };
    this.file.write({ ...next });
    this.saved = next;
  }

  /** In force first: a device that was removed must not stay because a disk is full. */
  private enforce(change: Partial<Saved>): void {
    this.saved = { ...this.saved, ...change };
    try {
      this.file.write({ ...this.saved });
    } catch (error) {
      this.soon();
      throw Object.assign(uncertain(), { cause: error });
    }
  }

  private soon(): void {
    this.timer ??= setTimeout(() => this.flush(), LATER);
    this.timer.unref();
  }

  private flush(): void {
    clearTimeout(this.timer);
    this.timer = undefined;
    try {
      this.file.write({ ...this.saved });
    } catch {
      // In `troubles`, and tried again.
      this.soon();
    }
  }
}

/** What the record lets a device do. */
export function receiverOf(
  { id, name, write, scope, noOpenClawApproval, via, replacements }: DeviceRecord,
  hub?: { endpoint?(agent: string): string | undefined },
): Receiver {
  // A grant imported from one gateway does not authorize another one after a reconnect.
  if (via === 'upgrade' && scope !== 'all') scope = scope.filter(({ agent }) => {
    if (agent !== 'openclaw' && agent !== 'hermes') return true;
    const actual = hub?.endpoint?.(agent);
    return !!actual && !!replacements?.some(one => one.agent === agent && !one.suspended && one.endpoint === actual);
  });
  return { id, name, owner: false, write, scope, ...(noOpenClawApproval && { noOpenClawApproval }) };
}

/** How the owner's list and the device itself see the record. */
export const describe = ({ id, name, kind, added, seen, write, scope, push }: DeviceRecord): Device => ({
  id, name, kind, at: added, seen: seen ?? added, write, scope,
  ...(push?.on && { push: { need: push.need, done: push.done, body: push.body } }),
});
