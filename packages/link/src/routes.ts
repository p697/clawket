import { addressBytes, addressText, isPrivateAddress, type Address } from './address';
import { isObject } from './bytes';
import { relayHost } from './invite';
import { ADDRESSES } from './limits';

/** Where a computer can be found: the origin of its relay, and its addresses on the local network. */
export interface Reach {
  relay: string;
  near: Address[];
}

export const nearUrls = ({ near }: Reach): string[] =>
  near.map(({ host, port }) => `ws://${host.includes(':') ? `[${host}]` : host}:${port}/v1/link`);

export function farUrl({ relay }: Reach, room: string): string | undefined {
  const host = relayHost(relay);
  return host && `wss://${host}/v1/device/${room}`;
}

/**
 * What a computer announced about itself, or undefined when there is nothing to change. A link
 * must not lead a device anywhere new: only private addresses count, and of relays only those in
 * `allowed`, which are the one of its invitation and the official one of this build.
 */
export function readReach(said: unknown, now: Reach, allowed: readonly string[]): Reach | undefined {
  if (!isObject(said)) return undefined;
  const relay = allowed.find((one) => one === said.relay && relayHost(one)) ?? now.relay;
  const near = Array.isArray(said.near) ? readNear(said.near) : now.near;
  return relay === now.relay && JSON.stringify(near) === JSON.stringify(now.near) ? undefined : { relay, near };
}

/** The private addresses among `said`, each once and in its one spelling. */
export function readNear(said: readonly unknown[]): Address[] {
  const near = new Map<string, Address>();
  for (const one of said) {
    if (!isObject(one) || typeof one.host !== 'string' || !isPrivateAddress(one.host)) continue;
    const port = one.port as number;
    if (!Number.isInteger(port) || port < 1 || port > 65_535) continue;
    const host = addressText(addressBytes(one.host)!);
    near.set(`${host} ${port}`, { host, port });
  }
  return [...near.values()].slice(0, ADDRESSES);
}
