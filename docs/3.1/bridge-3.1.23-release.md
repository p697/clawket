# Bridge 3.1.23 release

The owner authorized a Bridge npm patch on 2026-12-03 ("发 bridge，然后我来验收") so installed Bridges can offer the phone the Codex quit-and-continue action. Only the public CLI manifest/lock entry and publication guard advance to 3.1.23; internal workspace and App versions remain unchanged.

## Scope since 3.1.22

- PR331 (Codex): on macOS device pairings without a Desktop broker, `health` advertises `sessionHolderRelease: 1`. A conversation held by the ChatGPT app's own Codex child carries `continuationHolderApp`, and `sessions.releaseHolder` asks that app to quit normally after the phone's confirmation, refusing while any turn the app holds runs. The phone's button, confirmation and 19 locales ship in an App update. See `codex.md` (Quitting the ChatGPT app from the phone).
- PR330 (Mobile only): scroll momentum while reading long history. It is not part of the Bridge package.

Older Apps ignore `continuationHolderApp` and `sessionHolderRelease` and keep the copy flow; a new App shows the action only with a Bridge that advertises it. Existing methods, OpenClaw, Hermes, Pi, Claude Code and DeepSeek Harness pairing and the Workers are unchanged. Publication does not update or restart installed Bridges, refresh pairing, distribute an App or deploy Workers.

## Verified publication

The fixed artifact was built from the PR332 head, whose source tree is identical to the merged main commit `9a508a951e1d56b00da4217c76ebd02236359b75` (tree `b347b755`), after PR332's eleven CI jobs passed (PR331's sixteen had passed). Gates:
- six publish-guard cases and documentation checks;
- two complete v1 replays (five files, 44 cases each);
- package verification: three files, four runtime boundaries, 107 runtime modules, 166 provenance inputs;
- an npm dry run;
- an isolated empty-auth installation of the tarball with exact bundle bytes.

The artifact is `p697-clawket-3.1.23.tgz`, 330,633 bytes, SHA-1 `e700780555f0a6e39c626f62264519301897a236`, SHA-256 `10537b3001d9ffaac46c1825c7efbc9ac19dec5b3f8acded22969b8c1476d61b`.

Fresh read-only exports of the seven production Workers matched the 3.1.22 bytes, versions, bindings and local configuration hashes. The release matrix passed four cases across seven service phases. No Worker was deployed.

Dependency review: a fresh installation reports two moderate findings, GHSA-x3ff-w252-2g7j in `@stablelib/ed25519` (no patched release) via `@anthropic-ai/claude-agent-sdk` → `@anthropic-ai/sdk` 1.16.0 → `standardwebhooks` 1.4.1. `standardwebhooks` 1.4.0 added that dependency on 2026-12-02, after 3.1.22 was published, so any fresh installation of 3.1.22 now has it too; it verifies webhook signatures, which the Bridge never does. The owner accepted this risk before publication. Both repository lockfiles still report cross-spawn GHSA-ghv9-86vm-4v8m and ws GHSA-37g9-w4hg-h9qr; both are bundle externals, and a fresh installation resolves the patched cross-spawn 7.1.2 and ws 8.23.1.

The owner signed in to npm and completed both security-key challenges. npm reports 3.1.23 published at 2026-12-03T06:02:21.144Z. Checks after publication, unauthenticated:
- `latest` reports 3.1.23;
- the public tarball matches the fixed artifact byte-for-byte;
- a fresh empty-auth installation of `@p697/clawket@latest` resolved 3.1.23 with the candidate's exact bundle bytes.

The phone action ships in TestFlight 3.2.0 (4), built from `da4d54a5` (PR331). Installed Bridges are not updated until their owners run `npx -y @p697/clawket@latest update` or update from the phone. Public 3.1.22 remains available for deliberate recovery. Evidence: `/Volumes/<external-drive>/clawket-release-evidence/bridge-3.1.23-20261203`.
