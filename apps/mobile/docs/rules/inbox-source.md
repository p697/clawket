# 3.x connections as 4.0 sources

The contract is [`unified-architecture.md` §8](../../../../docs/4.0/unified-architecture.md#8-3x-connections-on-the-phone) and [§13](../../../../docs/4.0/unified-architecture.md#13-claude-code). Nothing in the released interface creates `PhoneSources` yet, so 3.x behaves as before. Read [Writing for the 4.0 client](../../../../docs/4.0/live-connections.md#writing-for-the-40-client) before touching the broker.

`src/inbox-source` has no React and no native import of its own. It is tested in Node with stand-in adapters (`__fixtures__/sources.ts`, over the harness of the coordinator).

| Module | Owns |
|---|---|
| `index.ts` | One `PhoneSource` per saved connection, the shared broker, and which connection the conversation on screen belongs to |
| `PhoneSource.ts` | Up and down, the front and the background, where each update goes |
| `publisher.ts` | `hello`, and when the page hears of a changed row or host |
| `connection.ts`, `cut-off.ts` | What the coordinator knows of the connection, and what fell off the end of its list. They ask no computer for anything |
| `listing.ts`, `items.ts`, `list.ts`, `outcomes.ts` | The rows, what this phone adds to them, and what the page is told of a change |
| `conversations.ts` | Which conversation is on screen, and when the page is told `conv`, `live`, `asks` and `done` |
| `drawing.ts`, `conv-parts.ts` | What is in a `conv` |
| `conversation.ts` | When the conversation on screen is read |
| `transcript.ts` | Its messages: pages of the backend, then what only this phone still has, behind one opaque cursor |
| `live.ts` | The runs as this phone hears them, over the shared `run-reducer.ts` |
| `asks.ts`, `ask-shapes.ts` | Open questions and approvals, whose row shows them, and when they end |
| `rows.ts`, `route.ts` | From a key of the page to its row, its run and the shared `routeOf` |
| `writing.ts` | Builds what follows and hears every update for it. `report.ts` names the analytics events |
| `post.ts` | The only place that calls `prompt`, `steer` and `queuePrompt`, and that claims a conversation |
| `send.ts` | `send`, `unqueue`, `forget`, `fate`, and an app that quits before a hand-over |
| `queue-runner.ts`, `queue.ts` | `release`, what waits and what is held, over `chat/messageQueue.ts` |
| `stop.ts`, `answer.ts` | `stop`, `answer` |
| `taken.ts`, `accepted.ts` | A conversation a message has just gone to, and which row of the history is which message |
| `refusals.ts` | From what an adapter throws to a phrase. The sentences themselves are in `packages/agent-protocol/src/send-refusal.ts` |

Rules shared with the 3.x screens live in one module that both import: `chat/inbox-rows.ts` (which sessions are rows, titles, whether one takes a message), `chat/adapterUpdates.ts` (from an adapter's update to what the Thread shows), the recovery times in `chat/constants.ts`, and `packages/inbox` for the rest. Never write one of them a second time here. Only the adapter knows what its backend calls a sub-agent (`SessionDescriptor.subAgent`); a `parentSessionKey` is no sign of one.

## Reading

- Only the conversation on screen is read from the network: when it is opened, after a gap, after a run, and at most once a second after something no run here told. `ahead` answers from this phone or with `error.notCached`, and touches no adapter.
- A read takes the adapter in use from `SavedConnection.inUse`, not through the broker, so that a slow page never holds up a stop or an answer. Ask again before every request of a page: a watcher never reads history. Writing goes through the broker without exception.
- `claude-code` is sparing, because every read starts Claude on the computer: one read when the user opens the conversation, one after a gap while it is open, one when a run ends. No trailing read, no check of a quiet run, no question about activity. A restored page is not the user's opening. It shows the saved copy, so the shell must pass `view(key, 'user')` when the user opens a conversation.
- A conversation the user opens may have no row yet. Its connection is opened all the same, and it is read as soon as the row is there, for as long as the page says that it shows it.
- An answer over an older socket is dropped, and so is an older page that arrives after something newer. An update that names a finished run changes nothing, and a second end of it is not told.
- Only `run_finished`, or a history without an active run, ends a run. A Bridge also sends `error` with a run that goes on. Its words are kept as the possible reason, for backends that end the run without one.
- When that last event is lost, a history without a run or a stop refused with `run_over` ends the run as well. The coordinator still has it in `runActivities`, so `LiveRuns` leaves it out until it gives a sign again. A list that says nothing runs is not enough. After a refused guidance the run may still go on.
- After a gap a current list decides whether a conversation is free, so an adapter never lists `hasActiveRun: false` without knowing. `local-model` asks for an empty page of its history first.
- What is missing from a full list of OpenClaw or Hermes is gone only when it is newer than the end of that list. Count every conversation the backend told, not the rows. Anything older only fell off: `CutOff` puts it back into `SavedConnection.group`, so it keeps its row, can be opened, and hears its events. Read the group there and nowhere else.
- A page that says less than what is known, such as a history pushed without a cursor, is not taken over. It is read again instead.
- The saved copy is the one 3.x keeps. Rows with `sendUncertain` exist only there, so read it before the first write. They are not shown as messages: they reach the page as `unsure`, unless the send ledger knows what became of them.

## Telling

- `hello`, then `conv` of the conversation on screen, then `live`. `live` goes out at most every 60 ms, the list every 250 ms.
- In the background only `done` and `asks` leave the source. A `done` is never told for a run the user stopped, for a silent reply or for a sub-agent.
- A locked row leaves with its title and time only. `preview` leaves with the last two messages, without steps, cursor or `live`.
- The page renews `view` every 8 seconds and loses it after 20. In the background the lease stands still, so that coming back is a gap or nothing.

## Writing

Sending twice and losing a message are the worst failures here. Every test counts `prompt`.

- One nonce is one message: in the queue, in the send ledger and as the `idempotencyKey` on the wire. A repeat of it never sends. It is told what became of the first.
- `Post.put` has no pause between its last look at the route, the ledger and the request. Keep it that way: whatever was true before an `await` is asked again there.
- A command is refused only when the message provably never reached the Agent. When nobody knows, a send answers `unsure`, a stop and an answer `error.uncertain`. An `unsure` message is never sent again. It ends with a user row that has exactly its nonce, or with `forget`. A receipt of the computer (`promptStatus`) only adds `received`.
- One message for each turn. `Taken` keeps a conversation busy from the request until its run is heard, for at most 30 s after the acceptance.
- What waits is held for the user after a stop, a reply that failed or was cancelled, a refusal, an `unsure` send, a hand-over and a restart. A new message releases none of them, and `release` lets out one.
- `claude-code` sends by itself only a message that waited for a turn whose good end this phone heard. A list, a new socket or a clock that says the conversation is free is not enough: then it is held. A stop reads nothing afterwards. The good end is worth nothing once another run or request is seen there or the socket is gone, and it is asked for again when the message leaves the line of the broker, which has no time limit for a delivery.
- A message of the user never becomes guidance unless the page says `as: 'steer'`, and guidance is for the run that was there when it was sent. Afterwards the answer is `error.justFinished`.
- An app is asked to quit only with `agree: 'quit'`, once, and the message goes only after the computer says that the conversation is free. For Claude Code the page offers a copy instead.
- While a native Thread of a conversation is there, it alone sends (`conversation-owner.ts`). It pauses a whole queue, so one held message holds them all for it (`pauseAll`).
- Rows are matched to messages by nonce, and for backends that keep none by order: the first new user row after the last one known at the request. Never compare texts, the same one can be sent twice.
- Only what the user sends or releases marks a conversation as read. The queue also delivers where nobody looks.
- In the background the queue goes on over the socket it knows. After a new one it waits until the app is in front.
- Analytics never get the text of a message or an answer.

The page can only send files whose bytes it has (`data`). `pic` and `upload`, and taking back a message with files, are refused with `error.unsupported` until files follow. The shell that creates the sources must give them `send` (`prepare`, and the words for a message with files only) and `report`.
