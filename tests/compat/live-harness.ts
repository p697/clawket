import { spawn, execFile, type ChildProcessByStdio } from 'node:child_process';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { connect, createServer, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Readable } from 'node:stream';
import WebSocket, { WebSocketServer, type RawData } from 'ws';

export type CompatWranglerDevParams = {
  cwd: string;
  configPath: string;
  port?: number;
  inspectorPort?: number;
  persistencePath?: string;
  envVars?: Record<string, string>;
};

export function wranglerReadyPort(message: unknown, expected = 0): number | undefined {
  const ready = typeof message === 'string' ? parseJson(message) : null;
  if (ready?.event !== 'DEV_SERVER_READY' || ready.ip !== '127.0.0.1') return;
  const port = ready.port;
  if (typeof port !== 'number' || !Number.isInteger(port) || port < 1 || port > 65535) return;
  return expected === 0 || expected === port ? port : undefined;
}

export class CompatWranglerDevProcess {
  private process: ChildProcessByStdio<null, Readable, Readable> | null = null;
  private listeningPort?: number;
  private logs = '';

  private constructor(
    private readonly cwd: string,
    private readonly configPath: string,
    private readonly port: number,
    private readonly inspectorPort: number,
    private readonly tempDirectory: string,
    private readonly envFilePath: string,
    private readonly persistencePath: string,
  ) {}

  static async start(params: CompatWranglerDevParams): Promise<CompatWranglerDevProcess> {
    const tempDirectory = await mkdtemp(join(tmpdir(), 'clawket-compat-wrangler-'));
    const envFilePath = join(tempDirectory, '.env.test');
    await writeFile(
      envFilePath,
      Object.entries(params.envVars ?? {}).map(([key, value]) => `${key}=${value.replace(/\n/g, '\\n')}`).join('\n'),
      'utf8',
    );
    const runner = new CompatWranglerDevProcess(
      params.cwd,
      params.configPath,
      params.port ?? 0,
      params.inspectorPort ?? 0,
      tempDirectory,
      envFilePath,
      params.persistencePath ?? join(tempDirectory, 'state'),
    );
    try {
      await runner.startProcess();
      return runner;
    } catch (error) {
      await runner.stop();
      throw error;
    }
  }

  get baseUrl(): string {
    if (!this.listeningPort) throw new Error('Wrangler has not reported a listening port');
    return `http://127.0.0.1:${this.listeningPort}`;
  }

  get output(): string {
    return sanitizeProcessLogs(this.logs);
  }

