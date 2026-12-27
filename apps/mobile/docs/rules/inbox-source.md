# 3.x connections as 4.0 sources

The contract is [`unified-architecture.md` §8](../../../../docs/4.0/unified-architecture.md#8-3x-connections-on-the-phone) and [§13](../../../../docs/4.0/unified-architecture.md#13-claude-code). Nothing in the released interface creates `PhoneSources` yet, so 3.x behaves as before. Read [Writing for the 4.0 client](../../../../docs/4.0/live-connections.md#writing-for-the-40-client) before touching the broker.

`src/inbox-source` has no React and no native import of its own. It is tested in Node with stand-in adapters (`__fixtures__/sources.ts`, over the harness of the coordinator).

| Module | Owns |
|---|---|
| `index.ts` | One `PhoneSource` per saved connection, the shared broker, and which connection the conversation on screen belongs to |
| `PhoneSource.ts` | Up and down, the front and the background, where each update goes |
| `publisher.ts` | `hello`, and when the page hears of a changed row or host |
| `connection.ts`, `cut-off.ts`, `ours.ts` | What the coordinator knows of the connection, what fell off the end of its list, and what this phone made and removed before the list says so. They ask no computer for anything |
| `listing.ts`, `items.ts`, `list.ts`, `outcomes.ts` | The rows, what this phone adds to them, and what the page is told of a change |
| `conversations.ts` | Which conversation is on screen, and when the page is told `conv`, `live`, `asks` and `done` |
| `drawing.ts`, `conv-parts.ts` | What is in a `conv` |
| `conversation.ts` | When the conversation on screen is read |
| `transcript.ts` | Its messages: pages of the backend, then what only this phone still has, behind one opaque cursor |
| `live.ts` | The runs as this phone hears them, over the shared `run-reducer.ts` |
| `asks.ts` | Open questions and approvals, whose row shows them, and when they end |
| `rows.ts`, `route.ts` | From a key of the page to its row, its run and the shared `routeOf` |
| `writing.ts` | Builds what follows and hears every update for it. `report.ts` names the analytics events |
| `post.ts` | The only place that calls `prompt`, `steer` and `queuePrompt`, and that claims a conversation |
| `send.ts` | `send`, `unqueue`, `forget`, `fate`, and an app that quits before a hand-over |
| `queue-runner.ts`, `queue.ts` | `release`, what waits and what is held, over `chat/messageQueue.ts` |
| `create.ts` | `create`: a conversation, its settings and its first message |
| `letter.ts`, `until.ts` | One message as the user wrote it, and waiting for something the connection will tell. `send.ts` and `create.ts` share them |
| `stop.ts`, `answer.ts` | `stop`, `answer` |
| `manage.ts` | `rename`, `archive`, `remove`, `reset`, `mark`, `projects` |
| `models.ts` | `models`, `model`, and whether anybody can tell the settings of a conversation |
| `find.ts` | `find`, in the titles and the messages this phone has |
| `taken.ts`, `accepted.ts` | A conversation a message has just gone to, and which row of the history is which message |
| `refusals.ts` | From what an adapter throws to a phrase. The sentences themselves are in `packages/agent-protocol/src`: `send-refusal.ts` for a message, a run and an answer, `change-refusal.ts` for everything else |

Rules shared with the 3.x screens live in one module that both import: `chat/inbox-rows.ts` (which sessions are rows, titles, whether one takes a message), `chat/adapterUpdates.ts` (from an adapter's update to what the Thread shows), the recovery times in `chat/constants.ts`, `connection/runtime-settings-status.ts` (whether anybody can tell the settings), `chat/text-matches.ts` (which line of a message was found), and `packages/inbox` for the rest. Never write one of them a second time here. Only the adapter knows what its backend calls a sub-agent (`SessionDescriptor.subAgent`); a `parentSessionKey` is no sign of one.

## Page and phone

The 4.0 shell uses `src/client/source-host.ts` for the whole mounted lifetime of the inbox. The app services own the connections, and the shell only subscribes. A native Thread or Agent page pins its connection. Refresh access on changes to the roster, subscription, grace period **and** remembered sessions. `native-actions.ts` waits for the native paywall to close or the actual free connection to change before answering. The connection page and the new interface use the same switch operation and cooldown.

`source-session.ts` receives messages after the shell has checked their run. A cached list may start before its source arrives. Remember that start and any opening, but never queue an unanswered command for later delivery. Dropping an ask drops only its answer. A page reset ends all its subscriptions, leaving each source and the send ledger with the phone. Never forward an answer from an old subscription into a new one. Links and the desktop engine use their own transports.

## Reading

- Only the conversation on screen is read from the network: when it is opened, after a gap, after a run, and at most once a second after something no run here told. `ahead` answers from this phone or with `error.notCached`, and touches no adapter.
- A read takes the adapter in use from `SavedConnection.inUse`, not through the broker, so that a slow page never holds up a stop or an answer. Ask again before every request of a page: a watcher never reads history. Writing goes through the broker without exception.
- `claude-code` is sparing, because every read starts Claude on the computer: one read when the user opens the conversation, one after a gap while it is open, one when a run ends. No trailing read, no check of a quiet run, no question about activity. A restored page is not the user's opening. It shows the saved copy, so the shell must pass `view(key, true)` when the user opens a conversation.
- A conversation the user opens may have no row yet. Its connection is opened all the same, and it is read as soon as the row is there, for as long as the page says that it shows it.
- An answer over an older socket is dropped, and so is an older page that arrives after something newer. An update that names a finished run changes nothing, and a second end of it is not told.
- Only `run_finished`, or a history without an active run, ends a run. A Bridge also sends `error` with a run that goes on. Its words are kept as the possible reason, for backends that end the run without one.
- When that last event is lost, a history without a run or a stop refused with `run_over` ends the run as well. The coordinator still has it in `runActivities`, so `LiveRuns` leaves it out until it gives a sign again. A list that says nothing runs is not enough. After a refused guidance the run may still go on.
- After a gap a current list decides whether a conversation is free, so an adapter never lists `hasActiveRun: false` without knowing. `local-model` asks for an empty page of its history first.
- What is missing from a full list of OpenClaw or Hermes is gone only when it is newer than the end of that list. Count every conversation the backend told, not the rows. The list of any other backend is whole, however long. Anything older only fell off: `CutOff` puts it back into `SavedConnection.group`, so it keeps its row, can be opened, and hears its events. Read the group there and nowhere else.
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

## Changing

Making a conversation twice, removing one the user did not point at, and finding words in a locked one are the worst failures here.

- `create` writes the nonce into the ledger, under no conversation, before it asks for one, and moves it there as soon as there is one. A repeat gets the key and what became of the message. When the answer got lost the outcome is `unsure` without a key, for good: nothing looks for the conversation and nothing makes another. A copy that Codex refuses because its index is full counts as lost: released Bridges have made it by then.
- Once the conversation exists the first message is never lost. It is sent, or it is `held` there with the reason, and that includes settings that could not be chosen.
- A new conversation may be opened only when the shell says so, after `ManualSessions.remember`. `create` waits 5 s for that. The shell must call `surround` when the remembered conversations change.
- A row offers what `Item.may` or its `Seat` says. `Rows.may` decides, before and after the wait for the broker. A schedule offers nothing, because many conversations are one row. `copy` is for what came from the computer, or takes no message here.
- `list({ of: 'archived' })` reads current restorable descriptors even on the first open, without starting a session. It filters by backend, permission and activity before paging. Restore checks the row and active loan again.
- Only a live, unlocked row that can call the native delete operation advertises `removeKind: delete`. A cached row never promises deletion.
- `remove` takes along the saved messages, the draft, the pin, the marks and what waits of that key only, and only after the computer said that it is gone. Its row goes at once and comes back when something newer happens there.
- `reset` holds what waits, also when nobody knows whether it was done.
- After a change the list is read again, except for `claude-code`, where that would start Claude.
- `mark` needs no computer. Its `at` is what the page showed, so a newer reply stays unread.
- From the request to an answer that names the settings, nobody can tell them, and then no message goes. Reading them ends that. A provable refusal leaves them as they were. Where one model answers every conversation (`modelPerSession` is false), one lost answer stops all of them, and a read from any of them ends it.
- The list of models of `claude-code` is read only with `open`. A chosen model goes out in `Post.hand`, in the same turn of the broker as the user's message and right before it. If it is refused, or nobody can tell, the message has not been sent, the choice stays, and the message is `held`. Never answer `error.offline` there: the queue would try again by itself, and each time the Bridge would start Claude. It is forgotten when the app closes.
- `find` looks into messages only where the account may open the conversation, and into titles only where it may look. It asks for the level after it has read the saved messages.

For 3.x, the phone resolves a picker handle (`pic`) to its native name, MIME type and bytes before handing a message to the source. Reject unowned handles, page-supplied bytes, oversized messages and link uploads. Recheck that the page and source are still active after reading the bytes. The native queue keeps its own copies. Withdrawing a queued message with files stays unavailable until the page can take ownership of the copies. The shell supplies `send` (preparation and the words for a message with files only) and `report`.


### Conversation permissions

Only offer `permissions` if the active adapter negotiated session permissions. For a write, re-read the exact session and check the active loan, session identity, access, running state and current choices before calling the native operation. A missing answer or a different mode keeps sending blocked until the setting is confirmed. The permission picker never sends a prompt. Both transports use the presets and labels in `packages/inbox/src/permission-modes.ts`. A legacy 3.x response with explicit availability and no list has the same three presets as its native sheet. An explicit empty list offers none.

A cold list without a live connection carries the saved roster time. A standing assistant can have a 3.x Agent pin, a main-session pin, or both. Read either as pinned without rewriting storage. Unpinning that combined row clears only those two flags in one write. The 3.x interface continues to edit its flags independently.
