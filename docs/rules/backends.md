# Hermes, Pi, Codex, Claude Code and DeepSeek Harness

Read this before changing the area it covers. Paths in backticks are relative to the repository root; links are relative to this file.

## Agent Protocol Package Rule

1. `packages/agent-protocol` is the backend-neutral contract boundary shared by Mobile and Bridge. Keep it pure TypeScript with no React Native or backend runtime dependency.
2. Define backend capabilities centrally in that package. Runtime adapters may downgrade declared capabilities, but must never advertise unsupported operations or upgrade the product matrix.
3. Keep transport identity separate from backend identity in all protocol descriptors and fixtures.

## Dual Backend Architecture Rule

During the OpenClaw + Hermes coexistence period, treat backend identity and transport identity as separate concerns.

1. Backend answers “what product is this?” and must be modeled explicitly (`openclaw` vs `hermes`).
2. Transport answers “how do we connect to it?” and must stay separate (`local`, `relay`, `tailscale`, `cloudflare`, `custom`).
3. Do not introduce new architecture that treats Hermes as just another transport mode beside Relay/Tailscale/Local.
4. Prefer centralized backend capability registries and adapters over scattered `if (backend === 'hermes')` checks.
5. If a page or action is unsupported for one backend, gate it through capability metadata instead of letting requests fail at runtime.

## Hermes Implementation Boundaries

1. Hermes adapter lifecycle state (run, session, stop) must be self-contained and deterministically cleanable inside the adapter layer.
2. Hermes relay must use isolated infrastructure (separate workers, KV, Durable Objects); do not modify OpenClaw relay deploy units or public contracts.
3. Hermes model switching is global-scoped only; do not build per-session model state.
4. Detailed implementation rules for each area live in the relevant workspace `AGENTS.md` files.
5. Hermes relay runtime health cannot rely only on websocket open state or cloud bridge attachment. When maintaining long-lived Hermes relay connections, prefer real request/response probes against the local Hermes bridge so stale bridge sockets are actively recycled.

## Pi 3.1 extension

Owner-authorized Pi implementation is specified in `docs/3.1/pi.md`. Pi is an independent backend with explicitly authorized project roots and Clawket-owned RPC sessions. Its Registry/Relay example configs must use separate KV, room classes, rate limiter namespace and secrets. Preserve the OpenClaw/Hermes deploy units and contracts. Implementation and local tests do not authorize production deployment or publication. Isolated Preview deployment and testing follow the Preview exception in the Release Authorization Rule.

## Codex 3.1 extension

Owner-authorized Codex work is specified in `docs/3.1/codex.md`. New device pairing discovers saved projects and native thread directories; existing explicit project pairings remain scoped. Use Clawket-owned App Server processes and opaque native thread mappings. Preserve OpenClaw, Hermes and Pi. While a Desktop broker answers, native continuation routes through the desktop owner, and imported threads require an explicit no-owner response with no active native turn before local resume. Without a broker (CLI-only hosts and current Codex Desktop; owner decision 2026-11-21), any conversation, imported or Bridge-created, may be acquired through the native atomic writer lock on 0.153.3 and on 0.158.0 or later, with matching idle history and a proven pre-dispatch broker failure; the Bridge then leaves an idle conversation so the computer can continue it. A conversation held elsewhere is refused before anything is recorded; on macOS the phone may, after a confirmation that names the consequence, ask the ChatGPT app holding it to quit normally (never forced, never while any turn it holds runs) and then continue the original (owner decision 2026-12-03, `docs/3.1/codex.md`). A turn another process is running there is only read from native history for the phone to watch: the Bridge asks whether the conversation is held with a resume it gives up at once, and never sends to, stops or guides that turn. Unknown dispatch must never create a second writer. Codex Preview uses isolated resources and may be deployed for this authorized testing; production and publication still require authorization.

## Claude Code 3.1 extension

Owner-authorized Claude Code work is specified in `docs/3.1/claude-code.md`. Use the official Agent SDK and the installed unmodified CLI; authentication stays in Claude's native flow. Discover Desktop/CLI projects and histories read-only. An idle owner is still an owner; discovery and resume do not constitute live attach. Never take over an unknown or active owner, harvest Desktop credentials, or advertise unverified native control. Preserve existing backends and isolate any Claude Preview resources.

## DeepSeek Harness 3.1 extension

Owner-authorized DeepSeek Harness (`dsh`) work is specified in `docs/3.1/deepseek-harness.md`. The Bridge runs one Clawket-owned `dsh --profile acp` child (desktop-bundled runtime first, then the npm CLI) and reads `$DSH_HOME` history read-only. Never attach to the desktop's private Web Host or read its browser secret, and never start a second Web Host on the shared home (`workspace.json` has no cross-process lock). dsh's flock lease decides who writes a conversation; a refusal is `in_use`. Hold a conversation only while a turn runs or an approval waits. Preserve existing backends; DeepSeek Harness Registry/Relay resources are isolated per environment.