  async stop(): Promise<void> {
    const child = this.process;
    this.process = null;
    if (child && child.exitCode == null && child.signalCode == null) {
      if (process.platform === 'win32' && child.pid) {
        // Stop only this test's Wrangler tree, including workerd holding SQLite files.
        await new Promise<void>((resolve) => execFile('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true }, () => resolve()));
      }
      child.kill('SIGTERM');
      await Promise.race([
        new Promise<void>((resolve) => child.once('exit', () => resolve())),
        delay(2_000).then(() => {
          if (child.exitCode == null) child.kill('SIGKILL');
        }),
      ]);
    }
    await rm(this.tempDirectory, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }

  private async startProcess(): Promise<void> {
    const wranglerEntrypoint = join(this.cwd, 'node_modules', 'wrangler', 'bin', 'wrangler.js');
    if (!existsSync(wranglerEntrypoint)) {
      throw new Error(`Locked Wrangler entrypoint is missing: ${wranglerEntrypoint}`);
    }
    this.process = spawn(process.execPath, [
      wranglerEntrypoint,
      'dev',
      '--config', this.configPath,
      '--cwd', this.cwd,
      '--port', String(this.port),
      '--ip', '127.0.0.1',
      '--inspector-port', String(this.inspectorPort),
      '--inspector-ip', '127.0.0.1',
      '--local',
      '--persist-to', this.persistencePath,
      '--log-level', 'log',
      '--show-interactive-dev-session', 'false',
      '--env-file', this.envFilePath,
    ], {
      windowsHide: true,
      cwd: this.cwd,
      env: process.env,
      stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
    }) as ChildProcessByStdio<null, Readable, Readable>;
    // Only the child can tell us which port it bound. A different local
    // listener can answer a health probe on a previously free port.
    this.process.on('message', message => {
      this.listeningPort ??= wranglerReadyPort(message, this.port);
    });
    this.process.stdout.on('data', (data) => { this.logs += data.toString('utf8'); });
    this.process.stderr.on('data', (data) => { this.logs += data.toString('utf8'); });

    const deadline = Date.now() + 30_000;
    while (Date.now() < deadline) {
      if (this.process.exitCode != null || this.process.signalCode != null) {
        throw new Error(`wrangler dev exited early (${this.process.exitCode ?? this.process.signalCode})\n${this.output}`);
      }
      if (!this.listeningPort) {
        await delay(100);
        continue;
      }
      try {
        const health = await fetch(`${this.baseUrl}/v1/health`, { signal: AbortSignal.timeout(2_000) });
        await health.body?.cancel();
        if (health.ok || health.status === 404) return;
      } catch {
        // Continue until the process is listening.
      }
      await delay(100);
    }
    throw new Error(`wrangler dev did not start in time\n${this.output}`);
  }
}

async function startGroup<T extends { stop(): Promise<void> }>(starts: Promise<T>[]): Promise<T[]> {
  const settled = await Promise.allSettled(starts);
  const started = settled.flatMap((result) => result.status === 'fulfilled' ? [result.value] : []);
  const failure = settled.find((result): result is PromiseRejectedResult => result.status === 'rejected');
  if (!failure) return started;
  await Promise.allSettled(started.map((process) => process.stop()));
  throw failure.reason;
}

export function startCompatWranglerDevProcesses(params: readonly CompatWranglerDevParams[]) {
  return startGroup(params.map(entry => CompatWranglerDevProcess.start(entry)));
}

type ReplayServices = {
  persistencePath: string;
  registry: Pick<CompatWranglerDevParams, 'configPath' | 'envVars'>;
  relay: Pick<CompatWranglerDevParams, 'configPath' | 'envVars'>;
};

/** Relay needs a Registry verification address at startup. Registry needs the
 * final Relay URL for register/claim. Hold the verification listener for the
 * entire test and pipe its bytes unchanged to the corresponding real Registry.
 * Both Workers and both inspectors can then bind port 0. Clients, Gateway and
 * Bridge still talk directly to the advertised Relay and Registry. */
async function startReplayServices({ persistencePath, registry, relay }: ReplayServices) {
  const host = '127.0.0.1';
  const sockets = new Set<Socket>();
  let registration: CompatWranglerDevProcess | undefined;
  let routing: CompatWranglerDevProcess | undefined;
  const verification = createServer(client => {
    if (!registration) return client.destroy();
    const upstream = connect(Number(new URL(registration.baseUrl).port), host);
    const close = () => {
      sockets.delete(client);
      sockets.delete(upstream);
      client.destroy();
      upstream.destroy();
    };
    for (const socket of [client, upstream]) {
      sockets.add(socket);
      socket.once('error', close).once('close', close);
    }
    client.pipe(upstream).pipe(client);
  });
  const stop = async () => {
    const closed = new Promise<void>(resolve => verification.close(() => resolve()));
    for (const socket of sockets) socket.destroy();
    await Promise.all([closed, routing?.stop(), registration?.stop()]);
  };
  try {
    verification.listen(0, host);
    await once(verification, 'listening');
    const address = verification.address();
    if (!address || typeof address === 'string') throw new Error('Missing verification listener');
    const options = { cwd: process.cwd(), persistencePath };
    const verifyUrl = `http://${host}:${address.port}`;
    routing = await CompatWranglerDevProcess.start({
      ...options, configPath: relay.configPath,
      envVars: { ...relay.envVars, REGISTRY_VERIFY_URL: verifyUrl },
    });
    const url = wsUrl(routing.baseUrl, {});
    registration = await CompatWranglerDevProcess.start({
      ...options, configPath: registry.configPath,
      envVars: { ...registry.envVars, RELAY_REGION_MAP: JSON.stringify({ us: url, sg: url, eu: url, cn: url }) },
    });
    const health = await fetch(`${verifyUrl}/v1/health`, { signal: AbortSignal.timeout(5_000) });
    await health.body?.cancel();
    if (!health.ok) throw new Error(`Registry verification listener returned ${health.status}`);
    return { registry: registration, relay: routing, stop };
  } catch (error) {
    await stop();
    throw error;
  }
}

export function startReplayGroups(groups: readonly ReplayServices[]) {
  return startGroup(groups.map(startReplayServices));
}

export class WebSocketInbox {
  readonly received: string[] = [];
  private readonly closeResult: Promise<{ code: number; reason: string }>;

  constructor(readonly socket: WebSocket) {
    socket.on('message', (data: RawData, isBinary: boolean) => {
      if (!isBinary) this.received.push(toText(data));
    });
    this.closeResult = new Promise((resolve) => {
      socket.once('close', (code, reason) => resolve({ code, reason: reason.toString() }));
    });
  }

  async nextJson(
    predicate: (value: Record<string, unknown>) => boolean = () => true,
    timeoutMs = 10_000,
  ): Promise<Record<string, unknown>> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      for (let index = 0; index < this.received.length; index += 1) {
        const parsed = parseJson(this.received[index]);
        if (!parsed || !predicate(parsed)) continue;
        this.received.splice(index, 1);
        return parsed;
      }
      await delay(10);
    }
    throw new Error(`Timed out waiting for websocket JSON. Buffered frames: ${summarizeFrames(this.received)}`);
  }

  async nextText(predicate: (value: string) => boolean, timeoutMs = 10_000): Promise<string> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const index = this.received.findIndex(predicate);
      if (index >= 0) return this.received.splice(index, 1)[0];
      await delay(10);
    }
    throw new Error(`Timed out waiting for websocket text. Buffered frames: ${summarizeFrames(this.received)}`);
  }

  async waitForClose(timeoutMs = 10_000): Promise<{ code: number; reason: string }> {
    return Promise.race([
      this.closeResult,
      delay(timeoutMs).then(() => {
        const internals = this.socket as WebSocket & {
          _closeCode?: number;
          _closeFrameReceived?: boolean;
          _closeFrameSent?: boolean;
          _closeMessage?: Buffer;
        };
        throw new Error(
          `Timed out waiting for websocket close (readyState=${this.socket.readyState}, `
          + `closeCode=${internals._closeCode ?? '<unset>'}, `
          + `closeReason=${internals._closeMessage?.toString() || '<unset>'}, `
          + `closeReceived=${String(internals._closeFrameReceived)}, `
          + `closeSent=${String(internals._closeFrameSent)}, `
          + `buffered=${summarizeFrames(this.received) || '<empty>'}).`,
        );
      }),
    ]);
  }

  /**
   * Miniflare can leave a Node `ws` peer in CLOSING after both close frames
   * were exchanged. Observe the exact received frame before terminating that
   * stuck local transport; never synthesize a close from an OPEN socket.
   */
  async waitForCloseFrameWithMiniflareWorkaround(
    timeoutMs = 10_000,
  ): Promise<{ code: number; reason: string }> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (this.socket.readyState === WebSocket.CLOSED) return this.closeResult;
      const internals = this.socket as WebSocket & {
        _closeCode?: number;
        _closeFrameReceived?: boolean;
        _closeFrameSent?: boolean;
        _closeMessage?: Buffer;
      };
      if (this.socket.readyState === WebSocket.CLOSING
        && internals._closeFrameReceived === true
        && internals._closeFrameSent === true
        && typeof internals._closeCode === 'number') {
        const received = {
          code: internals._closeCode,
          reason: internals._closeMessage?.toString() ?? '',
        };
        this.socket.terminate();
        await Promise.race([this.closeResult, delay(1_000)]);
        return received;
      }
      await delay(10);
    }
    return this.waitForClose(1);
  }
}

