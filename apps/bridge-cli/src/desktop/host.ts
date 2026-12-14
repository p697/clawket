import { existsSync } from 'node:fs';
import { basename, isAbsolute } from 'node:path';
import {
  AGENT_BACKENDS, agentLabels, discoverAgentTargets, selectAgentTarget,
  type AgentBackend, type AgentTarget,
} from '../agent-inventory.js';
import { GatewayOwners } from './gateway-owner.js';
import { gatewayInstalled } from './gateways.js';
import { invite, restoreRelay, validateOfficialRelay, type Invitation } from './invite.js';
import { configFor, installed, OwnedBridge, targetId, type Config } from './runtime.js';
import { DesktopError, LocalBridge, issue, type Backend, type Endpoint, type Frame, type Issue } from './transport.js';

export type DesktopConnection = {
  id: string; backend: Backend; label: string; installed: boolean; connected: boolean; project?: string; issue?: Issue;
};

type Entry = { id: string; backend: Backend; target?: AgentTarget; project?: string };
type Peer = { backend: Backend; link: LocalBridge; config?: Config };
const labels = { ...agentLabels, hermes: 'Hermes', openclaw: 'OpenClaw' };
const backends: Backend[] = [...AGENT_BACKENDS, 'hermes', 'openclaw'];

function codingTarget(backend: AgentBackend, project?: string): Entry {
  if (backend === 'pi' && !project) return { backend, id: backend };
  const target = selectAgentTarget(backend, project ? ['--project', project] : []);
  return { id: targetId(target), backend, target, project };
}

function savedTargets(backend: AgentBackend): Entry[] {
  return discoverAgentTargets(backend).filter(target => target.environment !== 'preview')
    .map(target => ({ backend, target, id: targetId(target) }));
}

function select(id: string, project?: string): Entry {
  const backend = backends.find(name => id === name || id.startsWith(name + ':'));
  if (!backend) throw new DesktopError('unsupported');
  if (backend === 'openclaw' || backend === 'hermes') {
    if (project || id !== backend) throw new DesktopError('unsupported');
    return { id, backend };
  }
  if (id !== backend) {
    const saved = savedTargets(backend).find(row => row.id === id);
    if (!saved || project) throw new DesktopError('unverified');
    return saved;
  }
  if (project && (!isAbsolute(project) || backend === 'deepseek-harness')) throw new DesktopError('project_unavailable');
  return codingTarget(backend, project);
}

