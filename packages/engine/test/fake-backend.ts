import type { ChatMessage } from '@clawket/agent-protocol';
import { agentFace, Refused, type Ask, type Seat } from '@clawket/inbox';
import type { Backend, BackendEvent, Evidence, Holding, Last, Outbound, Page, Row, RunUpdate, Stamp } from '../src/backend';

export interface FakeOptions {
  agent?: string;
  /** What this Agent cannot do. */
  without?: ('steer' | 'enqueue' | 'quit' | 'quota' | 'choose' | 'rename' | 'official' | 'permissions')[];
  sendsWhenFree?: boolean;
  seat?: Partial<Seat>;
}

/** What the Agent has on its own disk. It outlives the engine, so a test can hand it to a second one. */
export class FakeRecords {
  readonly rows = new Map<string, Row>();
  readonly history = new Map<string, ChatMessage[]>();
  readonly arrived = new Map<string, Evidence>();
}

/** An Agent that does what the test tells it, and counts who came to it. */
export class FakeBackend implements Backend {
  readonly agent: string;
  readonly sendsWhenFree: boolean;
  seat: Seat;
  /** Every call that only a tap of the user may cause. */
  readonly contacts: string[] = [];
  /** Every message that reached it, in order. */
  readonly got: { session: string; text: string; to: Evidence['to']; files: number }[] = [];
  /** How often each page was read, and how. */
  readonly pages: { session: string; quiet: boolean }[] = [];
  lists = 0;
  rests = 0;
  steer?: Backend['steer'];
  enqueue?: Backend['enqueue'];
  quit?: Backend['quit'];
  quota?: Backend['quota'];
  choose?: Backend['choose'];
  rename?: Backend['rename'];
  official?: Backend['official'];
  permissions?: Backend['permissions'];

  /** For a test to put in the way of a call. It runs before the Agent has the message. */
  before: Partial<Record<'list' | 'page' | 'last' | 'stand' | 'send' | 'steer' | 'create' | 'answer' | 'evidence' | 'interrupt' | 'quit' | 'check', () => Promise<unknown> | unknown>> = {};
  /** The same, after it has the message: what fails here fails without anybody knowing. */
  after: Partial<Record<'send' | 'steer' | 'create', () => Promise<unknown> | unknown>> = {};
  /** What `quit` answers. The app lets go when it is gone. */
  quits: 'gone' | 'busy' | 'stayed' = 'gone';
  private tell: (event: BackendEvent) => void = () => {};
  private runs = 0;
  private readonly live = new Map<string, string>();
  private readonly changes = new Map<string, number>();

  constructor({ agent = 'codex', seat, sendsWhenFree = true, without = [] }: FakeOptions = {}, readonly records = new FakeRecords()) {
    this.agent = agent;
    this.sendsWhenFree = sendsWhenFree;
    this.seat = {
      id: agent, name: agentFace(agent).name, note: { say: 'seat.ready' }, state: 'ready', place: 'project',
      takes: { images: true, files: true }, may: ['rename', 'model', 'copy'], models: 'each', ...seat,
    };
    const has = (what: NonNullable<FakeOptions['without']>[number]) => !without.includes(what);
    if (has('steer')) {
      this.steer = async (session, runId, message) => {
        this.contacts.push('steer');
        await this.before.steer?.();
        if (this.live.get(session) !== runId) throw new Refused({ say: 'error.justFinished' });
        this.take(session, message, 'steered');
        await this.after.steer?.();
      };
    }
    if (has('enqueue')) {
      this.enqueue = async (session, message) => {
        this.contacts.push('enqueue');
        this.take(session, message, 'official');
      };
    }
    if (has('quit')) {
      this.quit = async (session) => {
        this.contacts.push('quit');
        await this.before.quit?.();
        if (this.quits === 'gone') this.hold(session, {});
        return this.quits;
      };
    }
    if (has('quota')) {
      this.quota = async () => {
        this.contacts.push('quota');
        return [{ id: 'week', label: 'week', left: 40 }];
      };
    }
    if (has('choose')) this.choose = async () => void this.contacts.push('choose');
    if (has('rename')) {
      this.rename = async (session, title) => {
        this.contacts.push('rename');
        this.row(session, { title });
      };
    }
    if (has('official')) {
      this.official = async () => {
        this.contacts.push('official');
        return { app: 'ChatGPT' };
      };
    }
    if (has('permissions')) {
      this.permissions = async (_, mode) => {
        this.contacts.push('permissions');
        return { now: mode ?? 'ask', modes: [] };
      };
    }
  }

  // For the test

  /** Adds or changes a conversation. */
  row(session: string, more: Partial<Row> = {}): void {
    const known = this.records.rows.get(session) ?? { session, title: `Title of ${session}`, at: Date.now(), holding: {} };
    this.records.rows.set(session, { ...known, ...more });
  }

