import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { homedir } from 'node:os';
import { delimiter, dirname } from 'node:path';
import { createInterface } from 'node:readline';
import { DshFault } from './errors.js';

/** ACP v1 shapes this Bridge reads. Anything else in a frame is ignored. */
export interface AcpConfigOption {
  id: string;
  name?: string;
  category?: string;
  type?: string;
  currentValue?: string;
  options?: Array<{ value?: string; name?: string; description?: string; group?: string; options?: Array<{ value: string; name?: string; description?: string }> }>;
}
export interface AcpPermissionRequest {
  sessionId: string;
  toolCall: { toolCallId: string; title?: string; kind?: string; rawInput?: unknown };
  options: Array<{ optionId: string; name?: string; kind: string }>;
}
export type AcpPermissionOutcome = { outcome: 'selected'; optionId: string } | { outcome: 'cancelled' };
export type AcpUpdate = Record<string, unknown> & { sessionUpdate: string };

export interface AcpConnectionOptions {
  executable: string;
  env?: NodeJS.ProcessEnv;
  /** Test seam. */
  spawnProcess?: (command: string, args: string[], options: { cwd: string; env: NodeJS.ProcessEnv }) => ChildProcessWithoutNullStreams;
  initializeTimeoutMs?: number;
}

type Pending = { resolve(value: unknown): void; reject(error: Error): void; timer?: ReturnType<typeof setTimeout> };
const LEASE_REFUSAL = /already owned by an active write handle/i;

/** A native refusal the phone may see; other server errors stay generic. */
export class AcpError extends DshFault {
  constructor(message: string, readonly code: number, readonly details?: string) { super(message); this.name = 'AcpError'; }
  get leaseHeld(): boolean { return LEASE_REFUSAL.test(this.details ?? '') || LEASE_REFUSAL.test(this.message); }
}

/**
 * One Clawket-owned `dsh --profile acp` process, shared by every phone
 * conversation of this Bridge. Stdout carries only newline-delimited JSON-RPC;
 * stderr is diagnostics and never reaches the phone.
 */
export class AcpConnection extends EventEmitter {
  private child?: ChildProcessWithoutNullStreams;
  private pending = new Map<number, Pending>();
  private nextId = 1;
  private exited = false;
  private starting?: Promise<void>;
  /** Called for every `session/request_permission`; must settle eventually. */
  permissionHandler?: (request: AcpPermissionRequest) => Promise<AcpPermissionOutcome>;

  constructor(private readonly options: AcpConnectionOptions) { super(); }

  get alive(): boolean { return !!this.child && !this.exited; }
  get pid(): number | undefined { return this.child?.pid; }

  start(): Promise<void> {
    if (this.alive && this.starting) return this.starting;
    this.exited = false;
    this.starting = this.startOnce().catch(error => { this.starting = undefined; throw error; });
    return this.starting;
  }

