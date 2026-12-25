# Bridge Runtime

OpenClaw, Hermes, and local-model runtime implementations for the Clawket Bridge. Keep backend identity separate from Relay transport state.

## Topic rules

Read the matching file before changing an area, and record new detail there.

| Before changing | Read |
|---|---|
| `src/codex/`, native Codex ownership, history, settings or recovery | [`docs/rules/codex.md`](docs/rules/codex.md) |
| `src/claude-code/`, `src/pi/` or `src/deepseek-harness/` | [`docs/rules/claude-pi-deepseek.md`](docs/rules/claude-pi-deepseek.md) |
| `src/hermes/`, Python resolution, API recovery, model health | [`docs/rules/hermes.md`](docs/rules/hermes.md) |
| `src/openclaw.ts`, `src/openclaw/` | [`docs/rules/openclaw.md`](docs/rules/openclaw.md) |
| `src/session-owner.ts`, one Clawket process per native conversation, the `./engine` subpath | [`docs/rules/session-owners.md`](docs/rules/session-owners.md) |
| Session lists, previews, activity, artifacts, shared SDK Relay runtimes | [`docs/rules/sessions.md`](docs/rules/sessions.md) |
| Local models, proxies, update admission, official addresses | [`docs/rules/service.md`](docs/rules/service.md) |

## Module Map

| Path | Responsibility |
|---|---|
| `src/protocol.ts` | Bridge control frames and connect metadata parsing |
| `src/frame-limit.ts` | Shared 8 MiB WebSocket frame boundary |
| `src/relay-session.ts` | Backend-neutral Relay connection attempts, health evidence, heartbeat timeout, and reconnect backoff state |
| `src/session-owner.ts` | Owner lock shared by every Clawket process of a user, per native conversation |
| `src/engine.ts` | `@clawket/bridge-runtime/engine`: exports for the 4.0 engine only; no published Bridge imports it |
| `src/openclaw.ts` | Installed OpenClaw discovery, credentials, setup-code, permissions, and diagnostics |
| `src/openclaw/skill-documents.ts` | Scoped OpenClaw SKILL.md read/write compatibility for authenticated local Gateway client channels |
| `src/openclaw/runtime.ts` | OpenClaw `BridgeRuntime`, on-demand Gateway lifecycle, and Bridge-owned connect metadata termination |
| `src/hermes/index.ts` | `HermesLocalBridge` assembly, lifecycle, and request dispatch |
| `src/hermes/http-server.ts` | Local Hermes HTTP/WebSocket server, authentication, health, and connection handling |
| `src/hermes/session-store.ts` | Bridge-owned session metadata and session-ID rotation |
| `src/hermes/native-sessions.ts` | Read-only native SessionDB listing/history and history cursors |
| `src/hermes/usage-ledger.ts` | Clawket usage/cost ledger plus read-only native usage reconciliation |
| `src/hermes/commands.ts` | Global `/model`, `/thinking`, `/reasoning`, and `/fast` behavior |
| `src/hermes/cron.ts` | Hermes cron validation and command mapping |
| `src/hermes/management.ts` | Hermes skills and other management surfaces |
| `src/hermes/stream-mapping.ts` | Image input, `/v1/runs` streaming, protocol events, and active-run cancellation |
| `src/hermes/python-runner.ts` | Hermes Python resolution and isolated subprocess execution |
| `src/hermes/gateway-process.ts` | Clawket-managed gateway spawn and its ownership evidence |
| `src/hermes/gateway-start.ts` | Waiting for a started gateway, and starting one for the 4.0 engine |
| `src/hermes/api-key.ts` | API key of a managed gateway |
| `src/pi/catalog.ts` | Native Pi sessions of every project, for the 4.0 engine |
| `src/hermes/relay.ts` | Hermes Relay transport, probes, reconnect, and runtime health |
| `src/hermes/internal.ts` | Hermes-only constants, normalizers, and module composition helpers |

