// One window of the 4.0 page and the engine of this computer. It runs in the main process, which alone knows where the
// engine listens and its token: the page gets events, answers and addresses of the app's own scheme.
// See docs/4.0/unified-architecture.md, section 9.
import { answerBytes, type Client } from '@clawket/engine/client';
import { Refused, type Answers, type AskHost, type FromHost, type SourceEvent, type ToHost } from '@clawket/inbox';

export type SourceAsk = Extract<AskHost, { t: 'source' | 'bytes' }>;
export type SourceWord = Extract<ToHost, { t: 'start' | 'front' | 'view' }>;
type Answer = FromHost extends infer Message ? (Message extends { t: 'answer' } ? Omit<Message, 't' | 'ask'> : never) : never;

const AGAIN = 5_000;

export interface EngineSessionOptions {
  /** The id under which the page knows this computer. */
  source: string;
  /** Attaches a client of its own, because a client has one stream and one view. It starts an engine where none runs. */
  attach(): Promise<Client>;
  send(message: Extract<FromHost, { t: 'source' }>): void;
}

/** What the page says has passed `parseUp` before it comes here. */
export class EngineSession {
  private client?: Promise<Client>;
  private leave?: () => void;
  private again?: ReturnType<typeof setTimeout>;
  private isWanted = false;
  private isClosed = false;
  private isFront = false;
  private viewed?: string;

  constructor(private readonly options: EngineSessionOptions) {}

  hear(message: SourceWord): void {
    if (message.source !== this.options.source || this.isClosed) return;
    if (message.t === 'start') return message.on ? this.start() : this.rest();
    if (message.t === 'front') this.isFront = message.on;
    else this.viewed = message.key;
    // Without a client yet, `start` says both.
    if (this.leave) void this.client?.then((client) => (message.t === 'front' ? client.front(message.on) : client.view(message.key)), () => {});
  }

  presence(idle: number, locked: boolean): void {
    if (!this.leave || this.isClosed) return;
    void this.client?.then(client => client.ask('presence', {
      idle, locked, ...(this.isFront && this.viewed && { looking: this.viewed }),
    })).catch(() => {});
  }

  /** Never rejects. A failure without a reason is one whose outcome nobody knows. */
  async answer(ask: SourceAsk): Promise<Answer> {
    if (ask.source !== this.options.source || this.isClosed) return { ok: false, code: 'unsupported' };
    try {
      const client = await this.attached().catch(() => { throw new Refused({ say: 'error.offline' }); });
      if (ask.t === 'source') return { ok: true, r: await client.ask(ask.name, ask.params as never) };
      const { data, ...about } = await client.bytes(ask.ref, ask.part);
      return { ok: true, r: { ...about, data: Buffer.from(data).toString('base64') } satisfies Answers['bytes'] };
    } catch (error) {
      return error instanceof Refused ? { ok: false, code: 'refused', why: error.why } : { ok: false, code: 'failed' };
    }
  }

  /**
   * What `Source.url` leads to: `clawket-app://ui/media?ref=…`, with `&small=1` for the small version. For the handler
   * of the scheme, which has checked that the address is one of the app's own page.
   */
  async media(request: Pick<Request, 'method' | 'url' | 'headers'>): Promise<Response> {
    const { searchParams } = new URL(request.url);
    const ref = searchParams.get('ref');
    if (request.method !== 'GET' || !ref || this.isClosed) return new Response(null, { status: 404 });
    try {
      const client = await this.attached();
      const { body, headers, status } = await answerBytes(request.headers.get('range'), searchParams.get('small') === '1', (part) => client.bytes(ref, part));
      const pieces = body[Symbol.asyncIterator]();
      return new Response(new ReadableStream<Uint8Array>({
        // Only as fast as it is played. A piece that cannot be read cuts the answer.
        async pull(stream) {
          const { done, value } = await pieces.next();
          if (done) stream.close();
          else stream.enqueue(value);
        },
        cancel: async () => void (await pieces.return?.()),
      }, { highWaterMark: 1 }), { status, headers });
    } catch {
      return new Response(null, { status: 404 });
    }
  }

  /** A fresh page needs a fresh hello, even when it can reuse the same local client. */
  resetPage(): void {
    this.rest();
    this.isFront = false;
    this.viewed = undefined;
  }

  close(): void {
    this.isClosed = true;
    this.rest();
    void this.client?.then((client) => client.close(), () => {});
    this.client = undefined;
  }

  private attached(): Promise<Client> {
    const attaching = this.client ??= this.options.attach();
    attaching.then((client) => {
      if (this.isClosed) client.close();
    }, () => {
      if (this.client === attaching) this.client = undefined;
    });
    return attaching;
  }

  private start(): void {
    clearTimeout(this.again);
    this.isWanted = true;
    if (this.leave) return;
    this.attached().then((client) => {
      if (!this.isWanted || this.leave || this.isClosed) return;
      client.front(this.isFront);
      client.view(this.viewed);
      this.leave = client.on((event) => this.tell(event));
    }, () => {
      if (!this.isWanted || this.isClosed) return;
      this.tell({ t: 'down', why: 'away' });
      this.again = setTimeout(() => this.start(), AGAIN);
    });
  }

  private rest(): void {
    clearTimeout(this.again);
    this.isWanted = false;
    this.leave?.();
    this.leave = undefined;
  }

  private tell(event: SourceEvent): void {
    this.options.send({ t: 'source', source: this.options.source, event });
  }
}