export async function openWebSocket(url: string, options?: { headers?: Record<string, string> }): Promise<WebSocketInbox> {
  const socket = new WebSocket(url, options);
  const inbox = new WebSocketInbox(socket);
  await new Promise<void>((resolve, reject) => {
    const cleanup = () => {
      clearTimeout(timeout);
      socket.off('open', onOpen);
      socket.off('error', onError);
      socket.off('close', onClose);
    };
    const onOpen = () => {
      cleanup();
      resolve();
    };
    const onError = (error: Error) => {
      cleanup();
      reject(error);
    };
    const onClose = (code: number, reason: Buffer) => {
      cleanup();
      reject(new Error(
        `Websocket closed before open (${code} ${reason.toString() || '<no reason>'}) ${redactUrl(url)}`,
      ));
    };
    const timeout = setTimeout(() => {
      cleanup();
      reject(new Error(`Timed out opening websocket ${redactUrl(url)}`));
    }, 10_000);
    socket.once('open', onOpen);
    socket.once('error', onError);
    socket.once('close', onClose);
  });
  return inbox;
}

export async function rejectWebSocketUpgrade(
  url: string,
  options?: { headers?: Record<string, string> },
): Promise<{ status: number; body: string }> {
  const socket = new WebSocket(url, options);
  return new Promise((resolve, reject) => {
    let responseStarted = false;
    let settled = false;
    const finish = (action: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      action();
    };
    const timeout = setTimeout(() => {
      socket.once('error', () => {});
      socket.terminate();
      finish(() => reject(new Error(`Timed out waiting for rejected websocket upgrade ${redactUrl(url)}`)));
    }, 10_000);

    socket.once('open', () => {
      finish(() => {
        socket.terminate();
        reject(new Error(`Expected websocket upgrade rejection, but connection opened: ${redactUrl(url)}`));
      });
    });
    socket.once('error', (error) => {
      if (!responseStarted) finish(() => reject(error));
    });
    socket.once('unexpected-response', (request, response) => {
      responseStarted = true;
      // ws sends `Connection: Upgrade` without an agent. When the server keeps
      // the rejected connection alive, Node detaches it from the request once
      // the body ends, so `request.destroy()` alone leaves an orphan socket
      // that Windows later reports as an unhandled ECONNRESET.
      const connection = request.socket;
      const chunks: Buffer[] = [];
      response.on('data', (chunk: Buffer | string) => {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      });
      response.once('error', (error) => {
        connection?.destroy();
        finish(() => reject(error));
      });
      response.once('end', () => {
        const status = response.statusCode ?? 0;
        const body = Buffer.concat(chunks).toString('utf8');
        request.destroy();
        connection?.destroy();
        finish(() => resolve({ status, body }));
      });
    });
  });
}

