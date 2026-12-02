# Bridge 3.1.22 release

The owner authorized a Bridge npm patch on 2026-12-02 ("发布 3.1.22") so installed Bridges receive the Claude Code sign-in fix. Only the public CLI manifest/lock entry and publication guard advance to 3.1.22; internal workspace and App versions remain unchanged.

## Scope since 3.1.21

- PR326 (Claude Code): pairing requires Claude Code's own sign-in, because Claude Desktop's sign-in never reaches programs Clawket starts. A signed-out interactive pairing runs Claude's `auth login` in that terminal, while non-interactive pairing fails with the command. `health` reports `signIn`, and `status`/`doctor` name the remedy. A turn refused as `authentication_failed` ends with a fixed system notice instead of raw provider text, and history shows the same notice. The resolver now finds Desktop 2.1.33x build folders (`<version>/<build>/claude.app`). Codex and Claude Code session rows carry an additive `nativeOrigin` field. See `claude-code.md` and `codex.md`.
- PR325 (Mobile only): copy guidance for occupied conversations. It is not part of the Bridge package.

Older Apps ignore `nativeOrigin` and show the English notice text verbatim; current Apps localize the notice. No change to OpenClaw, Hermes, Pi or DeepSeek Harness pairing, the wire protocol or Workers. Publication does not update or restart installed Bridges, refresh pairing, distribute an App or deploy Workers.

## Verified publication

Pending.
