import { randomBytes } from 'node:crypto';
import { lstatSync, mkdirSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { BridgeRuntime, HermesLocalBridge, HermesRelayRuntime, adoptHermesGatewayRecord, isHermesGatewayInUse, type CodexRelayConfig } from '@clawket/bridge-runtime';
import { officialRelayEndpoints } from '@clawket/bridge-core';
import { gatewayEndpoint } from './gateways.js';
import { readLocalFile, validateOfficialRelay } from './invite.js';
import { DesktopError, type Endpoint } from './transport.js';

type Gateway = 'hermes' | 'openclaw';
const folder = () => join(homedir(), '.clawket', 'desktop');
const file = (backend: Gateway) => backend + '-relay.json';
const present = (name: string) => !!lstatSync(join(homedir(), '.clawket', name), { throwIfNoEntry: false });
/** The CLI's own Hermes Bridge. It runs the gateway wherever it is configured. */
const hermesPaired = () => present('hermes-bridge.json');
const saved = (name: string) => readLocalFile(join('desktop', name));
function publish(name: string, value: object) {
  mkdirSync(folder(), { recursive: true, mode: 0o700 });
  writeFileSync(join(folder(), name), JSON.stringify(value), { flag: 'wx', mode: 0o600 });
}
async function freePort() {
  return new Promise<number>((resolve, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      server.close(() => address && typeof address !== 'string' ? resolve(address.port) : reject(new DesktopError('unavailable')));
    });
  });
}

// Never claim the CLI's identity. Only an explicit phone invitation can
// register a new owner. Later starts may resume that exact identity.
export class GatewayOwners {
  private local?: HermesLocalBridge;
  private endpoints = new Map<Gateway, Endpoint>();
  private relays = new Map<Gateway, BridgeRuntime | HermesRelayRuntime>();

  async endpoint(backend: Gateway, start: boolean) {
    if (backend === 'openclaw') return gatewayEndpoint(backend, start);
    // Earlier versions kept a record of their own. The CLI's Bridge needs that proof as much as ours does.
    await adoptHermesGatewayRecord(join(folder(), 'hermes-gateway.json'));
    if (hermesPaired() && !this.local?.getSnapshot().hermesApiReachable) {
      // Paired after our Bridge started: the gateway has the key of the CLI's Bridge by now.
      const local = this.local;
      this.local = undefined;
      await local?.stop();
      return gatewayEndpoint(backend, start);
    }
    if (!this.local) {
      if (!start) throw new DesktopError('stopped');
      const name = 'hermes-local.json';
      if (!present(join('desktop', name))) publish(name, { token: randomBytes(32).toString('hex') });
      const { token } = saved(name);
      if (typeof token !== 'string' || !/^[0-9a-f]{64}$/.test(token)) throw new DesktopError('unverified');
      const bridge = new HermesLocalBridge({
        host: '127.0.0.1', port: await freePort(), bridgeToken: token,
        // The shared record proves the gateway of either Bridge, so both would replace it in turn forever.
        // The CLI saves its Bridge only after that has started, so until then the record itself decides.
        startHermesIfNeeded: async scope => !hermesPaired() && !await isHermesGatewayInUse(scope),
        sessionStorePath: join(folder(), 'hermes-sessions.json'),
        usageLedgerPath: join(folder(), 'hermes-usage.json'),
      });
      try {
        await bridge.start();
        if (!bridge.getSnapshot().hermesApiReachable) throw new DesktopError('unavailable');
        this.local = bridge;
      } catch (error) { await bridge.stop(); throw error; }
    }
    return { url: this.local.getWsUrl(), token: this.local.bridgeToken };
  }

  previous(backend: Gateway) {
    if (!present(join('desktop', file(backend)))) return;
    const relay = saved(file(backend));
    validateOfficialRelay(backend, relay);
    return relay as CodexRelayConfig;
  }
  useCli(backend: Gateway) {
    return !present(join('desktop', file(backend))) &&
      present(backend === 'hermes' ? 'hermes-relay.json' : 'bridge-cli.json');
  }
  async connected(backend: Gateway, endpoint: Endpoint) {
    if (this.endpoints.get(backend)?.url !== endpoint.url) {
      await this.relays.get(backend)?.stop();
      this.relays.delete(backend);
    }
    this.endpoints.set(backend, endpoint);
    const previous = this.previous(backend);
    if (previous) this.start(backend, previous);
  }
  private start(backend: Gateway, relay: CodexRelayConfig) {
    const url = this.endpoints.get(backend)?.url;
    if (!url) throw new DesktopError('disconnected');
    const existing = this.relays.get(backend);
    if (existing) return existing;
    const now = new Date().toISOString();
    const common = { serverUrl: officialRelayEndpoints(backend).registryUrl,
      relayUrl: relay.relayUrl, relaySecret: relay.relaySecret, instanceId: 'inst-' + relay.gatewayId.slice(-10),
      createdAt: now, updatedAt: now, displayName: null };
    const runtime = backend === 'hermes'
      ? new HermesRelayRuntime({ config: { ...common, bridgeId: relay.gatewayId }, bridgeUrl: url })
      : new BridgeRuntime({ config: { ...common, gatewayId: relay.gatewayId }, gatewayUrl: url, clientChannels: true });
    runtime.start();
    this.relays.set(backend, runtime);
    return runtime;
  }
  async ready(backend: Gateway, relay: CodexRelayConfig) {
    validateOfficialRelay(backend, relay);
    const previous = this.previous(backend);
    if (!previous) publish(file(backend), relay);
    else if (previous.gatewayId !== relay.gatewayId || previous.relaySecret !== relay.relaySecret)
      throw new DesktopError('unverified');
    const runtime = this.start(backend, relay);
    const deadline = Date.now() + 15000;
    while (Date.now() < deadline) {
      const status = runtime.getSnapshot();
      // OpenClaw establishes a separate Gateway session for each phone on demand.
      if (status.relayConnected && (!('bridgeConnected' in status) || status.bridgeConnected)) return;
      await delay(150);
    }
    throw new DesktopError('pairing_unavailable');
  }
  async stop() {
    await Promise.allSettled([...this.relays.values()].map(r => r.stop()));
    await this.local?.stop();
  }
}
