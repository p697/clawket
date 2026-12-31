# Local model, Pi, Codex, Claude Code and DeepSeek Harness commands

Read this before changing the area it covers. Paths in backticks are relative to `apps/bridge-cli`; links are relative to this file.

## Local model Preview

`local-model pair` (also `pair --backend local-model`) runs a foreground, isolated Preview Bridge and prints a secure six-digit code only after Relay readiness. `local-model run` restores its saved configuration. Optional llama.cpp router startup must never replace an occupied port or terminate unrelated model processes. Local-model state is separate from existing OpenClaw and Hermes state. See `../../docs/3.0/15-local-model.md`. Model discovery goes through `discoverLocalModelEndpoints`: an unreachable address, a non-OpenAI-compatible reply, an empty model list or an unknown `--engine` must fail with the address and the `--base-url` / `--engine` remedy, never a bare `fetch failed`; keep its engine list equal to the Mobile onboarding tabs.

Windows local-model persistence uses `scripts/bridge/windows-local-model.ps1` and its detached supervisor. Restore existing pairing only; keep independent bundle snapshots, per-config exclusive control, bounded child restart backoff, and graceful IPC shutdown/parent-loss cleanup. Logon recovery is per-user, not a pre-login service. See `../../docs/3.0/21-windows-local-model-recovery.md`.

Supervisor Stop must wait for the owned child to exit before acknowledging; Start must wait out stopping instances. Install attempts use fresh release directories and validate the CLI before activation, never mutate a referenced snapshot. Cover these boundaries with process and Windows installation-failure regressions.

The CLI keeps `https-proxy-agent` as an explicit external runtime dependency for Relay-only proxy support; preserve it in the packaged install. Managed service proxy configuration must not modify global host networking.

Diagnostics resolve the invoked CLI symlink before matching managed process command lines; a global `clawket` symlink and its real bundle path must identify the same runtime. Status, doctor and lifecycle share `src/clawket-process.ts`: a runtime started by another published bundle (managed snapshot, npx cache, global install) is still a Clawket runtime, so `npx …@latest status` never reports a running Hermes runtime as stopped. Missing paths remain safe to inspect.

On an explicit `restart`, retire the owned Hermes Bridge and Relay children before the OpenClaw service launcher resumes. Its normal recovery path reuses healthy children, which must not leave a pre-upgrade runtime active. Keep Hermes API/gateway processes and pairing files intact; do not spawn duplicate children alongside the launcher.

A Hermes Relay command that deliberately yields to another owner stays alive with its diagnostic until explicit stop/restart. Do not let the service watchdog respawn a yielded instance and resume the ownership fight; signal shutdown must release the CLI keepalive handle.

## Pi project lifecycle

