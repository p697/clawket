import { ClaudeFault } from './errors.js';
import { ClaudeOwnerLock } from './owner-lock.js';
import { claudeModelId } from './models.js';
import { isClaudeEffort, type ClaudeChoice } from './model-choice.js';
import { createHash, randomUUID } from 'node:crypto';
import { closeSync, existsSync, fsyncSync, lstatSync, mkdirSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';

export type ClaudeRecord = {
  key: string;
  imported?: true;
  nativeId?: string;
  cwd: string;
  title: string;
  createdAt: number;
  lastActivityAt?: number;
  model?: string;
  /** Thinking level the user chose, null for the model's own default; absent leaves it to Claude Code. */
  effort?: string | null;
  /** Chosen since the last message. The next one takes it along, and it becomes `model` and `effort` once Claude Code took it. */
  next?: ClaudeChoice;
  /** Observed native model is display metadata, never a launch override. Legacy model pins remain intact. */
  observedModel?: string;
  materialized?: boolean;
  fingerprints: Record<string, { hash: string; runId: string; clientKey: string }>;
};
const UUID = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i;
export const MAX_RECORDS = 500;
const RECORD_BYTES = 4 * 1024 * 1024 / MAX_RECORDS;
const MAX_HIDDEN = 2_000;

function validateHidden(hidden: unknown): asserts hidden is string[] {
  if (!Array.isArray(hidden) || hidden.length > MAX_HIDDEN || hidden.some(id => typeof id !== 'string' || !UUID.test(id))
    || new Set(hidden).size !== hidden.length) throw new ClaudeFault('Invalid Claude index');
}

function validModel(model: unknown): boolean { return typeof model === 'string' && model.length <= 300; }
function validEffort(effort: unknown): boolean { return effort === null || isClaudeEffort(effort); }
function validNext(next: unknown): boolean {
  if (!next || typeof next !== 'object' || Array.isArray(next)) return false;
  const { model, effort } = next as ClaudeChoice;
  return (model === undefined || validModel(model)) && (effort === undefined || validEffort(effort));
}

function validate(records: unknown, maxRecords: number): asserts records is ClaudeRecord[] {
  if (!Array.isArray(records) || records.length > maxRecords) throw new ClaudeFault('Invalid Claude index');
  const keys = new Set<string>();
  const nativeIds = new Set<string>();
  for (const row of records) {
    if (!row || typeof row !== 'object' || (row.imported === true ? row.key !== `native:${createHash('sha256').update(typeof row.nativeId === 'string' ? row.nativeId : '').digest('hex').slice(0, 32)}` : !UUID.test(row.key)) || keys.has(row.key)
      || row.imported !== undefined && row.imported !== true
      || row.imported === true && (!row.nativeId || row.materialized !== true)
      || typeof row.cwd !== 'string' || !isAbsolute(row.cwd) || typeof row.title !== 'string' || row.title.length > 300
      || !Number.isFinite(row.createdAt) || row.createdAt < 0
      || row.lastActivityAt !== undefined && (!Number.isFinite(row.lastActivityAt) || row.lastActivityAt < 0)
      || row.model !== undefined && !validModel(row.model)
      || row.effort !== undefined && !validEffort(row.effort)
      || row.next !== undefined && !validNext(row.next)
      || row.observedModel !== undefined && claudeModelId(row.observedModel) !== row.observedModel
      || row.materialized !== undefined && typeof row.materialized !== 'boolean'
      || row.nativeId !== undefined && (!UUID.test(row.nativeId) || nativeIds.has(row.nativeId))
      || row.materialized && !row.nativeId
      || !row.fingerprints || typeof row.fingerprints !== 'object' || Array.isArray(row.fingerprints)
      || Object.keys(row.fingerprints).length > 1_000) throw new ClaudeFault('Invalid Claude index entry');
    for (const [id, value] of Object.entries(row.fingerprints)) {
      const fingerprint = value as { hash?: unknown; runId?: unknown; clientKey?: unknown } | null;
      if (!/^[a-f0-9]{64}$/.test(id) || !fingerprint || typeof fingerprint.hash !== 'string'
        || !/^[a-f0-9]{64}$/.test(fingerprint.hash) || typeof fingerprint.runId !== 'string' || !UUID.test(fingerprint.runId)
        || typeof fingerprint.clientKey !== 'string' || !fingerprint.clientKey || fingerprint.clientKey.length > 200) {
        throw new ClaudeFault('Invalid Claude acceptance fingerprint');
      }
    }
    keys.add(row.key);
    if (row.nativeId) nativeIds.add(row.nativeId);
  }
}

/** Private metadata only. Never stores credentials, image bodies or native transcripts. */
export class ClaudeStore {
  records: ClaudeRecord[] = [];
  /**
   * Native IDs of conversations the phone deleted or reset away. Their
   * transcripts stay on the computer, untouched; the phone's list leaves them out.
   */
  hidden: string[] = [];
  private readonly indexPath: string;
  private readonly lock: ClaudeOwnerLock;
  private readonly maxBytes: number;
  private closed = false;

  constructor(private readonly directory: string, private readonly scope: { project: string; device: boolean }, private readonly maxRecords = MAX_RECORDS) {
    this.maxBytes = maxRecords * RECORD_BYTES;
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    if (!lstatSync(directory).isDirectory() || lstatSync(directory).isSymbolicLink()) throw new ClaudeFault('Invalid Claude state directory');
    this.indexPath = join(directory, 'sessions.json');
    this.lock = new ClaudeOwnerLock(directory);
    try {
      if (!existsSync(this.indexPath)) return;
      const stat = lstatSync(this.indexPath);
      if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 || stat.size > this.maxBytes) throw new ClaudeFault('Invalid Claude index file');
      const saved = JSON.parse(readFileSync(this.indexPath, 'utf8'));
      if (saved.version !== 1 || saved.project !== scope.project || saved.device !== scope.device) throw new ClaudeFault('Claude pairing scope mismatch');
      validate(saved.sessions, maxRecords);
      if (!scope.device && saved.sessions.some((row: ClaudeRecord) => row.cwd !== scope.project)) throw new ClaudeFault('Claude project scope mismatch');
      this.records = saved.sessions;
      // Additive since 2026-11-21: an index written by an earlier Bridge has none.
      if (saved.hidden !== undefined) { validateHidden(saved.hidden); this.hidden = saved.hidden; }
    } catch (error) { this.close(); throw error; }
  }

  save(): void {
    if (this.closed) throw new ClaudeFault('Claude store is closed');
    validate(this.records, this.maxRecords);
    if (this.hidden.length > MAX_HIDDEN) this.hidden = this.hidden.slice(-MAX_HIDDEN);
    validateHidden(this.hidden);
    const json = JSON.stringify({ version: 1, ...this.scope, sessions: this.records, ...(this.hidden.length ? { hidden: this.hidden } : {}) });
    if (Buffer.byteLength(json) > this.maxBytes) throw new ClaudeFault('Claude metadata storage limit reached');
    const temporary = join(this.directory, `sessions-${randomUUID()}.pending`);
    try {
      // Flush the writable handle itself: Windows rejects fsync on a read-only handle.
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
