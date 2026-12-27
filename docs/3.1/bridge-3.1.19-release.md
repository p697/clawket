# Bridge 3.1.19 release

The owner authorized a Bridge npm patch on 2026-11-30, after the first iOS 3.1.2 launch cohort showed Codex Desktop conversations that could not be continued and Claude Code first sends that hung on the public 3.1.18 Bridge. The source base is `68ab25af`. Only the public CLI manifest/lock entry and publication guard advance to 3.1.19; internal workspace and App versions remain unchanged.

## Scope

Bridge changes since 3.1.18 (details in `native-agent-experience-2026-11-21.md`, `codex.md` and `claude-code.md`):

- PR293: bare `pair` that finds nothing names Codex, Claude Code and Pi.
- PR294: a rejected native `account/read` no longer fails Codex health; an idle Bridge replaces its own App Server once (at most every ten minutes) after a login change.
- PR295: Claude Code waits for a first send's native start and names the macOS protected-folder prompt.
- PR296: without a Desktop broker, Codex continues any conversation through the native atomic writer lock on 0.153.3 and on 0.158.0 or later, with the existing idle-history and pre-dispatch checks.
- PR297: new Codex/Claude Code/Pi pairings put their chats folder in `~/Clawket/Chats`, outside Documents (existing pairings keep theirs); idle Claude processes and actionable diagnostics.
- PR300: the phone can watch a Codex turn the computer is running, read-only from native history.
- PR301: a continued Claude Code conversation keeps its process two idle minutes; chats deleted on the phone stay gone.
- PR302: Claude Code ends the phone's run when the reply ends, not when the native result arrives.
- PR303: Claude Code repeats the whole reply about every 1.5 seconds so deltas lost in a reconnect repair themselves.

No wire protocol, capability, dependency or Worker change. Older Apps keep working; the App-side halves of these fixes (#298, #299, #304, #305) need a separate App release. Publication does not update or restart installed Bridges, refresh pairing, distribute an App or deploy Workers.

## Verified publication

The fixed artifact was built from merged main `ee6e23b95468977ef0d6e78779989438d9a2964f` after all eleven CI jobs of PR306 passed, including Windows/macOS. Gates on that exact source: six publish-guard cases, documentation checks, two complete v1 replays (five files/44 cases each), package verification (three files, four runtime boundaries, 93 runtime modules, 148 provenance inputs), npm dry run, and an isolated empty-auth installation of the tarball (147 packages, exact bundle bytes, update protocol 1, help). The artifact is `p697-clawket-3.1.19.tgz`, 293,720 bytes, SHA-1 `1d4a1814986b793912c27907aed14758814ff644`, SHA-256 `74fa36f8f23077ff79c083128af7dbd04098a37eb5d3a8bf9abb2602a2461361`.

Fresh read-only exports of the seven production Workers matched the 2026-11-08 bytes, versions and local configuration hashes; with them the release matrix passed four cases across seven service phases (28 phases, including published 0.7.0 Bridges and rollback). No Worker was deployed.

The fresh repository audit fails: 21 blocking high/critical advisories in the root lockfile and 12 in Mobile's, the node-forge and sharp exceptions expired on 2026-11-01, and the braces exception is now unused. The Bridge bundle inlines only its workspace packages and imports nothing but its six declared dependencies and Node built-ins; its isolated production tree (zod 4.6.7, `@modelcontextprotocol/sdk` 1.32.2, body-parser 2.4.0; no undici, node-forge, handlebars or sharp) reports zero advisories. No suppression was added; renewing or removing the expired exceptions is an owner decision.

The owner signed in to npm and completed the login and publication security-key challenges. npm accepted the fixed artifact at 2026-11-30T04:44:00Z. Unauthenticated public version and `latest` both report 3.1.19, and the public tarball matches the fixed artifact byte-for-byte (SHA-1, SHA-256 and SHA-512 integrity). A fresh empty-auth installation of `@p697/clawket@latest` resolved 3.1.19 with update protocol 1, the candidate's exact bundle bytes and zero audit findings. Installed Bridges are not updated until their owners run `npx -y @p697/clawket@latest update` or update from the phone. Public 3.1.18 remains available for deliberate recovery. Evidence: `/Volumes/<external-drive>/clawket-release-evidence/bridge-3.1.19-20261130`.