Keep each Hermes implementation file and each Hermes test file at or below 1,200 lines. Split by responsibility; do not compress formatting or merge tests to meet the limit.

## Session and Storage Boundaries

1. Open native SQLite databases with URI `mode=ro` and `PRAGMA query_only = ON`. Native sessions are read-only: do not rename, reset, delete, shadow, or tombstone them.
2. A native read failure degrades to Bridge-owned sessions and returns a warning; it must not make the Bridge unavailable.
3. Persist only Bridge-owned session metadata. Do not copy native transcripts into the Clawket store. Reset cancels active work and rotates the Bridge session ID instead of mutating a native record.
4. Stop, reset, and delete must deterministically release active runs and session resources owned by Clawket.
5. Hermes session listings expose additive `lastActivityAt` (null for no human message), paired with the last user or textual assistant preview. Rename/reset metadata and tool/system messages must not advance it. Preserve legacy `updatedAt`; native reads remain read-only and transcript-free in persisted Clawket metadata. Mobile consumers on older Bridges retain their legacy fallback.
6. Preserve Hermes message deltas byte-for-byte, including whitespace-only tokens, newlines and indentation. Identifier normalizers that trim strings must never process streamed text; active history and final text must concatenate the same deltas.

## Protocol Boundaries

1. Advertise `bridge.capabilities.v2` and `hermes.multi-session.v2` only while their complete behavior is implemented. Hermes handshake and health surfaces must agree; missing capability metadata keeps v1 behavior.
2. OpenClaw's closed RequestFrame schema does not accept top-level `meta`. New Apps request Bridge capabilities through the existing `connect.params.caps` array so old Bridges remain usable. Accept that array and the pre-release top-level metadata format; consume/remove the latter before the Gateway leg. Advertise Bridge capabilities only on the matching negotiated success response.
3. `bridgeVersion` means the running Clawket CLI package version. Normalize it before publication, include it only on a negotiated successful OpenClaw connect response or a Hermes health surface, and omit it for blank/invalid values and legacy peers. Never forward a Gateway-supplied `bridgeVersion` or infer it from the Gateway's `server.version`.
4. Encode Hermes image attachments as one OpenAI-style user message whose content contains the text part followed by `image_url` data-URL parts; keep the current user turn out of `conversation_history`. Reject malformed or unsupported input before starting a run.
5. `chat.abort` owns an `AbortController` for the matching `/v1/runs` request and emits one terminal raw `chat` event with `state: 'aborted'`; the App maps that state to `chatAborted`. Do not report success while leaving the run active.
6. Model flag parsing accepts both the legacy three-field and newer five-field Hermes tuples; consume only the needed fields and preserve global scope. Python subprocess failures must not put command scripts or payloads into client error messages.
7. Validate all `hermes.cron.jobs.create` parameters before invoking Hermes. Model selection remains global, never session-scoped.
8. OpenClaw diagnostics accept legacy `checks` and current `findings` reports, including nonzero CLI exits. Preserve finding severity and repair hints; never discard an unrecognized report into an empty issue list.

## Test Boundary

1. `npm run test:required` is self-contained and must not inspect a developer home directory or external checkout.
2. Tests that inspect the external read-only Hermes checkout must use the `*.integration.test.ts` suffix. They may verify behavior but may not modify source, state, tests, or scripts outside this repository.
3. `npm test` is the broad suite and includes both self-contained and integration tests. Do not silently skip an external integration test or replace it with a stub to obtain a green run.
4. Keep tests beside the module they cover and add regressions for both OpenClaw and Hermes whenever shared Relay or frame behavior changes.
5. Export only runtime contracts consumed outside their implementation module. Keep implementation-only helpers and record shapes private so the published surface does not grow accidentally.
6. Self-contained Vitest runs use at most two workers. Windows native Python/SQLite tests allow 15 seconds for test and hook startup; POSIX keeps its existing budgets. Keep real protocol deadlines in dedicated liveness tests, independent of compatibility replay scheduling.
