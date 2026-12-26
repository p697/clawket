import type { LinkFailure, LinkJoin, LinkJoined, LinkOffer, LinkUpgradeOperations } from '@clawket/agent-protocol';
import type { LinkRef } from '@clawket/inbox';
import { relayHost } from '@clawket/link/invite';
import type { Vault } from './vault';

const DAY = 24 * 60 * 60_000;
type Status = 'disabled' | 'removed' | 'active' | 'later' | 'stranger';
type Upgrade = {
  source: string;
  agent: string;
  device: string;
  current: () => boolean;
  operations: LinkUpgradeOperations;
  verify: (link: LinkRef) => Promise<'active' | 'stranger' | 'later'>;
};
type Policy = {
  getItem(name: string): Promise<string | null>;
  setItem(name: string, value: string): Promise<void>;
};

/** Never activate, read history, or make a watcher into a writer in order to upgrade. */
export class Upgrades {
  private busy = new Map<string, Promise<Status>>();
  constructor(private vault: Pick<Vault, 'device' | 'links'>, private policy: Policy) {}

  async run(input: Upgrade): Promise<Status> {
    const key = 'clawket.link.offer.' + input.source;
    const until = Number(await this.policy.getItem(key));
    if (until > Date.now()) return 'disabled';
    const start = Date.now();
    let offer: LinkOffer | LinkFailure;
    for (;;) {
      if (!input.current()) return 'later';
      try { offer = await input.operations.offer(); } catch { return 'later'; }
      if (!input.current()) return 'later';
      if (!('reason' in offer)) break;
      if (offer.reason === 'disabled') {
        await this.policy.setItem(key, String(Date.now() + DAY));
        return 'disabled';
      }
      if (offer.reason === 'removed') return 'removed';
      if (offer.reason !== 'not_ready' || Date.now() + 1_000 > start + 30_000) return 'later';
      await new Promise<void>(resolve => setTimeout(resolve, 1_000));
    }
    if (offer.agent !== input.agent || !relayHost(offer.relay)) return 'later';
    // Two different pairings can grant distinct scopes on the same computer. Serialize, never coalesce them.
    const accepted = offer;
    const previous = this.busy.get(offer.key);
    const operation = (previous ?? Promise.resolve()).catch(() => undefined).then(() => this.join(input, accepted));
    this.busy.set(offer.key, operation);
    try { return await operation; }
    finally { if (this.busy.get(offer.key) === operation) this.busy.delete(offer.key); }
  }

  private async join(input: Upgrade, offer: LinkOffer): Promise<Status> {
    if (!input.current()) return 'later';
    const pub = offer.key;
    const removed = 'clawket.link.removed.' + pub;
    const linked = (await this.vault.links()).find(l => l.pub === pub);
    if (!linked && await this.policy.getItem(removed)) return 'removed';
    const { id, key } = await this.vault.device(pub);
    const params: LinkJoin = { v: 1, key, kind: 'phone', name: input.device.slice(0, 256) || 'Clawket' };
    let result: LinkJoined | undefined;
    for (let attempt = 0; attempt < 2; attempt++) {
      if (!input.current()) return 'later';
      try { result = await input.operations.join(params); } catch { continue; }
      break;
    }
    if (!input.current() || !result) return 'later';
    if (!result.ok) {
      if (result.reason === 'removed') {
        await this.policy.setItem(removed, '1');
        return 'removed';
      }
      if (result.reason === 'disabled') {
        await this.policy.setItem('clawket.link.offer.' + input.source, String(Date.now() + DAY));
        return 'disabled';
      }
      return 'later';
    }
    // The channel already authenticated this key. A second pairing only broadens the computer's grant.
    if (linked && linked.room === offer.room && linked.key === key) return 'active';
    const state = await input.verify({
      id, key, pub, name: offer.name, room: offer.room, near: offer.near,
      relay: offer.relay, invited: linked?.invited ?? offer.relay,
    });
    if (state === 'stranger') await this.policy.setItem(removed, '1');
    return state;
  }
}
