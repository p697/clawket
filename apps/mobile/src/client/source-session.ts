import {
  COMMANDS, isCommand, Refused, type Bytes, type Command, type FromHost, type Params,
  type Source, type Up,
} from '@clawket/inbox';
import { base64, forConnection, type Picture, PART } from './picture-files';

type Ask = Extract<Up, { t: 'source' | 'bytes' }>;
type Started = { source: Source; unsubscribe: () => void };
type Answer = Extract<FromHost, { t: 'answer' }>;
type Reply = (answer: Answer) => void;

const unsupported = () => new Refused({ say: 'error.unsupported' });

function file({ data, ...rest }: Bytes) {
  if (data.length > PART) throw new Refused({ say: 'error.tooLarge' });
  return { ...rest, data: base64(data) };
}

/** The source still checks the conversation, model, rights and route at the moment of the operation. */
async function invoke(
  source: Source | undefined,
  message: Ask,
  picture: ((id: string) => Picture) | undefined,
  stillHere: () => boolean,
): Promise<unknown> {
  if (!source) throw new Refused({ say: 'error.offline' });
  if (message.t === 'bytes') {
    const { ref, part } = message;
    if (part && part !== 'small' && (!Number.isSafeInteger(part.at) || part.at < 0 ||
        !Number.isSafeInteger(part.n) || part.n < 1 || part.n > PART)) throw unsupported();
    return file(await source.bytes(ref, part));
  }
  const { name, params } = message;
  if (!isCommand(name) || COMMANDS[name].who === 'owner' || COMMANDS[name].link ||
      !params || typeof params !== 'object' || Array.isArray(params)) throw unsupported();
  if ((name === 'send' || name === 'create') && 'files' in params) {
    if (!picture) throw unsupported();
    const files = await forConnection(params.files, picture);
    if (!stillHere()) throw new Refused({ say: 'error.offline' });
    return source.ask(name, { ...params, files } as Params<typeof name>);
  }
  return source.ask(name, params as Params<Command>);
}

/**
 * One instance per mounted shell. The page may die many times during a single send. Forget the listener,
 * never the source's ledger, and never forward an old answer into the new run, even if ask ids repeat.
 */
export class SourceSession {
  private readonly started = new Map<string, Started>();
  private readonly wanted = new Map<string, {
    front: boolean;
    view?: Extract<Up, { t: 'view' }>;
  }>();
  private readonly pending = new Map<string, Reply>();
  private sources = new Map<string, Source>();

  constructor(
    private readonly send: (message: FromHost) => void,
    private readonly picture?: (id: string) => Picture,
  ) {}

  /** Connections may arrive after the page has asked for the list it saw at the last boot. */
  use(sources: readonly Source[]) {
    this.sources = new Map(sources.map((s) => [s.id, s]));
    for (const [id, { source }] of this.started) {
      if (this.sources.get(id) !== source) this.stop(id);
    }
    for (const id of this.wanted.keys()) this.start(id);
  }

  reset = () => {
    this.wanted.clear();
    this.pending.clear();
    for (const id of this.started.keys()) this.stop(id);
  };

  receive = (message: Up): boolean => {
    switch (message.t) {
      case 'start':
        if (message.on) {
          if (!this.wanted.has(message.source)) this.wanted.set(message.source, { front: true });
          this.start(message.source);
        } else {
          this.wanted.delete(message.source);
          this.stop(message.source);
        }
        return true;
      case 'front': {
        const wanted = this.wanted.get(message.source);
        if (wanted) wanted.front = message.on;
        this.started.get(message.source)?.source.front(message.on);
        return true;
      }
      case 'view': {
        const wanted = this.wanted.get(message.source);
        if (wanted) wanted.view = this.started.has(message.source) ? undefined : message;
        this.started.get(message.source)?.source.view(message.key, message.opened);
        return true;
      }
      case 'drop':
        // The operation may have reached the computer already. Only drop its answer.
        return this.pending.delete(message.ask);
      case 'source':
      case 'bytes':
        this.ask(message);
        return true;
      default:
        return false;
    }
  };

  private start(id: string) {
    const source = this.sources.get(id);
    const wanted = this.wanted.get(id);
    if (!wanted || !source || this.started.has(id)) return;
    const unsubscribe = source.on((event) => {
      if (this.started.get(id) === live) this.send({ t: 'source', source: id, event });
    });
    const live = { source, unsubscribe };
    this.started.set(id, live);
    source.front(wanted.front);
    source.start();
    if (wanted.view) {
      const { key, opened } = wanted.view;
      wanted.view = undefined;
      source.view(key, wanted.front && opened);
    }
  }

  private stop(id: string) {
    const live = this.started.get(id);
    if (!live) return;
    this.started.delete(id);
    live.unsubscribe();
    live.source.view();
    live.source.stop();
  }

  private ask(message: Ask) {
    const { ask } = message;
    if (!ask || this.pending.has(ask)) return;
    const live = this.started.get(message.source);
    const reply: Reply = (answer) => {
      if (this.pending.get(ask) !== reply) return;
      this.pending.delete(ask);
      if (live && this.started.get(message.source) !== live) {
        this.send({ t: 'answer', ask, ok: false, code: 'failed' });
      } else this.send(answer);
    };
    this.pending.set(ask, reply);
    void invoke(live?.source, message, this.picture,
      () => this.pending.get(ask) === reply && this.started.get(message.source) === live).then(
      (r) => reply({ t: 'answer', ask, ok: true, r }),
      (e: unknown) => reply(e instanceof Refused
        ? { t: 'answer', ask, ok: false, code: 'refused', why: e.why }
        : { t: 'answer', ask, ok: false, code: 'failed' }),
    );
  }
}
