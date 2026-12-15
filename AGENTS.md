# Overview

This repository is the Clawket monorepo.

## Native Client Program

Owner decision 2026-10-16: React Native remains the default supported client on iOS and Android; native iOS is a parallel product/design experiment. Preserve `apps/mobile`, its default commands, Expo/EAS configuration, store identity and existing capabilities. Native work must not require React Native users to migrate or weaken their connection stability, shared protocol compatibility or release path. Passing native parity, tests or agent review does not switch the default: replacement, React Native removal and same-bundle delivery each require an explicit later owner decision. The current native UI is not owner-accepted. Android native remains deferred.

Read `docs/native-ios/PLAN.md`, `RESEARCH.md` and `PARITY.md` for the experiment. The owner delegates architecture, product and interaction decisions within that boundary to the implementation agent. The 2026-10-15 native authorization supersedes the old 3.0 shared-UI, custom-navigation, no-SF-Symbols/no-Liquid-Glass and no-simulator-screenshots choices only for the native iOS app; existing privacy, compatibility, release, worktree and resource rules remain binding. Preserve all six currently implemented backends and current user capabilities, not just the original 3.0 scope. Continue recording milestones in `docs/3.0/PROGRESS.md`.

Native iOS source belongs in `apps/ios`; Apple domain, protocol and persistence packages belong in `packages/apple`. Do not place maintained native source inside Expo-generated `apps/mobile/ios`. Development installs use a distinct bundle ID and never replace the store app. Identify an authorized physical device by its USB hardware identifier before any automation; wireless availability or a device name is insufficient. Use WebDriverAgent for the owner's requested phone research and automation.

## Clawket 3.0 Program Rule

1. `docs/3.0/` is the single implementation source for the 3.0 rebuild. Read `docs/3.0/README.md` first, then `docs/3.0/00-decisions.md` (product decisions; implementation may deviate only under the README deviation rules) and `docs/3.0/08-milestones.md` (execution order).
2. `docs/3.0/PROGRESS.md` is the shared progress log. Read it at the start of every session and update it after every milestone.
3. Record human-only work in the `HUMAN TODO` table of `docs/3.0/PROGRESS.md` and continue only independent, authorized work. Respect owner testing checkpoints and the Release Authorization Rule below. Do not expand scope beyond the spec.
4. The v1 client protocol replay tests in `tests/compat/` are a deployment gate for Relay, Registry, and Bridge. Never deploy on a red run.

## Working Principles

1. Treat the current code, tests, deploy scripts, and product behavior as the source of truth; historical documentation is supporting context only.
2. Preserve unrelated work in a dirty tree. Do not reformat, revert, or opportunistically rewrite files outside the task.
3. Prefer stability and explicit compatibility over broad cleanup, especially across the OpenClaw and Hermes paths.
4. Keep prompts, documentation, and implementation rules concise and non-duplicative. Put detailed workspace rules in the closest workspace document.
5. Keep production files, exports, and direct dependencies consumer-backed. Document string-loaded entry points, bundle externals, and other static-analysis exceptions instead of deleting them blindly.
6. Preserve clean-checkout community builds without maintainer credentials. Keep operator signing/EAS identities and Worker account configuration in ignored local files or build environments; public service URLs are not secrets. Official release guards must not require official integrations in community builds. Keep secret-scan exceptions narrow and reviewed; never rewrite Git history or rotate live credentials without explicit authorization.

## Release Authorization Rule

1. A request to investigate or fix a problem authorizes code/configuration edits and appropriate verification within the requested scope. It does not by itself authorize a release workflow, even when the problem affects production. Passing tests, available credentials, release runbooks, milestone instructions, and urgency are not release authorization.
2. Require explicit owner authorization before preparing distribution packages (signed AAB/IPA, Archive, EAS release builds), uploading builds, submitting for review, publishing OTA updates or packages, deploying production services, or changing live production configuration (including DNS, routing, WAF and EAS Production variables). Ordinary local checks and development builds remain allowed within the requested scope. Preview deployments and their necessary isolated resources/configuration do not require separate owner approval when they serve the requested development or testing work; proceed with Preview deployment and verification while preserving Production isolation. Authorization for one action does not imply authorization for later release stages or other services/environments; honor existing explicit authorization for the same scope without asking again.
3. Keep the owner's selected version and testing path. Do not invent a hotfix version, bump a version, or create a separate release branch as a consequence of a bug fix unless the owner requests that release work. Task and code-review worktrees follow the Branch and Worktree Rule.
4. When the owner says they will test first, deliver the code as a draft PR with the verification results and wait for their feedback. Do not replace their test with a self-selected packaging or publishing workflow. If a release decision or permission is pending, silence and elapsed time never authorize dependent actions.
5. On a stop or no-release instruction, stop agent-started build/deploy/upload processes and verify their state before reporting that work has stopped. Report any external changes already completed; do not silently roll them back or start a substitute workflow.
6. Report code edits, merges to `main`, local verification, built artifacts, uploads, review submissions and public releases accurately as distinct states. If a new app version is needed for installed clients to receive a fix, explain that requirement without initiating release work.

