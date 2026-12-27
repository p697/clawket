# The hub

Read this before changing how the engine lists, opens, sends or delivers. The contract is [`docs/4.0/unified-architecture.md`](../../../../docs/4.0/unified-architecture.md); receipts and the queue themselves are in [`AGENTS.md`](../../AGENTS.md#messages).

| In `src` | Holds |
|---|---|
| `coding`, `claude`, `codex` | Claude Code and Codex through the public [runtime hooks](../../../../docs/4.0/unified-architecture.md#what-the-engine-uses-from-bridge-runtime) |
| `backend.ts` | What an Agent has to offer the hub. `test/fake-backend.ts` plays one |
| `hub.ts` | Puts the parts together; the one entry for commands (`ask`) and listeners (`attach`) |
| `lane.ts`, `list.ts`, `verdicts.ts` | The rows of one Agent, all of them as the inbox, and whose turn it is |
| `pages.ts`, `conv.ts`, `runs.ts`, `asks.ts` | Histories, open conversations, runs and requests |
| `route.ts`, `post.ts`, `send.ts` | Where a message goes, the one way to an Agent, and the commands that use it |
| `deliver.ts`, `accepted.ts` | Messages that wait, and those the Agent has but its history does not show yet |
| `clients.ts`, `audience.ts` | Windows and devices, and what each is told |
| `rounds.ts`, `ear.ts` | What happens by itself: passes, reading ahead, sleep; what Agents tell |
| `settings.ts` | The commands about models, permissions, names and marks |
| `library.ts`, `find.ts` | Local archive and removal, guarded reset, scoped search |
| `shelf.ts`, `local-shelf.ts` | What the hub asks about files, and the files of this computer |
| `uploads.ts`, `thumbs.ts` | What devices send, and small pictures |
| `secret-paths.ts`, `mentions.ts`, `dimensions.ts` | Files that stay here, the ones a text names, how large a picture is |

## Agents

1. The hub never asks which product a `Backend` is. What one can do is which optional members it has. The one difference in behavior is `sendsWhenFree`.
2. The members of `Backend` are in two groups. The first reads files and memory and may be called at any time. The second contacts the Agent and is called only as the direct result of what a user did, once each time. Lists, opening, following, reading ahead, reconnecting and quota never touch the second group; `hub.test.ts` runs an hour of them and expects no contact. Reading ahead passes `quiet`, so that it does not count as opened. `check` goes through at most once in five minutes.
3. Every call to an Agent has a time limit, and each Agent has a lane of its own. A list that is late still comes in; one that fails leaves the old rows. A row disappears only when a whole list lacks it. A history that does not come is given up, so that the next one who opens it asks again.
4. The log gets codes and names of errors, never what anybody wrote.
5. A request ends with the run that asked, unless its Agent told it with `lasts`: then only `settled` or its own time ends it. The same request told again is no news.
6. Work that nobody waits for goes through `aside`, never through a bare `void`: an error that nobody catches ends the process and the runs of every Agent.

## Sending

1. `Post.hand` is the only caller of `send`, `steer` and `enqueue`. It asks again who holds the conversation, decides the route, marks the receipt and hands over, with nothing in between. It does not ask where the hub knows by itself that the message has to wait.
2. Messages of one conversation go one after the other. The next one waits for the checks of the one before, however long they take, so each check has its own limit. A new message never overtakes one that waits.
3. What the last list says about the holder can be old. Only the answer to `stand` refuses a message, and it goes into the row, where no list begun before it overwrites it. The one exception is an Agent with `sendsWhenFree: false`, which is not asked unless the user or the end of Clawket's own turn is the cause.
4. `Deliver.finished` comes before anything that publishes the end of a run. Every change of the list looks after waiting messages, and from then on one counts as merely free: a message for a careful Agent would be held, and one after a failed turn would go out.
5. A waiting message goes out after a turn that ended well. After a stop, an error or a lost Agent it is held for the user. With `sendsWhenFree: false` the turn has to be Clawket's own as well.
6. When a message fails, the ones behind it are held, because they were written to follow it.
7. A message whose sender may no longer send is held and shown only to the owner, who can release or drop it.
8. A delivery that finds the conversation taken at its last check throws `NotNow` before `mark()`. The message goes on waiting and nothing is held.

## Devices

1. The hub says everything to everybody, and says where a conversation, a project or a file is. What a receiver may see and do is decided in front of it, by [`may`](link.md#what-a-device-may-do) in its `Gate`. The hub itself asks `covers` only where it would otherwise count or cut before the gate can look: windows of the list, counts and projects. A new command joins `ASKED` in `device.test.ts`, which fails without it.
2. A conversation is in no list right after a start. The gate then waits for the first one instead of calling it gone, and only for an Agent that the device knows about. For a project it waits for the lists of all Agents, and never lets out whether one outside the scope is there. As long as nobody can tell, `fate` says `started`: a page offers to send again what is `unknown`.
3. Each window attaches its own client with one view. A view lasts 20 seconds without a sign of life from its page. Nobody is in front before saying so, neither at the hub nor at the gate nor in the channel.
4. A cut for display, such as the 60 newest projects or the window of the list, never decides what a command may name. Whoever no longer sees a conversation hears `gone` for it, also when so many change that one `items` goes out.

## What a file needs to be read

1. A file has a `ref` only because a conversation names it, and every read asks the gate about that conversation again. There is no way to ask for a path.
2. `isSecret` is asked about the path as it is named and as the system resolves it, when it gets its `ref` and again when it is opened, and what is opened is a plain file. A new Agent adds its login files there.
3. A `ref` stands for one version of a file. A file that changed since then answers `file.changed`, so nobody gets half of each.
4. An upload belongs to the device that sent it and lives for a day, or as long as a waiting message names it.


## Claude Code and Codex

Read the [account rules](../../../../docs/4.0/unified-architecture.md#13-claude-code) and the [Claude Code](../../../bridge-runtime/docs/rules/claude-pi-deepseek.md#claude-hooks-for-the-40-engine) and [Codex](../../../bridge-runtime/docs/rules/codex.md#codex-hooks-for-the-40-engine) hooks first.

1. `engineSessions()` is a strict scan. A Codex scan also needs the archive. If either fails, keep the previous list. When `Page.incomplete` is set, show the messages that are available and a note, skip the cache and never count an unseen prompt as lost from that page.
2. Claude Code starts with file reads only. Only a tap checks the login or reads the model list. A model choice is stored until the next message. A holder is checked again before dispatch. A user's tap on the official link may release our own idle process, never somebody else's.
3. A Codex message to the official queue needs its own receipt. A missing receipt, a dispatch error and a recorded prompt without a native acknowledgment never establish that a message can be sent again. A running turn can take guidance only with its own turn ID.
4. `Requests` scopes each ID to one Agent and checks the session on every answer. Show the whole warning and call arguments of a Codex tool. Only the runtime can interpret a decision or extend it to the conversation.

## Local Agent adapters

- Hermes checks the loopback API identity before sending a key. Never follow a redirect with credentials or replace a gateway that answered. Reconnect a running request by its saved id. Never replay its input. A new standing conversation may briefly return HTTP 404 `session_not_found` after the first run starts. Show an empty latest page only for that run until a catalog entry or a valid history appears. Never apply this to a Bridge alias.
- A transient Hermes catalog read failure allows one early check on the next seat refresh. Verify the loopback service and its capabilities again without starting a gateway. Only a complete catalog restores that opportunity. Keep the usual one-minute check for repeated failures, denied access, old versions and missing installations.
- Pi reads the active branch of the native transcript. Before a write, check the folder and its terminal owner, then keep the shared owner lock through RPC shutdown. A draft yields to native history when its first turn appears.
- DeepSeek Harness uses the public ACP service and its own ownership rules. The provider and model together identify a choice.
- OpenClaw marks the member selected by the Gateway default id. Neither the first item nor the visible name identifies the default.

## Assistant identity across upgrades

A standing conversation and a default assistant are separate. For OpenClaw, the configured default id identifies one member and the configured main key identifies one conversation per member. For Hermes both names are `main`. Restore the public 3.x keys from the current Bridge session index before folding compressed histories. A replaced or deleted backing id can remain in native history and must never inherit access to a new standing conversation.


## Permissions and conversations

- Opening Codex permissions takes a writer. Require the current project grant, a free conversation and an available preset. Check the grant again immediately before writing. A timed-out preset read must never dispatch. Keep a restored guard or an unverified change blocking sends until the requested mode is confirmed by both the write and a fresh selection read. Publish the changed route immediately.
- Archive and removal are local to this computer and sync to its devices. Readers may list archives. Require a writable row for changes. Neither invokes an Agent's delete or archive method. Keep standing conversations, schedules, children and Agent archives out of these actions. Do not strand a request, an active run or an unsettled message. An archived row returns when the user has to answer. A removed row returns after new activity. State v2 keeps the v1 fields and records the activity through which the row stays hidden.
- Reset needs the backend hook, the seat and the row. The OpenClaw Gateway must advertise `sessions.reset`. Refuse uncertain or busy ownership and invalidate stale history on success.
- Search only in scope, before and after a read. Use the same literal matching and visible text as the clients. Use at most 200 conversations at a time, cached pages and the Gateway index, with a three-second budget. No history is opened to satisfy a search. Return partial results when the index is absent or slow.
