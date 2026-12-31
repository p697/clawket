# CLI observability and lifecycle

Read this before changing the area it covers. Paths in backticks are relative to the repository root; links are relative to this file.

## CLI Observability Rule

1. `clawket status`, `clawket doctor`, `clawket logs`, and `clawket reset` must remain reliable for both OpenClaw and Hermes during coexistence.
2. Hermes detached bridge and relay processes must write to persistent Clawket-owned log files so product diagnostics work without attaching a terminal.
3. Diagnostics and reset flows may clean up only Clawket-owned Hermes config files and Clawket-started Hermes processes; do not mutate Hermes source trees or unrelated host processes.

## CLI Lifecycle Rule

1. `clawket start`, `clawket install`, `clawket restart`, `clawket stop`, and `clawket uninstall` must preserve OpenClaw's existing service lifecycle semantics.
2. Hermes support in those commands must be additive and limited to Clawket-managed Hermes bridge and relay runtimes.
3. `stop` and `uninstall` should stop Hermes runtimes without deleting Hermes config; `reset` remains the command that clears local Hermes state.
4. Hermes-only and Agent-only users must be able to use lifecycle commands without requiring an OpenClaw pairing config. The background service runs for them too and waits when nothing is paired.
5. Unified updates may refresh an existing stopped OpenClaw service registration, but must not install missing autostart or start a stopped runtime. Preserve the original launch registration for rollback; details are in `docs/bridge-updates.md`.

## Automatic start

Every backend except the terminal-owned local model comes back after a reboot, through the one service OpenClaw already had (`apps/bridge-cli/src/autostart.ts`).

1. A background Agent records its backend, configuration path and `PATH` under `~/.clawket/autostart/` once it is up. An explicit `stop` or `reset` removes the entry first, so the service never revives what the user turned off; `stop --backend hermes` leaves a marker for the same reason. On a supervised start the recorded `PATH` comes before the service's own.
2. `pair`, `start` and `restart` register the service when it is missing and start it when it is stopped. They never touch one that runs, and pairing an Agent only names the start command when starting a stopped service would also bring back OpenClaw or Hermes. They do nothing when `HOME` is not the account's own, because the login item would replace the real one: tests and sandboxes must stay behind that check.
3. The service starts entries whose owner lock is free and whose port refuses, at once after its own start and later only when they stay down for two rounds of 30 seconds. It reads the lock file and never polls a running Agent. A live PID counts as the owner only while its start time matches the recorded one (in the lock, or in `owner.lock.start` beside the bare PID of Codex and Pi), because a power cut leaves locks behind and the next boot reuses their numbers. It waits while an update holds its lock and slows down to 30 minutes for an Agent that cannot start.
4. It passes `--supervised`: the runtime then keeps running while the network or Relay is not ready, and Claude Code is not asked about its login before a phone connects.
5. systemd ends user services at logout. Pairing prints the one `loginctl enable-linger` command when lingering is off and never runs it.