## Branch and Worktree Rule

Owner decision 2026-09-30. Every agent completes this loop itself and stops only for owner-only steps: a review the owner asked to see first, an undecided design, or release authorization. Commands, tool hooks and device details live in `docs/worktree-workflow.md`.

1. The primary checkout (the directory holding the repository's `.git` directory) stays on `main`, clean and fast-forwarded to `origin/main`. Agents never edit, commit, stash or run tests there; its only writes are `node scripts/worktree.mjs sync-main` and owner-requested acceptance builds of `main` under the device lease. The owner's Bridge service runs its `apps/bridge-cli/dist`.
2. Every change, code or documentation, is one task: one branch named `<agent>/<topic>` from fresh `origin/main`, in one worktree made by `node scripts/worktree.mjs create <agent>/<topic>` and used by one agent. Worktrees live under the machine's `clawket.worktreeRoot` (Lucy-SSD on the owner's Mac), never in temporary or session scratch directories. Each installs its own dependencies: never link another checkout's `node_modules`, because workspace packages resolve through relative links. Read-only investigation needs no worktree. Changes found in the primary checkout move out with `worktree.mjs adopt` once their owner agrees or has ended.
3. Verify with the narrowest checks, push, and open a PR to `main`; CI runs the full gate. When the required checks pass on a branch that is current with `main`, the agent squash-merges its own PR (standing owner authorization for task changes), then runs `worktree.mjs finish` to fast-forward the primary checkout and remove the worktree and branch. Resolve conflicts by rebasing in the task worktree; never bypass branch protection or force-push `main`.
4. An opened PR is not a finished task. After every push, the agent waits in the same turn with `gh pr checks <number> --watch` and rebases again whenever `main` moves, until it merges. Nothing else wakes it: CI notifications never report success and there is no auto-merge. This repository rule overrides tool defaults that discourage polling CI. End a turn with an open PR only when it is blocked on an owner-only step, and say plainly that it is not merged.
5. Merge first, accept later: the owner accepts decided work on builds of `main`, and any fix becomes a new task. Open a draft PR and wait only when the owner asked to review first or the design is undecided. Merging is not a release; the Release Authorization Rule still governs packaging, deployment and publication.
6. Phones, simulators, native builds, typechecks and test runs broader than one file are exclusive: hold the matching `worktree.mjs lease` (`android`, `ios`, `simulator`, `heavy`) and release it when done. Phone installs never uninstall or replace the store app.

## AGENTS / CLAUDE Source Rule

`AGENTS.md` is the only authored instruction source in each directory. A sibling `CLAUDE.md` must be a relative symlink to `AGENTS.md`, not a copied document. On Windows checkouts without symlink privileges, Git's exact `AGENTS.md` target placeholder is accepted only with index mode `120000`; authored copies remain invalid. When adding a directory-level `AGENTS.md`, add the matching symlink and keep detailed rules in the closest applicable file.

## Workspace Layout

| Path | Role |
|------|------|
| `apps/desktop` | Electron desktop app and the scoped browser client. See `docs/4.0/desktop-web.md` and workspace rules. |
| `apps/mobile` | Default React Native iOS and Android app |
| `apps/ios` | Independent experimental native iOS app |
| `packages/apple` | Swift modules for the native iOS experiment |
| `apps/speech-worker` | Independent Alibaba Cloud transcription proxy; server-only secrets and bounded admission |
| `apps/relay-registry` | Cloudflare registry worker |
| `apps/relay-worker` | Cloudflare relay worker |
| `apps/bridge-cli` | Publishable bridge CLI |
| `packages/agent-protocol` | Pure TypeScript agent descriptors, adapter contracts, capabilities, and fixtures |
| `packages/bridge-core` | Bridge shared helpers |
| `packages/bridge-runtime` | Bridge runtime |
| `packages/relay-shared` | Relay shared protocol/types |

## Agent Protocol Package Rule

