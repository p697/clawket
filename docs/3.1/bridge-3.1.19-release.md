# Bridge 3.1.19 release

The owner authorized a Bridge npm patch on 2026-11-30, after the first iOS 3.1.2 launch cohort showed Codex Desktop conversations that could not be continued and Claude Code first sends that hung on the public 3.1.18 Bridge. The source base is `68ab25af`. Only the public CLI manifest/lock entry and publication guard advance to 3.1.19; internal workspace and App versions remain unchanged.

## Scope

Bridge changes since 3.1.18 (details in `native-agent-experience-2026-11-21.md`, `codex.md` and `claude-code.md`):

- PR293: bare `pair` that finds nothing names Codex, Claude Code and Pi.
- PR294: a rejected native `account/read` no longer fails Codex health; an idle Bridge replaces its own App Server once (at most every ten minutes) after a login change.
- PR295: Claude Code waits for a first send's native start and names the macOS protected-folder prompt.
- PR296: without a Desktop broker, Codex continues any conversation through the native atomic writer lock on 0.153.3 and on 0.158.0 or later, with the existing idle-history and pre-dispatch checks.
- PR297: new Codex/Claude Code/Pi pairings put their chats folder in `~/Clawket/Chats`, outside Documents (existing pairings keep theirs); idle Claude processes and actionable diagnostics.
- PR300: the phone can watch a Codex turn the computer is running, read-only from native history.
- PR301: a continued Claude Code conversation keeps its process two idle minutes; chats deleted on the phone stay gone.
- PR302: Claude Code ends the phone's run when the reply ends, not when the native result arrives.
- PR303: Claude Code repeats the whole reply about every 1.5 seconds so deltas lost in a reconnect repair themselves.

No wire protocol, capability, dependency or Worker change. Older Apps keep working; the App-side halves of these fixes (#298, #299, #304, #305) need a separate App release. Publication does not update or restart installed Bridges, refresh pairing, distribute an App or deploy Workers.
