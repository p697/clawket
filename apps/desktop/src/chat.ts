import { startable } from './local-agents';
import { preferences } from './inbox';
import type { Reading } from './reading';
import { randomInt } from 'node:crypto';
import { hostname } from 'node:os';
import { toDataURL } from 'qrcode';
import { Archive } from './archive';
import { Live } from './live';
import { Links, interfaces } from './links';
import { Access, Denied } from './access';
import { PhonePairing } from './phone-pairing';
import { Trusted, type Vault } from './trusted';
import { WebDevices } from './web-devices';
import type { SocketFactory } from '../../mobile/src/web-access/guest';
import { OpenClawActivityClock } from '../../mobile/src/connection/adapters/gateway-activity';
import { agentIdFromSessionKey } from '../../mobile/src/chat/agentActivity';
import { requestExpired } from '../../mobile/src/chat/request-deadline';
import {
  approvalMethod,
  artifact,
  catalog,
  history,
  object,
  pending,
  prompt,
  str,
  thread,
} from './conversations';
import { fromConnection, identity, MAX_MESSAGE_CHARS, unsentCommand, type Agent, type Device, type Grant, type Host, type Workspace } from './model';
import type { SessionDescriptor } from '@clawket/agent-protocol';

type Actions = {
  vault?: Vault;
  reading?: Reading;
  socket?: SocketFactory;
  /** The owner's own view, for the tray and notifications of the trusted process. */
  butler?: (agents: Agent[]) => void;
  pickDirectory(): Promise<string | undefined>;
  openBrowser(): void;
  openOnline?(): Promise<void>;
};
export class Chat {
  readonly access = new Access();
  readonly live = new Live();
  readonly trusted: Trusted;
  readonly web: WebDevices;
  readonly pairing = new PhonePairing(() => this.changed());
  readonly links: Links = new Links(
    this.access,
    (token, params) => this.handle(token, params, ''),
    () => this.changed(),
  );
  version = 0;
  private cache?: { expires: number; list: Promise<Agent[]> };
  private generation = 0;
  private connections = 0;
  private epochs = new Map<string, number>();
  private readonly activityClocks = new Map<string, OpenClawActivityClock>();
  private hostEpoch = 0;
  private epoch(id: string) {
    return this.epochs.get(id) ?? this.hostEpoch;
  }
  // A writable computer visit can outlive a single Agent's connection. Give
  // that visit an opaque marker for each visible Agent, never the host counter.
  private readonly visitEpochs = new WeakMap<Grant, Map<string, { source: number; marker: number }>>();
  private visitEpoch(grant: Grant, id: string) {
    let seen = this.visitEpochs.get(grant);
    if (!seen) {
      seen = new Map();
      this.visitEpochs.set(grant, seen);
    }
    const source = this.epoch(id);
    const previous = seen.get(id);
    if (previous?.source === source) return previous.marker;
    const marker = randomInt(1, 2 ** 47);
    seen.set(id, { source, marker });
    return marker;
  }
  private routes = new Map<string, { agent: Agent; expires: number }>();
  private archive: Archive;
  private inflight = new Set<string>();
  private opening?: { scope: string; n: number; expires: number };
  private opened = 0;

  // The tray or a notification asks the owner's window to show one
  // conversation. The request rides on that window's next workspace read
  // and expires quickly. It grants nothing and reaches no guest.
  focus(scope: string) {
    this.opening = { scope, n: ++this.opened, expires: Date.now() + 15000 };
    this.changed();
  }
  // Feed the butler while the window is hidden and its poll is throttled.
  // Uses the cached owner catalog and leaves reading marks untouched.
  async survey() {
    if (!this.actions.butler) return;
    const agents = await this.agents();
    this.actions.butler((this.actions.reading?.project(agents, false) ?? agents).concat(this.links.list()));
  }

