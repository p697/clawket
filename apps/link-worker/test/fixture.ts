import worker, { Room as Real } from '../src/index';
import type { Env } from '../src/env';
import { roomObject } from '../src/names';
import { setTag } from '../src/sockets';

export { Limiter, Signer } from '../src/index';

/** Prints what is counted. On a computer of one's own a data point goes nowhere. */
const printing = (env: Env): Env => ({ ...env, COUNTS: { writeDataPoint: (point) => console.log(`counted ${JSON.stringify(point)}`) } });

/** The real room, with three things a test cannot see or do from outside. */
export class Room extends Real {
  readonly #born = crypto.randomUUID();
  readonly #ends: WebSocket[] = [];

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, printing(env));
  }

  /** Which run of the code answers. After a hibernation that is another one. */
  born(): string {
    return this.#born;
  }

  /** What Cloudflare calls this object in its metrics. */
  called(): string {
    return this.ctx.id.name ?? '';
  }

  /** Brings the room to `size` sockets, all but the present ones closed and never answered by their other side. */
  crowd(size: number): number {
    while (this.ctx.getWebSockets().length < size) {
      const { 0: theirs, 1: ours } = new WebSocketPair();
      this.ctx.acceptWebSocket(ours);
      setTag(ours, { k: 'gone' });
      ours.close(4008);
      this.#ends.push(theirs);
    }
    return this.ctx.getWebSockets().length;
  }
}

/** What a test asks the room itself: `/<what>/<room>`, for `crowd` with a size. */
export default {
  async fetch(request, env) {
    const [, what, room = '', size] = /^\/(born|called|crowd)\/([\w-]{22})(?:\/(\d+))?$/.exec(new URL(request.url).pathname) ?? [];
    if (!what) return worker.fetch(request, printing(env));
    const own = (await roomObject(env.ROOMS, room)) as unknown as Record<string, (size: number) => Promise<string | number>>;
    return new Response(String(await own[what]!(Number(size))));
  },
} satisfies ExportedHandler<Env>;
