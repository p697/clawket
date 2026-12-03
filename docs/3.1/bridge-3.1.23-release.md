# Bridge 3.1.23 release

The owner authorized a Bridge npm patch on 2026-12-03 ("发 bridge，然后我来验收") so installed Bridges can offer the phone the Codex quit-and-continue action. Only the public CLI manifest/lock entry and publication guard advance to 3.1.23; internal workspace and App versions remain unchanged.

## Scope since 3.1.22

- PR331 (Codex): on macOS device pairings without a Desktop broker, `health` advertises `sessionHolderRelease: 1`. A conversation held by the ChatGPT app's own Codex child carries `continuationHolderApp`, and `sessions.releaseHolder` asks that app to quit normally after the phone's confirmation, refusing while any turn the app holds runs. The phone's button, confirmation and 19 locales ship in an App update. See `codex.md` (Quitting the ChatGPT app from the phone).
- PR330 (Mobile only): scroll momentum while reading long history. It is not part of the Bridge package.

Older Apps ignore `continuationHolderApp` and `sessionHolderRelease` and keep the copy flow; a new App shows the action only with a Bridge that advertises it. Existing methods, OpenClaw, Hermes, Pi, Claude Code and DeepSeek Harness pairing and the Workers are unchanged. Publication does not update or restart installed Bridges, refresh pairing, distribute an App or deploy Workers.

## Verified publication

Pending.