1. `packages/agent-protocol` is the backend-neutral contract boundary shared by Mobile and Bridge. Keep it pure TypeScript with no React Native or backend runtime dependency.
2. Define backend capabilities centrally in that package. Runtime adapters may downgrade declared capabilities, but must never advertise unsupported operations or upgrade the product matrix.
3. Keep transport identity separate from backend identity in all protocol descriptors and fixtures.

## External Dependency

OpenClaw still lives outside this repository. From the monorepo root, its expected sibling path is `../../openclaw` or `/Users/developer/Desktop/op/openclaw`.

Hermes source under `/Users/developer/.hermes/hermes-agent` is also an external dependency.

## External Source Boundary

1. Do not modify Hermes source code, tests, or scripts under `/Users/developer/.hermes/hermes-agent`.
2. Hermes may be inspected for behavior, protocol, and debugging context only.
3. Any Hermes compatibility work must be implemented inside the Clawket monorepo unless the user explicitly asks to change Hermes itself.

## Dual Backend Architecture Rule

During the OpenClaw + Hermes coexistence period, treat backend identity and transport identity as separate concerns.

1. Backend answers “what product is this?” and must be modeled explicitly (`openclaw` vs `hermes`).
2. Transport answers “how do we connect to it?” and must stay separate (`local`, `relay`, `tailscale`, `cloudflare`, `custom`).
3. Do not introduce new architecture that treats Hermes as just another transport mode beside Relay/Tailscale/Local.
4. Prefer centralized backend capability registries and adapters over scattered `if (backend === 'hermes')` checks.
5. If a page or action is unsupported for one backend, gate it through capability metadata instead of letting requests fail at runtime.

## OpenClaw and Hermes Non-Regression Rule

**This is a mandatory, non-negotiable constraint for all changes.** Regardless of what you modify, you must **at the same time** preserve **connection stability** and **functional completeness** for both the **OpenClaw** connection path and the **Hermes** connection path. You must not fix or extend one path in a way that breaks, weakens, or incompletely supports the other.

## Relay Liveness Compatibility Rule

1. Client liveness must be capability-negotiated. Only clients advertising `relay.client-pong.v1` may be expired for missing Relay pong acknowledgements.
2. Client pong expiry must allow at least three configured heartbeat intervals, including before the first tick; shorter overrides must be clamped to that floor. Legacy clients must not be disconnected solely because they have not sent application traffic; socket failure and handshake-specific timeouts remain valid cleanup signals.
3. A Bridge or local Gateway reconnect must force any stale client transport to reconnect when its existing backend session can no longer be resumed safely. Owner replacement retires the captured full-client generation synchronously before accepting or advertising the replacement: persist a payload-free attachment tombstone, clear bounded response origins, then close with `4011`. Failed retirement blocks replacement; hibernation cannot revive retired routes, and late old-owner cleanup cannot touch newly accepted clients.
4. Successful health evidence must reset reconnect backoff. A raw WebSocket `open` event is not sufficient proof of a completed backend handshake.
5. `client_count`, `client_connected`, `client_disconnected` and `client.sockets` are Relay-authored presence controls. Reject peer-supplied versions after existing admission and before every generic or secondary-channel route; pairing peers cannot forge full-client presence. Keep ordinary client control commands and Relay-generated legacy presence frames unchanged.
5. Negotiated owner/channel and full-client nonce echoes allow a four-frame arrival burst with one echo per second sustained refill. Persist consumed integer credits in the current socket attachment before replying, preserve conservative legacy timestamp migration and clock-rollback bounds, and never replenish on hibernation. This tolerates delivery jitter without changing authentication, routing or legacy pong expiry.
5. Negotiated `relay.client-ping.v1` lets a current authenticated full client prove same-socket Relay reachability with a bounded nonce echo; it is not backend health. Keep it separate from legacy `client_pong` acknowledgements and their three-interval expiry floor. Persist only the echo rate budget through hibernation, preserve routing markers, and never answer or forward these controls from owners, channels, restricted pairing or retired clients.
5. `relay.owner-pong.v1` is an opt-in same-socket Bridge roundtrip fallback after a missing WebSocket pong. Advertise it only in authenticated `relay.ready` for owners/channels that requested it; preserve legacy ready frames and owner leases. Reserve `relay.ready` / `relay.owner-ping` / `relay.owner-pong` before forwarding, after client admission. Echo only valid 32-lowercase-hex nonces from the current authenticated owner/channel, with a hibernation-safe per-socket rate limit; never relay these controls to another peer or log/persist nonces.

## Relay Hibernation Rule

