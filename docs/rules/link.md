# The relay of the 4.0 clients

Read this before changing the area it covers. Paths in backticks are relative to the repository root; links are relative to this file.

`apps/link-worker` connects one computer with its devices when they are not in the same network. Routes, words, numbers and limits are in [the contract](../4.0/unified-architecture.md#the-worker). This file says why the code is as it is and how to run it. It has nothing in common with the 3.x Relay and Registry, which keep [their own rules](relay.md).

## The room is not trusted

The room must stay unable to read or forge what passes through it, also for whoever operates it.

1. Everything that matters is sealed between device and computer. The room moves frames it cannot open. Its own words (`here`, `away`, `bye`, close codes) are hints: no client deletes, stores or repeats anything because of one.
2. A room is named after the hash of the computer's key, so nobody can take the name of another. The proof covers the host the computer dialled, the room and a nonce that is used once. Take the host from the request URL, never from a header or a setting: Cloudflare routes only the configured hosts here.
3. The Worker makes a new request for the room. Nothing a caller sent beside the path reaches it.
4. A room stores two things: when its computer was last there, and how many notifications it may still send. Keys, key ids, device numbers and hashed addresses live only in socket attachments and go with the socket.
5. `apps/link-worker/src/observe.ts` is the only file that writes anything down. It has a fixed list of words and no field for anything else. Errors are caught and counted as `failed` without their text, because the runtime reports an uncaught one, and a parser quotes what it could not read. The live test compares everything written with every room, key, nonce, address and token it used.

## What Cloudflare keeps

1. The words go to a Workers Analytics Engine dataset, which stores what it is given and the time. Never use `console`: beside each stored log line Cloudflare puts the request's URL, which holds the room, and the object id. Workers Logs, invocation logs and traces are off in both templates, and `relayProblems` in `scripts/ci/wrangler-examples.mjs` holds them there.
2. Durable Object metrics keep the id and the name of every object, and nobody can turn them off. So `apps/link-worker/src/names.ts` names a room's object after a hash of the room. The id stays the same for the life of a room: its operator can see when an unnamed room was busy, but not whose it is.
3. The HTTP analytics of the zone keep a sample of requests with path and caller's address on every plan. The path holds the room, so both can stand there side by side. Accepted 2026-12-25: Cloudflare terminates the connection and sees both wherever the room stands, and neither opens a message. Do not export this data (Logpush), and do not call the relay free of traces; a privacy text says that the host sees which address uses which room.
4. The path of a request to Apple holds the phone's token. Metrics count such requests by host only, but a trace would store the path, which is one more reason to keep traces off.
5. No local test sees any of this. Before a real device uses a new Preview or Production relay, use it once with a made-up room, read one data point of each kind back, look into Workers Logs, the object metrics and the zone's analytics, and compare every field with the room, the address and the keys used.

## Who gets into a room

| Who | Rule |
|---|---|
| Computer without proof | Four sockets, 10 s, one attempt for each nonce. A fifth takes the place of the oldest. It says one thing, the proof; anything else closes it |
| The computer | One. The newest proof wins, and devices are not told that the old one left. After 75 s without a ping it counts as away; the room notices when somebody needs it, closes it, and it connects again when it wakes |
| Device the computer has not recognised | Six sockets, 64 KB up in all. A seventh takes the place of the oldest. The 20 s run only while the computer is there, so a phone can wait for one that sleeps |
| Recognised device | 24. One more takes the place of the quietest, which is most likely the socket of a phone that lost its network |
| New socket | 60 a minute for one address in one room, counted by each Cloudflare location. The next one is answered 429. It needs no other object, so a known computer still depends on its room only |
| New room | Ten an hour for each address, counted at the first proof. A known room never depends on that counter |
| Address, phone's token | Hashed with a random salt that is replaced each day; an IPv6 address counts as its /64. It is a counter's name and nothing else |

Unproven and unrecognised sockets have places of their own. Never let them compete with proven or recognised ones.

## What survives a sleep

A room without traffic loses its memory after about ten seconds while its sockets stay. So the socket's attachment (`Tag` in `apps/link-worker/src/sockets.ts`) is the only truth about a socket, budgets included. An attachment holds 16 KB; the largest one, a computer with 256 key ids that all had an action this minute, just fits, and a test proves it.

1. Write the attachment before the frame is passed on or answered. After every `await`, read it again: the socket may have been replaced, closed or timed out.
2. A socket the room closes is marked `gone` first. The runtime still delivers what its other side sends, see below.
3. Memory holds only what may be lost: when the computer was last heard, the actions that wait for an answer, what closed sockets have sent, and which sockets take part. The last is read from the attachments once after each sleep.
4. A new rule needs a test in `apps/link-worker/test/room.test.ts` that calls `wake()` in the middle. `apps/link-worker/test/relay.test.ts` shows a real sleep on the local runtime.

## Closing a connection

When a client initiates a close, retire it once, notify its peer and [reply to the close frame](https://developers.cloudflare.com/durable-objects/best-practices/websockets/) without copying the reason. Never reply to an abnormal disconnect (1006) or overwrite a close the room already sent. Check the client receives a normal close as well as the peer receiving `bye` or `away`, including after hibernation.

## Clients that ignore their close

`close()` only asks. The runtime keeps the connection and delivers its frames until the other side answers, and there is no call that ends one socket. Waiting inside the handler does not slow it down either: the runtime hands over the next frame meanwhile.

1. Nothing that happens for each frame may look at the runtime's own list of sockets. The room keeps the sockets that take part in two sets.
2. Closed sockets have one budget together, as large as that of one device: 64 MB and 1 MB/s.
3. Over that budget, or at 2,000 sockets in all, the room restarts (`ctx.abort`). This cuts off everybody. Clients that behave connect again, the others have to begin anew.

## Budgets and answers

- Each frame costs its bytes and 256 more, so that empty frames run out as well. A frame counts against the device it comes from or goes to. What the computer says to the room itself has its own budget.
- Over a limit means closed, never delayed or dropped: a missing frame would break the sealed stream anyway.

| Close code | Why |
|---|---|
| 1009 | A frame above 65536 bytes |
| 1011 | The room failed |
| 4001, 4003, 4008, 4011, 4012 | See the contract; the names are `ROOM_CLOSE` in `packages/link/src/limits.ts` |

| Answer to an action | Why |
|---|---|
| 200 | The computer's sealed answer |
| 400, 413 | Shorter than a sealed action can be, or above 16 KB |
| 404 | The computer did not register this key id. It never hears of the attempt |
| 429 | Over 10 a minute for the key or 30 for the address. A socket gets it as well, see above |
| 503 | The computer is away, or came back and has not named its keys yet |
| 504 | It got the action and did not answer within 20 s. The outcome is unknown |

Clients: send `ping` as soon as a socket is open. The runtime delivers a close to a socket that never spoke, but does not end the connection, and `ws` reports the close only after its own 30 s.

## Notifications

`apps/link-worker/src/push.ts` decides, `notice.ts` reads, `apns.ts` and `fcm.ts` know Apple and Google. Fields and results are in [the contract](../4.0/unified-architecture.md#18-push).

1. The Worker cannot read a notification and adds no words of its own. In the open stand the token, the key id, the badge, sound or none, two hashes and the lifetime. An iPhone that cannot open the rest shows a phrase the app carries; Android gets data only, because Android itself would draw everything else.
2. Only a proven computer can send, and only for a key id it named. A device, a caller of `act` and an unproven computer have no way to it. The Worker cannot tell whether a key id and a token belong together, so the limit for each token counts over all rooms.
3. Nothing is guessed. A notification with a wrong or missing environment is refused: at the other one of Apple's two hosts it would be lost, and the token taken for dead.
4. The Worker repeats a notification only after a 401 or 403 and a new access, because then it was certainly not delivered. Everything uncertain is `retry` for the computer. An answer that is cut off after its status is not uncertain. `same` is required, because it makes the second one replace the first: at Apple as the collapse id, on Android in the app. Do not use Google's collapse key for it. A phone that is off keeps four of them and loses the rest.
5. `Signer` signs in once for all rooms, one object for each of Apple's two hosts and one for Google. Apple minds a new signature within 20 minutes, so a refused one is renewed only after that. A failed sign-in is remembered as well, or every notification of every room would ask again: as long as Google says but at most 10 minutes, 10 s without a time, a minute when it does not accept the account. A new secret counts at once.
6. `ios` is the host for apps from the store, `sandbox` the one for development builds, `android` Google. Without the secrets of one the Worker offers nothing for it in `ok` and health, answers `refused` and asks nobody. The rest of the relay does not depend on them, so a build without Apple or Firebase works.
7. `APNS_HOST`, `FCM_HOST` and `OAUTH_HOST` name a test's own servers. They count only when the computer dialled the relay on loopback. A setting left behind in Production changes nothing.

| Counted | Why |
|---|---|
| `ios.sent`, `ios.gone`, `ios.retry`, `ios.refused`, the same with `android` | What Apple or Google made of it |
| `ios.denied`, `android.denied` | They do not accept this relay's own key. Look at the secrets, the team and the app id |
| `push.bad` | Not whole, for a platform without secrets, or for a key id the computer did not name |
| `push.early`, `push.limited` | Before the first `keys`; over the limit of the room or the token |

A wrong `APNS_TOPIC` looks like dead phones: Apple answers that the token is for another app, and every computer drops its registration until the phone connects again. After a change of secrets send one test to a real phone before anybody else uses the relay. A computer learns what the relay can deliver when it connects: one that was connected before keeps answering `notify.tryNoService` until its next connection.

## Running the 4.0 relay

- `npm run link-worker:dev` runs the committed template on `127.0.0.1:8787`. `npm run link-worker:dry-run` builds both templates and uploads nothing.
- Real hosts and account ids belong in `apps/link-worker/wrangler.local.toml` and `wrangler.preview.local.toml`, which git ignores. `npm run check:wrangler` fails on a real id, host, team or app id in any committed Wrangler file, and on a 4.0 template that lets Cloudflare store requests, answers on workers.dev or lacks the counters, the limit for new sockets or the `Signer`.
- Git ignores the files a deploy really uses, so both deploy commands put the selected one through the same check and stop before anything runs. After a change of a template, bring the local files up to date by hand.
- The account must have Analytics Engine turned on once. Production and Preview need a dataset and a `namespace_id` of their own; with a shared one they would count together.
- `npm run link-worker:deploy:preview` and `npm run link-worker:deploy` run the v1 replay first. The [Release Authorization Rule](../../AGENTS.md#release-authorization-rule) decides who may run which. Preview has its own Worker name, and with it its own rooms and secrets.
- Secrets go in with `wrangler secret put` from standard input, never as an argument or in a file: `APNS_KEY` (the whole `.p8` file) and `APNS_KEY_ID` for apps from the store, `APNS_SANDBOX_KEY` and `APNS_SANDBOX_KEY_ID` for development builds, `APNS_TEAM`, and `FCM_SERVICE_ACCOUNT` (the whole JSON file; the account needs only the right to send messages). `APNS_TOPIC` is a setting in the local Wrangler file: the bundle identifier of the one iPhone app this relay notifies. On Preview that is the QA app, `com.p697.clawket.qa`, so that a test never replaces the store app. Preview has keys of its own.
- `wrangler dev` speaks no HTTP/2 to other hosts, which Apple requires. Whether Apple is reached shows only on a deployed relay.
- `wrangler tail` shows live request URLs, and a URL holds the room. Do not save its output, and read the counted words in the dataset instead.
- On each host, Preview and Production, exempt only the four HTTPS routes in the Worker contract from Super Bot Fight Mode. Without it every engine and phone gets the zone's 403 page. Match the exact host, no query, the method, the room path prefix and length, and a WebSocket upgrade on the two socket routes. The Worker checks the room alphabet. Keep match logging off, managed rules and rate limiting on. Verify a request outside the exception is still checked.
- Every deploy and rollback ends all sockets, and clients connect again. A rollback cannot go behind the migration that created the classes. Losing a room's storage costs it nothing but its place in the counter of new rooms, and gives it a full allowance of notifications again.

## Known limits of the room

- Somebody who knows a room's name, such as a removed device, can disturb it but read nothing. Sockets opened again and again can push out a computer that is just proving itself. Closed sockets that pile up or go on sending make the room restart, which costs a connected computer and its devices a reconnect each time: one address needs half an hour for the 2,000 sockets, or 64 MB of traffic. A new name needs a new key of the computer.
- The runtime does not say how much is still waiting for a slow phone. Up to a whole budget can sit in the room's memory for each device, so the engine paces large bodies in ranges.
- Somebody who has a phone's token, such as a computer it was once linked with, can show the fallback phrase on it up to 30 times a minute, and use up that phone's limit. Nothing of it can be opened. It ends when the phone gets a new token.
- When the answer to a notification is lost, the computer sends it again. On an iPhone the second one replaces the first but may alert again.
