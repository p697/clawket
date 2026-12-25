import { randomBytes, randomUUID } from 'node:crypto';
import { existsSync, linkSync, mkdirSync, readFileSync, realpathSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join } from 'node:path';
import {
  ClaudeRelay, ClaudeServer, ClaudeService, CodexRelay, CodexServer, CodexService,
  DshRelay, DshServer, DshService, PiRelay, PiServer, PiService,
  inspectClaudeInstallation, inspectCodexInstallation, inspectDshInstallation, inspectPiInstallation,
  resolveClaudeExecutable, resolveCodexExecutable, resolveDshExecutable, resolvePiExecutable,
  type CodexRelayConfig,
} from '@clawket/bridge-runtime';
import { readAgentConfig, type AgentConfig, type AgentTarget, type AgentBackend } from '../agent-inventory.js';
import { deviceChatsRoot } from '../device-chats.js';
import { defaultDeviceConnectionName } from '../device-connection-name.js';
import { readCliVersion } from '../metadata.js';
import { ownerLockBlocksStart } from '../owner-lock-probe.js';
import { DesktopError } from './transport.js';

export type Config = AgentConfig & {
  displayName?: string; home?: string; agentDirectory?: string; nativeSessionDirectory?: string;
  relay?: CodexRelayConfig;
};

const commands = { codex: 'codex', 'claude-code': 'claude', 'deepseek-harness': 'dsh', pi: 'pi' };

export function installed(backend: AgentBackend, command = commands[backend]): boolean {
  const file = (value: string) => isAbsolute(value) && statSync(value).isFile();
  try {
    switch (backend) {
      case 'codex': return file(resolveCodexExecutable(command).command);
      case 'claude-code': return file(resolveClaudeExecutable(command));
      case 'deepseek-harness': return file(resolveDshExecutable(command).executable);
      case 'pi': return file(resolvePiExecutable(command).command);
    }
  } catch { return false; }
}

export function targetId({ backend, configPath }: AgentTarget): string {
  const directory = dirname(configPath);
  const scope = basename(backend === 'pi' ? directory : dirname(directory));
  return scope === 'device' ? backend : backend + ':' + scope;
}

export function configFor(target: AgentTarget, requestedProject?: string): Config {
  const { backend, configPath } = target;
  if (existsSync(configPath)) {
    const config = readAgentConfig(configPath) as Config;
    if (!isAbsolute(config.project) || (!!config.device !== (targetId(target) === backend))
      || (requestedProject && realpathSync(requestedProject) !== config.project)) throw new DesktopError('unverified');
    return config;
  }
  if (!requestedProject && (backend === 'pi' || targetId(target) !== backend)) throw new DesktopError('project_required');
  const project = requestedProject ? realpathSync(requestedProject) : deviceChatsRoot(configPath);
  return {
    device: !requestedProject, project, host: '127.0.0.1', port: 0, command: commands[backend],
    token: randomBytes(32).toString('hex'),
    ...(backend === 'pi' ? { agentDirectory: process.env.PI_CODING_AGENT_DIR }
      : { displayName: defaultDeviceConnectionName(backend === 'codex' ? 'Codex'
        : backend === 'claude-code' ? 'Claude Code' : 'DeepSeek Harness') }),
  };
}

function publish(path: string, config: Config, previous: string | undefined): string {
  const pending = path + '.' + randomUUID();
  const text = JSON.stringify(config, null, 2);
  writeFileSync(pending, text, { flag: 'wx', mode: 0o600 });
  try {
    if (previous === undefined) linkSync(pending, path);
    else {
      if (readFileSync(path, 'utf8') !== previous) throw new DesktopError('unverified');
      renameSync(pending, path);
      return text;
    }
    return text;
  } finally { if (existsSync(pending)) unlinkSync(pending); }
}

