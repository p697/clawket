# Live connections and the butler

Owner decision 2026-12-14: Clawket puts every Agent on every computer in one place. The 3.0 rule "connect only the active connection" (`../3.0/00-decisions.md` §3) is overturned for the phone. Remote push and a Relay-side activity summary remain out of scope.

Superseded for 4.0 by [`unified-client.md`](unified-client.md) decision 10 and [`unified-architecture.md`](unified-architecture.md#18-push): push over the encrypted channel, with text by default. Everything here stays valid for 3.x connections and the 3.x interface.

## What the phone holds open

One connection is in use. It is the only adapter that screens can reach, send through, recover or show errors for. Nothing about it changes.

Every other connection the account may use stays live beside it as a watcher while the app is in the foreground. A watcher connects, lists Agents and sessions, and listens for session and run events. Its data reaches the home screen as `source: 'watch'`: unread, requests, work in progress and the live dot are as current as the connection in use.

Opening a watched connection swaps roles. The watcher's adapter becomes the connection in use in the same tick, and the previous one becomes a watcher. No socket is closed or opened, so there is no connecting state to wait through. The socket taken over is probed at once behind the switch, so one that died quietly enters the usual recovery before the first message. A connection that is not live when opened connects as before, and an explicit Reconnect always opens a new handshake.

## Opening an Agent while its profile loads

The phone can open a conversation as soon as the connection, Agent list and session catalog allow it. A slow name or avatar cannot delay any Agent's entry. OpenClaw first shows the names and icons supplied with its list. Details from `agent.identity.get` take precedence when they arrive. They may change the name, emoji or avatar only, leaving routes, access, activity, unread counts and the catalog's save time intact.

Opening a chat and polling on the same connection share in-flight profile reads. They can reuse a successful result for up to 60 seconds while still reading the current list. A changed list entry, a profile edit, switching to a watched computer, reconnecting or pulling to refresh requests fresh details. Chat uses the latest default Agent and main session from that same connection, even if a poll changes only the route while a profile is loading. A missing profile falls back to the list and is eligible for another lookup on the next read. Removed Agents and retired connections cannot supply labels to a new list.

- Phone — done for OpenClaw. Hermes and the other adapters already supply their own labels with their lists.
- Desktop — done. The catalog reads the Agent and session lists concurrently and has no separate wait for each profile.
- Web — done through the desktop catalog within the signed-in or guest access scope.

## Sending on a local network

A phone on a private network can still reach the selected computer when the OS cannot validate public internet access. If the phone reports a connected interface and the adapter is ready, check that adapter through the existing bounded preflight before sending. Recent activity alone cannot pass this check. Keep the message for review when there is no network path, the adapter is unavailable or the check fails. Switching connections invalidates the result. Restoring the network never resends a held message.

- Phone — done for manual sends and queued messages. The check uses the active connection only.
- Desktop — not applicable. It checks its link to the desktop service without this phone network signal.
- Web — not applicable. Browser offline and access revocation still close the current session. Read-only guests cannot send.

## Limits

| Rule | Value |
| --- | --- |
| Watched connections | at most 4, most recently used or reached first; the connection just left stays |
| Opening at once | 2 |
| Eligible | named by the app from the entitlement, not paused, reached before on this device or just imported by Pro desktop sync (OpenClaw still requires first interactive connection) |
| First watcher | only after the connection in use has finished starting |
| Failed watcher | quiet; retried after 30 seconds, doubling to 5 minutes |
| Needs the user (pairing, authentication) | never retried until the user opens that connection, through later switches and reconnects; a connection left in that state is not watched |
| Live watcher whose list fails | probed; kept if it answers, otherwise closed and retried on the schedule above |
| Network change | each watcher is probed; one that no longer answers is replaced |
| Dropped watcher | 20 seconds to recover, then closed and retried on the schedule above |
| Background | sockets kept 30 seconds, then closed; a short trip probes each on return, a long one reopens them |

A phone that has never reached a connection does not watch it, so a watcher cannot raise a first pairing request on a computer. The Relay admits 120 connects per address per minute; the retry floor keeps a broken watcher far below it.

## Safety

- A watcher is read-only. It is never returned by `getAdapter`, so no screen can send, approve, stop or change settings through it. The test suite records every call a watcher makes and fails on any write.
- A watcher reports nothing: no connection telemetry, no error banner, no recovery state. Funnel numbers keep meaning "the connection the user opened".
- Each connection keeps its own credentials, cache, unread watermarks and capability flags. A request on a watched computer is shown only if that computer's backend supports it.
- Losing access, pausing, removing or editing a connection closes its watcher at once. Subscription re-checks keep the last answer instead of dropping watchers.
- The default is no watchers. A client that never names watchable connections behaves exactly as 3.x did. Bridges, Relays and older apps see one socket per connection per phone, as before.

## Writing for the 4.0 client

The 4.0 client treats every connection as a source that can take a command at any time, while this phone still writes through one adapter. [`unified-architecture.md` §8](unified-architecture.md#8-3x-connections-on-the-phone) is the contract; this is how the phone keeps it.

`coordinator.observe` hands a source every update of its adapter, in use or watched, after the coordinator has applied it. It opens, reads and sends nothing. `generation` rises with every new adapter and every lost socket, and stays the same when an adapter only changes roles.

`SourceBroker` (`apps/mobile/src/inbox-source/broker.ts`) decides which connection is in use while the 4.0 client runs. All 3.x sources share one.

| Who acts | What it may do |
| --- | --- |
| The user opens a conversation or a native page | Put the connection into use as opening it does today: connect it, or take over its live watcher, read its list and check its socket |
| The user stops, answers, sends or asks for anything else | Swap in a socket that is already open and send that one request. Connect only what is closed |
| Nobody: a waiting message that goes out by itself, a restored page, the way back to the conversation on screen | Swap two sockets that are already open. What cannot be done this way waits |

In a swap the coordinator connects, lists and checks nothing, and the funnel counts nothing. That keeps Claude Code still: each connect, list and health check starts its program on the computer, and only the user's opening may cause that. It holds for every backend. A network change is still followed by the one check of every open socket that 3.x makes.

- One turn at a time: stop and answer, then other commands, then the conversation the user has just opened, then waiting messages.
- A command waits at most 15 seconds in line, 10 for its connection, 30 for its answer: together less than the 60 after which the page calls the outcome unknown. One that has not started by then is refused and never runs later. A waiting message has no limit in line, because its queue still holds it.
- Before a turn starts, the connection's standing, its adapter, its generation and the caller's own check are read in the same tick. Paused, locked, removed or waiting for the user is refused, and the connection stays as it is.
- An operation reads `loan.adapter` anew for every request and never keeps it across an `await`. Reading it throws once that adapter is not the one in use, its time has run out or the operation has said that its last request is out, so nothing is sent and a watcher still never writes. It is the adapter itself, not a wrapper: `ManualSessions`, `resetSessionHistory`, the queue and connection recovery keep state by its identity and share it with the native Thread.
- When the last request is out and the adapter can stay as a watcher, the next turn begins, and that watcher keeps its place until the answer comes.
- A connection a message waits for keeps its open socket when more are usable than can be watched, as far as there is room. A closed one is not opened for it.
- A native page keeps its connection in use. Waiting messages for others stay where they are; a command of the user runs, then activation returns to the page.
- If native code puts another connection into use, such as one being paired, the broker leaves it there until the user opens something else or sends a command. A waiting message comes only after that connection is ready or has been given up, and then activation returns to it. Nothing swaps between the user's choice, or a reconnect, and its adapter.

Before the first source creates the broker, the phone's OpenClaw node connection must follow the connection the user chose. Today `useNodeSidecar` follows the one in use, so every swap would close the node socket, cut off a running node request and register the phone as a node of the other computer for that moment.

- Phone — the coordinator, the broker and the sources (host, list, conversations, live runs, requests, sending, the queue, stopping and answering) are done and tested without a device. Nothing in the released interface creates a source, so nothing changes for 3.x. Managing and files follow.
- Desktop and web — not applicable. They reach a computer through its engine, not through this phone's connections.

## The butler, tier 1

The Companion reports what all connected computers are doing. It needs no model and never acts.

| Mood | Meaning | Order |
| --- | --- | --- |
| waiting | an approval or question waits for the user | first |
| trouble | an Agent failed or a scheduled task failed | second |
| working | a run is in progress | third |
| quiet | nothing to report | no line |

It says at most two things in one short sentence, names the Agent when there is one, and counts from two. Tapping opens the single conversation or the matching list.

- Phone: the home header cat holds the mood as a still pose, and the request row is the report (`apps/mobile/src/screens/Roster/butler.ts`).
- Desktop: the menu-bar cat, the home status line and system notifications are specified in `desktop-web.md`.

Notifications never carry message text, prompts, paths or identifiers.

## Not done

- Remote push when the app is closed. It needs APNs and FCM credentials, a native build and a production deployment, all of which are owner decisions (`HT-PUSH-1214`).
- Tier 2 (the cat summarises) and tier 3 (the cat acts for the user).
- A device check on real networks. Tests cover the coordinator and screens; see `HT-LIVE-1214`.