  private async startOnce(): Promise<void> {
    // The npm launcher is `#!/usr/bin/env node`; a background service's PATH may not
    // contain the Node next to it, so its own directory goes first.
    const env = { ...process.env, ...this.options.env,
      PATH: [dirname(this.options.executable), this.options.env?.PATH ?? process.env.PATH ?? ''].filter(Boolean).join(delimiter) };
    const make = this.options.spawnProcess ?? ((command, args, spawnOptions) => spawn(command, args, { ...spawnOptions, stdio: ['pipe', 'pipe', 'pipe'] }));
    const child = make(this.options.executable, ['--profile', 'acp'], { cwd: homedir(), env });
    this.child = child;
    child.stderr.on('data', (chunk: Buffer) => this.emit('stderr', chunk.toString('utf8').slice(0, 4_000)));
    child.on('error', () => this.exit());
    child.on('exit', () => this.exit());
    child.stdin.on('error', () => this.exit());
    const lines = createInterface({ input: child.stdout });
    lines.on('line', line => this.receive(line));
    const result = await this.request('initialize', { protocolVersion: 1,
      clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false } },
      this.options.initializeTimeoutMs ?? 60_000) as { protocolVersion?: unknown; agentCapabilities?: { sessionCapabilities?: Record<string, unknown> } };
    if (result?.protocolVersion !== 1) { this.close(); throw new DshFault('This DeepSeek Harness version speaks an unsupported automation protocol. Update Clawket.'); }
    const sessions = result.agentCapabilities?.sessionCapabilities ?? {};
    if (!sessions.resume || !sessions.close || !sessions.list) { this.close(); throw new DshFault('This DeepSeek Harness version cannot resume conversations. Update DeepSeek Harness.'); }
  }

  private exit(): void {
    if (this.exited) return;
    this.exited = true;
    for (const [id, pending] of this.pending) {
      if (pending.timer) clearTimeout(pending.timer);
      pending.reject(new DshFault('DeepSeek Harness stopped. Send again to restart it.'));
      this.pending.delete(id);
    }
    this.emit('exit');
  }

  private write(frame: object): void {
    if (!this.child || this.exited) throw new DshFault('DeepSeek Harness is not running');
    this.child.stdin.write(`${JSON.stringify(frame)}\n`);
  }

  request(method: string, params: object, timeoutMs = 120_000): Promise<unknown> {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const pending: Pending = { resolve, reject };
      if (timeoutMs > 0) {
        pending.timer = setTimeout(() => {
          this.pending.delete(id);
          reject(new DshFault('DeepSeek Harness did not answer in time.'));
        }, timeoutMs);
        pending.timer.unref?.();
      }
      this.pending.set(id, pending);
      try { this.write({ jsonrpc: '2.0', id, method, params }); }
      catch (error) { if (pending.timer) clearTimeout(pending.timer); this.pending.delete(id); reject(error); }
    });
  }

  notify(method: string, params: object): void { this.write({ jsonrpc: '2.0', method, params }); }

  private receive(line: string): void {
    let frame: Record<string, unknown>;
    try { frame = JSON.parse(line) as Record<string, unknown>; } catch { return; }
    if (!frame || typeof frame !== 'object') return;
    const { id, method } = frame;
    if (id !== undefined && typeof method === 'string') { void this.answer(id, method, frame.params); return; }
    if (typeof id === 'number') {
      const pending = this.pending.get(id);
      if (!pending) return;
      this.pending.delete(id);
      if (pending.timer) clearTimeout(pending.timer);
      const error = frame.error as { code?: unknown; message?: unknown; data?: { details?: unknown } } | undefined;
      if (error) pending.reject(new AcpError(typeof error.message === 'string' ? error.message : 'DeepSeek Harness error',
        typeof error.code === 'number' ? error.code : -32603, typeof error.data?.details === 'string' ? error.data.details : undefined));
      else pending.resolve(frame.result);
      return;
    }
    if (method === 'session/update') {
      const params = frame.params as { sessionId?: unknown; update?: unknown } | undefined;
      const update = params?.update as AcpUpdate | undefined;
      if (typeof params?.sessionId === 'string' && update && typeof update.sessionUpdate === 'string') this.emit('update', params.sessionId, update);
    }
  }

  private async answer(id: unknown, method: string, params: unknown): Promise<void> {
    if (method !== 'session/request_permission' || !this.permissionHandler) {
      try { this.write({ jsonrpc: '2.0', id, error: { code: -32601, message: 'Method not supported by this client' } }); } catch { /* exited */ }
      return;
    }
    let outcome: AcpPermissionOutcome = { outcome: 'cancelled' };
    try {
      const request = params as AcpPermissionRequest;
      if (request && typeof request.sessionId === 'string' && request.toolCall && typeof request.toolCall.toolCallId === 'string' && Array.isArray(request.options)) {
        outcome = await this.permissionHandler(request);
      }
    } catch { outcome = { outcome: 'cancelled' }; }
    try { this.write({ jsonrpc: '2.0', id, result: { outcome } }); } catch { /* exited; dsh fails the request closed */ }
  }

  close(): void {
    const child = this.child;
    if (!child) return;
    try { child.stdin.end(); } catch { /* already closed */ }
    // stdin EOF is the launcher's bounded graceful shutdown; force only if it lingers.
    const timer = setTimeout(() => { if (!this.exited) child.kill('SIGTERM'); }, 5_000);
    timer.unref?.();
    child.once('exit', () => clearTimeout(timer));
  }
}
