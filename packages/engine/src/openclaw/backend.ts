import { join } from 'node:path';
import { CAPABILITY_MATRIX } from '@clawket/agent-protocol';
import { inferOpenClawAgentId, OpenClawActivityClock, Refused, resolveCronRunSessionKey, type Choice, type OpenClawEvents, type Picker, type Seat } from '@clawket/inbox';
import type { Attachment, Backend, BackendEvent, Evidence, Finds, Holding, Last, Outbound, Page, Row, Stamp } from '../backend';
import { delay } from '../home';
import { inTime } from '../patience';
import type { Json } from '../store/files';
import { Archive } from './archive';
import { GatewayAsks } from './asks';
import { Choices } from './choices';
import { deviceIn, type Device } from './device';
import { fileOf } from './files';
import { activityOf, endOf, finishOf, isAnswered, spokenAt, wentElsewhere } from './history';
import { FailedJobs } from './jobs';
import { keyFor, Letters, refusal } from './letters';
import { here, type Local } from './local';
import { previousIds } from './previous';
import { json, list, text } from './read';
import { mainOf, newRow, rosterOf, rowsOf, type Roster } from './rows';
import { GatewayRuns } from './runs';
import { search } from './search';
import { seatOf } from './seat';
import { SessionReader } from './sessions';
import { GatewayError, LABEL_IN_USE, Wire, type Hello, type Trouble } from './wire';

/** A Gateway that restarts is back within this time, and its runs go on in it or are over. */
const GRACE = 20_000;
/** A busy Gateway tells of every message anywhere, and reads many files for a list. */
const TOLD_EVERY = 2_000;
const LISTING_SHARE = 10;
/** Waits while a Gateway sorts its files after a reply, as on the phone. */
const REBUILDING = [500, 1_000, 2_000, 4_000];
const LAST_ROWS = 40;
/** The list does not wait longer for the words of one assistant. */
const SPOKEN_LIMIT = 2_000;
/** A list can be made just before a run begins. */
const SURE = 2_000;

interface OpenClawOptions {
  /** Where the engine keeps what belongs to its Agents. */
  folder: string;
  /** Of Clawket, for the list of devices in OpenClaw. */
  version: string;
  local?: Local;
}

/** The OpenClaw Gateway of this computer. It is somebody else's program: the engine neither starts nor changes it. */
export class OpenClaw implements Backend {
  readonly agent = 'openclaw';
  /** It puts everything that is written into one line itself. */
  readonly sendsWhenFree = true;

  private readonly local: Local;
  private readonly wire: Wire;
  private readonly runs: GatewayRuns;
  private readonly asks: GatewayAsks;
  private readonly archive: Archive;
  private readonly choices: Choices;
  private readonly jobs: FailedJobs;
  private readonly letters: Letters;
  private readonly reader: SessionReader;
  private clock = new OpenClawActivityClock();
  private device?: Device;
  private tell: (event: BackendEvent) => void = () => {};
  private roster: Roster = rosterOf({});
  private trouble?: Trouble;
  private ready?: { version?: string; pairing: number };
  private arrival = {};
  private lostAt?: number;
  private grace?: NodeJS.Timeout;
  private settled = () => {};
  /** As the Gateway listed them last, by the key of the row they are in. */
  private rows = new Map<string, Json>();
  /** When each assistant last said something, for the state of its conversation at that time. */
  private readonly spoken = new Map<string, { mark: number; at?: number }>();
  private listedAt = 0;
  private listTook = 0;
  /** Something has happened there since the last list. */
  private readonly touched = new Map<string, number>();
  private toldAt = 0;
  private telling?: NodeJS.Timeout;

  get endpoint(): string | undefined { return this.wire.endpoint; }

  constructor(private readonly options: OpenClawOptions) {
    this.local = options.local ?? here;
    const wire = this.wire = new Wire({
      gateway: () => this.local.gateway(),
      device: () => (this.device ??= deviceIn(join(options.folder, 'openclaw'))),
      version: options.version,
      opened: (hello) => void this.arrive(hello).catch(() => {}),
      heard: (frame) => this.runs.hear(frame),
      lost: () => this.lost(),
      failed: (trouble) => this.failed(trouble),
    });
    const ask = (params: object) => this.history(params);
    this.runs = new GatewayRuns({
      tell: (update) => this.tell(update),
      read: async ({ runId, sessionKey }) => {
        const run = json((await ask({ sessionKey, limit: 1 })).inFlightRun);
        return run.runId === runId ? text(run.text) : undefined;
      },
      changed: (session) => this.changed(session),
      other: (event, payload) => this.heard(event, payload),
    });
    this.asks = new GatewayAsks({ wire, tell: (event) => this.tell(event), shownIn: (owner) => this.shownIn(owner.sessionKey, owner.agentId) });
    this.letters = new Letters({ wire, runs: this.runs, ask });
    this.reader = new SessionReader(wire);
    this.jobs = new FailedJobs(wire);
    this.choices = new Choices({ wire, rows: () => this.rows, usualPerson: () => this.roster.usual });
    this.archive = new Archive({ ask, previous: (at) => previousIds(this.local.state, at) });
  }

