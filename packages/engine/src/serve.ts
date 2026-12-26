import type { Backend } from './backend';
import { Hub, type HubOptions } from './hub';
import { Loopback } from './http';
import { LocalShelf } from './local-shelf';
import { ownerToken } from './owner/endpoint';
import { computerName } from './platform';
import { inTime } from './patience';
import type { Opened, Served } from './start';
import { Tunnel, type TunnelOptions } from './tunnel';
import { Uploads } from './uploads';

export interface ServeParts extends Pick<TunnelOptions, 'relay' | 'addresses' | 'proxy'>, Pick<HubOptions, 'places' | 'log'> {
  /** In the order in which they are shown. */
  backends: readonly Backend[];
  /** For tests. The user's folder, where files named with `~` are. */
  user?: string;
  computer?: string;
}

/** How long each step of the end may take. Together they are over before `start.ts` stops waiting for them. */
const LIMIT = { answers: 4_000, ways: 2_000, agents: 2_000 };

const SYSTEMS: Partial<Record<NodeJS.Platform, 'mac' | 'windows' | 'linux'>> = { darwin: 'mac', win32: 'windows', linux: 'linux' };

/**
 * Everything between the files of an engine and whoever talks to it. `hub` knows the Agents, `tunnel` the devices and
 * `loopback` the programs of this computer. Both of these reach the hub only through a `Gate`.
 */
export async function serve(opened: Opened, { addresses, backends, computer, log, places, proxy, relay, user }: ServeParts): Promise<Served> {
  const { home, info, queue, receipts, retire, state, token } = opened;
  const name = computer ?? (await computerName()) ?? '';
  const os = SYSTEMS[process.platform];
  const hub: Hub = new Hub({
    state, receipts, queue, backends, places, log, retire,
    shelf: new LocalShelf({ home, user, uploads: new Uploads(home, () => queue.all()) }),
    device: (id) => tunnel.receiver(id),
    host: () => ({ name, ...(os ? { os } : {}), version: info.version, devices: [], can: {} }),
    isKeen: (): boolean => tunnel.hasDevices,
  });
  const tunnel = new Tunnel({ home, hub, relay, addresses, proxy });
  const loopback = new Loopback({
    info, token,
    bridge: { token: ownerToken(home, 'bridge.token'), upgrade: request => tunnel.upgrade(request, name) },
    owner: (send) => tunnel.owner(send),
    leave: (gate) => tunnel.leave(gate),
    isClosing: () => hub.isClosing,
  });
  const end = async (): Promise<void> => {
    // An answer of the hub is out when its gate has handed it on, which is before the next turn of the loop.
    await new Promise((resolve) => setImmediate(resolve));
    await step(LIMIT.ways, Promise.allSettled([loopback.close(), tunnel.close()]));
    await step(LIMIT.agents, hub.stop());
  };
  let port: number;
  try {
    port = await loopback.listen();
  } catch (error) {
    await end();
    throw error;
  }
  // Lists can take long. Until they are there, whoever comes is told so.
  hub.start().catch((error: unknown) => log({ command: 'start', error: error instanceof Error ? error.name : 'unknown' }));

  let interrupting: Promise<void> | undefined;
  let closing: Promise<void> | undefined;
  return {
    port,
    turns: () => hub.turns(),
    interrupt: () => (interrupting ??= hub.interrupt()),
    close: () => (closing ??= (async () => {
      // The first word of this refuses everything new, before it waits for anything.
      const answered = hub.close();
      await step(LIMIT.answers, answered.then(() => interrupting));
      await end();
    })()),
  };
}

/** What fails or hangs holds the next step up for a while, and never for good. */
async function step(ms: number, work: Promise<unknown>): Promise<void> {
  await inTime(ms, work).catch(() => {});
}