  hold(session: string, holding: Holding): void {
    this.row(session, { holding });
  }

  write(session: string, role: 'user' | 'assistant', text: string, more: Partial<ChatMessage> = {}): void {
    const history = this.records.history.get(session) ?? [];
    this.records.history.set(session, [...history, { id: `${session}-${history.length}`, role, text, timestampMs: Date.now(), ...more } as ChatMessage]);
    this.changes.set(session, (this.changes.get(session) ?? 0) + 1);
  }

  say(event: BackendEvent): void {
    this.tell(event);
  }

  update(session: string, update: { type: RunUpdate['type'] } & Record<string, unknown>): void {
    this.tell({ sessionKey: session, runId: this.live.get(session) ?? 'none', ...update } as unknown as BackendEvent);
  }

  begin(session: string, there?: true): string {
    const runId = `run-${(this.runs += 1)}`;
    this.live.set(session, runId);
    this.tell({ type: 'run_started', sessionKey: session, runId, ...(there ? { there } : {}) });
    return runId;
  }

  /** Ends the run of a conversation with a reply, unless it ends in another way. */
  finish(session: string, reply = 'All done.', more: Record<string, unknown> = {}): void {
    const runId = this.live.get(session);
    this.live.delete(session);
    if (reply) this.write(session, 'assistant', reply);
    this.row(session, { at: Date.now() });
    this.tell({ type: 'run_finished', sessionKey: session, runId: runId ?? 'none', stopReason: 'end_turn', ...(reply ? { message: { content: reply } } : {}), ...more } as unknown as BackendEvent);
  }

  asks(session: string, ask: Ask): void {
    this.tell({ type: 'asked', sessionKey: session, ask });
  }

  seated(seat: Partial<Seat>): void {
    this.seat = { ...this.seat, ...seat };
    this.tell({ type: 'seat' });
  }

  private take(session: string, message: Outbound, to: Evidence['to']): void {
    this.got.push({ session, text: message.text, to, files: message.files.length });
    this.records.arrived.set(message.nonce, { session, to });
    if (to !== 'official') this.write(session, 'user', message.text);
  }

  // What the hub calls

  async start(tell: (event: BackendEvent) => void): Promise<void> {
    this.tell = tell;
  }

  async stop(): Promise<void> {
    this.tell = () => {};
  }

  async rest(): Promise<void> {
    this.rests += 1;
  }

  async list(): Promise<Row[]> {
    this.lists += 1;
    await this.before.list?.();
    return [...this.records.rows.values()];
  }

  async page(session: string, { quiet }: { cursor?: string; quiet?: true }): Promise<Page> {
    this.pages.push({ session, quiet: quiet === true });
    await this.before.page?.();
    return { messages: this.records.history.get(session) ?? [] };
  }

  stamp(session: string): Stamp | undefined {
    return this.live.has(session) ? undefined : { mark: String(this.changes.get(session) ?? 0), exact: true };
  }

  async last(session: string): Promise<Last | undefined> {
    await this.before.last?.();
    const last = this.records.history.get(session)?.at(-1);
    return last && { is: last.role === 'user' ? 'prompt' : 'reply', text: last.text };
  }

  async evidence(nonce: string): Promise<Evidence | undefined> {
    await this.before.evidence?.();
    return this.records.arrived.get(nonce);
  }

  async stand(session: string): Promise<Holding> {
    this.contacts.push('stand');
    await this.before.stand?.();
    return this.records.rows.get(session)?.holding ?? {};
  }

  async send(session: string, message: Outbound): Promise<{ runId?: string }> {
    this.contacts.push('send');
    await this.before.send?.();
    this.take(session, message, 'sent');
    const runId = this.begin(session);
    await this.after.send?.();
    return { runId };
  }

  async create({ folder, nonce, person }: Parameters<Backend['create']>[0]): Promise<Row> {
    this.contacts.push('create');
    await this.before.create?.();
    const session = `new-${this.records.rows.size}`;
    this.row(session, { title: '', ...(folder ? { folder } : {}), ...(person ? { person } : {}) });
    this.records.arrived.delete(nonce);
    await this.after.create?.();
    return this.records.rows.get(session)!;
  }

  async interrupt(session: string): Promise<void> {
    this.contacts.push('interrupt');
    await this.before.interrupt?.();
    this.finish(session, '', { stopReason: 'cancelled' });
  }

  async answer(): Promise<void> {
    this.contacts.push('answer');
    await this.before.answer?.();
  }

  async check(): Promise<void> {
    this.contacts.push('check');
    await this.before.check?.();
  }

  async models(_: unknown, open: boolean) {
    if (open) this.contacts.push('models');
    return { models: [], now: { speed: 'standard' } };
  }

  async skills() {
    return [];
  }
}
