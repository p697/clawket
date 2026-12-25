# Link Worker

The relay of the 4.0 clients on Cloudflare: one Durable Object `Room` for each computer, `Limiter` counters, and `Signer`, which signs in at Apple and Google. Read `docs/rules/link.md` before any change, and the Worker section of `docs/4.0/unified-architecture.md` for routes, words and limits. The 3.x Relay and Registry are other products; do not share code with them.

1. Import only `@clawket/link/limits`. The Worker holds no key and opens nothing, so it needs nothing else of that package. Limits both sides need go there; those only the Worker needs go into `src/limits.ts`.
2. `src/room.ts` decides about rooms, `src/push.ts` about notifications. Only `src/provider.ts` calls another host. Pure are `budget.ts`, `control.ts`, `jwt.ts`, `notice.ts`, `proof.ts`, `sockets.ts`, `text.ts`.
3. Only `src/observe.ts` writes anything down, and nothing uses `console`. A new event is a new word in its list, never a value. Reach a room only through `src/names.ts`.
4. A new field of a computer's word is copied by name in `src/control.ts`. Unknown words are ignored, so that a newer computer works with an older relay.
5. Tests run with `npx vitest run test/<file>` in this folder. `room.test.ts`, `push.test.ts`, `limiter.test.ts` and `words.test.ts` use a fake clock. `delivery.test.ts` sends notifications from the real runtime to an Apple and a Google of its own and takes 11 s. `relay.test.ts` starts the committed template with `wrangler dev` on a free port and takes about 55 s, because it waits for the real deadlines and a real sleep. Keys and addresses are made for each run.
