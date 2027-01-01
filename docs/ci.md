# Required CI checks

`.github/workflows/required-checks.yml` runs on PRs, pushes to `main`, nightly at 19:37 UTC and on manual dispatch. New PR pushes supersede older runs. Every main push completes. Keep the four protected names for the aggregate gate, Windows and macOS Bridge/Relay compatibility, and the Git-history secret scan.

The aggregate gate requires six results. Static checks start before typecheck. Three in-band Mobile shards, Bridge tests, other workspace and tooling tests, v1 replay and [the client job](#the-client-job) run alongside them. All checks, coverage thresholds and the independent dependency review retain their scope.

### Desktop compatibility

`scripts/ci/platform-changes.mjs` compares the PR head to its merge base or the push head directly to the previous main tip. A move counts at both paths. Mobile-only edits outside postinstall, ordinary docs and `packages/ui/` alone skip desktop work. The Link Worker participates in replay, so changes there count. Unknown ranges, failed detection, scheduled runs and manual runs require real checks.

Windows runs Bridge, Link and the local-model supervisor alongside a second job for the engine, historical replay and local-model integration. The protected Windows job accepts a skipped matrix only after a successful exclusion. macOS runs the combined suite on ARM64 (`macos-26`) under the protected `macos-latest` name. In the [same-commit comparison](https://github.com/p697/clawket/actions/runs/51920479500), ARM completed all checks in 7m33s. Intel timed out on a Bridge test after 8m12s of job time. Keep the original test deadlines. Keep both matrices independent with fail-fast disabled. An excluded Mac check uses a lightweight Ubuntu job so its name still resolves. Missing Mac output defaults to a real suite. Invalid matrix JSON blocks CI.

Desktop and Web share the existing typecheck and remaining-tests jobs. The latter runs the Desktop Vitest suite and builds the renderer, main process and embedded host without starting Electron or contacting an Agent.

## Import boundaries

`npm run check:boundaries` (part of `check:static`) holds every workspace to one table of allowed imports, `BOUNDARIES` in `scripts/ci/import-boundaries.mjs`. That table is the source: a document that repeats a row changes in the same pull request. The check reads the imports of every source file git knows, tests included, and prints the number of files, workspaces and crossing imports. The Swift folders are outside it. It fails on a workspace without a row, a row without source files, a file that does not parse, and an exception nothing uses. It cannot see paths a build script passes as strings, such as the bundler entry points in `apps/desktop/build.mjs`.

`npm run check:engine`, also part of `check:static`, reads the shipped source of `packages/engine` for three things its type check lets pass: a way around the public members of `bridge-runtime` (`any`, a double assertion, a member name in brackets, a replaced method, a subclass, a suppressed error), a program of the operating system started or named outside `src/platform`, and `bridge-runtime` loaded by anything `src/client.ts` loads. It prints the number of files.

## Adding a workspace

A script or job that names an absent package either fails or passes on nothing, so the pull request that creates a package also adds its checks. Until then its row in the import table is marked `planned`; once the folder exists, its rules apply and the check fails until the mark is removed.

Test keys and vectors are scanned with the pinned Gitleaks before they are committed. The CI scan reads all history, so deleting a value later does not clear it. A value it flags gets an exact-value, path-bound entry in `.gitleaks.toml`; the vectors of `packages/link` need none.

For every package:

1. Remove `planned` from its row.
2. Add `<name>:typecheck` and `<name>:test` to the root scripts. Append the first to `typecheck`, the second to `test` and `test:required:rest`. Vitest uses at most two workers. A suite without tests must fail, so do not pass `--passWithNoTests`.
3. Compare the total time of the run with the one before. The baseline of [main run 51527462896](https://github.com/p697/clawket/actions/runs/51527462896) is 9:45, and the desktop matrix should stay the slowest part.

Still to do for `packages/ui`, which exists: `check:ui-safety`, for raw HTML, `eval`, frames and remote pictures in Agent text ([section 19](4.0/unified-architecture.md#19-web-page-and-agent-written-content)). It joins `check:static`, with a corrupted-input test, no later than the pull request that first draws Agent Markdown.

`packages/engine` exists: its typecheck runs after `bridge:typecheck`, which builds Bridge Core and Runtime, and desktop jobs run the engine and link tests on Windows and macOS. `tests/client-engine` drives the page's state (`packages/ui`) over the real hub, because neither package may import the other; it is part of `test:required:rest` and runs alone with `npm run test:client-engine`. Once the CLI ships the engine, the same job packs the CLI and starts it there; a separate job would not be required for merging.

### Phone wiring

`apps/mobile` has its own lockfile for builds that install inside that folder. CI installs from the root only, so it stays green when that lockfile misses a package. A package the phone imports is wired like `packages/agent-protocol`:

1. A `file:../../packages/<name>` dependency in `apps/mobile/package.json`. npm does not install what a package outside the folder depends on, so its npm dependencies are listed there as well, in the same exact versions (`@noble/*` for `packages/link`).
2. Both `package-lock.json` and `apps/mobile/package-lock.json`, updated in the same commit.
3. `scripts/setup-mobile-node-modules.mjs` links every dependency of `apps/mobile/package.json`. Its test covers a workspace package and a scoped npm package.
4. An npm dependency published only as ES modules, such as `@noble/*`, needs an entry in both `transform` and `transformIgnorePatterns` of `apps/mobile/jest.config.cjs`.

### The client job

The `client` job runs on Ubuntu with `timeout-minutes: 15`:

1. Build `packages/ui`.
2. Run its browser checks under `xvfb` in the Electron that `apps/desktop` already installs. The `electron` package fetches its program only on request, so the job runs `install-electron` first. Noto fonts for the languages checked are installed when the mirror answers; without them the checks still measure, but the pictures show boxes.

A failed run keeps its pictures for a week as `client-screens`. They show the scripted scenes of `packages/ui/tests/scripted` and nothing else, so no other picture may be added to that folder. Locally: `npm run ui:test:browser -- --shots=<folder>`, under the `heavy` lease.

The pull requests that create them add two steps: build the phone bundle and run its check; pack the CLI and start its engine on Node 20.3.0 and 22.

Update the aggregate gate’s `needs` list, count and `scripts/ci/required-gate.test.mjs` together. Missing, extra and unsuccessful results fail the gate.

## Independent dependency security review

Owner decision 2026-10-07: newly indexed dependency advisories must not block ordinary PR merges. `.github/workflows/dependency-audit.yml` runs on main each Monday at 09:23 Asia/Tokyo (00:23 UTC; scheduled runs may be delayed) and supports manual dispatch from Actions. It has read-only repository permissions and audits committed lockfiles without installing dependencies. Findings, expired/unused exceptions and malformed reports still fail this independent workflow, keeping ordinary GitHub Actions failure notifications and a job summary; it is not a protected check or a dependency of the required gate. PR and main-push checks no longer use live advisory findings as a merge gate; npm may still print informational audit output during installation.

Before an authorized release, run `npm run security:audit` on the fixed candidate and save the current report. Review findings against the actual delivered product: Bridge package provenance/bundle externals, App bundled/native production dependencies, or deployed Worker dependencies. A development-tool finding alone is not evidence that the shipped product contains it. Record relevant fixes or the owner's accepted risk and rationale in the release evidence; do not silently treat a failed/incomplete audit as clean. The checker remains strict for report accuracy, but its exit code is not an automatic release decision. A report exception still names one advisory/package, reason and expiry with owner approval. This review never authorizes packaging, deployment or publication.

On 2027-01-01 both lockfiles again reported high advisories in node-forge, ws, js-yaml, parse5 and domutils. All had fixes, so no exception was added: node-forge 1.7.0, ws 7.5.16 (and 8.23.4 in Mobile), js-yaml 3.15.3 / 4.3.3, parse5 8.1.1 for the test DOM, and domutils 4.1.2 through a `css-select` 7.0.0 override. Override `css-select`, not `domutils` alone: css-select 5 takes `isTag` from domutils, which domutils 4 no longer exports. The App does not import `react-native-svg/css`, the only consumer. The root lockfile now resolves one `react-native-svg`, the version Mobile declares; npm did not apply the override to the second, workspace-nested copy. The node-forge bundled by the 3.x desktop build only signs its own certificate. None of these packages is part of the Mobile App bundle. zod GHSA-mrhx-c7xc-m3w5 stays excepted as above.

## Native Apple checks

`.github/workflows/native-apple.yml` independently builds and tests `packages/apple` on macOS for native package/App, native-contract, historical-fixture and workflow changes; it also supports manual dispatch. Markdown alone triggers neither native job. When the only affected native input is `packages/apple/Tests/ClawketRuntimeTests/Fixtures/sdk-history.json`, Swift package tests still read it and Linux validates it against Bridge producers. Only the iOS simulator job is omitted. Other native inputs, unknown ranges and manual runs keep both jobs. Keep the path list in sync with `nativeInputs` in `scripts/ci/platform-changes.mjs`.

The Swift 6 package preserves iOS 16.4/macOS 13 support. Discovery must produce a nonempty list, prints the verified test scope, and failures block that workflow. Tests include deterministic socket/clock regressions and a real loopback URLSession WebSocket roundtrip; they require no maintainer credentials, live Bridge or production service. The selected runner Xcode/Swift versions are printed; this gate does not require the owner's Xcode 27 installation. Existing protected checks and `check:required` keep their current composition. Before merging a matching PR, wait for this native check as well as the protected checks.

Local Swift builds/tests use the `heavy` lease, at most two compiler jobs, and one affected test file at a time. Native package tests are not phone/Relay/inference acceptance or release authorization.

## Build and checkout costs

`bridge:build` compiles Core and Runtime and bundles the CLI. Desktop jobs that just built it use `bridge:test:built` to reuse those outputs. The standalone CLI test and Linux `bridge:test:required` build dependencies first. The remaining Ubuntu tests and source replay prebuild Core only. Historical replay builds its pinned Bridges independently and needs full checkout, as do secret scanning and change detection.

## Local test reliability

Link simulations that advance the fake clock for many scenarios use one Vitest case per scenario. A single timeout around a long loop can leave it advancing the next test’s clock. Keep the per-case deadline and the assertions on event order.

Live OpenClaw, Hermes and historical Bridge replay use `--port 0` and `--inspector-port 0`. Each Wrangler child reports its bound loopback port through `DEV_SERVER_READY` before the harness probes health. An unrelated healthy listener cannot stand in for the test process. Explicit ports remain available to other callers.

Each backend starts a Relay first. Its Registry verification URL points to a loopback TCP listener held for the test, which pipes bytes to that backend's Registry once started. This resolves the circular dependency without reserving and releasing a future service port. Registry advertises the live Relay URL and test clients connect directly. Startup checks the verification path and tears down partially started groups on failure. No CI retries or changes to replay coverage are involved.

Bridge Runtime uses at most two Vitest workers. Windows test/hook budgets are 15 seconds because native Python/SQLite process startup can exceed the previous five-second test budget; POSIX retains its existing time budgets. v1 client replay uses the normal 35-second Bridge owner deadline instead of a five-second deadline with 250-ms probes. The independent client liveness assertions retain the 300-ms tick, 1.2-second negotiated expiry and legacy idle-client exemption. Production timers are unchanged.

## Failure investigation, 2026-10-06

QQ mailbox notifications were matched to the latest 100 Clawket Actions runs: 72 successful, 19 failed, seven cancelled and two running at collection time. A failed run and its later successful replacement can both belong to the same PR; failure-only email does not show the successful replacement.

| Failed runs | Cause | Status at investigation |
|---|---|---|
| 11 | Dependency audit: six `braces` runs; five stale branches with `source-map-js` / `tinypool` advisories | Current main has patched pins and the two existing owner-approved, expiring exceptions. Both lockfile audits pass with zero blocking advisories. |
| 5 | Mobile assertion, ESM mock, missing protocol branch coverage, updater launch mock, Windows child-exit assertion race | Subsequent PR revisions pass; preserve these gates. The newest child-exit correction belongs to PR #197. |
| 3 | Windows Python/SQLite five-second timeout; Wrangler `bind(): Address already in use`; legacy replay socket closed during idle assertion | Address test startup contention, inspector allocation and replay owner timing. The closed-socket log did not establish a production connection failure or identify its close reason. |

Representative evidence: [Windows timeout](https://github.com/p697/clawket/actions/runs/37406746005), [local port conflict](https://github.com/p697/clawket/actions/runs/37336882662), [legacy idle replay](https://github.com/p697/clawket/actions/runs/37306063105), [stale dependency pins](https://github.com/p697/clawket/actions/runs/37400433775), and [successful replacement for the newest failed PR run](https://github.com/p697/clawket/actions/runs/37421230237).

Keep failure notifications enabled. Genuine regression, new vulnerability, expired exception or runner failure must remain visible. These changes reduce avoidable failures and repeated work; they cannot guarantee that future PRs never fail.

On 2026-10-07, [Mobile 3.1.2's first CI run](https://github.com/p697/clawket/actions/runs/37574383974) passed typechecks, all Mobile shards, static tests, v1 replay and both desktop suites but failed the audit on three advisories newly indexed on October 6. Update the Claude Agent SDK's MCP SDK peer to 1.31.0, shell-quote to 1.11.0 in both install entry points, and Mobile's direct sharp build tool to 0.35.5. Miniflare still pins sharp 0.35.4 (including latest 5.20261006.0-alpha); the owner approved GHSA-wq5f-xc86-pv6w for that package through 2026-11-01. Keep the upstream Miniflare native dependency intact and remove this exception once the upstream fix removes the finding. Existing node-forge/braces exceptions and every other audit finding retain their gates.

On 2026-11-30 the weekly review had failed every week since the three exceptions expired on 2026-11-01 ([latest run](https://github.com/p697/clawket/actions/runs/46383388620): 21 blocking advisories in the root lockfile, 12 in Mobile's). Bridge runtime: the MCP SDK override moved to 1.32.2 and the lockfile to zod 4.6.7 and body-parser 2.4.0. Published Bridge updates install with `--package-lock=false`, so a clean install of 3.1.20 already resolved those versions and its production tree reports zero advisories. Tooling: Wrangler 4.153.0 (Miniflare pins sharp 0.35.5 and undici 7.30.1), handlebars 4.7.10, node-forge 1.4.4 and vite 7.3.8; the braces advisory was withdrawn. All three exceptions were removed. The new dev server keeps a connection alive after rejecting a WebSocket upgrade. The v1 replay harness had relied on `request.destroy()`, which no longer closes that socket once the response ends, so on Windows each killed Wrangler process left one unhandled ECONNRESET (44 of 44 cases still passed). The harness now destroys the socket itself; the production Bridge already destroys the response before reading it. Two findings remained in both lockfiles:

- GHSA-mrhx-c7xc-m3w5, zod 3.25.76: required by Expo CLI (`^3.25.76`, unchanged through 57.0.35); zod has no patched 3.x. Build-machine tooling. In the monorepo the MCP SDK also resolves to this hoisted copy; the published Bridge resolves zod 4.6.7.
- GHSA-qr28-fpjm-wq7f, decode-uri-component 0.2.2: through query-string 7.1.3 from `@react-navigation/core` 7.21.13, bundled in the App. The App passes no `linking` config and parses deep links itself, so React Navigation never decodes a URL with it. The fixed 0.5.1 is ESM-only while query-string 7 requires it from CommonJS, so an override would break it; React Navigation core 7.23 and later drop query-string.

On 2026-12-01 Mobile moved to React Navigation's 2026-10-13 release set (native 7.5.1, native-stack 7.21.0, elements 2.9.45, core 7.24.0, routers 7.6.5) in both lockfiles, which removes query-string and decode-uri-component. Core 7.25 was skipped because it requires react-is 19.3 while the App pins React 19.2.3. In the root lockfile native-stack had also resolved its own react-native-screens 4.23.0 while the App's native module is 4.26.2; both now share 4.26.2. zod GHSA-mrhx-c7xc-m3w5 is the only remaining blocking finding, pending an owner decision.

On 2026-12-01 the owner approved an exception for GHSA-mrhx-c7xc-m3w5 in zod until 2027-01-31, so release preparation (Mobile 3.2.0) and the weekly review no longer stop on it. In the Mobile lockfile only `@expo/cli` depends on zod and no App source imports it; in the root lockfile the hoisted 3.25.76 also serves the monorepo MCP SDK, while `apps/bridge-cli` and `packages/bridge-runtime` resolve zod 4.6.7. Remove the exception when Expo CLI moves to zod 4; if it is still needed at expiry, the review fails again and needs a fresh owner decision.

Follow-up: [main run 37422232668](https://github.com/p697/clawket/actions/runs/37422232668) failed in the macOS supervisor concurrent-start test after the initial sample was collected. A deterministic real-socket regression reproduces start failure when the credential read belongs to the old owner and the new owner rejects it; the old implementation fails, and bounded generation-aware retry passes. Control credentials are published atomically; unchanged malformed responses still fail. Short fixture-directory prefixes also keep canonical macOS Unix socket paths within the OS limit. This fixes the reproduced lifecycle race rather than weakening the process assertions; the original CI log only reported a command exit and did not expose its internal error.

[Main run 49570298429](https://github.com/p697/clawket/actions/runs/49570298429/job/152633809097) reported a rejected concurrent Start while the Stop test was waiting. The log does not identify the underlying socket error. The additional process test compares a normal status snapshot with a Start observing that same shutdown. Both Starts and Stop are observed together so a command failure identifies its action and cleanup waits for all results. See [starting during shutdown](3.0/21-windows-local-model-recovery.md#starting-during-shutdown).
