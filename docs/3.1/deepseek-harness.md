# DeepSeek Harness 3.1 extension

Status: owner authorized implementation, testing and low-risk server deployment on 2026-12-01 ("完整适配 DeepSeek Harness … 服务端只要对线上没有风险就可以直接发布"). App/Bridge distribution still follows the Release Authorization Rule. Research evidence: this page, measured against `@deepseek-ai/dsh` 0.2.2-rc.5 and the official macOS desktop app 0.2.2-rc.5 (Developer ID `NAN929V4UM`, notarized).

## Product boundary

DeepSeek Harness (`dsh`) is an independent backend (`deepseek-harness`). One Bridge pairs one computer and sees every conversation the computer's desktop app, CLI and the phone created. Desktop and CLI share `$DSH_HOME` (default `~/.dsh`), so there is one native history.

Upstream is a developer preview that warns of compatibility-breaking changes. The Bridge pins behaviour to measured formats (session log v4, projection-cache v1, ACP v1) and refuses, never guesses, when a format is unknown.

## Integration surface

Measured facts that fix the design:

- The desktop app runs a private Web Host on a random loopback port; its launch token is handed only to Electron over IPC. The Bridge cannot and must not attach to it, and never reads its browser-session secret.
- `$DSH_HOME/storages/workspace.json` (sidebar state) has no cross-process write lock (`dsh-storage-json`: last completion wins). A second Web Host (`dsh web`) on the shared home would silently overwrite the desktop's sidebar, so the Bridge never starts one.
- `dsh --profile acp` (official automation ACP v1 server over stdio) creates, lists, resumes, prompts, cancels and closes persistent sessions, offers `model` and `reasoning_effort` options, reports context usage and asks `session/request_permission` (allow once / reject). It writes only session logs and the projection cache, not `workspace.json`.
- Session logs carry a kernel write lease. Resuming a conversation the desktop holds fails with `already owned by an active write handle`. The desktop holds the conversation it shows and every conversation opened since it started, until it quits; all other conversations are free.
- ACP-created conversations appear on the desktop under Ungrouped with full history and token usage.
- The desktop bundles a runnable CLI at `DeepSeek Harness.app/Contents/Resources/runtime/cli/bin/dsh` (it runs Electron as Node). Desktop-only computers therefore need no separate install.

The Bridge therefore runs one Clawket-owned `dsh --profile acp` child per paired computer, multiplexing every phone conversation over it, and reads native history read-only:

