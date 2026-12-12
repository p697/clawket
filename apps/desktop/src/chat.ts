import type { Reading } from './reading';
import { hostname } from 'node:os';
import { toDataURL } from 'qrcode';
import { Live } from './live';
import { Links, interfaces } from './links';
import { Access, Denied } from './access';
import { approvalMethod, artifact, catalog, history, object, pending, prompt, str, thread } from './conversations';
import { identity, type Agent, type Device, type Host, type Workspace } from './model';
import type { SessionDescriptor } from '@clawket/agent-protocol';

type Actions = {
  reading?: Reading;
  counts?: (active: number, pending: number) => void;
  pickDirectory(): Promise<string | undefined>;
  openBrowser(): void;
};
export class Chat {
  readonly access = new Access();
  readonly live = new Live();
  readonly links: Links = new Links(
    this.access,
    (token, params) => this.handle(token, params, ''),
    () => this.changed(),
  );
  version = 0;
  private cache?: { expires: number; list: Promise<Agent[]> };
  private generation = 0;
  private inflight = new Set<string>();

  constructor(
    private host: Host,
    private actions: Actions,
  ) {}

  changed() {
    this.version++;
  }
  invalidate() {
    this.cache = undefined;
    this.generation++;
    this.changed();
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
      const fetchCatalog = () => (generation === this.generation ? catalog(this.host, device) : placeholder);
      const task = job ? job.task.then(fetchCatalog, fetchCatalog) : fetchCatalog();
      job = { generation, task: Promise.resolve(task) };
      this.catalogs.set(id, job);
      const clear = () => {
        if (this.catalogs.get(id) === job) this.catalogs.delete(id);
      };
      job.task.then(clear, clear);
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
      return { ready: local || !!grant?.thread, version: local || grant?.thread ? this.version : 0 };
    if (!local && !grant?.thread) throw new Denied();
    if (op === 'refresh' && local) this.cache = undefined;
    if (op === 'browser' && local) {
      this.actions.openBrowser();
      return {};
    }
    if (op === 'revoke' && local) {
      this.links.stop(str(body.grant));
      return {};
    }

    if (local && op === 'join') return this.links.join(str(body.invitation));
    if (local && str(body.id).startsWith('peer-')) return this.links.route(str(body.id), body);
    const generation = this.generation;
    const agents = await this.agents();
    if (op === 'workspace' || op === 'refresh') {
      if (grant) this.access.verify(token, grant.thread);
      if (local && this.links.list().length) this.links.sync();
      if (local && this.actions.counts) {
        const rows = agents.flatMap((a) => a.sessions);
        this.actions.counts(
          rows.filter((t) => t.active && !t.attention).length,
          rows.filter((t) => t.attention === 'input' || t.attention === 'approval').length,
        );
      }
      const scoped = local
        ? (this.actions.reading?.project(agents) ?? agents).concat(this.links.list())
        : agents.flatMap((a) => {
            const sessions = a.sessions.filter(
              (s) => identity(s) === grant?.thread || grant?.additional?.includes(identity(s)),
            );
            if (!sessions.length) return [];
            return [
              {
                ...a,
                sessions: sessions.map((t) => ({ ...t, selected: identity(t) === grant?.thread })),
                project: undefined,
                label: '',
                projects: [],
                create: false,
                images: false,
              },
            ];
          });
      return {
        local,
        machine: hostname().replace(/\.local$/i, ''),
        url: local ? url : undefined,
        agents: scoped,
        write: local || !!grant?.write,
        addresses: local ? interfaces() : [],
        grants: local ? this.access.list().map((g) => ({ ...g, peer: this.links.hosting(g.id) })) : [],
        version: this.version,
      } satisfies Workspace;
    }
    const d = agents.find((a) => a.id === body.id);
    if (!d) throw new Denied();
    const id = d.id;
    if (op === 'start' && local) {
      const path =
        d.backend === 'pi' && id === 'pi' && !d.project ? await this.actions.pickDirectory() : undefined;
      if (!path && d.backend === 'pi' && id === 'pi' && !d.project) return {};
      const started = await this.host.start(id, path);
      this.invalidate();
      return { id: started.id };
    }
    if (!d.connected) throw Error();
    if (op === 'invite' && local) {
      const { qr, code, expiresAt } = await this.host.invite(id);
      return { image: await toDataURL(qr, { margin: 3, width: 360 }), code, expiresAt };
    }
    if (op === 'create' && local && d.create) {
      const projectId = str(body.projectId) || undefined;
      if (projectId && !d.projects.some((p) => p.id === projectId && p.available)) throw new Denied();
      const main = d.sessions.find((t) => t.direct === 'main');
      const agentId = main?.key.match(/^agent:([^:]+):/)?.[1];
      if (d.backend === 'openclaw' && !agentId) throw new Denied();
      const result = await this.host.call(
        id,
        'sessions.create',
        main ? (agentId ? { agentId } : {}) : { projectId },
      );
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
    const check = () => this.access.verify(token, scope);
    check();
    if ((op === 'grant' || op === 'offer') && local) {
      const extras = body.additional ?? [];
      const valid = new Set(agents.filter((a) => a.connected).flatMap((a) => a.sessions.map(identity)));
      if (
        !Array.isArray(extras) ||
        extras.length > 11 ||
        extras.some((k) => !valid.has(k) || k === scope) ||
        new Set(extras).size !== extras.length
      )
        throw new Denied();
      if (op === 'offer') return this.links.offer(str(body.ip), scope, body.write === true, extras);
      this.access.allow(str(body.grant), scope, body.write === true, Date.now(), extras);
      this.changed();
      return {};
    }
    const sessionKey = t.key;
    if (op === 'history') {
      const h = await history(
        this.host,
        d,
        sessionKey,
        str(body.cursor) || undefined,
        d.backend === 'pi' && t.origin === 'native' && t.mode === 'watch',
      );
      check();
      if (!body.cursor) this.live.merge(scope, h);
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
        text.length > 65536 ||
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
        const sent = object(await this.host.call(id, 'chat.send', { ...base, ...prompt(d, text), attachments }));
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
      await this.host.call(id, 'chat.abort', { sessionKey, runId: run.runId });
    } else if (op === 'answer' || op === 'approve') {
      const { questions, approvals } = await pending(this.host, d, sessionKey);
      const ref = str(body.ref);
      if (!ref) throw new Denied();
      if (op === 'approve') {
        const a = approvals.find((a) => a.id === ref);
        const decision = body.decision;
        if (
          !a ||
          (a.expiresAtMs && a.expiresAtMs <= Date.now()) ||
          (decision !== 'allow-once' && decision !== 'deny') ||
          (a.decisions && !a.decisions.includes(decision))
        )
          throw new Denied();
        await this.host.call(id, approvalMethod(d) + 'resolve', { id: ref, decision });
      } else {
        const q = questions.find((q) => q.id === ref);
        if (!q || (q.expiresAtMs && q.expiresAtMs <= Date.now())) throw new Denied();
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