  get seat(): Seat {
    const { ready, roster: { members }, trouble } = this;
    const seat = seatOf({ trouble, ...(ready ? { ready: { ...ready, members } } : {}) });
    if (!CAPABILITY_MATRIX.openclaw.sessionReset || !this.wire.has('sessions.reset')) {
      seat.may = seat.may.filter(action => action !== 'reset');
    }
    return seat;
  }

  /** Resolves when it is known whether there is one. */
  start(tell: (event: BackendEvent) => void): Promise<void> {
    this.tell = tell;
    return new Promise((resolve) => {
      this.settled = resolve;
      this.wire.open();
    });
  }

  async stop(): Promise<void> {
    this.tell = () => {};
    clearTimeout(this.grace);
    clearTimeout(this.telling);
    this.runs.reset();
    this.wire.close();
  }

  look(): void {
    this.wire.look();
  }

  // The connection

  private async arrive({ version }: Hello): Promise<void> {
    const mine = this.arrival = {};
    // It is back. Another loss gets a time of its own.
    clearTimeout(this.grace);
    this.lostAt = undefined;
    this.runs.reset();
    this.reader.reset();
    this.letters.reset();
    this.clock = new OpenClawActivityClock();
    this.choices.reset();
    // Whatever cannot be read now is read with the list, or was not offered.
    const quietly = (work: Promise<unknown>) => work.catch(() => {});
    await quietly(this.wire.request('sessions.subscribe'));
    const [pairing] = await Promise.all([this.pairing(), quietly(this.readRoster())]);
    if (!this.wire.isOpen || this.arrival !== mine) return;
    this.trouble = undefined;
    this.ready = { version, pairing };
    this.seated();
    await quietly(this.asks.read());
  }

  /** How many devices wait for the user. */
  private async pairing(): Promise<number> {
    const waiting = await Promise.all(['device.pair.list', 'node.pair.list'].filter((method) => this.wire.has(method)).map(async (method) => {
      const { pending } = await this.wire.request(method).catch((): Json => ({}));
      return list(pending).filter((request) => json(request).deviceId !== this.device?.id).length;
    }));
    return waiting.reduce((sum, some) => sum + some, 0);
  }

  private async readRoster(): Promise<boolean> {
    const roster = rosterOf(await this.wire.request('agents.list'));
    const isNew = JSON.stringify(roster) !== JSON.stringify(this.roster);
    this.roster = roster;
    return isNew;
  }

  private lost(): void {
    this.lostAt = Date.now();
    // Its runs may go on, so nothing is given up yet.
    this.grace = setTimeout(() => this.leave('closed'), GRACE);
    this.ready = undefined;
    this.trouble = 'starting';
    this.seated();
  }

  private failed(trouble: Trouble): void {
    const mayReturn = this.lostAt !== undefined && Date.now() - this.lostAt < GRACE && (trouble === 'closed' || trouble === 'starting');
    if (!mayReturn) this.leave(trouble);
  }

  private leave(trouble: Trouble): void {
    clearTimeout(this.grace);
    this.lostAt = undefined;
    if (trouble !== 'starting') {
      this.runs.forget();
      this.asks.forget();
    }
    const isNew = trouble !== this.trouble || this.ready;
    this.trouble = trouble;
    this.ready = undefined;
    if (isNew) this.seated();
    this.settled();
  }

  private seated(): void {
    this.tell({ type: 'seat' });
    this.settled();
  }

  private heard(event: keyof OpenClawEvents, payload: unknown): void {
    switch (event) {
      case 'pairApprovalRequested':
      case 'pairApprovalResolved':
        return void this.pairing().then((pairing) => {
          if (!this.ready || this.ready.pairing === pairing) return;
          this.ready = { ...this.ready, pairing };
          this.seated();
        });
      case 'execApprovalRequested':
        return this.asks.hear('exec', payload);
      case 'pluginApprovalRequested':
        return this.asks.hear('plugin', json(payload).record);
      case 'questionRequested':
        return this.asks.hear('question', json(payload).record);
      case 'execApprovalResolved':
      case 'pluginApprovalResolved':
      case 'questionResolved':
        return this.asks.settle(String(json(payload).id));
      default:
        return this.changed();
    }
  }

