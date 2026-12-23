# Local models, Relay network, updates and addresses

Read this before changing the area it covers. Paths in backticks are relative to `packages/bridge-runtime`; links are relative to this file.

## Local model runtime

`src/local-model/` implements OpenAI-compatible streaming, one durable main conversation, live vision probing and the isolated Preview Relay owner. Persist before acknowledgement, reject conflicting idempotency keys, cancel the actual upstream request, and never replay interrupted runs. Model selection is global and excludes in-flight generation. Do not advertise Agent tools. See `../../docs/3.0/15-local-model.md`.

Local-model health probes must not cold-load an unloaded llama.cpp router preset. Explicit selection owns the longer model-load timeout; ordinary probes fail with an actionable message.

Local-model Relay must bound application readiness after every WebSocket upgrade, retain backoff until authenticated `relay.ready`, ignore replaced socket callbacks, and clear all reconnect/readiness/heartbeat timers on stop. Diagnostic output is limited to fixed event names, stable error codes, retry counts and durations; never include close reason text or authentication URLs.

## Relay network configuration

`CLAWKET_RELAY_PROXY_URL` explicitly enables HTTP(S) CONNECT for cloud Relay sockets across all three Bridge runtimes. Never apply it to local Gateway/model sockets or infer a proxy from unrelated environment variables. Validate once during runtime construction, redact invalid values, and bound the Relay handshake to 15 seconds.

OpenClaw Relay heartbeat expiry logs bounded idle/timeout/scheduler-delay durations and queued-frame count without payloads. A pong from a retired socket must not refresh the current watchdog or reset backoff. These diagnostics do not add cloud requests or relax expiry.

An OpenClaw secondary channel upgrade rejected with HTTP 409 refers to an unavailable client incarnation. Retire that child instead of retrying the same diagnostic ID; fresh owner `client.sockets` IDs create new children. Owner upgrade failures and transient non-409 failures retain bounded reconnect backoff. The incident log showed five futile 409 retries after the 13:36 UTC challenge watchdog; no retry is necessary for an identity the Relay has retired.

## Update admission

Runtime services expose actual Bridge package version additively in authenticated health. `UpdateAdmission` counts in-flight dispatch before checking active native/queued work and closes admission synchronously before a private local updater stop. Keep the shared local-model admission across direct and Relay services. Busy evidence must clear when work settles: Codex counts unsettled turn starts and active runs, never its bounded start-reply lookup, which keeps settled entries (3.1.11–3.1.13 reported busy forever after one turn). A busy answer no longer blocks updates: the updater then interrupts the runtime through its lifecycle stop (owner decision 2026-10-06). Never expose the private owner control (`info`/`stop`) through phone/Relay RPCs. Phone-started update (owner decision 2026-10-06) is limited to the parameterless `bridge.update.start` and read-only `bridge.update.status` answered through the CLI-injected `RemoteUpdateControl`; advertise `remoteUpdate`/`bridge.remote-update.v1` only while it is available, and never accept a version, path or command from the phone. See `../../docs/bridge-updates.md` and `../../docs/3.1/bridge-remote-update.md`.

## Official service addresses

CLI normalizes exact official Relay aliases before runtime startup; retain invitation ciphertext/keys and pairing identity. Local-model Relay's optional `registryUrl` records provenance for same-Registry refresh; older configs recover it from the existing invitation. Local model keeps its isolated Preview-named resources in every App environment. See `../../docs/3.1/connection-domains.md`.

Desktop discovery uses the same executable resolvers as pairing. Keep resolution read-only, expose the shared WebSocket frame limit, and run installation/version probes only on explicit start.
