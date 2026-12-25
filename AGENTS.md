# Overview

This repository is the Clawket monorepo.

React Native `apps/mobile` is the supported client on iOS and Android. Native iOS (`apps/ios`, `packages/apple`) is a parallel experiment that never replaces it, its store identity or its release path without a later explicit owner decision.

## Clawket 3.0 Program Rule

1. `docs/3.0/` is the single implementation source for the 3.0 rebuild. Read `docs/3.0/README.md` first, then `docs/3.0/00-decisions.md` (product decisions; implementation may deviate only under the README deviation rules) and `docs/3.0/08-milestones.md` (execution order).
2. `docs/3.0/PROGRESS.md` is the shared progress log. Read its newest entries at the start of 3.x and 4.0 work, search it for the area you touch, and update it after every milestone.
3. Record human-only work in the `HUMAN TODO` table of `docs/3.0/PROGRESS.md` and continue only independent, authorized work. Respect owner testing checkpoints and the Release Authorization Rule below. Do not expand scope beyond the spec.
4. The v1 client protocol replay tests in `tests/compat/` are a deployment gate for Relay, Registry, and Bridge. Never deploy on a red run.
5. 4.0 work follows `docs/4.0/unified-architecture.md`; its product decisions are in `docs/4.0/unified-client.md`.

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
2. Every change, code or documentation, is one task: one branch named `<agent>/<topic>` from fresh `origin/main`, in one worktree made by `node scripts/worktree.mjs create <agent>/<topic>` and used by one agent. Worktrees live under `clawket.worktreeRoot`, or in `<checkout>-worktrees` beside the primary checkout when it is unset, never in temporary or session scratch directories. Each installs its own dependencies: never link another checkout's `node_modules`, because workspace packages resolve through relative links. Read-only investigation needs no worktree. Changes found in the primary checkout move out with `worktree.mjs adopt` once their owner agrees or has ended.
3. Verify with the narrowest checks, push, and open a PR to `main`; CI runs the full gate. When the required checks pass on a branch that is current with `main`, the agent squash-merges its own PR (standing owner authorization for task changes), then runs `worktree.mjs finish` to fast-forward the primary checkout and remove the worktree and branch. Resolve conflicts by merging `origin/main` into the task branch and pushing normally; the squash keeps `main` clean. Never bypass branch protection or force-push.
4. An opened PR is not a finished task. After every push, the agent waits in the same turn with `gh pr checks <number> --watch` and merges `origin/main` in again whenever it moves, until the PR merges. Nothing else wakes it: CI notifications never report success and there is no auto-merge. This repository rule overrides tool defaults that discourage polling CI. End a turn with an open PR only when it is blocked on an owner-only step, and say plainly that it is not merged.
5. Merge first, accept later: the owner accepts decided work on builds of `main`, and any fix becomes a new task. Open a draft PR and wait only when the owner asked to review first or the design is undecided. Merging is not a release; the Release Authorization Rule still governs packaging, deployment and publication.
6. Phones, simulators, native builds, typechecks and test runs broader than one file are exclusive: hold the matching `worktree.mjs lease` (`android`, `ios`, `simulator`, `heavy`) and release it when done. Phone installs never uninstall or replace the store app.

## AGENTS / CLAUDE Source Rule

`AGENTS.md` is the only authored instruction source in each directory. A sibling `CLAUDE.md` must be a relative symlink to `AGENTS.md`, not a copied document. When adding a directory-level `AGENTS.md`, add the matching symlink and keep detailed rules in the closest applicable file.

## Topic rules

Read the matching file before changing an area. Workspaces keep their own under `<workspace>/docs/rules/`, listed in their `AGENTS.md`.

| Before changing | Read |
|---|---|
| Relay, Registry, liveness, frame limits, socket diagnostics, admission, Durable Object recovery | [`docs/rules/relay.md`](docs/rules/relay.md) |
| `apps/link-worker`: rooms, admission, budgets, close codes, its log and deployment | [`docs/rules/link.md`](docs/rules/link.md) |
| Pairing links, codes and QR, `clawket pair`, Preview, official domains | [`docs/rules/pairing.md`](docs/rules/pairing.md) |
| Hermes, Pi, Codex, Claude Code or DeepSeek Harness support | [`docs/rules/backends.md`](docs/rules/backends.md) |
| `status`, `doctor`, `logs`, `reset`, `start`, `stop`, `install`, `uninstall` | [`docs/rules/cli.md`](docs/rules/cli.md) |
| CI jobs, check scripts, test isolation, dependency advisories, pinned toolchain | [`docs/rules/quality-gate.md`](docs/rules/quality-gate.md) |
| Who runs the 4.0 engine, how a program finds it, how one replaces another | [`docs/rules/engine.md`](docs/rules/engine.md) |
| `apps/ios` or `packages/apple` | [`docs/rules/native-ios.md`](docs/rules/native-ios.md) |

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
| `packages/inbox` | 4.0: shapes, keys, commands, phrases and client rules shared by every client and source |
| `packages/link` | 4.0: encrypted channel, invitation, sealing, 3.x fingerprint and limits; `@noble/*` only |
| `packages/engine` | 4.0: one inbox over every Agent on a computer |
| `packages/ui` | 4.0, planned: the client page for phone, desktop and web |
| `apps/link-worker` | 4.0: Cloudflare worker for rooms that cannot read what they pass on; push delivery follows |

