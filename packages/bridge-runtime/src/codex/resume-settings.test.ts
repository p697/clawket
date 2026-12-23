import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { linkSync, mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import nodeZlib from 'node:zlib';
import { nativeResumeSpeed } from './resume-settings.js';
import { permissionPatch } from './settings.js';

const node = vi.hoisted(() => ({ old: false }));
vi.mock('node:zlib', async original => {
  const real = (await original<{ default: any }>()).default;
  return { default: { zstdCompressSync: real.zstdCompressSync, get createZstdDecompress() { return node.old ? undefined : real.createZstdDecompress; } } };
});
let home: string, thread: { id: string; cwd: string; path: string; modelProvider: string };
const event = (tier: unknown, patch: object = {}) => JSON.stringify({ type: 'event_msg', payload: { type: 'thread_settings_applied', thread_id: thread.id,
  thread_settings: { cwd: thread.cwd, model_provider_id: 'openai', service_tier: tier, ...patch } } }) + '\n';
const session = (patch: object = {}) => JSON.stringify({ type: 'session_meta', payload: { id: thread.id, cwd: thread.cwd, ...patch } }) + '\n';
const message = (bytes: number) => JSON.stringify({ type: 'response_item', payload: { text: 'x'.repeat(bytes) } }) + '\n';
const pack = (text: string) => (nodeZlib as unknown as { zstdCompressSync(input: Buffer): Buffer }).zstdCompressSync(Buffer.from(text));
const writePacked = (data: Buffer) => writeFileSync(`${thread.path}.zst`, data);
const read = () => nativeResumeSpeed(thread, { CODEX_HOME: home });
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'clawket-resume-settings-')); mkdirSync(join(home, 'sessions'));
  const id = randomUUID(); thread = { id, cwd: resolve(home, 'project'), path: join(home, 'sessions', `rollout-qa-${id}.jsonl`), modelProvider: 'openai' };
});
afterEach(() => { node.old = false; rmSync(home, { recursive: true, force: true }); });
it('restores the newest exact native setting, including Standard instead of a stale Fast preference', async () => {
  writeFileSync(thread.path, event('priority') + event(null));
  expect(await read()).toEqual({ kind: 'native', serviceTier: null });
});
it('ignores referenced events belonging to another thread', async () => {
  writeFileSync(thread.path, event('priority') + event('default').replace(thread.id, randomUUID()));
  expect(await read()).toEqual({ kind: 'native', serviceTier: 'priority' });
});
it.each([{ cwd: '/another-project' }, { model_provider_id: 'another-provider' }, { service_tier: { unsafe: true } }])('does not fall back past an incompatible latest event %j', async patch => {
  writeFileSync(thread.path, event('priority') + event('default', patch));
  expect(await read()).toEqual({ kind: 'unknown' });
});
it('distinguishes proven absence in a complete file from missing evidence', async () => {
  writeFileSync(thread.path, session());
  expect(await read()).toEqual({ kind: 'absent' });
  writeFileSync(thread.path, message(10));
  expect(await read()).toEqual({ kind: 'unknown' });
});
it('finds the latest setting written before the 32 MiB tail', async () => {
  writeFileSync(thread.path, session() + event('priority') + event('flex') + message(32 * 1024 * 1024));
  expect(await read()).toEqual({ kind: 'native', serviceTier: 'flex' });
  // No setting anywhere is proven by the whole file, not by its tail.
  writeFileSync(thread.path, session() + message(32 * 1024 * 1024));
  expect(await read()).toEqual({ kind: 'absent' });
  writeFileSync(thread.path, event('priority') + '{"type":"event_msg"\n' + message(32 * 1024 * 1024));
  expect(await read()).toEqual({ kind: 'unknown' });
});
it('reads a setting whose fields arrive in another order instead of falling back to an older one', async () => {
  const { type, payload } = JSON.parse(event(null));
  const reordered = JSON.stringify({ payload: { thread_settings: { note: 'x'.repeat(2048), ...payload.thread_settings }, thread_id: thread.id, type: payload.type }, type }) + '\n';
  writeFileSync(thread.path, event('priority') + reordered + message(32 * 1024 * 1024));
  expect(await read()).toEqual({ kind: 'native', serviceTier: null });
});
it('reads the latest file of a conversation native split, and only that conversation', async () => {
  const segment = randomUUID(), base = { history_base: { thread_id: thread.id, end_ordinal_exclusive: 9, end_byte_offset: 9 } };
  thread.path = join(home, 'sessions', `rollout-qa-${thread.id}_${segment}.jsonl`);
  writeFileSync(thread.path, session(base) + event('priority'));
  expect(await read()).toEqual({ kind: 'native', serviceTier: 'priority' });
  // The earlier file may hold the setting, so its absence here proves nothing.
  writeFileSync(thread.path, session(base) + message(10));
  expect(await read()).toEqual({ kind: 'unknown' });
  writeFileSync(thread.path, session(base) + event('priority').replace(thread.id, randomUUID()));
  expect(await read()).toEqual({ kind: 'unknown' });
  for (const name of [`rollout-qa-${segment}_${thread.id}.jsonl`, `rollout-qa-${thread.id}_other.jsonl`, `rollout-qa-${thread.id}_${segment}.bak.jsonl`]) {
    thread.path = join(home, 'sessions', name); writeFileSync(thread.path, session() + event('priority'));
    expect(await read(), name).toEqual({ kind: 'unknown' });
  }
});
it('reads a conversation native compressed in place under its plain name', async () => {
  writePacked(pack(session() + event('priority') + message(3 * 1024 * 1024) + event(null) + event('flex').replace(thread.id, randomUUID()) + message(10)));
  expect(await read()).toEqual({ kind: 'native', serviceTier: null });
  writePacked(pack(session() + message(10)));
  expect(await read()).toEqual({ kind: 'absent' });
  // A conversation continued since then is plain again, and that file is the current one.
  writeFileSync(thread.path, session() + event('priority'));
  expect(await read()).toEqual({ kind: 'native', serviceTier: 'priority' });
});
it('refuses compressed files that are damaged, incomplete or followed by more data', async () => {
  const filler = Array.from({ length: 20_000 }, (_, index) => JSON.stringify({ type: 'response_item', payload: { id: createHash('sha256').update(String(index)).digest('hex') } }) + '\n').join('');
  const whole = pack(session() + event('priority') + filler + event(null));
  // Past the frame and first block headers, so the structure stays intact and the decoder has to object.
  const damaged = Buffer.from(whole); damaged.fill(0xff, 16, 80);
  for (const [name, data] of Object.entries({
    // Node decodes the first two without an error and would report the older setting.
    truncated: whole.subarray(0, whole.length >> 1), 'second frame': Buffer.concat([pack(event('priority')), pack(event(null))]),
    damaged, garbage: Buffer.from('not compressed at all'), short: whole.subarray(0, 5), 'trailing bytes': Buffer.concat([whole, Buffer.from('x')]),
    'partial last record': pack(event('priority') + '{"type":"event_msg"'),
  })) { writePacked(data); expect(await read(), name).toEqual({ kind: 'unknown' }); }
  writePacked(whole); expect(await read()).toEqual({ kind: 'native', serviceTier: null });
});
it('refuses a compressed file that declares more content than the scan allows', async () => {
  const data = pack(event('priority')), declared = Buffer.alloc(8); declared.writeBigUInt64LE(1n << 40n);
  // Single segment, eight-byte content size, then one empty last block.
  writePacked(Buffer.concat([data.subarray(0, 4), Buffer.from([0b11100000]), declared, Buffer.from([1, 0, 0])]));
  expect(await read()).toEqual({ kind: 'unknown' });
});
it('says when this Node cannot read a compressed conversation', async () => {
  node.old = true;
  expect(await read()).toEqual({ kind: 'unknown' });
  writePacked(pack(event('priority')));
  expect(await read()).toEqual({ kind: 'unknown', needsNewerNode: true });
  writeFileSync(thread.path, event('priority'));
  expect(await read()).toEqual({ kind: 'native', serviceTier: 'priority' });
});
it('reads a valid tail without scanning the full transcript', async () => {
  writeFileSync(thread.path, JSON.stringify({ type: 'response_item', payload: { text: 'x'.repeat(32 * 1024 * 1024) } }) + '\n' + event('priority'));
  expect(await read()).toEqual({ kind: 'native', serviceTier: 'priority' });
});
it('finds the native setting before a supported 5 MiB image recorded twice and a final reply', async () => {
  const image = 'data:image/png;base64,' + Buffer.alloc(5 * 1024 * 1024).toString('base64');
  const input = JSON.stringify({ type: 'response_item', payload: { content: [{ type: 'input_image', image_url: image }] } }) + '\n';
  const canonical = JSON.stringify({ type: 'event_msg', payload: { type: 'item_completed', item: { type: 'userMessage', content: [{ type: 'image', url: image }] } } }) + '\n';
  const oldHistory = JSON.stringify({ type: 'response_item', payload: { text: 'old'.repeat(8 * 1024 * 1024) } }) + '\n';
  writeFileSync(thread.path, oldHistory + event('priority') + input + canonical + JSON.stringify({ type: 'response_item', payload: { text: 'Done' } }) + '\n');
  expect(await read()).toEqual({ kind: 'native', serviceTier: 'priority' });
});
it('refuses truncated records, missing files and foreign paths', async () => {
  writeFileSync(thread.path, event('priority') + '{"type":"event_msg"');
  expect(await read()).toEqual({ kind: 'unknown' });
  rmSync(thread.path); expect(await read()).toEqual({ kind: 'unknown' });
  thread.path = join(home, `rollout-qa-${thread.id}.jsonl`); writeFileSync(thread.path, event('priority'));
  expect(await read()).toEqual({ kind: 'unknown' });
});
it.skipIf(process.platform === 'win32')('does not follow a swapped transcript symlink', async () => {
  const target = join(home, 'private.jsonl'); writeFileSync(target, event('priority')); symlinkSync(target, thread.path);
  expect(await read()).toEqual({ kind: 'unknown' });
  rmSync(thread.path); const packed = join(home, 'private.zst'); writeFileSync(packed, pack(event('priority')));
  symlinkSync(packed, `${thread.path}.zst`); expect(await read()).toEqual({ kind: 'unknown' });
  rmSync(`${thread.path}.zst`); linkSync(packed, `${thread.path}.zst`); expect(await read()).toEqual({ kind: 'unknown' });
});

