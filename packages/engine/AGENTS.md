# Engine

One process for each user of a computer that turns every Agent there into one inbox. The contract is [`docs/4.0/unified-architecture.md`](../../docs/4.0/unified-architecture.md); when code and contract disagree, fix one of them in the same change. The CLI launches it only in an enabled build. The desktop client has its own entry.

`startEngine` gives the opened folder to `serve`, which puts the `Hub` with its Agents, the loopback server and `Tunnel` together and ends them in order. `startLocalEngine` in `local.ts` supplies local Agents and their projects after gaining ownership. `test/serve.ts` plays a small one for the tests of `start.ts`, and `test/fake-hub.ts` runs the hub over the Agents of `test/fake-backend.ts`. `version` in `package.json` rises with every change of what the engine does: it alone decides whether a running engine is replaced.

| In `src` | Holds |
|---|---|
| `store/files.ts` | The one way to write a file: whole or not at all, versions, last good copy, damage |
| `store/state.ts` | Read marks, pins and settings |
| `store/receipts.ts` | How far each command came, so that none runs twice |
| `store/queue.ts` | Messages that wait, and those that may not have arrived |
| `start.ts`, `owner`, `control.ts` | One engine for a folder: lock, port, token, handover. Read [`docs/rules/engine.md`](../../docs/rules/engine.md) first |
| `client.ts`, `loopback.ts` | `@clawket/engine/client`, the only way to a running engine |
| `serve.ts` | Everything between the files of an engine and whoever talks to it |
| `http.ts`, `loopback-policy.ts`, `byte-answer.ts` | The loopback server, and what it turns away before it looks at a request. Read [`docs/rules/link.md`](docs/rules/link.md#programs-of-this-computer) first |
| `hub.ts`, `backend.ts` and the other files beside them | Every Agent as one inbox: lists, conversations, sending. Read [`docs/rules/hub.md`](docs/rules/hub.md) first |
| `openclaw` | The backend of OpenClaw. Read [`docs/rules/openclaw.md`](docs/rules/openclaw.md) first |
| `identity.ts`, `devices.ts`, `upgrade.ts`, `permissions.ts`, `pairing.ts`, `gate.ts` | Keys, paired devices, what each may see and do. Read [`docs/rules/link.md`](docs/rules/link.md) first |
| `tunnel.ts`, `lan.ts`, `room.ts`, `push.ts`, `letter.ts` | The ways to this computer, notifications and actions. The same rules |
| `platform` | Everything that differs between macOS, Linux and Windows, and every program of the system |

## Messages

Losing or doubling a user's message is the worst thing this package can do.

1. A command with a nonce runs through `Receipts.once`. A message leaves the queue only through `Queue.deliver`, `unqueue` or `forget`. Nothing else calls an Agent with a user's text. A sender that finds out before `mark()` that the message has to wait on throws `NotNow`.
2. Call `mark()` right before the Agent and after every check. Any error before it is told as a refusal, because nothing was sent. After it a `Refused` says that nothing reached the Agent, and any other error that nobody knows. Never turn the second into the first, not even for a full disk.
3. The queue and the receipts are two files. A message enters the queue before its receipt and leaves it after. `Queue.recover` handles a crash between the two, and a damaged or older copy of either file. After a start nothing is sent by itself.
4. For ten minutes after receipts were lost, a command without one runs only when the Agent's records would show it and do not. So every command with a nonce needs a `Call.proof`, which rejects when it cannot tell.
5. What is written before an Agent is called throws when the disk refuses it. What is written afterwards does not: the message has arrived.
6. A change here runs `src/store/crash.test.ts`, which kills a real process before every single write. A new step in the life of a message joins `test/crash.ts`.

## Files

1. A new kind of data gets its own file and its own `VersionedFile`, so that damage costs one part. Raise `v` when the content changes and `min` only when an older engine would do harm with it. Fields that are not known are kept.
2. A file of a newer engine is neither opened nor written, and a damaged one is renamed, never deleted.

## Systems

1. macOS, Linux and Windows count the same. What only one of them has goes into `src/platform`, with the answer of the other two and a test on `test/fake-system.ts` for each.
2. `System.run` takes a list of arguments and a time limit, never a shell line, and gives undefined when the program is missing, fails or hangs. Undefined means unknown: never read it as "no" where that would start, send or replace something. The one shell is the user's login shell in `platform/env.ts`. `System.launch` is for what opens an app: it may become that app, so it is never ended.
3. Nothing in `src/platform` runs when it is imported.
4. The engine signals only processes that it started itself. A process number from a file is only ever asked about.
5. `client.ts` and what it imports are compiled in the desktop app's program as well, whose timers and environment have other types.

## Tests

1. Every test makes its folder with `test/home.ts`. The setup file moves the home folder as well, so nothing reads `~/.clawket`, `~/.claude` or `~/.codex`.
2. Processes are started with `test/script.ts`, which ends only those.
3. `npm run test:client-engine` runs the page's own state over the hub while lines break and engines end. A change of how a message is accepted, shown or taken back runs it with more seeds: `SEEDS=1-300`.
4. `npm run check:engine` holds the engine to the public members of `bridge-runtime`; see [`docs/ci.md`](../../docs/ci.md#import-boundaries).