export async function startWebSocketServer(
  port: number,
  onConnection: (socket: WebSocket) => void,
): Promise<WebSocketServer> {
  const server = new WebSocketServer({ host: '127.0.0.1', port, maxPayload: 25 * 1024 * 1024 });
  server.on('connection', onConnection);
  await new Promise<void>((resolve, reject) => {
    server.once('listening', resolve);
    server.once('error', reject);
  });
  return server;
}

export async function closeWebSocketServer(server: WebSocketServer): Promise<void> {
  for (const client of server.clients) {
    try {
      client.terminate();
    } catch {
      // Best-effort test cleanup.
    }
  }
  await new Promise<void>((resolve) => server.close(() => resolve()));
}

export function closeWebSocket(inbox: WebSocketInbox): void {
  try {
    inbox.socket.close(1000, 'compat_test_complete');
  } catch {
    // Best-effort test cleanup.
  }
}

export async function waitFor(
  predicate: () => boolean,
  message: string,
  timeoutMs = 10_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await delay(20);
  }
  throw new Error(message);
}

export function wsUrl(base: string, query: Record<string, string>): string {
  const url = new URL(base);
  url.protocol = url.protocol === 'https:' ? 'wss:' : url.protocol === 'http:' ? 'ws:' : url.protocol;
  if (!url.pathname || url.pathname === '/') url.pathname = '/ws';
  for (const [key, value] of Object.entries(query)) url.searchParams.set(key, value);
  return url.toString();
}

export function parseJson(text: string): Record<string, unknown> | null {
  try {
    const value = JSON.parse(text) as unknown;
    return isRecord(value) ? value : null;
  } catch {
    return null;
  }
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

export function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function toText(data: RawData): string {
  if (typeof data === 'string') return data;
  if (Buffer.isBuffer(data)) return data.toString('utf8');
  if (Array.isArray(data)) return Buffer.concat(data).toString('utf8');
  return Buffer.from(data).toString('utf8');
}

function summarizeFrames(frames: readonly string[]): string {
  return frames.slice(0, 8).map((frame) => frame.length > 240 ? `${frame.slice(0, 237)}...` : frame).join(' | ');
}

function redactUrl(value: string): string {
  try {
    const url = new URL(value);
    if (url.searchParams.has('token')) url.searchParams.set('token', '<redacted>');
    return url.toString();
  } catch {
    return '<invalid-url>';
  }
}

function sanitizeProcessLogs(value: string): string {
  return value
    .replace(/([?&]token=)[^&\s"']+/gi, '$1<redacted>')
    .replace(/(authorization\s*[:=]\s*(?:bearer\s+)?)[^\s,"']+/gi, '$1<redacted>')
    .replace(/(relaySecret|clientToken|accessCode)(["']?\s*[:=]\s*["']?)[^\s,"'}]+/gi, '$1$2<redacted>');
}
