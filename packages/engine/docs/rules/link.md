# Devices and the ways to this computer

Read this before changing `identity`, `devices`, `permissions`, `pairing`, `gate`, `tunnel`, `lan` or `room` in `packages/engine/src`. The contract is in [`docs/4.0/unified-architecture.md`](../../../../docs/4.0/unified-architecture.md#14-loopback-local-network-and-room), sections 14, 15 and 17. The channel itself is [`packages/link`](../../../link/AGENTS.md), the relay has [rules of its own](../../../../docs/rules/link.md).

## What a device may do

1. `may` in `permissions.ts` is the only decision. A new command or event does not compile until its table has a row, and `permissions.test.ts` needs a row written by hand.
2. Everything between the hub and a receiver passes its `Gate`, in both directions, whatever the hub has filtered before. The gate asks for the rights at each event and each command, and again when a read ends, so a change counts at once and not only for the next connection.
3. A command is checked against everything its parameters name: conversation, Agent, project and source of a copy. One that is allowed must not open a door to another.
4. What is outside the scope and what does not exist get the same answer, `gone`. Never add a different text, a count or an event that tells them apart. What nobody can place counts as outside.
5. A folder is compared as the system resolves it, link by link and name by name. A path that cannot be resolved is outside.
6. Only a client with the owner token is the owner. No field of a device can make it one.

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

## Testing it

`src/tunnel.test.ts` pairs real devices over a local socket, `tests/compat/engine-link.test.ts` over the real relay code on this computer. No test contacts a relay on the internet. `test/hub.ts` hides nothing from anybody, so what a test does not see was stopped by the gate.