/** Trusted main-process API. The renderer must never receive this object or arbitrary RPC access. */
export function createDesktopHost(onEvent: (id: string, event: Frame) => void,
  onDisconnect?: (id: string) => void) {
  const peers = new Map<string, Peer>();
  const gateways = new GatewayOwners();
  const owners = new Map<string, OwnedBridge>();
  const pending = new Map<string, Promise<unknown>>();
  const inviting = new Map<string, Promise<Invitation>>();
  let closing: Promise<void> | undefined;

  function ensureOpen() { if (closing) throw new DesktopError('closed'); }

  function serialized<T>(id: string, run: () => Promise<T>): Promise<T> {
    const task = (pending.get(id) ?? Promise.resolve()).catch(() => {}).then(() => {
      ensureOpen();
      return run();
    }).finally(() => { if (pending.get(id) === task) pending.delete(id); });
    pending.set(id, task);
    return task;
  }

  async function open(row: Entry, endpoint: Endpoint, config?: Config) {
    const { id, backend } = row;
    ensureOpen();
    const link = new LocalBridge(backend, endpoint, event => {
      if (peers.get(id)?.link === link && !closing) onEvent(id, event);
    }, () => {
      if (peers.get(id)?.link === link && !closing) onDisconnect?.(id);
    });
    peers.set(id, { backend, link, config });
    await link.open();
  }

  async function inspect(row: Entry, start: boolean): Promise<DesktopConnection> {
    const { id, backend, target } = row;
    const result: DesktopConnection = { id, backend, label: labels[backend], installed: false, connected: false };
    try {
      const owner = owners.get(id);
      const gateway = backend === 'hermes' || backend === 'openclaw';
      result.installed = gateway ? gatewayInstalled(backend) : installed(backend);
      let config: Config | undefined;
      if (!gateway) {
        if (!target) throw new DesktopError('project_required');
        if (!start && !existsSync(target.configPath)) throw new DesktopError('stopped');
        config = configFor(target, row.project);
        if (!config.device) result.project = basename(config.project);
        if (!result.installed) result.installed = installed(backend, config.command);
      }
      const peer = peers.get(id);
      if (peer?.link.ready && peer.config?.token === config?.token && peer.config?.port === config?.port) {
        await peer.link.check();
      } else {
        peer?.link.close();
        if (gateway) {
          if (!result.installed) throw new DesktopError('unavailable');
          const endpoint = await gateways.endpoint(backend, start);
          await open(row, endpoint);
          // A broken saved relay must not take down healthy local chat.
          await gateways.connected(backend, endpoint).catch(() => {});
        } else if (config && target) {
          const connect = () => open(row, { url: 'ws://127.0.0.1:' + config!.port + '/v1/' + backend + '/ws',
            token: config!.token }, config);
          let refused = config.port === 0;
          if (!refused) {
            try { await connect(); }
            catch (error) { if (issue(error) !== 'stopped') throw error; refused = true; }
          }
          if (refused) {
            if (!start) throw new DesktopError('stopped');
            if (owner) throw new DesktopError('busy');
            ensureOpen();
            if (config.relay) validateOfficialRelay(backend, config.relay);
            const owned = await OwnedBridge.start(target, config, () => {
              owners.delete(id);
              peers.get(id)?.link.close();
            });
            owners.set(id, owned);
            await connect();
            // Saved mobile pairings survive a restart. Relay outages must not disable local chat.
            if (config.relay) void restoreRelay(backend, owned).catch(() => {});
          }
        }
      }
      const link = peers.get(id)?.link;
      if (!link?.ready) throw new DesktopError('disconnected');
      result.connected = result.installed = true;
      if (link.issue) result.issue = link.issue;
    } catch (error) {
      result.issue = issue(error, 'unverified');
      if (result.issue !== 'busy') peers.get(id)?.link.close();
      if (start) throw new DesktopError(result.issue);
    }
    return result;
  }

  async function inventory(): Promise<DesktopConnection[]> {
    ensureOpen();
    const entries: Entry[] = [];
    const broken: DesktopConnection[] = [];
    for (const backend of backends) {
      if (backend === 'hermes' || backend === 'openclaw') { entries.push({ backend, id: backend }); continue; }
      try {
        const saved = savedTargets(backend);
        if (!saved.length) entries.push(codingTarget(backend));
        else entries.push(...saved);
      } catch {
        broken.push({ id: backend, backend, label: labels[backend], installed: installed(backend),
          connected: false, issue: 'unverified' });
      }
    }
    const ids = new Set(entries.map(row => row.id));
    for (const [id, peer] of peers) {
      if (!ids.has(id) && !pending.has(id)) { peer.link.close(); peers.delete(id); }
    }
    const rows: DesktopConnection[] = [];
    for (let index = 0; index < entries.length; index += 4) {
      rows.push(...await Promise.all(entries.slice(index, index + 4).map(row =>
        serialized(row.id, () => inspect(row, false)))));
    }
    return rows.concat(broken);
  }

  function connected(id: string) {
    ensureOpen();
    const peer = peers.get(id);
    if (!peer?.link.ready) throw new DesktopError('disconnected');
    return peer;
  }

  return {
    inventory,
    // Verify the already attached socket for this chat without waiting on
    // a different Agent's discovery or launching a new runtime.
    async current(id: string): Promise<DesktopConnection> {
      const peer = connected(id);
      return serialized(id, async () => {
        if (connected(id) !== peer) throw new DesktopError('disconnected');
        await peer.link.check();
        if (connected(id) !== peer) throw new DesktopError('disconnected');
        const { backend, config } = peer;
        return { id, backend, connected: true, installed: true, label: labels[backend],
          ...(config && !config.device && { project: basename(config.project) }),
          ...(peer.link.issue && { issue: peer.link.issue }) };
      });
    },
    async start(id: string, project?: string) {
      try {
        const row = select(id, project);
        return await serialized(row.id, () => inspect(row, true));
      } catch (error) { throw new DesktopError(issue(error)); }
    },
    async call(id: string, method: string, params: object = {}): Promise<unknown> {
      try { return await connected(id).link.call(method, params); }
      catch (error) { throw new DesktopError(issue(error, 'request_failed')); }
    },
    async invite(id: string) {
      const inFlight = inviting.get(id);
      if (inFlight) return inFlight;
      const task = serialized(id, async () => {
        const peer = connected(id);
        if (peer.link.issue) throw new DesktopError(peer.link.issue);
        const owner = owners.get(id);
        try {
          const result = await invite(peer.backend, owner?.config ?? peer.config, owner, gateways);
          connected(id);
          return result;
        } catch (error) { throw new DesktopError(issue(error, 'pairing_unavailable')); }
      }).finally(() => inviting.delete(id));
      inviting.set(id, task);
      return task;
    },
    close() {
      return closing ??= Promise.resolve().then(async () => {
        for (const peer of peers.values()) peer.link.close('closed');
        await Promise.allSettled(pending.values());
        await gateways.stop();
        await Promise.all([...owners.values()].map(owner => owner.stop()));
        owners.clear();
        peers.clear();
      });
    },
  };
}