`pi pair` / `pair --backend pi` authorizes the current or explicitly selected project. Pairing starts an isolated background child only after readiness; `--foreground` keeps the terminal-owned path. Pi state/logs live under a project-specific Clawket directory. Temporary pairing output goes over parent IPC, never persistent logs. `pi start/restart/stop/status/doctor/logs/reset` (also `--backend pi`) operate on that configuration only; authenticate local control before stopping anything, never kill a process merely by PID/port. Like Codex, Pi and Claude Code pair/start/restart pass an owner lock after connection refusal only when its bounded PID probe returns `ESRCH` (`src/owner-lock-probe.ts`; bare PID or Claude's `{ pid, nonce }`); live, malformed and uncertain locks keep blocking, and the runtime constructor replaces the lock itself. Reset removes pairing and retains session files. Preserve explicit agent/session directories and never copy model credentials. Pi requires its own supported Node version; a Bridge installation alone is not proof Pi can run.

Repeated Pi pairing against an authenticated running owner must reuse its exact target and identity. Refresh the saved Registry access code and print a QR and a one-time link without stopping, registering, spawning, or rewriting its in-memory invitation/config; explicitly explain that six-digit refresh is unavailable on this path. Recover legacy Registry provenance only from a matching Pi invitation, never infer it from a Relay URL or send an existing secret to a different Registry. Changed explicit scope/options, uncertain owner authentication, or a locked owner without a listener must fail without replacement. Local repeats only reprint the existing local identity. Offline pairing retains its existing registration behavior; this exception does not add an invitation hot-update RPC.

## Codex projects

Persist Codex `desktop_ipc_diagnostic` metadata alongside native RPC diagnostics: only the timestamp, fixed operation/reason, pending count and optional frame size. Never spread a runtime diagnostic object into logs or include native errors, conversation identities, paths or request bodies.

Explicit Codex stop/restart/reset uses authenticated lifecycle control independent of native health. Older Bridges may confirm their authenticated `agents.list` identity after a native-health error; wrong identity, authentication rejection and uncertain timeouts never authorize a replacement. Only connection refusal means no local listener; never kill an occupant by PID or port.

Codex pair/start/doctor/status must preserve non-refusal health failures instead of treating them as an offline owner. Native-health rejection gives fixed explicit restart guidance without exposing the native error body; pairing must not spawn, stop or refresh Registry credentials on that failure.

After an explicit loopback connection refusal, Codex pair/start/restart may pass a stale owner lock only when its bounded valid PID probe returns `ESRCH`. Keep live, malformed and uncertain locks blocking; leave lock replacement to the runtime constructor's second ownership check. Never signal or delete a lock to make the check pass.

Pair chooser and pairing use the shared Codex executable resolver, including macOS desktop fallback when the default PATH CLI is absent. Missing authentication guidance must also work for desktop-only users; preserve explicit command selection and existing configuration scope.

`clawket codex pair` / `clawket pair --backend codex` creates a device connection by default, with a persistent chats folder for conversations that belong to no project. New Codex and Claude Code device pairings use `~/Clawket/Chats` (`src/device-chats.ts`, owner decision 2026-11-21): macOS asks at the computer before a new executable may read Documents, Desktop or Downloads, and nobody can answer that prompt from the phone. A saved device pairing keeps the folder recorded in its configuration, including the earlier `~/Documents/Clawket/Chats`; never move or re-point it implicitly. Explicit `--project` retains project-only authorization. Existing `--config` files never widen silently. Device lifecycle/state lives under `~/.clawket/codex/device/<environment>`; legacy project configuration stays in its hashed directory. Reuse the installed Codex credentials; never migrate them or change another client process. Local and Relay pairing must report readiness only after native initialization. `--preview` must use the isolated Codex Preview Registry.

Codex default state and listen ports are isolated by project and service environment. Refresh pairing through the existing Registry access-code endpoint so previously paired clients retain their identity. Codex and Claude Code refresh by restarting this Bridge without waiting for tasks (owner decision 2026-10-06): only this Bridge's own turns are interrupted, never Desktop- or terminal-owned work.

Codex first-time detached pairing must carry the resolved device scope into the child when adding a not-yet-created `--config` path. Repeated default pairing reuses that state; explicit project scope remains restricted.

## Claude Code projects

`clawket claude-code pair` / `pair --backend claude-code` uses the installed, unmodified Claude executable and device discovery by default. `--project` authorizes only that project. State, logs and Preview credentials live under the independent `~/.clawket/claude-code` tree; lifecycle commands stop only authenticated Clawket-owned runtimes. The official `@anthropic-ai/claude-agent-sdk` is an explicit package external, retained as a production dependency; do not bundle its assets or silently substitute its packaged CLI for the user's selected executable. Native authentication remains on the computer. See `../../docs/3.1/claude-code.md`.

Claude pairing requires Claude Code's own sign-in (`src/claude-code-sign-in.ts`): Desktop's sign-in never reaches programs Clawket starts. A signed-out interactive pairing runs Claude's `auth login` in that terminal; `--json` and non-interactive pairing fail with the command before registering or starting anything; an unreadable status never blocks. Status/doctor report `signIn: signed-out` only from the running Bridge's health. Claude pairing discovery and SDK startup share the runtime's Desktop-first executable resolver. Default macOS/Windows pairing prefers the installed Desktop Code host runtime, including Desktop-only machines, and retains CLI-only fallback. Explicit saved commands stay authoritative. Keep authentication/install guidance usable without a terminal CLI; no credential copying or existing Desktop owner takeover.

Claude first-time detached pairing must carry the resolved device scope into the child even when adding a not-yet-created `--config` path. Existing scoped configurations are never silently widened.

## DeepSeek Harness

`clawket deepseek-harness pair` / `pair --backend deepseek-harness` always pairs the whole computer (no `--project`; chats started on the phone default to the saved chats folder). The executable resolves desktop app bundle first, then `dsh` on PATH; `--dsh-command` pins a custom one. State lives under `~/.clawket/deepseek-harness/device/<environment>`; reset leaves `$DSH_HOME` untouched. Until a store App pairs DeepSeek Harness (owner decision 2026-12-01), `pair choose` lists it only where a production pairing already exists, and the pairing hints and help omit it; the explicit commands keep working. See `../../docs/3.1/deepseek-harness.md`.