Active client routing must survive Durable Object hibernation through WebSocket attachments. Rehydrate only authenticated full-client sockets; never promote restricted pairing sockets or guess between ambiguous clients. Preserve routing markers when updating heartbeat or handshake attachments. Cover both backend policies with memory-discard recovery tests. Origin-routed RPCs also persist bounded request IDs/expiry on the current full-client socket before forwarding. Unknown, expired, ambiguous or replaced response origins must not fall back to the active device; capacity or attachment failures reject before dispatch. Keep OpenClaw legacy routing unchanged.

## Relay Resource Safety Rule

Hermes legacy `bridge-status` authenticates the owner before resolving a room and remains read-only inside it. Registry fallback must verify `ok: true` and the requested legacy wire role (`gateway` or `client`) in at most 1 KiB of JSON, within ten seconds including body reads; cancel/release bodies on every outcome. HTTP 200 alone never grants another role. Repeated capability-free, same-instance owner replacement within 60 seconds must probe the current owner with the existing `gateway_ping`, preserve one absolute 12-second deadline in its attachment, and return 409 while responsive. Preserve immediate ordinary/disconnected replacement and modern owner/transfer liveness. See `docs/3.1/hermes-connection-safety-2026-10-07.md`.

Authenticated room admission applies to every backend: at most 128 full-client sockets, 16 restricted pairing sockets, and eight sockets per authenticated token fingerprint. Replacing a current client ID remains possible at capacity only with its matching fingerprint; another valid room credential cannot replace a bound socket. Keep the private fingerprint only in socket attachments; never log it or reuse it as a diagnostic ID. Legacy attachments without fingerprints retain existing replacement semantics until their first reconnect and the room-wide limit; hibernation must preserve new per-device accounting and binding.

1. Relay `/ws` requests must prove the backend-specific pairing record exists before resolving a room Durable Object. Keep the bounded 60-second existence cache free of credentials and request-scoped state.
2. Relay, Bridge, and App use the same 8 MiB application-frame limit. Relay closes strictly larger frames with `1009` / `frame_too_large`; Bridge normalizes the `ws` hard-limit error to the same stable code, and App rejects it before send. The nominal 5 MiB image flow must remain below the wire limit.
3. Registry registration is limited to 10 attempts per hashed source IP per fixed hour using a strongly consistent counter. Never store or log the raw source IP for this limit.
4. Unclaimed registration records expire after 24 hours; successful claim restores the existing 365-day lifetime.
5. Relay health and the post-authentication `relay.ready` control frame advertise `relay.frame-limit.v2`; older peers must remain able to ignore the additive control frame.
6. Independently negotiated `relay.transfer-hint.v1` protects actual 128 KiB–8 MiB UTF-8 frames from short liveness deadlines. Relay alone emits a size-only hint immediately before the same unchanged frame on a current full-client or authenticated owner/channel socket; peer hints cannot be forwarded. Keep receiver transfer budgets absolute and non-renewable (90 seconds), clear only with a round trip initiated after the latest transfer generation, and preserve legacy traffic and the 8 MiB limit. Complete inbound-frame delivery ends only that direction's head-of-line allowance, never the budget lock, health state or concurrent outbound protection.

## Preview Service Environment Rule

1. Preview is a service environment, not a backend or transport kind. Preserve the chosen backend identity and `transportKind=relay`; the local-model extension uses dedicated resources that are offered in every app environment and never gated by Debug Mode (see `docs/3.0/15-local-model.md`).
2. Production and Preview must use isolated Registry, Relay, KV, Durable Object, pairing credentials, and local pairing files. A Preview deploy must never target Production bindings.
3. Official QR codes are environment-checked by mobile. Custom/self-hosted Registry URLs remain supported and must not be misclassified as an official environment.
4. The Bridge service may connect Production and Preview simultaneously, but failure in one environment must not stop the other runtime.
5. Preview is a pre-release OpenClaw surface. Hermes infrastructure and pairing remain isolated and are not implicitly enrolled into Preview.

## Secure Pairing Invitation Compatibility Rule

1. One-tap links and human pairing codes are additive wrappers around the existing single-use Relay claim payload. Keep the legacy QR output usable by old Apps.
2. Registry may store only encrypted invitation payloads. URL decryption keys stay in the fragment; pairing codes are high-entropy, rate-limited, and never stored or transmitted in plaintext.
3. Claim, access-code refresh, and expiry must invalidate the matching invitation. If invitation creation fails against an older Registry, Bridge pairing must continue with the legacy QR flow.
4. Pairing links and codes must converge on the existing backend-aware QR parser and claim path so connection behavior does not fork.

## Mechanical Merge Rule

This monorepo is in the first migration phase:

