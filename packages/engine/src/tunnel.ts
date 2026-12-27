import type { LinkJoined, LinkOffer } from '@clawket/agent-protocol';
import { gzipSync } from 'node:zlib';
import { Refused, type Command, type DeviceKind, type SourceEvent, type Text } from '@clawket/inbox';
import { Lines, writeInvite, type Answer, type Desk, type InviteRelay, type Line, type Door, type Peer } from '@clawket/link';
import { engineMode } from './control';
import { Upgrades, type Upgrade } from './upgrade';
import { Devices, describe, receiverOf, type Switches } from './devices';
import { Gate, type Hub, type LinkSide } from './gate';
import { Identity } from './identity';
import { Lan } from './lan';
import { Invitation, Requests } from './pairing';
import { OWNER, isScope, type Receiver } from './permissions';
import { lanAddresses, proxyFor, system } from './platform';
import { Push } from './push';
import { Room } from './room';
import { isJson, type Json, type Trouble } from './store/files';

export interface TunnelOptions {
  home: string;
  hub: Hub;
  /** The relay of this build: its origin, and how an invitation names it. */
  relay: { origin: string; as: InviteRelay };
  /** For tests. */
  addresses?(): Promise<string[]>;
  proxy?(host: string): Promise<string | undefined>;
}

/** How long an invitation waits for a way to this computer that it can name. */
const WAIT = 5000;
const LOOK = 10_000;
const KINDS: readonly string[] = ['phone', 'tablet', 'web', 'desktop'] satisfies DeviceKind[];

/**
 * Everything that reaches this computer from another device, and what the owner decides about it. The hub knows
 * nothing of keys, devices or ways: it gets a `Receiver` and never asks who that is.
 */
export class Tunnel {
  private readonly identity: Identity;
  private readonly devices: Devices;
  private readonly upgrades: Upgrades;
  private readonly invitation = new Invitation();
  private readonly requests = new Requests((event) => this.tellOwner(event));
  /** One for every channel of a device, and for every client of the owner. */
  private readonly gates = new Map<Gate, string>();
  private readonly peers = new Map<Peer, Gate>();
  private readonly foreground = new Set<Gate>();
  private lines: Lines | undefined;
  private lan: Lan | undefined;
  private room: Room | undefined;
  private network = '';
  private readonly watch: NodeJS.Timeout;
  private readonly notices: Push;
  private readonly bell: NodeJS.Timeout;
  private readonly side: LinkSide = {
    history: who => this.upgrades.history(who),
    canPush: who => this.notices.can(who),
    host: (who) => this.hostPart(who),
    cameFrom: (who) => this.devices.byId(who.id)?.from ?? [],
    ask: (who, name, params) => this.ask(who, name, params),
    waiting: () => this.requests.waiting,
  };

  constructor(private readonly options: TunnelOptions) {
    this.devices = new Devices(options.home);
    this.upgrades = new Upgrades(this.devices, options.hub);
    this.notices = new Push({
      devices: this.devices, hub: options.hub, room: () => this.room, changed: () => this.hostChanged(),
      request: async (id, name, params) => {
        const gate = new Gate({ hub: this.options.hub, link: this.side, who: () => this.receiver(id), send: () => {} });
        try { return await gate.request(name, params); }
        finally { gate.close(); }
      },
    });
    this.bell = setInterval(() => this.notices.tick(), 2000).unref();
    this.identity = new Identity(options.home, this.devices.all.length > 0);
    this.network = networks();
    this.watch = setInterval(() => this.look(), LOOK);
    this.watch.unref();
    // Nothing listens and nothing is dialled before the owner has let in the first device.
    if (this.identity.keys) this.start();
  }

  get hasDevices(): boolean { return this.devices.all.length > 0; }

  get troubles(): readonly Trouble[] {
    return [...this.identity.troubles, ...this.devices.troubles];
  }

  /** What a device may do now. Undefined: it has been removed. For messages that wait until later. */
  receiver(id: string): Receiver | undefined {
    if (id === OWNER.id) return OWNER;
    const device = this.devices.byId(id);
    return device && receiverOf(device, this.options.hub);
  }

