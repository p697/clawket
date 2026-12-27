# The engine on a computer

Read this before changing who runs the engine of a computer, how a program finds it, or how one engine replaces another. Paths in backticks are relative to the repository root; links are relative to this file. The contract is [`docs/4.0/unified-architecture.md`](../4.0/unified-architecture.md#12-the-engine-on-a-computer); storage, queue and platform rules are in [`packages/engine/AGENTS.md`](../../packages/engine/AGENTS.md).

## One owner

1. A folder (`~/.clawket/engine`, or `CLAWKET_ENGINE_HOME`) has one engine, and only `startEngine` in `packages/engine/src/start.ts` makes a process that. Only the owner writes engine data. The CLI also controls `config.json` and `off` while the engine is stopped. Two owners would each write the receipts, and a message could go out twice.
2. `owner.lock` is created whole and exclusively. `nonce` names one run; `startedAt` is the start of the process as the system says it. It is only compared, so its form may never change: every running engine would look like another program.
3. A lock is dead when its process is gone, or when nothing answers and the process with its number has another start. A start the system does not tell proves nothing, so an engine that did not get its own in time asks again once it is up and completes its lock.
4. Two starters can find the same dead lock, and moving it away could move the lock of the faster one. So a starter first creates `owner.lock.<nonce of the dead one>`, which only one can, checks that the lock is still that one, and replaces it by rename. A starter that dies in between is the next dead one, and its own nonce is claimed the same way.
5. An owner that lives and stays silent is waited on for 20 seconds and then reported as `SilentEngine`. Nobody ends it: it may be at work, and the number may be another program's. No code signals a process because of a lock.
6. Windows refuses to remove a file that another program holds. Whatever a start or an end removes goes through `removeFile`, which never throws, so everything that can stay behind must be harmless.

## Finding it

1. `@clawket/engine/client` is the only way to the engine for the desktop app, the CLI and the Bridges. It loads no Agent code, so `clawket status` stays fast; `npm run check:engine` holds that.
2. The token goes only to the port in `endpoint.json`, only while its nonce is that of the lock and the process of the lock lives. The answer to `/v1/info` has to repeat the nonce.
3. `attach` gives nothing when no engine runs. `attachOrStart` starts one then, and also beside an older one, which it uses meanwhile. A client never starts an engine by itself later: whoever owns the client decides on `down`.
4. Each request has a connection of its own. What was provably not carried out, because nothing took the connection or the token, is tried once more. After that the rule is `unknownOutcome` of `packages/inbox`, for every source: a message is `unsure`, another change `error.uncertain`.
5. After `down`, the client looks for the next engine and gives `up` and its `hello`. Events in between are lost, so a page trusts nothing it held before the `hello`.
6. A client has one view and one listener, so each window attaches its own. The stream ends with its listener, or the engine would count a closed window as attached; the next listener starts with `up` and `hello`.

## Replacing it

1. Only the version in `packages/engine/package.json` counts, and only a strictly newer engine replaces another. It asks the older one itself, every two seconds, with `retire` and `idle`; the older one stays until nothing runs and no message is about to go out. `now`, for an explicit update or restart, ends running turns.
2. From its answer on, the leaving engine refuses commands with `offline`. It lets started answers out for a few seconds, writes `handover.json`, closes its files, removes `endpoint.json` and releases the lock, in that order. A write after the lock is gone would undo what the next engine has written, so a closed file refuses it.
3. `handover.json` names the leaving engine and lasts 15 seconds. Only a starter that asked this engine to leave, or was started with `after` and its nonce, may pass. Whoever ends an engine with `now` to start another passes `after`.
4. A change here runs `packages/engine/src/start.test.ts`, which races real processes for a folder and kills one before every change to it.

## Local startup and pairing

- `startLocalEngine` creates each backend separately after the lock is won. `Projects` groups only a worktree with a reciprocal Git pointer. Access still follows the actual conversation folder.
- `config.json` opts the local service into supervision. `off` also refuses upgrades until an explicit `engine on`. A service stop talks only to a non-desktop owner, once. Reset archives known engine data under the lock and leaves native history and all 3.x pairings alone.
- An upgrade has a separate token and only two paths. The controller takes its grant and fingerprint from the local runtime. The phone supplies version, key, kind and name. Never add project, scope, session mappings or write fields to its request. A supported coding Bridge adds its local index on the computer side. Follow the [rules for replacement](../../packages/engine/docs/rules/link.md#what-a-device-may-do) before advertising the saved connection on the link.
