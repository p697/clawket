import { randomUUID } from 'node:crypto';
import { closeSync, existsSync, fsyncSync, lstatSync, mkdirSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { ClaudeOwnerLock } from '../claude-code/owner-lock.js';
import { DshFault } from './errors.js';
import type { DshSignIn } from './sign-in.js';

/** Acceptance receipts for one native conversation; the conversation itself lives in `$DSH_HOME`. */
export type DshRecord = {
  /** Phone key. Equals `nativeId` for a conversation started on the computer. */
  key: string;
  /** Absent until the first message: an opened ACP conversation is persisted even when empty. */
  nativeId?: string;
  cwd: string;
  createdAt: number;
  title?: string;
  /** Choices made before the first message, applied when dsh creates the conversation. */
  model?: string;
  provider?: string;
  effort?: string;
  fingerprints: Record<string, { hash: string; runId: string; clientKey: string }>;
};
export type DshDefaults = { model: string | null; provider: string | null; effort: string | null };

const ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,199}$/;
const UUID = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i;
const MAX_BYTES = 4 * 1024 * 1024;
const MAX_RECORDS = 1_000;
const short = (value: unknown, max = 300) => value === null || typeof value === 'string' && value.length <= max;

function validate(records: unknown): asserts records is DshRecord[] {
  if (!Array.isArray(records) || records.length > MAX_RECORDS) throw new DshFault('Invalid DeepSeek Harness index');
  const ids = new Set<string>();
  for (const row of records) {
    if (!row || typeof row !== 'object' || typeof row.key !== 'string' || !ID.test(row.key) || ids.has(row.key)
      || row.nativeId !== undefined && (typeof row.nativeId !== 'string' || !ID.test(row.nativeId))
      || typeof row.cwd !== 'string' || !isAbsolute(row.cwd) || !Number.isFinite(row.createdAt) || row.createdAt < 0
      || row.title !== undefined && (typeof row.title !== 'string' || row.title.length > 300)
      || [row.model, row.provider, row.effort].some(value => value !== undefined && (typeof value !== 'string' || value.length > 300))
      || !row.fingerprints || typeof row.fingerprints !== 'object' || Array.isArray(row.fingerprints)
      || Object.keys(row.fingerprints).length > 1_000) throw new DshFault('Invalid DeepSeek Harness index entry');
    for (const [key, value] of Object.entries(row.fingerprints)) {
      const item = value as { hash?: unknown; runId?: unknown; clientKey?: unknown } | null;
      if (!/^[a-f0-9]{64}$/.test(key) || !item || typeof item.hash !== 'string' || !/^[a-f0-9]{64}$/.test(item.hash)
        || typeof item.runId !== 'string' || !UUID.test(item.runId) || typeof item.clientKey !== 'string' || !item.clientKey || item.clientKey.length > 200) {
        throw new DshFault('Invalid DeepSeek Harness acceptance receipt');
      }
    }
    ids.add(row.key);
  }
}

/** Private Bridge metadata only: no credentials, prompts or native transcripts. */
export class DshStore {
  records: DshRecord[] = [];
  defaults: DshDefaults = { model: null, provider: null, effort: null };
  private readonly indexPath: string;
  private readonly lock: ClaudeOwnerLock;
  private closed = false;

  constructor(private readonly directory: string, private readonly scope: { home: string }) {
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    if (!lstatSync(directory).isDirectory() || lstatSync(directory).isSymbolicLink()) throw new DshFault('Invalid DeepSeek Harness state directory');
    this.indexPath = join(directory, 'sessions.json');
    // One Bridge per state directory: two would both hold the same acceptance receipts.
    try { this.lock = new ClaudeOwnerLock(directory); }
    catch { throw new DshFault('This DeepSeek Harness pairing is already served by another Clawket Bridge on this computer.'); }
    try {
      if (!existsSync(this.indexPath)) return;
      const stat = lstatSync(this.indexPath);
      if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 || stat.size > MAX_BYTES) throw new DshFault('Invalid DeepSeek Harness index file');
      const saved = JSON.parse(readFileSync(this.indexPath, 'utf8'));
      if (saved.version !== 1 || saved.home !== scope.home) throw new DshFault('DeepSeek Harness pairing scope mismatch');
      validate(saved.sessions);
      this.records = saved.sessions;
      if (saved.catalog !== undefined) {
        if (!Array.isArray(saved.catalog) || saved.catalog.length > 16) throw new DshFault('Invalid DeepSeek Harness model catalog');
        this.catalog = saved.catalog;
        const signIn = saved.catalogSignIn;
        if (typeof signIn?.key === 'boolean' && typeof signIn.account === 'boolean') this.catalogSignIn = { key: signIn.key, account: signIn.account };
      }
      const defaults = saved.defaults;
      if (defaults !== undefined) {
        if (!defaults || typeof defaults !== 'object' || !short(defaults.model) || !short(defaults.provider) || !short(defaults.effort, 40)) throw new DshFault('Invalid DeepSeek Harness defaults');
        this.defaults = { model: defaults.model ?? null, provider: defaults.provider ?? null, effort: defaults.effort ?? null };
      }
    } catch (error) { this.close(); throw error; }
  }

  /** Last model/effort options dsh reported, with its defaults for a new conversation as current values; lets the picker work before a conversation is open. */
  catalog: unknown[] = [];
  /** How dsh was signed in when it reported `catalog`; another sign-in offers other models. */
  catalogSignIn?: DshSignIn;

  record(key: string): DshRecord | undefined { return this.records.find(row => row.key === key); }
  byNative(id: string): DshRecord | undefined { return this.records.find(row => row.nativeId === id); }

  /** Receipts for a computer conversation continued from the phone. Oldest ones fall out first. */
  adopt(nativeId: string, cwd: string): DshRecord {
    const existing = this.byNative(nativeId);
    if (existing) return existing;
    const row: DshRecord = { key: nativeId, nativeId, cwd, createdAt: Date.now(), fingerprints: {} };
    this.records.push(row);
    if (this.records.length > MAX_RECORDS) this.records.splice(0, this.records.length - MAX_RECORDS);
    return row;
  }

  save(): void {
    if (this.closed) throw new DshFault('DeepSeek Harness store is closed');
    validate(this.records);
    const json = JSON.stringify({ version: 1, ...this.scope, sessions: this.records, defaults: this.defaults, catalog: this.catalog, catalogSignIn: this.catalogSignIn });
    if (Buffer.byteLength(json) > MAX_BYTES) throw new DshFault('DeepSeek Harness metadata storage limit reached');
    const temporary = join(this.directory, `sessions-${randomUUID()}.pending`);
    try {
      const descriptor = openSync(temporary, 'wx', 0o600);
      try { writeFileSync(descriptor, json); fsyncSync(descriptor); } finally { closeSync(descriptor); }
      renameSync(temporary, this.indexPath);
    } finally { if (existsSync(temporary)) unlinkSync(temporary); }
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.lock.close();
  }
}
