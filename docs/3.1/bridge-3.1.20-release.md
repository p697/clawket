# Bridge 3.1.20 release

The owner authorized a Bridge npm patch on 2026-11-30, the same day as 3.1.19, after two Windows users from the iOS 3.1.2 launch cohort could not pair. The source base is `5e5b56d7`. Only the public CLI manifest/lock entry and publication guard advance to 3.1.20; internal workspace and App versions remain unchanged.

## Scope

PR308 is the only Bridge change since 3.1.19:

- A detached Codex, Claude Code or Pi child that fails before readiness sends its error to the launching terminal, which shows it with the logs command instead of only "exited during startup". A Windows user with Codex 0.39.0 saw only that line; the real reason was in the log.
- Version rejections name the found version and how to update.
- Claude Code's npm package installs a native `bin/claude.exe` (older releases shipped `cli.js`). `claude.cmd` now resolves to it, so npm installations on Windows are no longer reported as unavailable; npm's text placeholder gets a reinstall hint.
- `pair choose` prints a not-ready Agent's reason under its row.

No wire protocol, capability, dependency or Worker change. Older Apps and Relays are unaffected. Publication does not update or restart installed Bridges, refresh pairing, distribute an App or deploy Workers.
