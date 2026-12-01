# Bridge 3.1.21 release

The owner authorized a Bridge npm patch on 2026-12-01 ("发布新的 Bridge 吧") so installed Bridges receive the Codex held-conversation fix. Only the public CLI manifest/lock entry and publication guard advance to 3.1.21; internal workspace and App versions remain unchanged.

## Scope since 3.1.20

- PR321 (Codex): a conversation the computer's ChatGPT app holds is reported as in use with the existing copy/recheck footer, never as "Choose permissions again before sending"; a native refusal no longer leaves a permanent permissions guard. See `codex.md`.
- PR314 (dependencies): Bridge runtime dependencies patched (MCP SDK 1.32.2, zod 4.6.7, body-parser 2.4.0).
- PR320 (DeepSeek Harness): included, but kept out of public discovery by owner decision: `pair choose` lists it only where a production pairing already exists, and hints/help omit it, because no store App pairs it yet. Explicit `--backend deepseek-harness` still works. Its Production Registry/Relay are already deployed and isolated.

No change to OpenClaw, Hermes, Claude Code or Pi pairing, the wire protocol or Workers. Older Apps and Relays are unaffected. Publication does not update or restart installed Bridges, refresh pairing, distribute an App or deploy Workers.

## Verified publication

Pending: recorded after the fixed artifact is built from merged main and published.