## External Source Boundary

OpenClaw lives outside this repository, at `../../openclaw` from the root or `/Users/developer/Desktop/op/openclaw`. Hermes source is at `/Users/developer/.hermes/hermes-agent`: inspect it for behavior, protocol and debugging only, and never modify its code, tests or scripts. Implement Hermes compatibility inside this monorepo unless the user explicitly asks to change Hermes itself.

## Backend Identity Rule

Backend identity (which product) and transport identity (how it connects) stay separate everywhere. Gate unsupported operations through the central capability metadata in `packages/agent-protocol`, never through scattered backend checks or runtime failures.

## OpenClaw and Hermes Non-Regression Rule

**This is a mandatory, non-negotiable constraint for all changes.** Regardless of what you modify, you must **at the same time** preserve **connection stability** and **functional completeness** for both the **OpenClaw** connection path and the **Hermes** connection path. You must not fix or extend one path in a way that breaks, weakens, or incompletely supports the other.

## Repository Instruction Rule

When work touches a specific workspace or subdirectory, read the closest applicable `AGENTS.md` for that area and the topic files it lists for your change before making changes. Do not start implementation based only on the monorepo root instructions when a more specific directory-level instruction file exists.

## Documentation Rule

If you update `README.md`, you must update `README.zh-CN.md` in the same change so the English and Chinese versions stay aligned.

When implementation, architecture, or release behavior changes, update the durable documentation in the same change: the matching topic file in the closest `docs/rules/`, or the product document it links to. Prefer correcting or replacing an existing rule over adding one, and delete rules the code has outgrown.

`AGENTS.md` holds only what every task in its directory needs. Agents load it in full, and Codex stops reading project instructions at 32 KiB, so longer files are silently cut. `npm run check:docs` enforces the size limits and the topic index; run it after changing agent instructions.

## Cross-Client Consistency Rule

Owner decision 2026-12-15. Clawket has two client codebases: React Native `apps/mobile` (phone) and React DOM `apps/desktop`, whose renderer also serves the web client, so a desktop renderer change reaches the web too (check guest and read-only access there). Keep the clients consistent in rules, not in pixels.

1. Interpret Agent data and word it once: turn boundaries, what counts as a failure, system-injected rows, directive filtering, tool names, time rhythm, colors and brand assets. Such a rule lives in one pure TypeScript module with no React Native, Expo, DOM or Electron import, tested beside it and imported by both clients; never write a second implementation. That module belongs in `packages/inbox`, whose `AGENTS.md` lists the ones still elsewhere; backend contracts stay in `packages/agent-protocol`. A change that touches a rule still written twice moves it there in the same change.
2. Layout and input stay native to each client: sheets or side panels, long press or hover, density. Do not chase pixel parity.
3. A user-visible feature has one product-decision document (`docs/4.0/<feature>.md` or the spec it extends). When you create or change one, end the feature's section with its phone / desktop / web status: done, pending (naming its HUMAN TODO or task) or not applicable (with the reason). Client `AGENTS.md` files point to that document instead of restating the decision.
4. A pull request that changes what users see fills the template's other-clients line: synced here, identical through shared code, follow-up (named) or not applicable (reason). One pull request need not change every client. A bug fix first checks the other client's equivalent path.
5. Do not add CI checks on pull request bodies or a repository-wide feature matrix unless drift recurs under this rule.

## Local Test Resource Rule

Quality gate: CI runs `npm run check:required`. Checks fail on missing, malformed or empty input, print what they verified and carry a corrupted-input regression test. See [the full rule](docs/rules/quality-gate.md).

Owner rules (2026-09-26, after the development Mac froze three times): never run tests at full parallelism, and never run full suites locally unless the owner asks. Other agent sessions, simulators and builds share the machine's memory.

1. Verify with the narrowest affected test files, one at a time: `npx jest <file> --runInBand` in `apps/mobile`, or Vitest with `--maxWorkers=2` unless its config already limits workers or file parallelism. Report which files were verified.
2. `npm test`, `npm run mobile:test`, `npm run check:required` and directory-wide runs are owner-requested only, and then run in-band (`npm run mobile:test -- --runInBand`, as `test:required` does). CI is unaffected. Mobile Jest also defaults to two workers (`apps/mobile/jest.config.cjs`); never raise that cap.
3. Run one test process at a time, holding the `heavy` lease for anything broader than one file (Branch and Worktree Rule). Check `memory_pressure` and `ps` for another session's run first; never run tests beside `tsc`, builds, headless browsers or simulators, and never start other heavy work while a run is in the background.
