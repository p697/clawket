import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { ensureHermesGateway, hermesApiKey, resolveHermesCommand } from '@clawket/bridge-runtime/engine';
import { Refused, type Choice, type Picker, type Seat } from '@clawket/inbox';
import type { Backend, BackendEvent, Evidence, Holding, Last, Outbound, Page, Row, Stamp } from '../backend';
import { isJson, VersionedFile, type Json } from '../store/files';
import { HermesApi, localBase, Status } from './api';
import { historyOf, rowOf, text } from './history';

interface Options {
  folder: string;
  user?: string;
  env?: NodeJS.ProcessEnv;
  fetch?: typeof fetch;
  gateway?: typeof ensureHermesGateway;
}
interface Watch { session: string; runId: string; nonce: string }
interface Active extends Watch {
  controller: AbortController;
  pending: Map<string, string>;
  text: string;
  stopping: boolean;
  awaitingPrimary: boolean;
}

const escape = encodeURIComponent;
const recorded = (value: unknown): value is Watch => isJson(value) && !!text(value.session) && !!text(value.runId) && !!text(value.nonce);
const unsupported = () => new Refused({ say: 'error.unsupported' });
const over = () => new Refused({ say: 'error.justFinished' });
const offline = () => new Refused({ say: 'error.offline' });
const runPath = (run: Watch) => '/v1/runs/' + escape(run.runId);
const transient = (error: unknown): boolean => error instanceof Status
  ? error.status === 408 || error.status >= 500
  : error instanceof TypeError || (error instanceof Error && error.name === 'TimeoutError');
const REQUIRED = ['run_submission', 'run_events_sse', 'run_stop', 'session_resources', 'run_approval_response'];

/** Use a saved installation as it stands. The runtime alone decides if it may start a gateway. */
export class Hermes implements Backend {
  readonly agent = 'hermes';
  readonly sendsWhenFree = true;
  readonly seat: Seat = {
    id: 'hermes', name: 'Hermes', state: 'connecting', note: { say: 'seat.connecting' },
    place: 'person', members: [{ id: 'main', name: 'Hermes', ...{ main: true as const } }], models: 'shared', takes: { images: true, files: false }, may: ['rename'],
  };
  private readonly saved: VersionedFile;
  private readonly user: string;
  private readonly home: string;
  private readonly base: string;
  private readonly env: NodeJS.ProcessEnv;
  private readonly active = new Map<string, Active>();
  private readonly starting = new Set<string>();
  private readonly token: string;
  private tell: (event: BackendEvent) => void = () => {};
  private api?: HermesApi;
  private connecting?: Promise<void>;
  private nextCheck = 0;
  // Only a complete catalog rearms the early probe. Capabilities alone may keep succeeding.
  private catalogProbe: 'available' | 'pending' | 'spent' = 'available';
  private stopped = false;
  private steerable = false;
  private emptyPrimary = false;
  private rows = new Map<string, { id: string; row: Row }>();
  private readonly fresh = new Map<string, { id: string; row: Row }>();
  private model?: string;
  private resume: Watch[];

  constructor(private readonly options: Options) {
    this.user = options.user ?? homedir();
    this.env = options.env ?? process.env;
    this.base = localBase(this.env.CLAWKET_HERMES_API_URL ?? 'http://127.0.0.1:8642');
    this.home = this.env.HERMES_HOME ?? join(this.user, '.hermes');
    this.saved = new VersionedFile(join(options.folder, 'hermes.json'), { v: 1, min: 1 }, data =>
      typeof data.token === 'string' && data.token.length === 64 && Array.isArray(data.runs) && data.runs.every(recorded));
    this.token = text(this.saved.data?.token) || randomBytes(32).toString('hex');
    this.resume = Array.isArray(this.saved.data?.runs) ? this.saved.data.runs.filter(recorded) : [];
  }

  get endpoint(): string | undefined { return this.seat.state === 'ready' ? this.base : undefined; }

  private save(): void {
    this.saved.write({ token: this.token, runs: [...this.resume, ...[...this.active.values()].map(({ session, runId, nonce }) => ({ session, runId, nonce }))] });
  }

  private remember(): void {
    // A write error after dispatch never calls the Agent again. VersionedFile records the failure.
    try { this.save(); } catch { /* The live watcher can still observe the reply. */ }
  }

  private key(token: string): string {
    return hermesApiKey({ bridgeToken: token, apiBaseUrl: this.base, hermesHomePath: this.home });
  }