async function createServer(backend: AgentBackend, config: Config, directory: string) {
  const { project, command, token, device } = config;
  if (Buffer.byteLength(token) < 32) throw new DesktopError('unverified');
  const base = { project, directory, device };
  const inspect = async <T>(probe: Promise<T>) => {
    try { return await probe; } catch { throw new DesktopError('update_required'); }
  };
  switch (backend) {
    case 'codex':
      await inspect(inspectCodexInstallation(command));
      return new CodexServer(new CodexService({ ...base, command }), token);
    case 'claude-code': {
      // The desktop app's own version, named to Claude Code only.
      const clientVersion = readCliVersion();
      const { executable } = await inspect(inspectClaudeInstallation(command, {}, clientVersion));
      return new ClaudeServer(new ClaudeService({ ...base, executable, clientVersion }), token);
    }
    case 'pi':
      await inspect(inspectPiInstallation(command));
      return new PiServer(new PiService({ ...base, command, agentDirectory: config.agentDirectory,
        nativeSessionDirectory: config.nativeSessionDirectory }), token);
    case 'deepseek-harness': {
      const { executable, helperNode } = await inspect(inspectDshInstallation(command));
      const home = config.home ?? process.env.DSH_HOME;
      return new DshServer(new DshService({ directory, home: home && isAbsolute(home) ? home : join(homedir(), '.dsh'),
        executable, helperNode, defaultProject: project }), token);
    }
  }
}

type Server = Awaited<ReturnType<typeof createServer>>;

/** Desktop owns only servers for which it acquired the native runtime's existing scope lock. */
export class OwnedBridge {
  private relay?: CodexRelay | ClaudeRelay | PiRelay | DshRelay;
  private stopping?: Promise<void>;

  private constructor(private readonly server: Server, readonly config: Config,
    private readonly path: string, private snapshot: string) {}

  static async start(target: AgentTarget, config: Config, onStop: () => void): Promise<OwnedBridge> {
    const directory = join(dirname(target.configPath), 'sessions');
    if (ownerLockBlocksStart(join(directory, 'owner.lock'))) throw new DesktopError('busy');
    // Never silently change a saved LAN listener into a loopback-only service.
    if (config.host !== '127.0.0.1' && config.host !== 'localhost') throw new DesktopError('unsupported');
    const fresh = config.port === 0;
    const previous = fresh ? undefined : readFileSync(target.configPath, 'utf8');
    if (previous && JSON.stringify(JSON.parse(previous)) !== JSON.stringify(config)) throw new DesktopError('unverified');
    if (!installed(target.backend, config.command)) throw new DesktopError('unavailable');
    if (fresh && config.device) mkdirSync(config.project, { recursive: true, mode: 0o700 });
    if (!existsSync(config.project) || !statSync(config.project).isDirectory()) throw new DesktopError('project_unavailable');
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    const server = await createServer(target.backend, config, directory);
    try {
      config.port = await server.start(config.port, '127.0.0.1');
      const snapshot = previous ?? publish(target.configPath, config, undefined);
      const owner = new OwnedBridge(server, config, target.configPath, snapshot);
      server.conversation.once('shutdown', () => {
        onStop();
        void owner.stop().catch(() => {});
      });
      return owner;
    } catch (error) { await server.stop(); throw error; }
  }

  async relayReady(config: CodexRelayConfig): Promise<void> {
    if (this.stopping) throw new DesktopError('closed');
    if (!this.config.relay) {
      this.snapshot = publish(this.path, { ...this.config, relay: config }, this.snapshot);
      this.config.relay = config;
    }
    // Invitations are deliberately memory-only. A reconnect keeps the same object,
    // and a fresh launch can still restore all previously claimed devices.
    if (!this.relay) {
      const service = this.server.conversation;
      const options = this.config.relay;
      const remember = (invitation: NonNullable<CodexRelayConfig['invitation']>) => { options.invitation = invitation; };
      this.relay = service instanceof CodexService ? new CodexRelay(service, options, remember)
        : service instanceof ClaudeService ? new ClaudeRelay(service, options, remember)
        : service instanceof PiService ? new PiRelay(service, options, remember)
        : new DshRelay(service, options, remember);
      this.relay.start();
    }
    await this.relay.waitUntilReady(20000);
  }

  stop(): Promise<void> {
    if (!this.stopping) {
      this.relay?.stop();
      this.stopping = this.server.stop();
    }
    return this.stopping;
  }
}
