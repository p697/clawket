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
4. Hermes-only users must be able to use lifecycle commands without requiring an OpenClaw pairing config.
5. Unified updates may refresh an existing stopped OpenClaw service registration, but must not install missing autostart or start a stopped runtime. Preserve the original launch registration for rollback; details are in `docs/bridge-updates.md`.