  private starting = false;
  private attempted = new Set<string>();
  // Owner-only progress of automatic starts: the Agent being started first,
  // then the ones still waiting. Shown in place so the window never looks stuck.
  private queue: string[] = [];
  // Called by the owner timer, never by a guest inventory request. No project
  // selection and no restart loop after a refusal, crash or manual stop.
  async discover() {
    if (this.starting || !this.actions.reading?.autoConnect) return;
    this.starting = true;
    try {
      const rows = await this.agents();
      for (const a of rows) if (a.connected) this.attempted.add(a.id);
      this.queue = startable(rows)
        .filter((a) => a.id === a.backend && !this.attempted.has(a.id))
        .map((a) => a.id);
      if (this.queue.length) this.changed();
      while (this.queue.length) {
        if (!this.actions.reading.autoConnect) return;
        const id = this.queue[0];
        this.attempted.add(id);
        let started = false;
        try { await this.host.start(id); started = true; } catch { /* manual retry */ }
        this.queue.shift();
        if (started) this.invalidate();
        else this.changed();
      }
    } finally {
      this.starting = false;
      if (this.queue.length) {
        this.queue = [];
        this.changed();
      }
    }
  }

  constructor(
    private host: Host,
    private actions: Actions,
  ) {
    this.archive = new Archive(host);
    this.trusted = new Trusted(actions.vault, this.access, host, {
      changed: () => this.changed(), agents: () => this.agents(),
      route: (token, params) => this.handle(token, params, ''), socket: actions.socket,
    });
    this.web = new WebDevices(this.access, {
      remember: (code, write, id) => this.trusted.add(code, write, id),
      changed: () => this.changed(),
      route: (token, params) => this.handle(token, params, ''),
      socket: actions.socket,
    });
    this.access.onRevoke = (id) => { this.web.revoked(id); this.trusted.expired(id); };
  }

