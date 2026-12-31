# Devices and the ways to this computer

Read this before changing `identity`, `devices`, `permissions`, `pairing`, `gate`, `tunnel`, `lan`, `room`, `http` or `serve` in `packages/engine/src`. The contract is in [`docs/4.0/unified-architecture.md`](../../../../docs/4.0/unified-architecture.md#14-loopback-local-network-and-room), sections 14, 15 and 17. The channel itself is [`packages/link`](../../../link/AGENTS.md), the relay has [rules of its own](../../../../docs/rules/link.md).

## What a device may do

1. `may` in `permissions.ts` is the only decision. A new command or event does not compile until its table has a row, and `permissions.test.ts` needs a row written by hand.
2. Everything between the hub and a receiver passes its `Gate`, in both directions, whatever the hub has filtered before. The gate asks for the rights at each event and each command, and again when a read ends, so a change counts at once and not only for the next connection.
3. A command is checked against everything its parameters name: conversation, Agent, project and source of a copy. One that is allowed must not open a door to another.
4. What is outside the scope and what does not exist get the same answer, `gone`. Never add a different text, a count or an event that tells them apart. What nobody can place counts as outside.
5. A folder is compared as the system resolves it, link by link and name by name. A path that cannot be resolved is outside.
6. Only a client with the owner token is the owner. No field of a device can make it one.
7. A device has one write flag. If merging another automatic upgrade would lose an existing permission or grant a new one to a read-only pairing, return `limited` and leave both paths alone. The original project and rights stay with each replacement in `devices.json` v2. Publish only `agent` and `fp`, and only while the current grant still covers the original one. Keep the 3.x connection visible for v1 replacements whose original rights are unknown.
8. A coding Bridge sends only its own materialized key pairs to the authenticated local join endpoint. An incomplete, oversized, ambiguous, hidden, mismatched or out-of-project index cannot stand in for that connection. Match every entry again on the current list before announcing a replacement. Only that device's rows gain `was` entries, each with the old fingerprint and session key. A retry can add settled conversations but cannot redirect an old key or alter a grant. OpenClaw and Hermes keep their own keys. Bind imported grants to the actual bare loopback origin of the connected socket or local API. Check it before joining and again at read, notification and delivery. A different port or an unknown destination cannot use that grant. Pi's Bridge-private files stay on the original connection.
9. Check `may` for `answer` separately from `send`. Project `Ask.viewOnly` per receiver in conversation reads and both live event shapes. Keep the hub's original asks available to other devices.

## Keys and records

1. The identity is made when the owner first invites a device or turns a way on, and is on disk before anybody hears of it. Every device trusts exactly this key: never make another while a trace of the old one is left. Damaged files are renamed, so at the next start they look missing; `Identity` therefore looks for the renamed ones too.
2. A right that is given is written first and counts then. A right that is taken away counts first and is written then: a full disk must never keep a removed device in.
3. One unreadable entry makes the whole of `devices.json` unreadable, and the last good copy is used. Skipping the entry could bring back a device or widen a scope.
4. Removing a device closes its gates in the same step; its lines end right after, because the answer to `leave` still has to go out. Its key and its 3.x pairings stay remembered until the owner gives it a new code.
5. A code exists as a hash, once, for five minutes. It is used up in the step that stores the device, so it stays good when that fails.

## The two ways

1. Nothing listens and nothing is dialled before the first invitation. `lan` and `away` in `devices.json` are absent until then; an invitation turns on what is absent and never what the owner has turned off.
2. The local listener answers one path and gives an empty 404 for all else, refusals included. It listens on the private addresses one by one, never on all of them. The port is kept, because devices remember it.
3. The relay is told only what it needs to pass frames on, and what it says is a hint. Only a socket that is still the current one may change anything: an engine that connects again is told that its own old socket was replaced.
4. A frozen phone answers no ping. On the local network TCP keep-alive finds a dead one, in the room the relay does. Whoever finds it calls `Line.close`.
5. Every `Desk.request` settles, after two minutes at the latest. Until then it takes one of the 128 places of its device.

## Programs of this computer

1. `turnedAway` decides from the head of a request alone, in one order: `Host`, `Origin`, method, token, kind of body. What a web page can do is refused before the token is looked at, and without the token nobody learns which paths exist. A new route adds nothing to it.
2. Paths are compared as they were sent. Nothing is decoded, no `..` is followed, and a parameter that is not known is refused.
3. Neither the token nor a path of this computer is ever in an address, an answer, an error or the log. A failure of the server itself is a bare 500, which the client reads as an unknown outcome.
4. The owner passes a `Gate` like everybody else: one for all commands and files, and one for each window that listens.
5. The end has one order. Everything new is refused with `offline`, `retire` excepted; answers and messages on their way come out; then the ways close; then the Agents stop; only then does `start.ts` free the folder. A step that fails or hangs holds the next one up for seconds, never for good: each has its limit in `serve.ts`, and `start.ts` waits longer than all of them together. A socket that is turned away is destroyed as soon as the refusal is out, because after an upgrade the server neither counts nor closes it.
6. Bytes go through `answerBytes`, for the desktop app too. Only pictures, sound and films may be drawn; anything else is a file to keep.

## Testing it

`src/serve.test.ts` runs a whole engine with real files, a real client and a paired device. `src/tunnel.test.ts` pairs real devices over a local socket, `tests/compat/engine-link.test.ts` over the real relay code on this computer. No test contacts a relay on the internet. `test/hub.ts` hides nothing from anybody, so what a test does not see was stopped by the gate.

## Upgrading a Bridge

`POST /internal/link/offer` and `POST /internal/link/join` accept only `bridge.token`. The normal owner endpoints never accept that token. The Bridge receives a public address without a code. A retry of the same key and pairing preserves manual rights and consumes no new grant. Ten new joins per Agent per hour are allowed. A remembered removal blocks both the device key and the old pairing. A whole-Agent grant absorbs only its own project grants.

## Notifications

`Visit` already expires a foreground device after 45 seconds without a ping. Only transitions reach the engine. Desktop presence expires after 40 seconds. Neither a registration nor a test notification turns on the relay.

A registration is for one link. Only its own phone or tablet can request it. Only the current key delivers new notices, previous keys can open actions for 24 hours. Removal or opt-out takes away all keys. A retry keeps the exact ciphertext and collapse id. Recheck current rights, the request, the action offered, the registration and the account's visible Agents. Both replies and approvals enter the normal gate with the action id as their durable nonce. No lasting approval on the lock screen. A hidden or shortened body has no buttons. What rings, what merges and how long it lives is in [the contract](../../../../docs/4.0/unified-architecture.md#18-push).

`src/push.test.ts` uses a local receiver, two engine lifetimes and fake delivery. `src/room.test.ts` exercises the actual socket control messages on loopback.
