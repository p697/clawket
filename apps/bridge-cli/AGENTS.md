# Bridge CLI

Publishable bridge CLI (`@p697/clawket`) inside the Clawket monorepo.

## Topic rules

Read the matching file before changing an area, and record new detail there.

| Before changing | Read |
|---|---|
| `clawket` commands for local models, Pi, Codex, Claude Code or DeepSeek Harness | [`docs/rules/backends.md`](docs/rules/backends.md) |
| Publishing, pairing progress output, the unified update, official addresses, the Desktop host | [`docs/rules/distribution.md`](docs/rules/distribution.md) |

## Hermes Local Dev Rule

When improving the local Hermes testing flow:

1. Prefer a single productized `bridge-cli` entrypoint over ad hoc shell scripts that duplicate pairing and bridge startup logic.
2. Auto-clean only Clawket-managed Hermes local bridge processes, plus Hermes gateway processes when the user explicitly opts into a restart. The Bridge may replace a key-rejecting gateway only with the ownership record defined in `packages/bridge-runtime`.
3. Do not kill unrelated processes solely because they occupy the same port; fail with a clear error instead of risking collateral damage.
4. QR generation, PNG export, and terminal QR output should all come from the same CLI flow so local testing, docs, and future automation stay aligned.
5. If a watch mode is added for Hermes local development, keep its watch scope narrow to bridge-only sources and config (`apps/bridge-cli`, `packages/bridge-core`, `packages/bridge-runtime`), and do not rebuild on unrelated app changes.
6. Treat `clawket pair local` as a shared product entrypoint. If multiple local-capable backends are installed, emit one local pairing result per detected backend from the same command so the user can choose which QR to scan.
7. Use Bridge Runtime's shared Hermes installation resolver for pairing detection and doctor output. Honor explicit source/command overrides and the current official installation directory without requiring a user to edit shell PATH.

## Hermes Pairing Readiness

1. Hermes relay and local pairing print a QR only after the Bridge `/health` reports a usable Hermes API. Otherwise print no QR, exit non-zero and emit `ok: false` JSON with `hermesApiIssue` and a remedy in `runtimeMessage`; a rejected key fails at once, other issues after a short grace. Bridges that predate `hermesApiReachable` keep the old success path.
2. `--restart-hermes` on pairing replaces a running Clawket-managed Bridge with its saved token, so a running relay runtime reconnects; never forward it to the relay child, which would restart the Bridge again.
3. `reset` keeps `hermes-gateway-owner.json`: the gateway it names keeps running, and the record holds no credential.

## CLI Observability Rule

1. `status`, `doctor` and `logs` cover all saved Clawket backends. `src/agent-inventory.ts` reads only the bounded Clawket state layout; custom configs require their original `--config`. Never scan native histories or start a native/Bridge process for an offline diagnostic. When a running Bridge authenticates the probe and reports its own Agent process unhealthy (`NATIVE_HEALTH_FAILED` from the backend control), the finding names `clawket <backend> restart`; unanswered or otherwise rejected probes stay `unverified` without a guessed remedy.
2. Default status is a compact local-state summary; `--verbose` exposes details. Doctor reports findings/remedies and exits nonzero for missing, invalid, stopped or unverified selected state. Local readiness, configured model, Relay attachment and successful inference are separate evidence.
3. `src/cli-logs.ts` provides bounded tails, timestamp filtering and byte-based follow for both global and backend commands. Include stderr by default, label sources, preserve untimestamped legacy lines with an explicit age warning, and retain JSON snapshots / JSONL follow. New Agent runtime callbacks timestamp only their existing sanitized messages.
4. Stop/reset/restart require authenticated local lifecycle control even after native-health failure; only `ECONNREFUSED` proves no listener. Authentication failures, mismatched identities, timeouts and resets never authorize replacement or config deletion. Preserve exact response correlation and the bounded authenticated legacy identity fallback.
5. Default lifecycle/reset retains the OpenClaw/Hermes service scope. Codex, Claude Code and Pi require an explicit backend and original scope; reset removes only pairing config and retains history. Unknown/conflicting backends and scope flags without a backend fail before mutations. Never delete native source/config or stop unrelated processes.