  /** `session`: it is another now than in the last list. */
  private changed(session?: string): void {
    if (session) this.touched.set(session, Date.now());
    if (this.telling) return;
    this.telling = setTimeout(() => {
      this.telling = undefined;
      this.toldAt = Date.now();
      this.tell({ type: 'changed' });
    }, Math.max(0, this.toldAt + Math.max(TOLD_EVERY, this.listTook * LISTING_SHARE) - Date.now()));
  }

  /** The requests of a sub-agent belong to whoever started it. */
  private shownIn(session: string | undefined, person = this.roster.usual): string {
    // Shared state has no conversation that anybody could open.
    let key = session?.startsWith('agent:') ? resolveCronRunSessionKey(session)?.replace(/:heartbeat$/, '') : undefined;
    for (let up = 0; key && up < 8; up += 1) {
      const row = this.rows.get(key);
      const parent = key.includes(':subagent:') || row?.spawnedBy ? resolveCronRunSessionKey(text(row?.spawnedBy)) : undefined;
      if (!parent) break;
      key = parent;
    }
    return key && !key.includes(':subagent:') ? key : mainOf(this.roster, key ? inferOpenClawAgentId(key, person) : person);
  }

  // What it knows

  async list(): Promise<Row[]> {
    const began = Date.now();
    const [listed, hasNewRoster] = await Promise.all([this.reader.read(), this.readRoster()]);
    const clock = this.clock.observe(listed);
    const rows = listed.map((row) => {
      const key = resolveCronRunSessionKey(text(row.key)) ?? '';
      const isCheck = row.hasActiveRun === true && !this.runs.isRunning(key) && this.runs.isHeartbeat(key, began);
      return isCheck ? { ...row, hasActiveRun: false } : row;
    });
    this.rows = new Map(rows.map((row) => [String(row.key), row]));
    this.listedAt = began;
    this.listTook = Date.now() - began;
    for (const [session, at] of this.touched) if (at < began) this.touched.delete(session);
    if (hasNewRoster) this.seated();
    this.asks.place();
    // Whatever cannot be told now is told with the next list.
    this.close(began, rows).catch(() => {});
    return Promise.all(rowsOf(rows, this.roster, clock).map((row) => (row.main && !row.running ? this.withOwnWords(row) : row)));
  }

  /**
   * The Gateway moves the time of a conversation only for a person. What an assistant says by itself, after a
   * heartbeat or for a schedule, moves nothing but `updatedAt`, as a change without words does. The history tells.
   */
  private async withOwnWords(row: Row): Promise<Row> {
    const { session } = row;
    const mark = Number(this.rows.get(session)?.updatedAt) || 0;
    if (mark <= row.at) return row;
    if (this.spoken.get(session)?.mark !== mark) {
      const answer = await inTime(SPOKEN_LIMIT, this.history({ sessionKey: session, limit: LAST_ROWS })).catch(() => undefined);
      if (answer) this.spoken.set(session, { mark, at: spokenAt(session, list(answer.messages)) });
    }
    return { ...row, at: Math.max(row.at, this.spoken.get(session)?.at ?? 0) };
  }

  /** Runs whose end was never heard, because the connection was lost. */
  private async close(began: number, rows: readonly Json[]): Promise<void> {
    for (const { id, session } of this.runs.silent(began - SURE)) {
      const active = rows.filter(({ key }) => resolveCronRunSessionKey(String(key)) === session).map(({ hasActiveRun }) => hasActiveRun);
      if (active.includes(true)) continue;
      const answer = await this.history({ sessionKey: session, limit: LAST_ROWS }).catch(() => undefined);
      if (!answer || !this.runs.has(session, id)) continue;
      const { isActive, runs } = activityOf(answer);
      if (runs.includes(id) || (isActive && runs.length === 0)) continue;
      const messages = list(answer.messages);
      // An older Gateway says nothing about activity. A model that thinks is as silent as one that is done.
      const isTold = isActive !== undefined || active.every((one) => one === false);
      if (isTold || isAnswered(id, messages)) this.runs.finish(id, session, finishOf(session, messages));
    }
  }

  private async history(params: object): Promise<Json> {
    for (let attempt = 0; ; attempt += 1) {
      try {
        return await this.wire.request('chat.history', params);
      } catch (error) {
        const isBusy = error instanceof GatewayError && error.code === 'UNAVAILABLE';
        if (!isBusy || attempt >= REBUILDING.length) throw error;
        await delay(REBUILDING[attempt]!);
      }
    }
  }

  async page(session: string, { cursor, quiet }: { cursor?: string; quiet?: true }): Promise<Page> {
    if (cursor) return this.archive.older(session, cursor);
    const askedAt = Date.now();
    const { answer, page } = await this.archive.newest(session, (newest) => activityOf(newest).isActive === true || this.runs.isRunning(session));
    const { runs } = activityOf(answer);
    const running = runs.find((id) => this.runs.has(session, id)) ?? runs[0];
    const { runId, text: words } = json(answer.inFlightRun);
    // Somebody looks at it, so a run that others began is shown while it goes on.
    if (!quiet && running && !this.runs.isHeartbeat(session, askedAt)) this.runs.join(running, session, running === runId ? text(words) : undefined);
    return page;
  }

