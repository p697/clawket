import { Refused, type LinkRef, type UiHost } from '@clawket/inbox';
import { readInvite, type DeviceChannel, type Invite } from '@clawket/link';
import { channelFor } from './link';

function relay(host: UiHost, invite: Invite) {
  const service = host.linkService;
  if (typeof invite.relay === 'string') {
    if (invite.relay !== service?.environment) throw new Refused({ say: 'error.unsupported' });
    return service.origin;
  }
  const origin = invite.relay.origin;
  // A custom QR cannot opt a preview installation into the public service.
  if (/^https:\/\/link\.clawket\.ai(:|$)/.test(origin) && service?.environment !== 'production') {
    throw new Refused({ say: 'error.unsupported' });
  }
  return origin;
}

/** Wait for a real, authenticated hello. An open socket or a successful scan alone is not a pairing. */
export function confirm(channel: DeviceChannel, pending: LinkRef, signal?: AbortSignal): Promise<LinkRef> {
  return new Promise((resolve, reject) => {
    let ended = false;
    const done = (result?: LinkRef, error?: Refused) => {
      if (ended) return;
      ended = true;
      off();
      clearTimeout(timer);
      signal?.removeEventListener('abort', cancel);
      channel.close();
      if (result) resolve(result);
      else reject(error ?? new Refused({ say: 'error.offline' }));
    };
    const cancel = () => done();
    const timer = setTimeout(cancel, 30_000);
    const off = channel.on((m) => {
      if (m.t === 'down') {
        if (m.why === 'removed' || m.why === 'stranger') done(undefined, new Refused({ say: 'error.inviteExpired' }));
        if (m.why === 'old-app' || m.why === 'old-computer') done(undefined, new Refused({ say: 'error.unsupported' }));
        return;
      }
      if (m.t !== 'event') return;
      const hello = m.event as { t?: unknown; host?: { name?: unknown; agents?: unknown; reach?: unknown } };
      if (hello?.t !== 'hello' || !Array.isArray(hello.host?.agents) || typeof hello.host.name !== 'string') return;
      done({ ...pending, ...channel.learn(hello.host.reach), name: hello.host.name.slice(0, 256) });
    });
    if (signal?.aborted) return cancel();
    signal?.addEventListener('abort', cancel);
    try { channel.connect(); } catch { done(); }
  });
}

/** Wait for the shell to commit the key binding before reporting success or replacing the visible list. */
export function save(host: UiHost, link: LinkRef): Promise<LinkRef> {
  return new Promise((resolve, reject) => {
    const off = host.on((m) => {
      if (m.t !== 'links') return;
      const stored = m.links.find(x => x.id === link.id && x.key === link.key && x.pub === link.pub && x.room === link.room);
      if (!stored) return;
      off();
      clearTimeout(timer);
      resolve(stored);
    });
    const timer = setTimeout(() => { off(); reject(new Refused({ say: 'error.other' })); }, 10_000);
    host.send({ t: 'link/save', link });
  });
}

export async function pair(host: UiHost, address: string, signal?: AbortSignal): Promise<LinkRef> {
  const invite = readInvite(address);
  if (invite === 'newer') throw new Refused({ say: 'error.unsupported' });
  if (!invite) throw new Refused({ say: 'error.notPaired' });
  const origin = relay(host, invite);
  const old = host.links.find((link) => link.pub === invite.pub);
  const { pub, room, near, code } = invite;
  try {
    const { id, key } = await host.ask({ t: 'link/new', pub }, signal);
    const pending = { id, key, pub, room, name: '', near, relay: origin, invited: old?.invited ?? origin };
    const channel = channelFor(host, pending, { name: host.device, kind: host.kind, code });
    const linked = await confirm(channel, pending, signal);
    return await save(host, linked);
  } catch (error) {
    if (error instanceof Refused) throw error;
    throw new Refused({ say: 'error.other' });
  }
}

export function disconnect(host: UiHost, link: LinkRef) {
  host.send({ t: 'link/drop', id: link.id });
}

/** Automatic upgrades use the authenticated offer and never a QR claim. The old source stays usable. */
export async function verifyUpgrade(host: UiHost, link: LinkRef) {
  try {
    await save(host, await confirm(channelFor(host, link), link));
    host.send({ t: 'link/checked', id: link.id, state: 'active' });
  } catch (error) {
    const stranger = error instanceof Refused && error.why.say === 'error.inviteExpired';
    host.send({ t: 'link/checked', id: link.id, state: stranger ? 'stranger' : 'later' });
  }
}