  // A slow catalog is not a disconnect. Only the trusted host can report
  // the end of an authenticated socket. Revoke the whole temporary group
  // before a replacement can reuse the same connection and session names.
  disconnected(id?: string) {
    this.connections++;
    this.pairing.disconnected(id);
    this.web.disconnected(id);
    if (id) {
      this.epochs.set(id, this.connections);
      this.activityClocks.delete(id);
    } else {
      this.epochs.clear();
      this.activityClocks.clear();
      this.hostEpoch = this.connections;
    }
    for (const grant of this.access.list()) {
      if (
        grant.thread &&
        [grant.thread, ...(grant.additional || [])].some((scope) => fromConnection(scope, id))
      )
        this.links.stop(grant.id);
    }
    this.live.forget(id);
    if (!id || id === 'openclaw') this.archive = this.archive.reconnect();
    this.invalidate();
  }
  changed() {
    this.version++;
  }
  invalidate() {
    this.cache = undefined;
    this.routes.clear();
    this.generation++;
    this.changed();
  }
  private connectedCatalog(device: Device) {
    if (device.backend !== 'openclaw') return catalog(this.host, device);
    // Capture the connection's clock before the first RPC. A late reply from a
    // retired socket can only update its own instance.
    let clock = this.activityClocks.get(device.id);
    if (!clock) {
      clock = new OpenClawActivityClock();
      this.activityClocks.set(device.id, clock);
    }
    return catalog(this.host, device, clock);
  }
  // A slow catalog can miss one refresh. It cannot hold every other Agent's
  // messages hostage, accumulate overlapping reads or mark stale rows writable.
  private catalogs = new Map<string, { generation: number; task: Promise<Agent> }>();
  private async loadDevice(device: Device, generation: number): Promise<Agent> {
    if (!device.connected) return catalog(this.host, device);
    const id = device.id;
    const placeholder: Agent = {
      ...device,
      connected: false,
      issue: 'timeout',
      sessions: [],
      projects: [],
      create: false,
      images: false,
    };
    if (generation !== this.generation) return placeholder;
    let job = this.catalogs.get(id);
    if (!job || job.generation !== generation) {
      const fetchCatalog = () => (generation === this.generation ? this.connectedCatalog(device) : placeholder);
      const task = job ? job.task.then(fetchCatalog, fetchCatalog) : fetchCatalog();
      job = { generation, task: Promise.resolve(task) };
      this.catalogs.set(id, job);
      const clear = () => {
        if (this.catalogs.get(id) === job) this.catalogs.delete(id);
      };
      job.task.then((agent) => {
        if (generation === this.generation) {
          if (agent.connected) this.routes.set(id, { agent, expires: Date.now() + 8000 });
          else this.routes.delete(id);
        }
        clear();
      }, clear);
    }
    const current = this.cache;
    const { task } = job;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const slow = new Promise<Agent>((resolve) => {
      timer = setTimeout(() => {
        resolve(placeholder);
        void task
          .then((result) => {
            if (!current || current !== this.cache || generation !== this.generation) return;
            // Replace this exact timeout slot only after its own list is published.
            return current.list.then((rows) => {
              const slot = rows.indexOf(placeholder);
              if (slot < 0 || this.cache !== current) return;
              rows[slot] = result;
              current.expires = Date.now() + 8000;
              this.changed();
            });
          })
          .catch(() => {});
      }, 4000);
    });
    try {
      return await Promise.race([task, slow]);
    } finally {
      clearTimeout(timer);
    }
  }
  private async target(id: string, generation: number) {
    if (!this.host.current) return this.agents();
    const route = this.routes.get(id);
    if (route && route.expires > Date.now()) return [route.agent];
    const device = await this.host.current(id);
    if (device.id !== id || !device.connected) throw new Denied();
    return [await this.loadDevice(device, generation)];
  }
  private agents() {
    if (!this.cache || this.cache.expires <= Date.now()) {
      const generation = this.generation;
      const list = this.host
        .inventory()
        .then((devices) => Promise.all(devices.map((d) => this.loadDevice(d, generation))));
      const entry = { expires: Infinity, list };
      list.then(
        () => {
          entry.expires = Date.now() + 8000;
        },
        () => {
          entry.expires = 0;
        },
      );
      this.cache = entry;
    }
    return this.cache.list;
  }