  /** Its list says when something was written. That is never exact, because `page` reads files that may be older. */
  stamp(session: string): Stamp | undefined {
    const row = this.rows.get(session);
    const isOther = !this.ready || !row || row.hasActiveRun === true || this.runs.isRunning(session) || (this.touched.get(session) ?? 0) >= this.listedAt;
    if (isOther) return undefined;
    const { inputTokens, lastActivityAt, lastInteractionAt, lastMessagePreview, outputTokens, sessionId, updatedAt } = row;
    return { mark: JSON.stringify([sessionId, updatedAt, lastActivityAt, lastInteractionAt, inputTokens, outputTokens, lastMessagePreview]) };
  }

  async last(session: string): Promise<Last | undefined> {
    if (session.includes(':cron:') && await this.jobs.has(session, this.roster.usual)) return { is: 'failed', line: { say: 'stop.jobFailed' } };
    const rows = list((await this.history({ sessionKey: session, limit: LAST_ROWS })).messages);
    const end = endOf(session, rows);
    const isMain = session === mainOf(this.roster, inferOpenClawAgentId(session, this.roster.usual));
    return end && isMain && wentElsewhere(session, rows) ? { ...end, elsewhere: true } : end;
  }

  async evidence(nonce: string, session?: string): Promise<Evidence | undefined> {
    if (session) return this.letters.evidence(nonce, session);
    // `create` names a conversation after the message it was made for.
    const made = new Set(this.roster.members.map(({ id }) => keyFor(id, nonce)));
    const row = (await this.reader.read()).find(({ key }) => made.has(String(key)));
    return row && this.letters.evidence(nonce, String(row.key));
  }

  file(session: string, id: string): Promise<Attachment | undefined> {
    return fileOf({ wire: this.wire, local: this.local }, session, id);
  }

  find(query: string, sessions: readonly string[]): Promise<Finds> {
    return search(this.wire, query, sessions);
  }

  // What the user does

  async stand(): Promise<Holding> {
    if (!this.wire.isOpen) throw new Error('nobody to ask');
    return {};
  }

  send(session: string, message: Outbound): Promise<{ runId?: string }> {
    this.changed(session);
    return this.letters.send(session, message);
  }

  steer(session: string, runId: string, message: Outbound): Promise<void> {
    this.changed(session);
    return this.letters.steer(session, runId, message);
  }

  async create({ choice, from, nonce, person = this.roster.usual }: Parameters<Backend['create']>[0]): Promise<Row> {
    if (from || !this.roster.members.some(({ id }) => id === person)) throw new Refused({ say: 'error.unsupported' });
    const answer = await this.change('sessions.create', { agentId: person, key: keyFor(person, nonce) });
    const session = text(answer.key) ?? keyFor(person, nonce);
    try {
      await this.choices.choose(session, choice, true);
    } catch (error) {
      // Nobody asked for one that answers with another model. After any other error nobody can tell whether it does.
      if (error instanceof Refused) await this.wire.request('sessions.delete', { key: session });
      throw error;
    }
    this.changed(session);
    return newRow(session, this.roster);
  }

  async interrupt(session: string, runId: string): Promise<void> {
    const { aborted } = await this.change('chat.abort', { sessionKey: this.runs.ownKey(runId) ?? session, runId });
    if (aborted === false) throw new Refused({ say: 'error.justFinished' });
  }

  answer(_session: string, askId: string, reply: Parameters<Backend['answer']>[2]): Promise<void> {
    return this.asks.answer(askId, reply).catch((error: unknown) => {
      throw refusal(error) ?? error;
    });
  }

  models({ session }: { session?: string }, open: boolean): Promise<Picker> {
    return this.choices.read(session, open);
  }

  async choose(session: string, choice: Choice): Promise<void> {
    await this.choices.choose(session, choice);
    this.changed(session);
  }

  async rename(session: string, title: string): Promise<void> {
    await this.change('sessions.patch', { key: session, label: title });
    this.changed(session);
  }

  async reset(session: string): Promise<void> {
    if (!this.seat.may.includes('reset')) throw new Refused({ say: 'error.unsupported' });
    await this.change('sessions.reset', { key: session, reason: 'reset' });
    this.changed(session);
  }

  private async change(method: string, params: object): Promise<Json> {
    try {
      return await this.wire.request(method, params);
    } catch (error) {
      if (error instanceof GatewayError && error.code === LABEL_IN_USE) throw new Refused({ say: 'error.nameTaken' });
      throw refusal(error) ?? error;
    }
  }
}