  /** For whoever has shown the owner token. Without `send` it only asks. */
  owner(send?: (event: SourceEvent) => void): Gate {
    const gate = this.gate(OWNER.id, send ?? (() => {}));
    if (!send) return gate;
    try {
      gate.open();
    } catch (error) {
      this.leave(gate);
      throw error;
    }
    return gate;
  }

  private foregroundOf(gate: Gate, on: boolean): void {
    const id = this.gates.get(gate);
    if (!id) return;
    if (on) this.foreground.add(gate);
    else this.foreground.delete(gate);
    this.notices.active(id, on || [...this.foreground].some(other => this.gates.get(other) === id));
  }

  leave(gate: Gate): void {
    if (this.foreground.has(gate)) this.foregroundOf(gate, false);
    this.gates.delete(gate);
    gate.close();
  }

  /** Nothing reaches this computer any more, and nothing is written afterwards. */
  async close(): Promise<void> {
    clearInterval(this.watch);
    clearInterval(this.bell);
    this.notices.close();
    this.lines?.close();
    for (const gate of [...this.gates.keys()]) this.leave(gate);
    this.room?.close();
    // It may still ask the system for its addresses. From here on nobody comes in there any more.
    const off = this.lan?.turn(false);
    this.devices.end();
    this.identity.end();
    await off;
  }

  private gate(id: string, send: (event: SourceEvent) => void): Gate {
    const gate = new Gate({ hub: this.options.hub, link: this.side, who: () => this.receiver(id), send });
    this.gates.set(gate, id);
    return gate;
  }

  // The two ways

  /** Makes the identity if there was none. Throws when it is lost: then no link works until the owner starts over. */
  private start(): Lines {
    if (this.lines) return this.lines;
    const keys = this.identity.need();
    const lines = new Lines({ self: keys.self, room: keys.room, desk: this.desk, pack: (body) => gzipSync(body) });
    const open = (door: Door): Line => lines.open(door);
    const { addresses = lanAddresses, proxy = proxyFor, relay } = this.options;
    this.lan = new Lan({ open, addresses: () => addresses(), port: this.devices.port, changed: () => this.reachChanged() });
    this.room = new Room({ notices: this.notices, relay: relay.origin, keys, open, proxy: (host) => proxy(host), changed: () => this.hostChanged() });
    this.lines = lines;
    void this.turn({ lan: true, away: true });
    return lines;
  }

  /** Brings the ways named in `which` to what the owner has chosen. */
  private async turn(which: Switches): Promise<void> {
    const { lan, away } = this.devices.switches;
    if (which.away !== undefined) this.room?.turn(away === true);
    if (which.lan !== undefined) await this.lan?.turn(lan === true);
  }

  private look(): void {
    const now = networks();
    if (now === this.network) return;
    this.network = now;
    void this.lan?.follow();
    this.room?.wake();
  }

  private reachChanged(): void {
    const port = this.lan?.near[0]?.port;
    if (port !== undefined) this.devices.listensAt(port);
    this.hostChanged();
  }

  // What the channel asks the engine

  private readonly desk: Desk = {
    standing: (key) => (this.devices.byKey(key) ? 'device' : this.devices.wasRemoved({ key }) ? 'removed' : 'unknown'),
    claim: async (key, { code, name, kind }) => {
      const device = this.invitation.claim(code, (rights) =>
        this.devices.admit({ key, name: plain(name) || kind, kind: KINDS.includes(kind) ? (kind as DeviceKind) : 'phone', ...rights, via: 'code' }));
      if (!device) return false;
      // One that was here already goes on with the rights of this invitation.
      this.rightsChanged(device.id);
      if (device.scope === 'all') this.requests.drop(device.id);
      this.tellOwner({ t: 'joined', id: device.id, name: device.name, via: 'code' });
      return true;
    },
    join: (peer) => {
      const device = this.devices.byKey(peer.key);
      if (!device) return;
      const gate = this.gate(device.id, (event) => {
        try {
          peer.send(event);
        } catch {
          // More than a device takes at once. When it asks for the same, it is told so.
        }
      });
      this.peers.set(peer, gate);
      this.devices.seen(device.id);
      gate.open();
      this.hostChanged();
    },
    leave: (peer) => {
      const gate = this.peers.get(peer);
      if (!gate) return;
      const id = this.gates.get(gate)!;
      this.peers.delete(peer);
      this.leave(gate);
      if (this.devices.byId(id)) this.devices.seen(id);
    },
    view: (peer, key) => this.peers.get(peer)?.view(key),
    front: (peer, on) => {
      const gate = this.peers.get(peer);
      if (gate) {
        this.foregroundOf(gate, on);
        gate.front(on);
      }
    },
    request: async (peer, name, params) => this.peers.get(peer)?.request(name, params) ?? NOBODY,
  };

