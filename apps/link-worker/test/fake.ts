import { serialize } from 'node:v8';
import { vi } from 'vitest';

/** Stands in for `cloudflare:workers`, which only the Workers runtime has. */
export class DurableObject<Env = unknown> {
  constructor(protected readonly ctx: FakeState, protected readonly env: Env) {}
}

/** One side of a socket pair. What the object under test sends arrives in `said` and `got`. */
export class FakeSocket {
  readonly said: { t: string; [name: string]: unknown }[] = [];
  readonly got: Uint8Array[] = [];
  closed?: number;
  lastPing?: Date;
  /** How often any attachment was read. It is what a room spends on sockets it only looks at. */
  static reads = 0;
  #attachment: unknown = null;

  /** Copies as the runtime does, and holds as much. */
  serializeAttachment(value: unknown): void {
    if (serialize(value).length > 16_384) throw new Error('Attachment too large');
    this.#attachment = structuredClone(value);
  }

  deserializeAttachment(): unknown {
    FakeSocket.reads += 1;
    return structuredClone(this.#attachment);
  }

  send(data: string | Uint8Array): void {
    if (this.closed !== undefined) throw new Error('Closed');
    if (typeof data === 'string') this.said.push(JSON.parse(data));
    else this.got.push(data.slice());
  }

  close(code: number): void {
    this.closed = code;
  }
}

/** The state of one Durable Object: storage, its alarm and its sockets, which outlive the object. */
export class FakeState {
  #sockets: { socket: FakeSocket; tags: string[] }[] = [];
  readonly values = new Map<string, unknown>();
  alarmAt: number | null = null;
  /** The runtime keeps an object that ever wrote something, if only an alarm, until `deleteAll`. */
  exists = false;

  readonly storage = {
    kv: {
      get: (key: string): unknown => structuredClone(this.values.get(key)),
      put: (key: string, value: unknown): void => {
        this.exists = true;
        this.values.set(key, structuredClone(value));
      },
      delete: (key: string): boolean => this.values.delete(key),
    },
    getAlarm: async (): Promise<number | null> => this.alarmAt,
    setAlarm: async (at: number): Promise<void> => {
      this.exists = true;
      this.alarmAt = at;
    },
    deleteAll: async (): Promise<void> => {
      this.values.clear();
      this.alarmAt = null;
      this.exists = false;
    },
  };

  acceptWebSocket(socket: FakeSocket, tags: string[] = []): void {
    this.#sockets.push({ socket, tags });
  }

  /** The runtime lists a closed socket until its other side agrees. Here nobody ever does. */
  getWebSockets(tag?: string): FakeSocket[] {
    return this.#sockets.filter(({ tags }) => tag === undefined || tags.includes(tag)).map(({ socket }) => socket);
  }

  /** Ends the object at once and every connection with it. */
  abort(reason: string): never {
    this.#sockets = [];
    throw new Error(reason);
  }

  setWebSocketAutoResponse(): void {}

  getWebSocketAutoResponseTimestamp(socket: FakeSocket): Date | null {
    return socket.lastPing ?? null;
  }
}

/** Lets time pass and rings the alarm of `state` whenever it is due, on the object `now()` returns. */
export async function pass(ms: number, state: FakeState, now: () => { alarm(): Promise<void> }): Promise<void> {
  const until = Date.now() + ms;
  for (let rings = 0; state.alarmAt !== null && state.alarmAt <= until; rings++) {
    if (rings > 1_000) throw new Error('The alarm never comes to rest');
    await vi.advanceTimersByTimeAsync(Math.max(0, state.alarmAt - Date.now()));
    state.alarmAt = null;
    await now().alarm();
  }
  await vi.advanceTimersByTimeAsync(until - Date.now());
}