| Need | Source |
|---|---|
| Conversation list, title, cwd, model, token totals | `sessions/--<cwd>--/<id>/session.v4.jsonl.zstd` header + `storages/session_projcache/sessions/<id>.json` |
| History | the session log (multi-frame zstd JSONL; Node's `zstdDecompressSync` decodes only the first frame, so frames are split first) |
| Live turn | ACP `session/update` |
| Watching a desktop-held conversation | re-reading the log tail every 1.5 s while the phone has it open |
| Skills | `<project>/.dsh/skills`, `<project>/.agents/skills`, `$DSH_HOME/skills`, `~/.agents/skills` (`dsh-skill-filesystem` rank order) |
| Instructions | `AGENTS.md` / `CLAUDE.md` in the project root and `$DSH_HOME` |
| Connectors and plugins | the desktop profile (`profiles/desktop`): `package.json` bundles and the `mcp` row of its composed configuration |

Native files are never written except through dsh itself. The Bridge's own state (pairing, default model, owned-session index) lives under `~/.clawket/deepseek-harness/`.

A confirmed missing sign-in or API key appears in the phone conversation. The user configures the computer and resends the message. A model refusal leaves the Relay connection usable.

## Ownership

- A conversation is writable from the phone only when ACP `session/resume` succeeds. A lease refusal is reported as `in_use` (desktop or another dsh holds it); any other refusal fails closed as `ownership_unknown`. Never kill or signal another dsh process.
- Blocked conversations stay readable and follow the desktop live. The phone explains that the conversation is open on the computer and that quitting DeepSeek Harness there (or continuing on the computer) releases it, and offers a status recheck.
- The Bridge closes an idle owned conversation (`session/close`) two minutes after its turn settles, so the desktop can open it again. A conversation with a pending approval or a running turn is never closed.
- Sends are serialised per conversation; a send whose outcome is uncertain is never retried automatically.

## Sign-in and model

dsh has two DeepSeek routes: `deepseek-official` needs an API key, `deepseek-account` the account sign-in. A new ACP conversation starts on dsh's own default, `deepseek-official`, even when only the account is signed in, and ACP lists the current model even when its route has no credential (measured on 0.2.2, 2026-12-24). Without the following rules every first message of an account-only user fails.

- The Bridge checks only whether a credential exists, never its value, and logs nothing: `refs.DEEPSEEK_API_KEY` and `records["deepseek-account-platform/default"]` in `$DSH_HOME/.credentials.yaml`, then `DEEPSEEK_API_KEY` in its own environment, in `.env` of the home directory (where it launches dsh) and in `$DSH_HOME/.env`. An unreadable file counts as having the credential. A route that lists more than one model under the current sign-in has one from elsewhere, such as a custom `apiKeyEnv`.
- A route without a credential is neither listed nor reported as the default. Before each turn, new or continued, a conversation on such a route moves to the same model on the other route, else to that route's first model. A saved default and a model chosen before the first message follow the same rule.
- Providers the user configured are never judged, and a conversation is never moved to one: that would send its content to another company. With no DeepSeek credential nothing changes, and dsh's refusal becomes the fixed sign-in message.
- The cached model list records the sign-in it was read under. After a change, the next model or profile read opens a phone-created conversation briefly to ask again, because ACP reports models only for an open conversation and opening one appends to its log. Computer-created conversations are not opened for this. An idle dsh process is replaced, since it reads `.env` only at launch.
- A new conversation always starts on dsh's own model and effort, whatever other conversations use. The cached defaults therefore come only from a newly created conversation. Before the first message the picker shows, in order, the choice made in this conversation, the saved default it was created with, then dsh's default, each after the rules above; a default not yet known is left blank.

Clients: phone done through the Bridge (no App change), desktop and web identical through the same Bridge. Takes effect with the next Bridge release.

## Scope of this increment (本期)

1. Pairing: `clawket pair` detects dsh (CLI on PATH, else the desktop bundle) and emits a DeepSeek Harness QR alongside other backends; `clawket pair --backend deepseek-harness [--local] [--preview] [--project <dir>]`; lifecycle `clawket deepseek-harness start|restart|stop|status|doctor|logs|reset`.
2. Conversations: list all native conversations grouped by project (cwd), new conversation in a chosen project (default `~/Clawket/Chats`), continue any free conversation, read-only live follow of desktop-held ones, stop a running turn.
3. Chat: streamed reply and reasoning, tool steps with input/output, approvals (allow once / reject), per-conversation model and reasoning effort, context usage.
4. Profile page (shared with Codex): projects, default model and effort for new phone conversations, token usage by day and model from native logs, skills (list and read), instruction documents (read and edit `AGENTS.md`), MCP connectors and plugins installed in the desktop app (read-only).
5. Isolated Registry/Relay (`deepseek-harness-registry` / `deepseek-harness-relay`, Preview and Production), with their own Durable Object class, KV, rate-limiter namespace and secrets.

Public visibility (owner decision 2026-12-01, Bridge 3.1.21): no store App pairs DeepSeek Harness yet, so `pair choose` lists it only on a computer that already has a production DeepSeek Harness pairing, and the pairing hints and `--help` omit it. `clawket pair --backend deepseek-harness` and `clawket deepseek-harness …` keep working for testing. Restore the listing in the Bridge release that follows the first App release supporting it.

## Next increment (建议下一期)

- Image and file attachments (needs an image-capable route and ACP image admission).
- Rename, archive, pin and delete: ACP has no such surface and `workspace.json` cannot be written safely while the desktop runs.
- Carrying the desktop's MCP connectors and plugins into phone conversations (ACP accepts stdio/HTTP MCP per session; plugins need a composed profile), and installing, enabling or removing them from the phone.
- Scheduled tasks (`schedule`), goals and plan mode, agent teams, `ask_user_question` (ACP has no elicitation).
- Account balance; DeepSeek account sign-in from the phone.
- A "copy and continue" branch for desktop-held conversations (ACP has no fork).

## Verification

- Self-contained tests: zstd frame splitting, log projection (messages, tools, reasoning, turn ends, interruption), catalog/projection parsing with corrupted input, ACP client against a scripted fake server (prompt, cancel, permission, lease refusal, process exit), ownership/idle release, executable discovery, model choice by sign-in (account only, key only, both, neither, own provider, sign-in after a failure).
- Explicit live test (`CLAWKET_DSH_LIVE=1`): real `dsh --profile acp` in an isolated `DSH_HOME`, two replies in one conversation, cancel, resume after restart. Fails when prerequisites are absent; excluded from the CI-safe gate.
- Local Relay test against local Workers; device QA on the owner's phone through Preview.
