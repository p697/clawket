# Quality gate, release matrix and toolchain audit

Read this before changing the area it covers. Paths in backticks are relative to the repository root; links are relative to this file.

## Quality Gate Rule

1. `npm run check:required` is the CI-safe gate. Keep the six aggregate inputs in sync with the root scripts and gate tests. They cover static checks and typecheck, three in-band Mobile shards, Bridge, other workspace and tooling tests, v1 replay and the 4.0 browser page. Preserve all four protected check names. Desktop-affecting PRs and main pushes require Windows and macOS. Nightly and manual checks run the full suite including ARM Mac compatibility. Unknown changes require full checks. See [CI scope and failure evidence](../ci.md) for platform selection and build reuse.
2. Check scripts must fail with a non-zero exit code when their inputs are missing, malformed, or empty; they must not silently skip verification.
3. Checks must print the number or scope of verified items so an accidental coverage reduction is visible.
4. New check logic should expose testable validation functions and include a corrupted-input regression test.
   Keep [v1 replay listeners](../../docs/ci.md#local-test-reliability) bound to loopback. Resolve Worker ports from child readiness before probing health.
5. `test:release:compat` is the explicit release integration matrix: read-only production Worker exports are supplied through `CLAWKET_RELEASE_SNAPSHOTS`, exercised locally with historical and candidate Bridges. Missing snapshots must fail. Local code rollback is not proof of Cloudflare migration rollback.
6. Tests that require an external checkout or live service must have an explicit integration command and must not make the CI-safe gate depend on a developer's home directory. Keep the ordinary `npm test` command as the broader local suite.
7. Owner decision 2026-10-07: dependency advisories do not block PR merges. `npm run security:audit` checks both lockfiles in the independent weekly/manual `Dependency security review` workflow, outside the required gate; findings and malformed reports still fail that review. Before an authorized release, assess a fresh report against the actual shipped dependencies and record fixes or owner-accepted risks (see `docs/ci.md`). Suppressing a finding in the report needs owner approval, naming one advisory in one package with a reason and expiry; expired or unused exceptions fail the review. Current: GHSA-mrhx-c7xc-m3w5 in zod 3.25.76, Expo CLI build tooling with no patched 3.x, until 2027-01-31 (owner approval 2026-12-01); see `docs/ci.md`. The 2026-11-01 node-forge, braces and sharp exceptions were removed on 2026-11-30 after node-forge 1.4.4, Miniflare's patched sharp and the braces advisory's withdrawal cleared them. GHSA-qr28-fpjm-wq7f (decode-uri-component) was cleared on 2026-12-01 by React Navigation core 7.24, which drops query-string. Mobile's direct sharp build-tool dependency must use patched 0.35.5 or later.
8. `npm run check:boundaries` holds every workspace to one table of allowed imports. A pull request that creates a workspace adds its typecheck, tests and any CI job itself, and never earlier: see [Adding a workspace](../ci.md#adding-a-workspace).
9. `npm run check:wrangler` reads every committed Wrangler file, comments included, and accepts only placeholder ids and hosts. Real ones belong in the ignored `*.local.*` files.
10. `npm run check:ui-i18n` compares the 4.0 catalogs in 19 languages and looks up every phrase code found in source: see [The 4.0 clients](../../apps/mobile/docs/localization.md#the-40-clients).
11. `npm run check:ui-css` reads every style of `packages/ui/src`: the stylesheets, and what its scripts write as `style` or through `element.style`. A `style` that comes from another file or a call fails, because it cannot be read. It fails on a side of the screen named left or right, a movement along the line without `var(--dir)`, a text size in pixels, a media query other than hover, `env()`, a font or address from outside, and a class name with two meanings. What may differ is listed in `EXCEPTIONS` with its reason, and an unused exception fails. What only a browser can tell is in the `client` job: see [The client job](../ci.md#the-client-job).

`relay:test:integration` runs self-contained local Relay/model servers and recorded mobile adapters. Real local-model inference uses `test:local-model:recovery` (`CLAWKET_RECOVERY_CONFIG`) or `test:local-model:preview` (`CLAWKET_LOCAL_MODEL_PREVIEW_SMOKE=1`, optional model endpoint configuration); these commands fail when prerequisites are absent, never silently skip.

Local-model supervisor Start may wait on an authenticated Stop already in progress within the original 15-second Start deadline. Preserve immediate ordinary status and exclusive ownership. Retry a rejected control response only after a proven credential-generation change without launching another owner for that retry. Publish control credentials atomically. Unchanged invalid responses still fail. Keep process-test socket paths within the macOS Unix socket limit.

Windows ACL assertions must fail on command/module errors or missing paths. When invoking Windows PowerShell from PowerShell 7, resolve its security module from the invoked shell's `$PSHOME`; inherited module paths must not produce a false zero-access result.

## Worker Toolchain Audit

Keep the root Vitest worker pool pinned to patched `tinypool` 2.1.2, compatible with the repository’s Node 22 baseline, and root/standalone Mobile source maps pinned to `source-map-js` 1.2.2. Audit both lockfiles; preserve existing approved exceptions without broad suppression.

Both install entry points override node-forge, parse5, css-select (which carries domutils) and the 3.x `js-yaml` and 7.x/8.x `ws` lines to patched releases: see [the 2027-01-01 review](../ci.md#independent-dependency-security-review).

Keep shell-quote pinned to patched 1.11.0 in both install entry points, and in the root overrides the Claude Agent SDK's MCP SDK peer pinned to patched 1.32.2 and ts-jest's handlebars to patched 4.7.10.

Keep Wrangler on a security-patched v4 release (current minimum 4.153.0, the first whose Miniflare pins patched sharp 0.35.5 and undici 7.30.1) with its matching Miniflare/workerd dependencies. Do not force a transitive native override to hide an audit finding; validate the resolved lockfile with both dependency audits and v1 replay after toolchain changes.