  // Commands. `may` has decided already that `who` may give them

  private ask(who: Receiver, name: Command, params: Json): Promise<unknown> | undefined {
    switch (name) {
      case 'presence': return this.notices.presence(params);
      case 'push': return this.notices.set(who, params);
      case 'push/test': return this.notices.test(who);
      case 'away': return this.switch({ away: params.on === true });
      case 'lan': return this.switch({ lan: params.on === true });
      case 'invite': return this.invite(params);
      case 'pair': return this.settle(String(params.id), params.yes === true);
      case 'device': return this.change(params);
      case 'more': return this.more(who);
      case 'leave': return this.depart(who.id);
      default: return undefined;
    }
  }

  /** Answered with `Host`, which the gate has. */
  private async switch(change: Switches): Promise<void> {
    if (change.away || change.lan) this.start();
    try {
      this.devices.turn(change);
    } finally {
      await this.turn(change);
      this.hostChanged();
    }
  }

  private async invite({ write = true, scope = 'all' }: Json): Promise<{ url: string; until: number }> {
    if (typeof write !== 'boolean' || !isScope(scope)) throw new Refused({ say: 'error.other' });
    await this.prepareInvitation();
    const { self, room } = this.identity.need();
    const { code, until } = this.invitation.offer({ write, scope });
    const near = this.lan?.near ?? [];
    return { url: writeInvite({ pub: Buffer.from(self.pub).toString('base64url'), room, code, relay: this.options.relay.as, near }), until };
  }

  /** Only an authenticated, local 3.x Bridge can invoke this. There is no invitation to claim or cancel. */
  async upgrade({ pairing, phone }: Upgrade, name: string): Promise<LinkOffer | LinkJoined> {
    if (engineMode(this.options.home) === 'off') return { ok: false, reason: 'disabled' };
    if (!phone) {
      try { await this.prepareInvitation(); } catch { return { ok: false, reason: 'not_ready' }; }
      const { self, room } = this.identity.need();
      return {
        v: 1, key: Buffer.from(self.pub).toString('base64url'), room,
        relay: this.options.relay.origin, near: (this.lan?.near ?? []).slice(0, 4), agent: pairing.agent, name,
      };
    }
    if (!this.lines || !this.identity.keys || !(this.devices.switches.lan || this.devices.switches.away)) {
      return { ok: false, reason: 'not_ready' };
    }
    const known = this.devices.byKey(phone.key);
    const deviceName = plain(phone.name) || 'phone';
    let result: LinkJoined;
    try {
      result = this.upgrades.join(pairing, { ...phone, name: deviceName });
    } finally {
      if (known?.from?.includes(pairing.fp) && this.devices.byKey(phone.key)?.replacements !== known.replacements) {
        this.rightsChanged(known.id);
      }
    }
    if (result.ok && !known?.from?.includes(pairing.fp)) {
      this.rightsChanged(result.id);
      this.tellOwner({ t: 'joined', id: result.id, name: deviceName, via: 'upgrade' });
    }
    return result;
  }

  private async prepareInvitation(): Promise<void> {
    const { lan, away } = this.devices.switches;
    if (lan === false && away === false) throw new Refused({ say: 'error.needAway' });
    this.start();
    if (lan === undefined || away === undefined) {
      this.devices.turn({ lan: lan ?? true, away: away ?? true });
      this.hostChanged();
    }
    await this.turn({ lan: true, away: true });
    if (!(await this.isReachable())) throw new Refused({ say: this.devices.switches.away ? 'error.relayOffline' : 'error.noNetwork' });
  }