1. Preserve product behavior.
2. Preserve deploy and publish boundaries.
3. Prefer path fixes and workspace orchestration over logic refactors.
4. Do not mix protocol redesign with structural migration.

## Repository Instruction Rule

When work touches a specific workspace or subdirectory, read the closest applicable `AGENTS.md` for that area before making changes. Do not start implementation based only on the monorepo root instructions when a more specific directory-level instruction file exists.

## Documentation Rule

If you update `README.md`, you must update `README.zh-CN.md` in the same change so the English and Chinese versions stay aligned.

When implementation, architecture, or release behavior changes, update the closest `AGENTS.md` and durable documentation in the same change. Run `npm run check:docs` after changing agent instructions.

## Cross-Client Consistency Rule

Owner decision 2026-12-15. Clawket has two client codebases: React Native `apps/mobile` (phone) and React DOM `apps/desktop`, whose renderer also serves the web client, so a desktop renderer change reaches the web too (check guest and read-only access there). Keep the clients consistent in rules, not in pixels.

1. Interpret Agent data and word it once: turn boundaries, what counts as a failure, system-injected rows, directive filtering, tool names, time rhythm, colors and brand assets. Such a rule lives in one pure TypeScript module with no React Native, Expo, DOM or Electron import, tested beside it and imported by both clients; never write a second implementation. Today these modules sit in `apps/mobile/src` and desktop imports them by relative path (`utils/tool-display`, `screens/Thread/timestamps`, `chat/streamTextPacer`, `web-access/*`); backend contracts stay in `packages/agent-protocol`. A change that touches a rule still written twice (desktop `src/directives.ts` beside mobile `stripAppDirectives`, desktop `src/work.ts` beside mobile `turn-work.ts`) moves it to one shared module in the same change; there is no separate migration project.
2. Layout and input stay native to each client: sheets or side panels, long press or hover, density. Do not chase pixel parity.
3. A user-visible feature has one product-decision document (`docs/4.0/<feature>.md` or the spec it extends). When you create or change one, end the feature's section with its phone / desktop / web status: done, pending (naming its HUMAN TODO or task) or not applicable (with the reason). Client `AGENTS.md` files point to that document instead of restating the decision.
4. A pull request that changes what users see fills the template's other-clients line: synced here, identical through shared code, follow-up (named) or not applicable (reason). One pull request need not change every client. A bug fix first checks the other client's equivalent path.
5. Do not add CI checks on pull request bodies or a repository-wide feature matrix unless drift recurs under this rule.

## Quality Gate Rule