  private keys(): Set<string> {
    const keys = new Set([this.env.CLAWKET_HERMES_API_KEY, this.env.API_SERVER_KEY].filter((key): key is string => !!key));
    try {
      const value = /^\s*(?:export\s+)?API_SERVER_KEY\s*=\s*["']?([^"'\s#]+)/m.exec(readFileSync(join(this.home, '.env'), 'utf8'))?.[1];
      if (value) keys.add(value);
    } catch { /* No local API settings. */ }
    try {
      const saved: unknown = JSON.parse(readFileSync(join(this.user, '.clawket', 'hermes-bridge.json'), 'utf8'));
      if (isJson(saved) && text(saved.token)) keys.add(this.key(text(saved.token)));
    } catch { /* Missing or unreadable 3.x state is never changed. */ }
    keys.add(this.key(this.token));
    return keys;
  }

  async start(tell: (event: BackendEvent) => void): Promise<void> {
    this.tell = tell;
    await this.check();
  }

  look(): void {
    if (this.stopped || this.connecting) return;
    const early = Date.now() < this.nextCheck;
    if (!early || this.catalogProbe === 'pending') void this.check(early);
  }

  check(probeOnly = false): Promise<void> {
    if (this.catalogProbe === 'pending') this.catalogProbe = 'spent';
    return this.connecting ??= this.connect(probeOnly).catch(() => {
      this.state('offline', 'seat.offline', 'tip.hermes.start');
    }).finally(() => {
      // A missed early probe must not postpone an already scheduled gateway check.
      if (!probeOnly || this.seat.state !== 'offline') this.nextCheck = Date.now() + 60_000;
      this.connecting = undefined;
    });
  }

  private state(state: Seat['state'], note: string, tip?: string): void {
    this.seat.state = state;
    this.seat.note = { say: note };
    if (tip) this.seat.tip = { say: tip }; else delete this.seat.tip;
    this.tell({ type: 'seat' });
  }

  private async connect(probeOnly: boolean): Promise<void> {
    const command = resolveHermesCommand({ home: this.user, env: this.env });
    const exists = existsSync(command);
    if (!exists && !existsSync(this.home) && !this.env.CLAWKET_HERMES_API_URL) return this.state('absent', 'seat.absent');
    const health = await new HermesApi(this.base, '', this.options.fetch).get('/health', { ms: 3000 }).catch(() => undefined);
    if (this.stopped) return;
    // A different program on the port must never see a key.
    if (health && health.platform !== 'hermes-agent') return this.state('offline', 'seat.offline', 'tip.hermes.start');
    const keys = this.keys();
    if (!health) {
      if (probeOnly || !exists) return this.state('offline', 'seat.closed', 'tip.hermes.start');
      this.save();
      const started = await (this.options.gateway ?? ensureHermesGateway)({
        apiBaseUrl: this.base, hermesHomePath: this.home, apiKey: this.key(this.token), command,
      });
      if (!started.ready) {
        if (started.reason === 'unauthorized') return this.state('denied', 'seat.notAllowed', 'tip.hermes.apiKey');
        return this.state('offline', 'seat.closed', 'tip.hermes.start');
      }
    }
    for (const key of keys) {
      if (this.stopped) return;
      const api = new HermesApi(this.base, key, this.options.fetch);
      const response = await api.get('/v1/capabilities', { ms: 4000 }).catch((error: unknown) => {
        if (error instanceof Status && [401, 403].includes(error.status)) return;
        if (error instanceof Status && error.status === 404) return { features: {} };
        throw error;
      });
      if (!response) continue;
      const features = isJson(response.features) ? response.features : {};
      if (!REQUIRED.every(feature => features[feature] === true)) {
        this.state('outdated', 'seat.other', 'tip.hermes.update');
        if (text(health?.version)) this.seat.note = { say: 'seat.tooOld', with: { version: text(health?.version) } };
        return;
      }
      if (this.stopped) return;
      this.steerable = features.run_steer === true;
      this.api = api;
      this.state('ready', 'seat.online');
      for (const watch of this.resume.splice(0)) this.begin(watch, true);
      return;
    }
    this.state('denied', 'seat.notAllowed', 'tip.hermes.apiKey');
  }

  private get connected(): HermesApi {
    if (!this.api || this.stopped || this.seat.state !== 'ready') throw offline();
    return this.api;
  }

  private path(session: string): string {
    const item = this.rows.get(session) ?? this.fresh.get(session);
    if (!item) throw unsupported();
    return '/api/sessions/' + escape(item.id);
  }

  /** Only the current id in the Bridge's own session index may use its public 3.x key. */
  private aliases(): Map<string, string> {
    const aliases = new Map<string, string>();
    const known = new Set<string>();
    for (const name of ['hermes-bridge-sessions.json', join('desktop', 'hermes-sessions.json')]) {
      const path = join(this.user, '.clawket', name);
      if (!existsSync(path)) continue;
      const index: unknown = JSON.parse(readFileSync(path, 'utf8'));
      if (!isJson(index) || index.version !== 1 || !Array.isArray(index.sessions)) throw new Error('Invalid Hermes index');
      for (const entry of index.sessions) {
        if (!isJson(entry)) throw new Error('Invalid Hermes entry');
        const key = text(entry.key), id = text(entry.sessionId);
        if (!key || !id.startsWith('clawket-hermes:' + key + ':')) throw new Error('Invalid Hermes identity');
        if (!known.has(key)) aliases.set(id, key);
        known.add(key);
      }
    }
    return aliases;
  }

  async list(): Promise<Row[]> {
    const aliases = this.aliases();
    const keys = new Set(aliases.values());
    const rows = new Map(this.fresh);
    const api = this.connected;
    try {
      for (let offset = 0; ; offset += 200) {
        if (offset >= 10000) throw new Error('Hermes catalog exceeds the read limit');
        const result = await api.get('/api/sessions?limit=200&offset=' + offset);
        if (!Array.isArray(result.data) || (result.has_more && result.data.length !== 200)) throw new Error('Incomplete Hermes catalog');
        for (const entry of result.data) {
          if (!isJson(entry)) throw new Error('Invalid Hermes conversation');
          const item = rowOf(entry, aliases);
          if (!item) continue;
          const root = text(entry._lineage_root_id) || item.id;
          if (keys.has(item.row.session) && !aliases.has(root) && !aliases.has(item.id)) continue;
          const { session } = item.row;
          if (!rows.has(session) || rows.get(session)!.row.at <= item.row.at) rows.set(session, item);
        }
        if (!result.has_more) break;
      }
    } catch (error) {
      if (this.catalogProbe === 'available' && transient(error)) this.catalogProbe = 'pending';
      if (error instanceof Status && [401, 403].includes(error.status)) this.state('denied', 'seat.notAllowed', 'tip.hermes.apiKey');
      else this.state('offline', 'seat.offline', 'tip.hermes.start');
      throw error;
    }
    const primary = [...aliases].find(([, key]) => key === 'main')?.[0] ?? 'main';
    const primaryRun = this.active.get('main');
    const missing = !rows.has('main') && !keys.has('main');
    if (primaryRun && !missing) primaryRun.awaitingPrimary = false;
    this.emptyPrimary = missing && !primaryRun;
    if (!rows.has('main')) rows.set('main', {
      id: primary, row: { session: 'main', title: 'Hermes', person: 'main', main: true, at: 0, holding: {} },
    });
    for (const session of this.active.keys()) {
      const row = rows.get(session) ?? this.rows.get(session);
      if (row) rows.set(session, { id: row.id, row: { ...row.row, running: true } });
    }
    this.catalogProbe = 'available';
    this.rows = rows;
    this.fresh.clear();
    return [...rows.values()].map(item => item.row);
  }

  async stand(session: string): Promise<Holding> { this.path(session); return {}; }

  stamp(session: string): Stamp | undefined {
    const item = this.rows.get(session);
    if (item && !this.active.has(session)) return { mark: item.id + ':' + item.row.at };
  }

  async page(session: string, { cursor }: { cursor?: string; quiet?: true }): Promise<Page> {
    const offset = cursor === undefined ? 0 : Number(cursor);
    if (!Number.isSafeInteger(offset) || offset < 0) throw unsupported();
    if (session === 'main' && this.emptyPrimary) return { messages: [] };
    const run = this.active.get(session);
    let result: Json;
    try {
      result = await this.connected.get(this.path(session) + '/messages?limit=200&order=latest&offset=' + offset);
    } catch (error) {
      // Hermes can accept the first run before it creates the standing conversation.
      if (cursor === undefined && run?.awaitingPrimary && this.active.get(session) === run
          && error instanceof Status && error.status === 404 && error.code === 'session_not_found') return { messages: [] };
      throw error;
    }
    if (!Array.isArray(result.data) || !result.data.every(isJson)) throw new Error('Invalid Hermes history');
    if (run) run.awaitingPrimary = false;
    return {
      messages: historyOf(result.data),
      ...(result.has_more || result.data.length === 200 ? { cursor: String(offset + 200) } : {}),
    };
  }

  async last(session: string): Promise<Last | undefined> {
    const { messages } = await this.page(session, { quiet: true });
    const last = messages.reverse().find(m => m.role === 'user' || m.role === 'assistant');
    if (last) return { is: last.role === 'user' ? 'prompt' : 'reply', text: last.text };
  }

  async models(_at: object, open: boolean): Promise<Picker> {
    if (open) {
      const result = await this.connected.get('/api/model/options');
      const { model, provider } = result;
      if (typeof model === 'string') this.model = !model.includes('/') && text(provider) ? text(provider) + '/' + model : model;
    }
    const id = this.model;
    return { models: id ? [{ id, name: id.split('/').pop()!, levels: [], speeds: [] }] : [], usual: id, now: { model: id, speed: 'standard' } };
  }

  async create({ choice, from, person }: { choice: Choice; from?: string; person?: string }): Promise<Row> {
    if ((person && person !== 'main') || from || choice.model || choice.level || (choice.speed && choice.speed !== 'standard')) throw unsupported();
    const { session } = await this.connected.get('/api/sessions', { body: {} });
    const item = isJson(session) && rowOf(session);
    if (!item) throw new Error('Hermes did not confirm creation');
    this.fresh.set(item.row.session, item);
    this.rows.set(item.row.session, item);
    return item.row;
  }

  async rename(session: string, title: string): Promise<void> {
    try { await this.connected.get(this.path(session), { method: 'PATCH', body: { title } }); }
    catch (error) {
      if (error instanceof Status && error.code === 'invalid_title') throw new Refused({ say: 'error.nameTaken' });
      throw error;
    }
  }

  async evidence(nonce: string): Promise<Evidence | undefined> {
    const found = [...this.active.values()].find(r => r.nonce === nonce);
    if (found) return { session: found.session, to: 'sent' };
    throw new Error('No proof of native Hermes delivery');
  }

  async send(session: string, { text: prompt, nonce, files }: Outbound): Promise<{ runId: string }> {
    if (this.active.has(session) || this.starting.has(session)) throw new Refused({ say: 'error.busy', with: { agent: 'Hermes' } });
    if (files.some(f => !f.mime.startsWith('image/'))) throw unsupported();
    const item = this.rows.get(session);
    if (!item) throw unsupported();
    const input = files.length ? [{ role: 'user', content: [
      ...(prompt ? [{ type: 'text', text: prompt }] : []),
      ...files.map(file => ({ type: 'image_url', image_url: { url: 'data:' + file.mime + ';base64,' + Buffer.from(file.data).toString('base64') } })),
    ] }] : prompt;
    const firstMain = session === 'main' && this.emptyPrimary;
    this.starting.add(session);
    try {
      const result = await this.connected.get('/v1/runs', { body: { input, session_id: item.id }, ms: 30_000, nonce });
      const runId = text(result.run_id);
      if (!runId) throw new Error('Hermes did not confirm dispatch');
      if (!this.stopped) this.begin({ runId, nonce, session }, false, firstMain);
      return { runId };
    } finally { this.starting.delete(session); }
  }

  private begin(watch: Watch, resumed: boolean, firstMain = false): void {
    if (this.active.has(watch.session)) return;
    const run: Active = {
      ...watch, controller: new AbortController(), pending: new Map(), text: '', stopping: false,
      awaitingPrimary: firstMain && this.emptyPrimary,
    };
    if (run.session === 'main') this.emptyPrimary = false;
    this.active.set(run.session, run);
    if (!resumed) this.remember();
    this.tell({ type: 'run_started', sessionKey: run.session, runId: run.runId, inputMessageKey: run.nonce });
    void this.watch(run, resumed).catch(() => this.finish(run, 'error'));
  }

  private async watch(run: Active, resumed: boolean): Promise<void> {
    const { signal } = run.controller;
    const path = runPath(run);
    if (!resumed) {
      try {
        for await (const event of this.connected.events(path, signal)) {
          this.event(run, event);
          if (signal.aborted) return;
        }
      } catch { /* Read the existing run by id. Its input is never posted again. */ }
    }
    let missed = 0;
    while (!signal.aborted) {
      const current = await this.api!.get(path, { signal }).catch((error: unknown) => {
        if (error instanceof Status && error.status === 404) return { status: 'interrupted' } as Json;
        return undefined;
      });
      if (signal.aborted) return;
      if (!current) {
        if (++missed > 40) return this.finish(run, 'error');
      } else {
        missed = 0;
        if (current.status === 'waiting_for_approval' && isJson(current.approval)) {
          this.event(run, { ...current.approval, event: 'approval.request' });
        } else {
          this.settle(run);
          this.event(run, { ...current, event: 'run.' + text(current.status) });
        }
      }
      if (!signal.aborted) await wait(1500, undefined, { signal, ref: false });
    }
  }

  private settle(run: Active, chosen?: string): void {
    for (const [askId, id] of run.pending) if (!chosen || id === chosen) {
      run.pending.delete(askId);
      this.tell({ type: 'settled', askId });
    }
  }

  private event(run: Active, event: Json): void {
    if (run.controller.signal.aborted) return;
    const at = { sessionKey: run.session, runId: run.runId };
    const request = text(event.request_id);
    switch (event.event) {
      case 'message.delta': {
        const delta = text(event.delta);
        if (delta) {
          this.settle(run);
          run.text += delta;
          this.tell({ type: 'agent_message_chunk', ...at, text: delta, textMode: 'delta' });
        }
        break;
      }
      case 'tool.started':
        this.tell({ type: 'tool_call', ...at, title: text(event.tool) || 'tool', toolCallId: text(event.tool_call_id) || text(event.id), rawInput: event.preview });
        break;
      case 'tool.completed':
        this.tell({ type: 'tool_call_update', ...at, toolCallId: text(event.tool_call_id) || text(event.id), status: event.error ? 'error' : 'success' });
        break;
      case 'approval.request': {
        if (!request || !text(event.command)) return;
        const id = 'hermes:' + run.runId + ':' + request;
        if (run.pending.has(id)) return;
        run.pending.set(id, request);
        this.tell({ type: 'asked', sessionKey: run.session, ask: {
          id, type: 'approval', kind: 'command', title: { say: 'ask.command' }, detail: text(event.command),
          why: text(event.description) || undefined, picks: ['once', 'deny'],
        } });
        break;
      }
      case 'approval.responded': this.settle(run, request); break;
      case 'run.completed': {
        const reply = text(event.output) || run.text;
        return this.finish(run, reply ? 'end_turn' : 'error', reply, text(event.pending_steer));
      }
      case 'run.cancelled':
      case 'run.interrupted':
      case 'run.failed': return this.finish(run, run.stopping ? 'cancelled' : 'error');
    }
  }

  private finish(run: Active, stopReason: 'cancelled' | 'end_turn' | 'error', reply?: string, unappliedInput?: string): void {
    if (this.stopped || this.active.get(run.session) !== run) return;
    this.active.delete(run.session);
    run.controller.abort();
    this.settle(run);
    this.remember();
    this.tell({ type: 'run_finished', sessionKey: run.session, runId: run.runId, stopReason,
      ...(reply ? { message: { role: 'assistant', content: reply } } : {}), ...(unappliedInput ? { unappliedInput } : {}),
    });
  }

  private running(session: string, id?: string): Active {
    const active = this.active.get(session);
    if (!active || (id !== undefined && active.runId !== id)) throw over();
    return active;
  }

  async interrupt(session: string, runId: string): Promise<void> {
    const run = this.running(session, runId);
    run.stopping = true;
    await this.connected.get(runPath(run) + '/stop', { body: {} });
  }

  async steer(session: string, runId: string, message: Outbound): Promise<void> {
    if (!this.steerable || message.files.length || message.skill) throw unsupported();
    const run = this.running(session, runId);
    try { await this.connected.get(runPath(run) + '/steer', { body: { input: message.text } }); }
    catch (error) {
      if (error instanceof Status && ['run_not_accepting_steer', 'steer_not_supported'].includes(error.code ?? '')) throw over();
      throw error;
    }
  }

  async answer(session: string, id: string, { pick }: Parameters<Backend['answer']>[2]): Promise<void> {
    const run = this.running(session);
    const request = run.pending.get(id);
    if (!request || (pick !== 'once' && pick !== 'deny')) throw new Refused({ say: 'error.handled' });
    await this.connected.get(runPath(run) + '/approval', { body: { request_id: request, choice: pick } });
    this.settle(run, request);
  }

  async stop(): Promise<void> {
    this.stopped = true;
    for (const run of this.active.values()) run.controller.abort();
    this.saved.end();
    this.tell = () => {};
  }
}
