# OpenClaw handshake, skills and attachments

Read this before changing the area it covers. Paths in backticks are relative to `packages/bridge-runtime`; links are relative to this file.

## OpenClaw handshake recovery

A forwarded challenge with client demand but no connect request has an 8-second watchdog. Suspend it during bootstrap credential issuance and cancel it on connect, disconnect, replacement, or stop. On expiry recycle the Relay owner transport so legacy cloud routing also resets; preserve reconnect backoff until authenticated health. Ignore events from replaced sockets. Log only stage, stable failure code and durations; never log challenge nonces or credentials.

Managed CLI runtimes opt into `bridge.client-sockets.v1`. With a supporting Relay, each authenticated client socket gets a child runtime with its own local Gateway handshake; the owner only coordinates lifecycle and restricted pairing. Retire children on socket incarnation removal, owner loss, or stop. Never reuse an authenticated Gateway socket for another client. Legacy runtime consumers and older Relays retain the v1 path.

In negotiated client-channel mode, pairing approve/reject must target a live child owning the request. If that child has gone, return an unavailable-request error; never fall back to the owner's unhandshaken Gateway. Legacy mode keeps its existing routing.

## OpenClaw skill documents

Legacy bootstrap issuance must inspect native credential storage read-only. If SQLite owns `device_bootstrap_tokens`, return the existing bootstrap error so old Apps can use their QR token/password and normal device approval; never write unused JSON credentials or modify SQLite. Keep official mobile setup and JSON-only hosts unchanged. Load the prefix-only `node:sqlite` builtin lazily through `createRequire` so the Node 20-targeted CLI bundle preserves its name.

Only negotiated isolated full-client channels to a loopback Gateway may supply missing `skills.get` / `skills.content.update` methods in the successful handshake's `features.methods`. Preserve native methods and leave remote/legacy forwarding unchanged. Each operation resolves the key through that same authenticated socket's Agent-scoped `skills.status`; never trust client paths or another session's report. Read permission is mandatory; writes additionally require operator.admin and a nonbundled workspace/managed skill. Only the default SKILL.md is writable. Auxiliary scripts/references are read-only, resolved beneath the same authenticated skill directory; reject hidden/unlisted paths, traversal and symlink components. Listing is bounded to 512 visited entries and five directory levels; validate the opened inode again before returning content. Bound documents to 1 MiB and four in-flight status lookups with ten-second deadlines; reject symlinks, hardlinks, non-files, invalid UTF-8 and binary content. Preserve exact source, replace writes atomically, redact filesystem errors, and dispose pending work on challenge, replacement, disconnect or stop. No cloud or Hermes source changes are required.

Close the read descriptor before atomically replacing a skill document so Windows can rename the temporary file. Keep descriptor inspection inside its cleanup guard and revalidate the source inode before replacement.

## OpenClaw attachment transfer

`src/openclaw/artifacts.ts` terminates negotiated artifact reads only on authenticated isolated local Gateway client channels. Obtain transcript authority through native `artifacts.get/download`; never accept caller paths/URLs, forward owner credentials, follow redirects or persist payloads. Preserve the 8 MiB frame limit with inline-size preflight; managed-file buffers, chunk sizes, timeouts and disposal are bounded as documented in `../../docs/3.1/openclaw-attachments.md`. Keep existing workspace-file and other backend behavior unchanged.

## 4.0 upgrade

Upgrade controls require a negotiated per-client channel and an accepted operator connection to a loopback Gateway. The socket id is a Relay diagnostic id, different from the authenticated client id. Reply on the same channel and discard a late answer after a reconnect. Write and approval scopes are separate. No upgrade request may run on the shared owner connection.