1. `npm run check:required` is the repository-wide, CI-safe required gate for typechecks, self-contained tests, mobile design-system checks, and documentation checks. CI runs its parts (`typecheck`, `test:required:mobile` as three in-band shards, `test:required:rest`, `check:static`) and the v1 replay as parallel jobs behind the `Typecheck, tests, design system, and docs` gate job; keep that job list and the `check:required` composition in sync. The Windows and macOS Bridge jobs run for desktop-affecting pull requests (`scripts/ci/desktop-changes.mjs`) and on every push to `main`. Desktop jobs share one OS matrix while preserving both required check names. A no-desktop decision skips suite steps on lightweight runners, not the matrix job; failed selectors still run both desktop suites. Build/typecheck wrappers delegate to the CLI's dependency builds once; CI replay and runtime-source tests prebuild only Bridge Core. See `docs/ci.md` for CI scope and failure evidence.
2. Check scripts must fail with a non-zero exit code when their inputs are missing, malformed, or empty; they must not silently skip verification.
3. Checks must print the number or scope of verified items so an accidental coverage reduction is visible.
4. New check logic should expose testable validation functions and include a corrupted-input regression test.
   Keep [v1 replay listeners](docs/ci.md#local-test-reliability) bound to loopback. Resolve Worker ports from child readiness before probing health.
5. `test:release:compat` is the explicit release integration matrix: read-only production Worker exports are supplied through `CLAWKET_RELEASE_SNAPSHOTS`, exercised locally with historical and candidate Bridges. Missing snapshots must fail. Local code rollback is not proof of Cloudflare migration rollback.
6. Tests that require an external checkout or live service must have an explicit integration command and must not make the CI-safe gate depend on a developer's home directory. Keep the ordinary `npm test` command as the broader local suite.
7. Owner decision 2026-10-07: dependency advisories do not block PR merges. `npm run security:audit` checks both lockfiles in the independent weekly/manual `Dependency security review` workflow, outside the required gate; findings and malformed reports still fail that review. Before an authorized release, assess a fresh report against the actual shipped dependencies and record fixes or owner-accepted risks (see `docs/ci.md`). Suppressing a finding in the report needs owner approval, naming one advisory in one package with a reason and expiry; expired or unused exceptions fail the review. Current: GHSA-mrhx-c7xc-m3w5 in zod 3.25.76, Expo CLI build tooling with no patched 3.x, until 2027-01-31 (owner approval 2026-12-01); see `docs/ci.md`. The 2026-11-01 node-forge, braces and sharp exceptions were removed on 2026-11-30 after node-forge 1.4.4, Miniflare's patched sharp and the braces advisory's withdrawal cleared them. GHSA-qr28-fpjm-wq7f (decode-uri-component) was cleared on 2026-12-01 by React Navigation core 7.24, which drops query-string. Mobile's direct sharp build-tool dependency must use patched 0.35.5 or later.

`relay:test:integration` runs self-contained local Relay/model servers and recorded mobile adapters. Real local-model inference uses `test:local-model:recovery` (`CLAWKET_RECOVERY_CONFIG`) or `test:local-model:preview` (`CLAWKET_LOCAL_MODEL_PREVIEW_SMOKE=1`, optional model endpoint configuration); these commands fail when prerequisites are absent, never silently skip.

Local-model supervisor Start may wait on an authenticated Stop already in progress within the original 15-second Start deadline. Preserve immediate ordinary status and exclusive ownership. Retry a rejected control response only after a proven credential-generation change without launching another owner for that retry. Publish control credentials atomically. Unchanged invalid responses still fail. Keep process-test socket paths within the macOS Unix socket limit.

Windows ACL assertions must fail on command/module errors or missing paths. When invoking Windows PowerShell from PowerShell 7, resolve its security module from the invoked shell's `$PSHOME`; inherited module paths must not produce a false zero-access result.

## Local Test Resource Rule

Owner rules (2026-09-26, after the development Mac froze three times): never run tests at full parallelism, and never run full suites locally unless the owner asks. Other agent sessions, simulators and builds share the machine's memory.

1. Verify with the narrowest affected test files, one at a time: `npx jest <file> --runInBand` in `apps/mobile`, or Vitest with `--maxWorkers=2` unless its config already limits workers or file parallelism. Report which files were verified.
2. `npm test`, `npm run mobile:test`, `npm run check:required` and directory-wide runs are owner-requested only, and then run in-band (`npm run mobile:test -- --runInBand`, as `test:required` does). CI is unaffected. Mobile Jest also defaults to two workers (`apps/mobile/jest.config.cjs`); never raise that cap.
3. Run one test process at a time, holding the `heavy` lease for anything broader than one file (Branch and Worktree Rule). Check `memory_pressure` and `ps` for another session's run first; never run tests beside `tsc`, builds, headless browsers or simulators, and never start other heavy work while a run is in the background.

## Hermes Implementation Boundaries

1. Hermes adapter lifecycle state (run, session, stop) must be self-contained and deterministically cleanable inside the adapter layer.
2. Hermes relay must use isolated infrastructure (separate workers, KV, Durable Objects); do not modify OpenClaw relay deploy units or public contracts.
3. Hermes model switching is global-scoped only; do not build per-session model state.
4. Detailed implementation rules for each area live in the relevant workspace `AGENTS.md` files.
5. Hermes relay runtime health cannot rely only on websocket open state or cloud bridge attachment. When maintaining long-lived Hermes relay connections, prefer real request/response probes against the local Hermes bridge so stale bridge sockets are actively recycled.

## Pair Command Product Rule

1. Treat `clawket pair` as the product-facing multi-backend pairing entrypoint, not as an OpenClaw-only legacy shortcut.
2. When `clawket pair` detects multiple installed pairable backends on the same machine, it should emit one pairing result per detected backend in a single run so the user can scan either QR code.
3. OpenClaw pairing emitted from `clawket pair` remains Relay-backed and must preserve its existing service-install behavior.
4. Hermes pairing emitted from `clawket pair` must prefer Hermes Relay, not Hermes Local, unless the user explicitly chooses `local`.
5. If Hermes Relay pairing succeeds from `clawket pair`, the CLI should also try to bring up the Hermes local bridge and Hermes relay runtime automatically so the scanned QR is usable immediately.
6. `clawket pair local` remains the explicit escape hatch for local-only QR flows, and when multiple local-capable backends are installed it should emit one local pairing result per detected backend.
7. Six-digit Relay pairing is an additive negotiated protocol. Preserve the encrypted 12-character code and compact QR internally for old clients, and never shorten the legacy code-derived encryption key in place.

## CLI Observability Rule

1. `clawket status`, `clawket doctor`, `clawket logs`, and `clawket reset` must remain reliable for both OpenClaw and Hermes during coexistence.
2. Hermes detached bridge and relay processes must write to persistent Clawket-owned log files so product diagnostics work without attaching a terminal.
3. Diagnostics and reset flows may clean up only Clawket-owned Hermes config files and Clawket-started Hermes processes; do not mutate Hermes source trees or unrelated host processes.

## CLI Lifecycle Rule

1. `clawket start`, `clawket install`, `clawket restart`, `clawket stop`, and `clawket uninstall` must preserve OpenClaw's existing service lifecycle semantics.
2. Hermes support in those commands must be additive and limited to Clawket-managed Hermes bridge and relay runtimes.
3. `stop` and `uninstall` should stop Hermes runtimes without deleting Hermes config; `reset` remains the command that clears local Hermes state.
4. Hermes-only users must be able to use lifecycle commands without requiring an OpenClaw pairing config.
5. Unified updates may refresh an existing stopped OpenClaw service registration, but must not install missing autostart or start a stopped runtime. Preserve the original launch registration for rollback; details are in `docs/bridge-updates.md`.

## Connection Diagnostics Rule

Relay socket diagnostics use a server-generated per-socket UUID persisted in WebSocket attachments; never derive it from credentials or user/device identity. Preserve it across attachment updates and hibernation. Keep raw IDs and secrets redacted. Pairing/connection triage follows `docs/3.0/20-connection-diagnostics.md`; distinguish local logs, cloud logs and measured end-to-end evidence.

The standalone `scripts/diagnostics/codex-roster.mjs` checks an existing authenticated loopback Codex Bridge without starting or stopping native/Relay processes. Keep its read-method allowlist, 20-second RPC / 90-second total budgets and Mobile catalog validation bounds. Output only fixed categories, counts, durations and invalid field names; never output payloads or credentials. A local pass is not proof of the phone/Relay path or inference. Its corrupted-input/socket tests belong in the CI-safe gate.

Production observability records sanitized application logs only: keep invocation logs and traces disabled and query-string redaction enabled. Mirror approved cloud settings in the ignored deployment configs; each Registry service binding must target its own backend/environment Relay. Configuration-only version changes still require refreshing the recorded production deployment anchors and verifying source hashes.

Observe Relay cold initialization only when its serial authenticated rehydration fails or exceeds one second. Record fixed stage categories and bounded I/O wall durations; preserve the constructor input gate and awaited heartbeat setup. Workers clocks exclude pre-constructor wakeup/queue time and do not measure synchronous CPU time.

Connection observability is metadata-only and fail-closed: allowlist fields and string categories; never record messages, prompts, tool output, request/response bodies, native stderr/errors, credentials, raw URLs/paths, IP/SSID or device labels. Keep only existing server-generated per-socket diagnostic UUIDs, never add stable identities for triage. Unknown failures and timeouts do not prove phone network failure. Registry unknown routes use a fixed placeholder; transport exceptions use fixed reasons. See the evidence rules in `docs/3.0/20-connection-diagnostics.md`.

Owner-heartbeat fallback diagnostics describe only the current authenticated socket's bounded local Relay action. A successful send is not peer receipt or backend health; keep nonce/payload and exception text out of logs, and preserve diagnostic throttling through hibernation.

## Independent OpenClaw Client Channels

Negotiated `bridge.client-sockets.v1` uses authenticated owner secondary sockets bound to server-generated full-client socket diagnostic IDs. Keep each local Gateway handshake isolated, preserve raw 8 MiB frames, and reconstruct routes from attachments after hibernation. Restricted pairing sockets cannot become channel targets. Hermes and legacy owners retain their existing policies.

Before handling any frame, verify that its WebSocket is still the current owner, client, pairing client or secondary channel. Recheck the captured owner socket after awaited lease persistence before routing; do not rely on instance IDs or storage input gates as the only generation fence. Buffered frames and late close/error events from replaced sockets must not alter the replacement's routing, rate limits or heartbeat watchdog. Replacement logs link only validated server-generated diagnostic UUIDs; distinguish owner/channel/client sockets and include close codes without logging peer-supplied close text.

## Worker Toolchain Audit

Keep the root Vitest worker pool pinned to patched `tinypool` 2.1.2, compatible with the repository’s Node 22 baseline, and root/standalone Mobile source maps pinned to `source-map-js` 1.2.2. Audit both lockfiles; preserve existing approved exceptions without broad suppression.

Keep shell-quote pinned to patched 1.11.0 in both install entry points, and in the root overrides the Claude Agent SDK's MCP SDK peer pinned to patched 1.32.2 and ts-jest's handlebars to patched 4.7.10.

Keep Wrangler on a security-patched v4 release (current minimum 4.153.0, the first whose Miniflare pins patched sharp 0.35.5 and undici 7.30.1) with its matching Miniflare/workerd dependencies. Do not force a transitive native override to hide an audit finding; validate the resolved lockfile with both dependency audits and v1 replay after toolchain changes.

## First Registry migration recovery

Prepare and verify fixed recovery bundles with `scripts/release/registry-recovery.mjs` before first production DO migration; follow `docs/3.0/registry-recovery-runbook.md`. Preserve `PairRegisterRateLimiter`, its binding/migration, and registration safety in a forward recovery deployment. The release matrix tests these bundles; local workerd success is not Cloudflare control-plane migration evidence.

## Production admission and alerting

Preserve machine API challenge exemptions without skipping rate limiting. Review both backend route maps and shared-IP reconnect headroom before changing edge admission. Keep authenticated health probes usable; return JSON 429 for admission rejection. Current settings, limitations and rollback are in `docs/3.0/security-admission-2026-09-21.md`; budget/DDoS notifications do not prove daily usage or session-health alert coverage.

## Pi 3.1 extension

Owner-authorized Pi implementation is specified in `docs/3.1/pi.md`. Pi is an independent backend with explicitly authorized project roots and Clawket-owned RPC sessions. Its Registry/Relay example configs must use separate KV, room classes, rate limiter namespace and secrets. Preserve the OpenClaw/Hermes deploy units and contracts. Implementation and local tests do not authorize production deployment or publication. Isolated Preview deployment and testing follow the Preview exception in the Release Authorization Rule.

## Codex 3.1 extension

Owner-authorized Codex work is specified in `docs/3.1/codex.md`. New device pairing discovers saved projects and native thread directories; existing explicit project pairings remain scoped. Use Clawket-owned App Server processes and opaque native thread mappings. Preserve OpenClaw, Hermes and Pi. While a Desktop broker answers, native continuation routes through the desktop owner, and imported threads require an explicit no-owner response with no active native turn before local resume. Without a broker (CLI-only hosts and current Codex Desktop; owner decision 2026-11-21), any conversation, imported or Bridge-created, may be acquired through the native atomic writer lock on 0.153.3 and on 0.158.0 or later, with matching idle history and a proven pre-dispatch broker failure; the Bridge then leaves an idle conversation so the computer can continue it. A conversation held elsewhere is refused before anything is recorded; on macOS the phone may, after a confirmation that names the consequence, ask the ChatGPT app holding it to quit normally (never forced, never while any turn it holds runs) and then continue the original (owner decision 2026-12-03, `docs/3.1/codex.md`). A turn another process is running there is only read from native history for the phone to watch: the Bridge asks whether the conversation is held with a resume it gives up at once, and never sends to, stops or guides that turn. Unknown dispatch must never create a second writer. Codex Preview uses isolated resources and may be deployed for this authorized testing; production and publication still require authorization.

## Claude Code 3.1 extension

Owner-authorized Claude Code work is specified in `docs/3.1/claude-code.md`. Use the official Agent SDK and the installed unmodified CLI; authentication stays in Claude's native flow. Discover Desktop/CLI projects and histories read-only. An idle owner is still an owner; discovery and resume do not constitute live attach. Never take over an unknown or active owner, harvest Desktop credentials, or advertise unverified native control. Preserve existing backends and isolate any Claude Preview resources.

## DeepSeek Harness 3.1 extension

Owner-authorized DeepSeek Harness (`dsh`) work is specified in `docs/3.1/deepseek-harness.md`. The Bridge runs one Clawket-owned `dsh --profile acp` child (desktop-bundled runtime first, then the npm CLI) and reads `$DSH_HOME` history read-only. Never attach to the desktop's private Web Host or read its browser secret, and never start a second Web Host on the shared home (`workspace.json` has no cross-process lock). dsh's flock lease decides who writes a conversation; a refusal is `in_use`. Hold a conversation only while a turn runs or an approval waits. Preserve existing backends; DeepSeek Harness Registry/Relay resources are isolated per environment.

## Official Connection Domain Rule

Official Registry/Relay URLs and saved-alias normalization use the pure `packages/bridge-core/src/official-relay.ts` map. New traffic uses `clawket.ai`; custom/self-hosted URLs remain supported. Keep old Workers routes during the compatibility stage and preserve backend/environment resource isolation. Domain retirement and distribution remain separate owner-authorized operations; see `docs/3.1/connection-domains.md`.
