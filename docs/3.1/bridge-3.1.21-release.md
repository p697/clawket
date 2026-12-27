# Bridge 3.1.21 release

The owner authorized a Bridge npm patch on 2026-12-01 ("发布新的 Bridge 吧") so installed Bridges receive the Codex held-conversation fix. Only the public CLI manifest/lock entry and publication guard advance to 3.1.21; internal workspace and App versions remain unchanged.

## Scope since 3.1.20

- PR321 (Codex): a conversation the computer's ChatGPT app holds is reported as in use with the existing copy/recheck footer, never as "Choose permissions again before sending"; a native refusal no longer leaves a permanent permissions guard. See `codex.md`.
- PR314 (dependencies): Bridge runtime dependencies patched (MCP SDK 1.32.2, zod 4.6.7, body-parser 2.4.0).
- PR320 (DeepSeek Harness): included, but kept out of public discovery by owner decision: `pair choose` lists it only where a production pairing already exists, and hints/help omit it, because no store App pairs it yet. Explicit `--backend deepseek-harness` still works. Its Production Registry/Relay are already deployed and isolated.

No change to OpenClaw, Hermes, Claude Code or Pi pairing, the wire protocol or Workers. Older Apps and Relays are unaffected. Publication does not update or restart installed Bridges, refresh pairing, distribute an App or deploy Workers.

## Verified publication

The fixed artifact was built from merged main `cc259c63699555efa66e10d2f0591041a8bcddc2` after all eleven CI jobs of PR322 passed (the Windows compatibility job once more after a heartbeat `tick` arrived ahead of an expected control frame; macOS passed the same replay). The gates ran on the PR head, whose source tree is identical to the merge commit (`d8289c7f`). Gates: six publish-guard cases, six pair-choose cases, documentation checks, two complete v1 replays (five files/44 cases each), package verification (three files, four runtime boundaries, 105 runtime modules, 163 provenance inputs), npm dry run, and an isolated empty-auth installation of the tarball (exact bundle bytes, zero audit findings, help without DeepSeek Harness). The artifact is `p697-clawket-3.1.21.tgz`, 324,759 bytes, SHA-1 `733aa98bce94a2e71f538d8ee0e8d2d99bbaa134`, SHA-256 `47278f15d59af61388a0469b1f1d2cb2897346c7758efd6dc1130224e38c9eac`.

Fresh read-only exports of the seven production Workers matched the 3.1.20 bytes, versions and local configuration hashes; the release matrix passed four cases across seven service phases. No Worker was deployed.

The owner completed the login and publication security-key challenges. npm reports 3.1.21 published at 2026-12-01T14:56:15.762Z. Unauthenticated public version and `latest` report 3.1.21, the public tarball matches the fixed artifact byte-for-byte, and a fresh empty-auth installation of `@p697/clawket@latest` resolved 3.1.21 with the candidate's exact bundle bytes. Installed Bridges are not updated until their owners run `npx -y @p697/clawket@latest update` or update from the phone. Public 3.1.20 remains available for deliberate recovery. Evidence: `/Volumes/<external-drive>/clawket-release-evidence/bridge-3.1.21-20261201`.
