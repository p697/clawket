# Bridge 3.1.20 release

The owner authorized a Bridge npm patch on 2026-11-30, the same day as 3.1.19, after two Windows users from the iOS 3.1.2 launch cohort could not pair. The source base is `5e5b56d7`. Only the public CLI manifest/lock entry and publication guard advance to 3.1.20; internal workspace and App versions remain unchanged.

## Scope

PR308 is the only Bridge change since 3.1.19:

- A detached Codex, Claude Code or Pi child that fails before readiness sends its error to the launching terminal, which shows it with the logs command instead of only "exited during startup". A Windows user with Codex 0.39.0 saw only that line; the real reason was in the log.
- Version rejections name the found version and how to update.
- Claude Code's npm package installs a native `bin/claude.exe` (older releases shipped `cli.js`). `claude.cmd` now resolves to it, so npm installations on Windows are no longer reported as unavailable; npm's text placeholder gets a reinstall hint.
- `pair choose` prints a not-ready Agent's reason under its row.

No wire protocol, capability, dependency or Worker change. Older Apps and Relays are unaffected. Publication does not update or restart installed Bridges, refresh pairing, distribute an App or deploy Workers.

## Verified publication

The fixed artifact was built from merged main `0dd875223a28f1e88a83d4870aabaa1832b6b49f` after all eleven CI jobs of PR309 (and of PR308, including Windows/macOS) passed. Gates on that exact source: six publish-guard cases, documentation checks, two complete v1 replays (five files/44 cases each), package verification (three files, four runtime boundaries, 93 runtime modules, 149 provenance inputs), npm dry run, and an isolated empty-auth installation of the tarball (exact bundle bytes, update protocol 1, help, zero audit findings). The artifact is `p697-clawket-3.1.20.tgz`, 294,610 bytes, SHA-1 `69561f4275ea2fa3a13044f96ef3b58b15da3a72`, SHA-256 `e81f7c1e08a109193cd9e558f1bba96b2a964dad9cc35e1a8f271c9fb5168b21`.

Fresh read-only exports of the seven production Workers again matched the 2026-11-08 bytes, versions and local configuration hashes; the release matrix passed four cases across seven service phases. No Worker was deployed. The repository-wide audit assessment in `bridge-3.1.19-release.md` still applies; dependencies did not change.

The owner completed the publication security-key challenge. npm accepted the fixed artifact at 2026-11-30T06:10:35.342Z. Unauthenticated public version and `latest` report 3.1.20, the public tarball matches the fixed artifact byte-for-byte, and a fresh empty-auth installation of `@p697/clawket@latest` resolved 3.1.20 with the candidate's exact bundle bytes. Installed Bridges are not updated until their owners run `npx -y @p697/clawket@latest update` or update from the phone; the owner's Mac remains on 3.1.19. Public 3.1.19 remains available for deliberate recovery. Evidence: `/Volumes/<external-drive>/clawket-release-evidence/bridge-3.1.20-20261130`.