## CLI Lifecycle Rule

When expanding `start`, `install`, `restart`, `stop`, or `uninstall`:

1. Preserve OpenClaw service semantics exactly; do not regress existing service install/restart behavior for paired OpenClaw users.
2. Hermes support should be additive: manage only Clawket-started Hermes bridge and relay runtimes, not arbitrary Hermes source processes.
3. `stop` and `uninstall` may stop Clawket-managed Hermes runtimes, but should not delete Hermes pairing/config state; `reset` remains the destructive cleanup command.
4. Hermes lifecycle commands must continue to work even when OpenClaw is not paired, so Hermes-only users are not forced through OpenClaw prerequisites.
5. The service launcher path (`clawket-launcher.sh` -> `clawket run --service`) must preserve OpenClaw startup semantics. Restoring Hermes and the remembered Agents is best-effort and additive: log their failures, never let them break OpenClaw startup. See Automatic start in [`docs/rules/cli.md`](../../docs/rules/cli.md).

## OpenClaw Pairing Credential Rule

1. Treat configured OpenClaw auth and readable plaintext auth as separate facts. SecretRef-backed auth is configured even when Clawket cannot read its value.
2. When raw auth is unavailable, use OpenClaw's official setup-code command and keep the temporary credential exchange out of terminal summaries and machine-readable product output.
3. Never log setup bootstrap tokens, decoded setup payloads, or issued device tokens.
4. Preserve raw token/password pairing for existing installations and keep Hermes pairing behavior unchanged.

## CLI Test Isolation Rule

`index.test.ts` re-imports the CLI per test, but `main()` is fire-and-forget: a finished test's Hermes pid polling and OpenClaw reconnect polling keep running for up to 25 seconds. Mocks those pollers touch (`execFileSync`, `spawn`, `getServiceStatus`, `readRecentCliLogs`) must stay per-test instances re-registered with `vi.doMock` in `beforeEach`; never move them back into the shared hoisted set, and restore real timers in `afterEach`.

## Preview Environment Rule

1. `clawket pair --preview` uses the official Preview Registry and writes `~/.clawket/bridge-cli.preview.json`; it must never overwrite Production pairing state.
2. The installed service runs every configured OpenClaw Relay environment in one process. Treat each runtime as independent so a Preview outage cannot break Production.
3. `refresh-code --preview` and `reset --preview` affect Preview only. A full reset may clear both OpenClaw environments while preserving existing Hermes cleanup semantics.
4. The shared service Preview scope is OpenClaw Relay only. Codex/Claude Code use their independent Preview state; Pi requires its original isolated Registry/config. Do not enroll Hermes or infer Preview from a transport kind.

## Secure Pairing Invitation Rule

1. `pair` and `refresh-code` should create a best-effort encrypted pairing invitation. Print its code and QR without opening a browser; only an explicit `--open` may open its page.
2. Invitation failure or an older Registry must fall back silently to the existing QR output; never make the QR path depend on the invitation endpoint.
3. Keep decryption keys and human codes out of Registry plaintext and persistent Bridge config. Do not log decoded connection payloads.
4. A six-digit code must use `pairing.secure-short-code.v2`; never derive the payload encryption key directly from six digits.
5. Keep the legacy 12-character encrypted code and compact QR internally for version skew. Only advertise the six-digit code after the Registry explicitly returns the version-2 capability.
6. The installed service must advertise its secure-pairing responder capability. A new CLI may restart an older running service once to load the responder, but subsequent code refreshes must not create duplicate runtimes.

Managed OpenClaw runtimes advertise additive independent-client channel support. The Relay must negotiate it before the runtime allocates per-client Gateway connections; older Relay deployments continue using the legacy transport.