  private async isReachable(): Promise<boolean> {
    for (const end = performance.now() + WAIT; ; ) {
      if (this.room?.isOk || this.lan?.near.length) return true;
      if (performance.now() > end) return false;
      await new Promise((done) => setTimeout(done, 100));
    }
  }

  private async settle(id: string, yes: boolean): Promise<object> {
    const scope = this.requests.settle(id, yes);
    if (scope !== undefined) this.apply(id, () => this.devices.change(id, { scope }));
    return {};
  }

  private async change({ id, name, write, scope, remove }: Json): Promise<object> {
    const device = this.devices.byId(String(id));
    if (!device) throw new Refused({ say: 'error.notPaired' });
    if (remove === true) return this.depart(device.id);
    if ((write !== undefined && typeof write !== 'boolean') || (scope !== undefined && !isScope(scope))) throw new Refused({ say: 'error.other' });
    const isRenamed = typeof name === 'string' && plain(name) !== '';
    const change = { ...(isRenamed && { name: plain(name) }), ...(write !== undefined && { write }), ...(scope !== undefined && { scope }) };
    if (Object.keys(change).length > 0) this.apply(device.id, () => this.devices.change(device.id, change));
    if (scope === 'all') this.requests.drop(device.id);
    return {};
  }

  private async more({ id, scope }: Receiver): Promise<object> {
    const device = this.devices.byId(id);
    if (device && scope !== 'all') this.requests.ask(device);
    return {};
  }

  /** The owner removes a device, or it leaves by itself. */
  private async depart(id: string): Promise<object> {
    const key = this.devices.byId(id)?.key;
    try {
      this.devices.remove(id);
    } finally {
      this.requests.drop(id);
      this.notices.reset(id);
      // Its gates give and take nothing from this moment on. The lines end after the answer to `leave` is out.
      for (const [gate, whose] of this.gates) if (whose === id) gate.close();
      setImmediate(() => { if (key !== undefined && !this.devices.byKey(key)) this.lines?.remove(key); });
      this.hostChanged();
    }
    return {};
  }

  /** The change counts even when the disk refuses it, so everybody hears of it first. */
  private apply(id: string, change: () => void): void {
    try {
      change();
    } finally {
      this.rightsChanged(id);
    }
  }

  /**
   * Whatever the device holds may be more or less than it may see now, so it gets everything anew. The hub gets its
   * name, the owner what the list of devices says now.
   */
  private rightsChanged(id: string): void {
    this.notices.reset(id);
    for (const [gate, whose] of this.gates) if (whose === id) gate.open();
    this.hostChanged();
  }

  private hostChanged(): void {
    for (const gate of this.gates.keys()) gate.hostChanged();
  }

  private tellOwner(event: SourceEvent): void {
    for (const [gate, whose] of this.gates) if (whose === OWNER.id) gate.tell(event);
  }

  private hostPart(who: Receiver): ReturnType<LinkSide['host']> {
    const { lan, away } = this.devices.switches;
    const near = this.lan?.near ?? [];
    const here = new Set(this.gates.values());
    const devices = this.devices.all.filter(({ id }) => who.owner || id === who.id)
      .map((device) => describe(who.owner && here.has(device.id) ? { ...device, seen: Date.now() } : device));
    const why = (reason: string | undefined): { why?: Text } => (reason === undefined ? {} : { why: { say: reason } });
    const lost = this.identity.isLost ? 'error.identityLost' : undefined;
    return {
      devices,
      ...(who.owner && {
        away: { on: away === true, ok: this.room?.isOk ?? false, ...why(this.room?.isCopied ? 'error.otherCopy' : lost) },
        lan: { on: lan === true, ok: near.length > 0, ...why(lost) },
      }),
      ...(this.lines && { reach: { relay: this.options.relay.origin, near } }),
    };
  }
}

const NOBODY: Answer = { ok: false, code: 'gone', error: { say: 'route.gone' } };

/** A name from another device goes into lists and dialogs, on one line and without turning the text around it. */
const plain = (name: string): string => name.replace(/[\s\p{Cc}\p{Zl}\p{Zp}\u202a-\u202e\u2066-\u2069]+/gu, ' ').trim().slice(0, 64);

const networks = (): string =>
  Object.values(system.networks()).flatMap((addresses) => (addresses ?? []).map(({ address }) => address)).sort().join();
