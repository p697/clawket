# The hub

Read this before changing how the engine lists, opens, sends or delivers. The contract is [`docs/4.0/unified-architecture.md`](../../../../docs/4.0/unified-architecture.md); receipts and the queue themselves are in [`AGENTS.md`](../../AGENTS.md#messages).

| In `src` | Holds |
|---|---|
| `backend.ts` | What an Agent has to offer the hub. `test/fake-backend.ts` plays one |
| `hub.ts` | Puts the parts together; the one entry for commands (`ask`) and listeners (`attach`) |
| `scope.ts` | What a device may see and do |
| `lane.ts`, `list.ts`, `verdicts.ts` | The rows of one Agent, all of them as the inbox, and whose turn it is |
| `pages.ts`, `conv.ts`, `runs.ts`, `asks.ts` | Histories, open conversations, runs and requests |
| `route.ts`, `post.ts`, `send.ts` | Where a message goes, the one way to an Agent, and the commands that use it |
| `deliver.ts`, `accepted.ts` | Messages that wait, and those the Agent has but its history does not show yet |
| `clients.ts`, `audience.ts` | Windows and devices, and what each is told |
| `rounds.ts`, `ear.ts` | What happens by itself: passes, reading ahead, sleep; what Agents tell |
| `settings.ts`, `shelf.ts` | The commands about models, permissions, names and marks; the interface to files |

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

1. `scope.ts` is the only place that decides what a device sees. Every command and every event goes through it; a new command joins `ASKED` in `scope.test.ts`, which fails without it. What a device may not see does not exist for it: the answer is that of a conversation that is gone, without a word about why.
2. Folders are compared by their real path, name by name. A conversation without a folder belongs to no project.
3. Each window attaches its own client with one view. A view lasts 20 seconds without a sign of life from its page.