  async handle(token: string, body: Record<string, unknown>, url: string): Promise<unknown> {
    const op = str(body.op);
    const local = token === this.access.owner;
    if (op === 'request' && !token) {
      const result = this.access.request();
      this.changed();
      return result;
    }
    const grant = local ? undefined : this.access.get(token);
    if (op === 'exit' && grant) {
      this.access.revoke(grant.id);
      this.changed();
      return {};
    }
    if (op === 'status')
      return {
        ready: local || !!grant?.computer || !!grant?.thread,
        version: local || grant?.computer || grant?.thread ? this.version : 0,
        ...(grant && { remainingMs: Math.max(0, grant.expires - Date.now()) }),
      };
    if (!local && !grant?.computer && !grant?.thread) throw new Denied();
    if (op === 'refresh' && local) {
      this.cache = undefined;
      this.routes.clear();
    }
    if (op === 'inbox') {
      const options = preferences(body.options);
      if (!local || !options || !this.actions.reading) throw new Denied();
      this.actions.reading.setInbox(options);
      return {};
    }
    if (local && op === 'autoConnect' && typeof body.enabled === 'boolean' && this.actions.reading) {
      this.actions.reading.setAutoConnect(body.enabled);
      this.changed();
      // The preference is saved now. Starting can take a while and reports
      // its progress through the workspace instead of holding this request.
      void this.discover().catch(() => {});
      return {};
    }
    if (local && op === 'sidebar' && typeof body.expanded === 'boolean') {
      this.actions.reading?.setSidebar(body.expanded);
      return {};
    }
    if (local && op === 'notify' && typeof body.enabled === 'boolean') {
      this.actions.reading?.setNotify(body.enabled);
      this.changed();
      return {};
    }
    if (op === 'openOnline' && local && this.actions.openOnline) {
      await this.actions.openOnline();
      return {};
    }
    if (op === 'browser' && local) {
      this.actions.openBrowser();
      return {};
    }
    if (op === 'revoke' && local) {
      this.trusted.revoke(str(body.grant));
      this.links.stop(str(body.grant));
      return {};
    }

    if (local && op === 'webComputer')
      return this.web.allow(str(body.ticket), { computer: true, threads: [], write: body.write === true });
    if (local && op === 'untrust') {
      this.trusted.remove(str(body.device));
      return {};
    }
    if (local && op === 'cancelDesktopPair') {
      this.pairing.cancel(body.pairing);
      return {};
    }
    if (local && op === 'desktopPair') {
      const generation = this.generation;
      const agents = await this.agents();
      if (generation !== this.generation || body.connections !== this.connections) throw new Denied();
      return this.pairing.open(body.ids, agents, this.host, this.actions.socket,
        body.follow === true && this.trusted.available ? (code, ids) => this.trusted.add(code, false, undefined, ids) : undefined);
    }
    if (local && op === 'cancelEnrollment') {
      this.web.cancel(str(body.enrollment));
      return {};
    }
    if (local && op === 'forgetPhone') {
      this.web.forget(str(body.phone));
      return {};
    }
    const sharing = ['grant', 'offer', 'webAllow', 'enrollPhone'].includes(op);
    if (local && op === 'join') return this.links.join(str(body.invitation));
    if (local && str(body.id).startsWith('peer-')) return this.links.route(str(body.id), body);
    let generation = this.generation;
    let version = this.version;
    const single = str(body.id) && !sharing && !['workspace', 'refresh', 'start'].includes(op);
    if (!local && single && grant && !grant.computer) {
      const address = { id: str(body.id), key: str(body.key) };
      const bound = [grant.thread, ...(grant.additional || [])];
      if (!bound.includes(identity(address)) && !bound.includes(identity({ ...address, nativeMain: true })))
        throw new Denied();
    }
    let agents = single && !grant?.computer ? await this.target(str(body.id), generation) : await this.agents();
    if (op === 'workspace' || op === 'refresh') {
      // Don't publish placeholders stamped with a newer catalog's version.
      // One catch-up read is sufficient; the poller coalesces the next burst.
      if (generation !== this.generation) {
        generation = this.generation;
        version = this.version;
        agents = await this.agents();
        if (generation !== this.generation) throw Object.assign(Error(), { code: 'catalog_changed' });
      }
      if (grant?.computer) this.access.get(token);
      else if (grant) this.access.verify(token, grant.thread);
      if (local && this.links.list().length) this.links.sync();
      const scoped = local
        ? (this.actions.reading?.project(agents) ?? agents)
            .map((a) => (this.epoch(a.id) ? { ...a, epoch: this.epoch(a.id) } : a))
            .concat(this.links.list())
        : agents.flatMap((a) => {
            if (grant?.computer && (!a.connected || a.machine || a.remoteGroup || a.issue)) return [];
            const sessions = grant?.computer ? a.sessions : a.sessions.filter(
              (s) => identity(s) === grant?.thread || grant?.additional?.includes(identity(s)),
            );
            if (!sessions.length && !grant?.computer) return [];
            return [
              {
                ...a,
                ...(grant?.computer && grant.write && { epoch: this.visitEpoch(grant, a.id) }),
                sessions: sessions.map((t) => ({ ...t, selected: identity(t) === grant?.thread })),
                project: undefined,
                label: '',
                projects: grant?.computer && grant.write ? a.projects : [],
                create: !!(grant?.computer && grant.write && a.create),
                images: false,
              },
            ];
          });
      if (local) this.actions.butler?.(scoped);
      return {
        local,
        machine: hostname().replace(/\.local$/i, ''),
        url: local ? url : undefined,
        agents: scoped,
        write: local || !!grant?.write,
        addresses: local ? interfaces() : [],
        grants: local
          ? this.access
              .list()
              .map((g) => ({ ...g, peer: this.links.hosting(g.id), webCode: this.web.code(g.id) }))
          : [],
        ...(grant?.computer && { computer: true }),
        ...(local && { trusted: this.trusted.list(), webPhones: this.web.list(), pairing: this.pairing.status() }),
        version,
        ...(local && { connections: this.connections }),
        ...(local
          ? {
              autoConnect: this.actions.reading?.autoConnect,
              ...(this.queue.length && { connecting: [...this.queue] }),
              sidebar: this.actions.reading?.sidebar,
              inbox: this.actions.reading?.inbox,
              notify: this.actions.reading?.notify,
              ...(this.opening &&
                this.opening.expires > Date.now() && {
                  open: { scope: this.opening.scope, n: this.opening.n },
                }),
            }
          : { remainingMs: Math.max(0, grant!.expires - Date.now()) }),
      } satisfies Workspace;
    }
    if (generation !== this.generation && op !== 'start') {
      if (sharing || ['send', 'queue', 'create'].includes(op)) throw new Denied();
      throw Object.assign(Error(), { code: 'catalog_changed' });
    }
    const d = agents.find((a) => a.id === body.id);
    if (!d || (grant?.computer && (d.machine || d.remoteGroup || d.issue))) throw new Denied();
    const id = d.id;
    if (op === 'start' && local) {
      const path =
        d.backend === 'pi' && id === 'pi' && !d.project ? await this.actions.pickDirectory() : undefined;
      if (!path && d.backend === 'pi' && id === 'pi' && !d.project) return {};
      const started = await this.host.start(id, path);
      this.invalidate();
      return { id: started.id };
    }
    const epoch = this.epoch(id);
    if (local && (body.epoch ?? 0) !== epoch) throw new Denied();
    // Older browsers send no marker. A stale marker must fail before dispatch.
    if (grant?.computer && grant.write && body.epoch !== undefined && body.epoch !== this.visitEpoch(grant, id))
      throw new Denied();
    if (!d.connected) {
      if (op === 'send' || op === 'queue') throw new Denied();
      throw Error();
    }
    if (op === 'invite' && local) {
      const { qr, code, expiresAt } = await this.host.invite(id);
      const image = await toDataURL(qr, { margin: 3, width: 360 });
      if (epoch !== this.epoch(id)) throw new Denied();
      return { image, code, expiresAt };
    }
    if (op === 'create' && (local || (grant?.computer && grant.write)) && d.create) {
      if (grant) this.access.get(token);
      const projectId = str(body.projectId) || undefined;
      if (!local && d.projects.length && !projectId) throw new Denied();
      if (projectId && !d.projects.some((p) => p.id === projectId && p.available)) throw new Denied();
      const main = d.sessions.find((t) => t.direct === 'main');
      const agentId = main && agentIdFromSessionKey(main.key);
      if (d.backend === 'openclaw' && !agentId) throw new Denied();
      const result = await this.host.call(
        id,
        'sessions.create',
        main ? (agentId ? { agentId } : {}) : { projectId },
      );
      if (grant) {
        this.access.get(token);
        if (epoch !== this.epoch(id)) throw new Denied();
      }
      this.invalidate();
      return thread(d, (object(result).session || result) as SessionDescriptor, false);
    }
    const t = d.sessions.find((t) => t.key === body.key);
    if (!t) throw new Denied();
    if (op === 'pin') {
      if (!local || typeof body.pinned !== 'boolean' || !this.actions.reading) throw new Denied();
      this.actions.reading.pin(t, body.pinned);
      this.changed();
      return {};
    }
    if (local && op === 'read') {
      if (body.updated === t.updated) this.actions.reading?.read(t);
      return {};
    }
    const scope = identity(t);
    if (local && body.scope !== undefined && scope !== body.scope) throw new Denied();
    const check = () => {
      if (epoch !== this.epoch(id)) throw new Denied();
      this.access.verify(token, scope);
    };
    check();
    if (sharing && local) {
      const verify = () => {
        if (body.scope !== scope || (body.connections ?? 0) !== this.connections) throw new Denied();
      };
      verify();
      const extras = body.additional ?? [];
      const valid = new Set(agents.filter((a) => a.connected).flatMap((a) => a.sessions.map(identity)));
      if (
        !Array.isArray(extras) ||
        extras.length > 11 ||
        extras.some((k) => !valid.has(k) || k === scope) ||
        new Set(extras).size !== extras.length
      )
        throw new Denied();
      if (op === 'webAllow' || op === 'enrollPhone') {
        const threads = [scope, ...extras].map((key: string) => {
          for (const agent of agents) {
            const item = agent.connected && agent.sessions.find((row) => identity(row) === key);
            if (item) return { scope: key, backend: agent.backend, title: item.title.slice(0, 144) };
          }
          throw new Denied();
        });
        const selection = { threads, write: body.write === true };
        if (op === 'enrollPhone') return this.web.enroll(selection);
        return this.web.allow(str(body.ticket), selection);
      }
      if (op === 'offer') return this.links.offer(str(body.ip), scope, body.write === true, extras, verify);
      this.access.allow(str(body.grant), scope, body.write === true, Date.now(), extras);
      this.changed();
      return {};
    }
    const sessionKey = t.key;
    const canBrowseEarlier = local && d.backend === 'openclaw' && id === 'openclaw' && t.direct === 'main';
    if (op === 'findMessages' || op === 'messageContext') {
      if (!canBrowseEarlier) throw new Denied();
      const data =
        op === 'findMessages'
          ? await this.archive.search(sessionKey, str(body.query))
          : await this.archive.match(sessionKey, str(body.ref));
      check();
      return data;
    }
    if (op === 'history') {
      if (str(body.cursor).startsWith('archive:') && !canBrowseEarlier) throw new Denied();
      const runGeneration = this.live.generation(scope);
      const h = await history(
        this.host,
        d,
        sessionKey,
        str(body.cursor) || undefined,
        d.backend === 'pi' && t.origin === 'native' && t.mode === 'watch',
        canBrowseEarlier ? this.archive : undefined,
      );
      if (
        d.backend === 'hermes' &&
        (t.nativeMain || (!local && t.direct === 'main') || generation !== this.generation)
      ) {
        // The first independent send can come from a phone. It claims
        // "main" before a catalog notification or chat.send response.
        // Don't use the pre-send route to validate a native/guest read.
        const latest = this.generation;
        const current = await catalog(this.host, d);
        check();
        if (latest !== this.generation || !current.connected)
          throw Object.assign(Error(), { code: 'catalog_changed' });
        if (!current.sessions.some((s) => identity(s) === scope)) {
          for (const g of this.access.list()) {
            if (g.thread === scope || g.additional?.includes(scope)) this.links.stop(g.id);
          }
          this.invalidate();
          throw new Denied();
        }
      }
      check();
      if (!body.cursor) {
        // Session transitions prompt a fresh read. Never publish a slow
        // earlier turn over the one that has just started or finished.
        if (runGeneration !== this.live.generation(scope))
          throw Object.assign(Error(), { code: 'catalog_changed' });
        this.live.merge(scope, h);
      }
      if (!local) return { ...h, approvals: [], questions: [], run: h.run && { ...h.run, stoppable: false } };
      return h;
    }
    if (op === 'artifact' && local) return artifact(this.host, d, sessionKey, str(body.artifactId), check);
    const idempotencyKey = str(body.nonce);
    if (['send', 'queue', 'receipt'].includes(op)) {
      this.access.verify(token, scope, true);
      if (!/^[a-f0-9-]{36}$/.test(idempotencyKey)) throw new Denied();
      const base = { sessionKey, idempotencyKey };
      if (op === 'receipt') {
        if (d.backend === 'openclaw' || d.backend === 'hermes') return { status: 'unknown' };
        const result = object(
          await this.host.call(id, body.queue ? 'chat.queueReceipt' : 'chat.promptStatus', base),
        );
        check();
        return {
          status: body.queue
            ? result.status === 'queued'
              ? 'queued'
              : 'unknown'
            : result.status === 'recorded'
              ? 'accepted'
              : 'unknown',
        };
      }
      const startMain = op === 'send' && local && t.canStartMain && body.startMain === true;
      const text = str(body.text).trim();
      if (
        !text ||
        text.length > MAX_MESSAGE_CHARS ||
        unsentCommand(text, d.backend) ||
        generation !== this.generation ||
        this.inflight.has(scope) ||
        (t.mode !== op && !startMain) ||
        (body.startMain === true && !startMain) ||
        (op === 'send' && t.active)
      )
        throw new Denied();
      let attachments;
      if (body.image) {
        const { content, mimeType } = object(body.image);
        if (
          !local ||
          !d.images ||
          op !== 'send' ||
          !/^image\/(png|jpeg|webp)$/.test(str(mimeType)) ||
          !/^[A-Za-z0-9+/]+=*$/.test(str(content)) ||
          str(content).length > 6990508
        )
          throw new Denied();
        attachments = [{ type: 'image', content, mimeType }];
      }
      this.inflight.add(scope);
      try {
        if (op === 'queue') {
          const r = object(await this.host.call(id, 'chat.queue', { ...base, message: text }));
          return { status: r.status === 'queued' || r.status === 'rejected' ? r.status : 'unknown' };
        }
        const sent = object(
          await this.host.call(id, 'chat.send', { ...base, ...prompt(d, text), attachments }),
        );
        return { status: sent.runId ? 'accepted' : 'unknown' };
      } finally {
        this.inflight.delete(scope);
        this.invalidate();
      }
    }
    if (!local) throw new Denied();
    if (op === 'abort') {
      const { run } = await history(this.host, d, sessionKey);
      if (!run?.stoppable || !run.runId || run.runId !== body.runId) throw new Denied();
      check();
      await this.host.call(id, 'chat.abort', { sessionKey, runId: run.runId });
    } else if (op === 'answer' || op === 'approve') {
      const { questions, approvals, partial } = await pending(this.host, d, sessionKey);
      check();
      const ref = str(body.ref);
      if (!ref) throw new Denied();
      const current = <T extends { id: string; expiresAtMs?: number | null }>(items: T[]) => {
        const item = items.find((x) => x.id === ref);
        // A failed lookup is not evidence the request ended. Check the
        // deadline once more immediately before handing off the decision.
        if (!item && partial) throw new Denied();
        if (!item || requestExpired(item.expiresAtMs, Date.now())) {
          this.invalidate();
          throw Object.assign(new Denied(), { code: 'request_ended' });
        }
        return item;
      };
      if (op === 'approve') {
        const a = current(approvals);
        const decision = body.decision;
        if (
          (decision !== 'allow-once' && decision !== 'deny') ||
          (a.decisions && !a.decisions.includes(decision))
        )
          throw new Denied();
        await this.host.call(id, approvalMethod(d) + 'resolve', { id: ref, decision });
      } else {
        current(questions);
        const { value, confirmed, cancelled, answers } = object(body.answer);
        await this.host.call(id, 'questions.respond', {
          sessionKey,
          questionId: ref,
          value,
          confirmed,
          cancelled,
          answers,
        });
      }
    } else throw new Denied();
    this.invalidate();
    return {};
  }
}
