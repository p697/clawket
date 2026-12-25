import worker, { Room as Real } from '../src/index';
import type { Env } from '../src/env';

export { Limiter } from '../src/index';

/** The real room, which also says which run of its code answers. After a hibernation that is another one. */
export class Room extends Real {
  readonly #born = crypto.randomUUID();

  born(): string {
    return this.#born;
  }
}

export default {
  async fetch(request, env) {
    const [, room] = /^\/born\/([\w-]{22})$/.exec(new URL(request.url).pathname) ?? [];
    if (room) return new Response(await (env.ROOMS.getByName(room) as unknown as { born(): Promise<string> }).born());
    return worker.fetch(request, env);
  },
} satisfies ExportedHandler<Env>;
