# Bridge 3.1.22 release

The owner authorized a Bridge npm patch on 2026-12-02 ("发布 3.1.22") so installed Bridges receive the Claude Code sign-in fix. Only the public CLI manifest/lock entry and publication guard advance to 3.1.22; internal workspace and App versions remain unchanged.

## Scope since 3.1.21

- PR326 (Claude Code): pairing requires Claude Code's own sign-in, because Claude Desktop's sign-in never reaches programs Clawket starts. A signed-out interactive pairing runs Claude's `auth login` in that terminal, while non-interactive pairing fails with the command. `health` reports `signIn`, and `status`/`doctor` name the remedy. A turn refused as `authentication_failed` ends with a fixed system notice instead of raw provider text, and history shows the same notice. The resolver now finds Desktop 2.1.33x build folders (`<version>/<build>/claude.app`). Codex and Claude Code session rows carry an additive `nativeOrigin` field. See `claude-code.md` and `codex.md`.
- PR325 (Mobile only): copy guidance for occupied conversations. It is not part of the Bridge package.

Older Apps ignore `nativeOrigin` and show the English notice text verbatim; current Apps localize the notice. No change to OpenClaw, Hermes, Pi or DeepSeek Harness pairing, the wire protocol or Workers. Publication does not update or restart installed Bridges, refresh pairing, distribute an App or deploy Workers.

## Verified publication

The fixed artifact was built from merged main `91b68affd8efc7b7e93e55e33dd2c6a5665fe8a0` after PR327's eleven CI jobs passed (PR326's thirteen had passed). The gates ran on the PR head, whose source tree is identical to the merge commit (`7dc31bb7`):
- six publish-guard cases and documentation checks;
- two complete v1 replays (five files, 44 cases each);
- package verification: three files, four runtime boundaries, 106 runtime modules, 165 provenance inputs;
- an npm dry run;
- an isolated empty-auth installation of the tarball: exact bundle bytes, zero audit findings, help without DeepSeek Harness.

The artifact is `p697-clawket-3.1.22.tgz`, 327,246 bytes, SHA-1 `b5ca62cbf838ed6934e8e8f5938f63ef8178fa63`, SHA-256 `a5badf4328d25789b1589d6415f8657040e46efc25f5b5f62a9b5e86040557fd`.

Fresh read-only exports of the seven production Workers matched the 3.1.21 bytes, versions and local configuration hashes. The release matrix passed four cases across seven service phases. No Worker was deployed.

The npm session from 3.1.21 was still valid, and the owner completed the publication security-key challenge. npm reports 3.1.22 published at 2026-12-02T02:23:09.895Z. Checks after publication, unauthenticated:
- the public version and `latest` both report 3.1.22;
- the public tarball matches the fixed artifact byte-for-byte;
- a fresh empty-auth installation of `@p697/clawket@latest` resolved 3.1.22 with the candidate's exact bundle bytes and zero audit findings.

Installed Bridges are not updated until their owners run `npx -y @p697/clawket@latest update` or update from the phone. Public 3.1.21 remains available for deliberate recovery. Evidence: `/Volumes/<external-drive>/clawket-release-evidence/bridge-3.1.22-20261202`.
