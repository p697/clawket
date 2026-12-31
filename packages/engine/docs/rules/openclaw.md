# OpenClaw

Read this before changing `src/openclaw`. What a backend owes the hub is in [`hub.md`](hub.md) and `src/backend.ts`; frames, histories, sessions and requests of a Gateway are read by the `openclaw-*` and `gateway-*` modules of [`packages/inbox`](../../../inbox/AGENTS.md), which the phone uses too. Never write a second reader here.

| In `src/openclaw` | Holds |
|---|---|
| `backend.ts` | The `Backend`: what is known, and the order in which it is read |
| `wire.ts`, `device.ts`, `local.ts` | The connection, the key of the engine's own device, and where the Gateway of this computer is |
| `sessions.ts`, `rows.ts`, `jobs.ts`, `seat.ts` | The whole list, one row for each conversation, schedules that failed, and what the seat says |
| `runs.ts`, `asks.ts` | Runs and requests, from frames |
| `archive.ts`, `history.ts`, `previous.ts` | Pages of a history, also from before a reset |
| `letters.ts` | What goes to a conversation, and whether it is there |
| `models.ts`, `choices.ts`, `search.ts`, `files.ts` | Models, search and attachments |

## The Gateway

1. It belongs to the user. The engine neither starts nor changes it, reads its settings anew for each try and connects only to a loopback address. With TLS it accepts the one certificate that OpenClaw's own settings lead to, and without a known one it does not connect. `hasCertificate` compares it, also before a file is fetched by its address.
2. The engine is a device of its own with one key in `openclaw/device.json`. It never approves a device, itself included: `denied` tells the user what to do, and other devices that wait are counted in the tip.
3. Older Gateways refuse parameters they do not know. Ask `wire.has` for a method, and step back on `INVALID_REQUEST` for a parameter, as `sessions.ts` does.
4. `Wire.request` tells four errors apart. `NotSent` and a `GatewayError` prove that nothing was done, except `UNAVAILABLE`, which can come from the middle of the work; `Lost` and `NoAnswer` prove nothing. `refusal` in `letters.ts` is the one place that turns them into `Refused`.
5. What a history says about runs is read by `activityOf` alone: `sessionInfo` first, and `inFlightRun` leaves out what other programs began. An older Gateway says nothing, in histories or lists. Then nobody knows, which is not the same as no run.
6. No sentence of a Gateway or a model reaches a client or the log: it can name an account. `failure.ts` turns it into a phrase.

## Lists and histories

1. A list is whole or an error. Pages are counted against `totalCount`, because rows move while they are read.
2. A sub-agent is known by `spawnedBy`, its depth or its key. `parentSessionKey` alone says nothing: a Gateway since 2026.10 writes the main conversation there for every new one.
3. Reading never counts as opening. `sessions.messages.subscribe` is not used: every run comes to a connection that called `sessions.subscribe`. Only a page that somebody opened shows a run that is found in a history.
4. A heartbeat is no run, though lists and histories count it as one. What the assistant writes after one, or for a schedule, moves only `updatedAt` of the main conversation, never `lastInteractionAt` or `lastActivityAt`; a change without words moves `updatedAt` too. So the list reads the end of the history once per `updatedAt` and takes the time of the last visible words. Copies that the Gateway notes for a channel (`delivery-mirror`) are no words of their own, but they tell that a channel has rung.
5. A history pages by offset up to the last reset, and from there by the ids in OpenClaw's own index, opened to read. The Gateway decides what each id shows. Without the index (Node 20, another shape) the history ends at the reset.

## Runs and messages

1. The nonce goes along as `idempotencyKey`, which becomes the id of the run and the key of the message in the history. `deliver` is always `false`: an answer to Clawket never goes out to a channel.
2. A lost connection ends no run for 20 seconds, counted anew for each loss. Afterwards the hub is told that nobody knows, and requests are taken back until the next connection. The end of a run that was missed is read from the history, once a list from after its last frame says that it is not active. Where the Gateway says nothing about that, only a complete or stopped reply after the run's own message ends it.
3. A guided message ends with an empty `final` under its own id. That is not the end of a run, unless the message was sent as one.
4. `evidence` denies a message only when it saw the whole history back to its beginning, the Gateway says that no run goes on, and it writes nonces. A message in `pendingInputs` waits for the run before it and is there.
5. A new conversation gets a key made from the nonce, so that a lost answer can be told from one that was never made.
6. A request waits until the Gateway settles it, also after the end of the turn that asked: a command may be allowed for half an hour. So each one is told with `lasts`. That of a sub-agent shows in the conversation that started it.

Tests play a Gateway with `test/fake-gateway.ts`, over a real socket and with invented words. Nothing connects to a real one.