it.each(['full-access', 'read-only', 'workspace'] as const)('restores the latest anonymous native %s profile without using a global default', async mode => {
  const entries = [{ path: { type: 'special', value: { kind: 'root' } }, access: 'read' }];
  const workspace = [
    ...entries,
    { path: { type: 'path', path: thread.cwd }, access: 'write' },
    ...['slash_tmp', 'tmpdir'].map(kind => ({ path: { type: 'special', value: { kind } }, access: 'write' })),
    ...['.git', '.agents', '.codex'].map(p => ({ path: { type: 'path', path: join(thread.cwd, p) }, access: 'read', missing_path_behavior: 'skip' })),
  ];
  const permission_profile = mode === 'full-access' ? { type: 'disabled' } : { type: 'managed', network: 'restricted', file_system: { type: 'restricted', entries: mode === 'workspace' ? [...workspace, workspace[1]] : entries } };
  const policy = { approval_policy: mode === 'full-access' ? 'never' : 'on-request', approvals_reviewer: 'user' };
  writeFileSync(thread.path, event('priority', { ...policy, permission_profile }));
  const result = await read();
  expect(result).toMatchObject({ kind: 'native', permissions: {
    resume: { sandbox: mode === 'full-access' ? 'danger-full-access' : mode === 'workspace' ? 'workspace-write' : 'read-only' },
    expected: permissionPatch(mode, thread.cwd),
  } });
});
it('selects the latest native named profile explicitly, never a cached standard mode', async () => {
  writeFileSync(thread.path, event('priority', { approval_policy: 'never', approvals_reviewer: 'user', permission_profile: { type: 'disabled' } })
    + event(null, { approval_policy: 'on-request', approvals_reviewer: 'user', active_permission_profile: { id: 'company-restricted', extends: ':read-only' } }));
  expect(await read()).toMatchObject({ kind: 'native', serviceTier: null, permissions: {
    resume: { permissions: 'company-restricted', approvalPolicy: 'on-request' }, expected: { permissions: 'company-restricted' },
  } });
});
it('preserves a named managed profile with granular approvals and native reviewer', async () => {
  const approval_policy = { granular: { sandbox_approval: false, rules: true, skill_approval: true, request_permissions: false, mcp_elicitations: true } };
  writeFileSync(thread.path, event(null, { approval_policy, approvals_reviewer: 'auto_review', active_permission_profile: { id: 'managed', extends: ':read-only' } }));
  expect(await read()).toMatchObject({ kind: 'native', permissions: { resume: { approvalPolicy: approval_policy, approvalsReviewer: 'auto_review', permissions: 'managed' } } });
});
it.each([
  { type: 'future' }, { type: 'disabled', extra: true },
  { type: 'managed', network: 'enabled', file_system: { type: 'restricted', entries: [] } },
  { type: 'managed', network: 'restricted', file_system: { type: 'restricted', entries: [{ path: { type: 'path', path: '/another' }, access: 'write' }] } },
])('does not reinterpret unknown or custom anonymous policies as standard %j', async permission_profile => {
  writeFileSync(thread.path, event('priority', { approval_policy: 'never', approvals_reviewer: 'user', permission_profile: { type: 'disabled' } })
    + event('priority', { approval_policy: 'on-request', approvals_reviewer: 'user', permission_profile }));
  expect(await read()).toEqual({ kind: 'native', serviceTier: 'priority' });
});
