# Link Package

Everything a device and a computer need to talk directly: the handshake, frames and messages, the device's channel, the computer's lines, the invitation, sealed notifications, the fingerprint of a 3.x pairing, and the limits. The contract is `docs/4.0/unified-architecture.md`: Replacing a 3.x connection, Wire, Pairing and Push. When code and contract disagree, fix one of them in the same pull request.

1. Import `@noble/*` and nothing else. The source runs unchanged in a page, a WebView, Electron, Node and React Native, so a global that `src/platform.d.ts` does not declare is a type error. `src/gunzip.ts` is the one exception; the phone's own modules (`dh`, `fingerprint`, `invite`, `seal`) must not reach it.
2. The package knows no command, event or phrase. The wire itself gives two names a meaning: `hello` opens the channel, `bytes` is answered with bytes. It never logs, and the only error it throws is a `LinkError` with a code. An error from below can quote a key, an invitation code or a message, so its text is dropped, never wrapped as a cause.
3. Long-term and derived keys stay in `#private` fields. `KeyPair.secret()` is for the place that stores the key.
4. Only `src/hello.ts` makes the fresh keys of a handshake, one for each. `noise.ts` takes them as parameters so that the published vectors run through the production path; do not add an option to `hello.ts` for a test.
5. Each `Cipher` counts one direction and its counter is the nonce. A `Stream` that has met one frame it cannot open, or one broken rule, has ended and is never resumed.
6. A computer identifies a device by its hello, but the hello may be a replay. Nothing is sent, stored or replaced before `Stream.confirm` answers `yes`.
7. `test/vectors` is shared with the Swift and Kotlin code that opens notifications and with the phone's test (`apps/mobile/src/link/vectors.test.ts`). The expected values come from other implementations, never from this package. Changing one breaks installed apps: add a new version instead. Keys in it are plain sequences. Scan with the pinned Gitleaks before committing, because the CI scan reads all history.
8. A new limit goes into `src/limits.ts`, and the test proves both sides of it.
9. `src/client.ts` chooses between roads, `src/road.ts` is one socket with its handshakes and requests, `src/pulse.ts` decides whether the other end is still there. On a device, deadlines are counted in ticks, never compared with a clock: Android freezes an app and later delivers everything at once. Only the wait before dialling again is a plain timer.
10. `src/lines.ts` holds every connection of a computer and its limits, `src/visit.ts` is one device after one handshake. What a stranger sends is counted before it is opened. A device uses one line at a time, and `use` ends the ones it has left, because whoever carries the bytes may keep some for later. The computer side reads no clock.
11. `request` is never repeated here. `written: false` promises that the computer cannot have acted on it, so anything unclear counts as written.
12. The tests of both sides run against each other through `test/world.ts`, which can freeze, delay, change and replay what passes. A new safeguard needs a test that fails without it.

The package bundles nothing. Whatever bundles it (the engine, the page) carries the MIT notices of `@noble/*`. These are published only as ES modules for Node 20.19 and later, so the CLI, which supports Node 20.3, has to bundle them.
