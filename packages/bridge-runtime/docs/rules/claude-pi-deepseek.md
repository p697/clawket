# Claude Code, Pi and DeepSeek Harness runtimes

Read this before changing the area it covers. Paths in backticks are relative to `packages/bridge-runtime`; links are relative to this file.

## Pi RPC runtime

`src/pi/` owns independent Pi RPC processes and private sessions for an explicitly configured project. Preserve the installed Pi's configuration and trust; never add automatic approval flags. Native JSONL v3 sessions (including an explicit native session directory) are read-only and can only be copied into a private branch. Remote requests use opaque session IDs, never filesystem paths or arbitrary RPC commands. Ordinary extension questions are not execution approvals.

Persist input fingerprints before acknowledging, serialize session mutations, never replay uncertain prompts, and keep Pi stdin open across phone disconnections. `agent_settled` is terminal; `agent_end` is not. Stop releases only owned children. Real-Pi tests are explicit integration tests and use isolated credentials/state plus a deterministic local model endpoint; required CI tests do not require Pi or inspect user home state.

Pi’s landing record must publish `kind: main` together with the Agent’s `mainSessionKey`; additional private/native sessions remain `direct`. Free main-chat access must not depend on a paid history entitlement.

Pi reset rotates private storage and clears transcript preview/activity and stale model metadata while preserving acceptance fingerprints; old network retries must never repopulate the reset conversation.

While an accepted Pi extension command is waiting before `agent_start`, history projects its in-memory input after completed native entries so phone recovery anchors the pending run to the current turn. Retire that projection on agent start or settlement; never write synthetic commands into native Pi JSONL.

Pi Relay owner-lease conflicts (HTTP 409) retry every two seconds within the startup readiness deadline; other failures retain exponential backoff. Only `relay.ready` resets recovery state, and retired socket events cannot affect the replacement.

`piEntries` (`src/pi/history.ts`) is the only parser of a native session file, and `src/pi/paths.ts` the only place that knows where they are. `PiCatalog` (`src/pi/catalog.ts`) lists the native sessions of all projects for the 4.0 engine; the Bridge does not use it. It reads headers and the current branch, never writes, and keeps the last good row of a file that is damaged for the moment. A `sessionDir` in one project's settings, or a relative one, names a place per project and is not searched.

## Claude Code Agent SDK

The 4.0 engine follows the stricter [Claude Code contract](../../../../docs/4.0/unified-architecture.md#13-claude-code). 4.0 does not take over a conversation a Claude desktop window holds, so every rule here keeps its full force.

Claude SDK rows with absent optional `cwd` are excluded from the eligible native catalog, without failing sync or borrowing a default/cached project. A complete scan withdraws their native lookup; imported/owned records keep their independently validated scope. Count fresh SDK identities before scope filtering so a full page of unscoped/foreign-project rows cannot hide later eligible sessions. Malformed present cwd, invalid required metadata, repeated identities and scan limits retain incomplete-scan protection.

`src/claude-code/` implements the independent Claude Code runtime using the official SDK and an explicitly selected installed CLI. Native discovery/history reads are read-only; an explicit send or model selection may resume a released imported session using its original ID/cwd. Require fresh native ownership evidence plus the shared Clawket [conversation lock](session-owners.md) before starting; keep an imported process at most two idle minutes after a settled turn, reusing it only when the roster is readable, lists no second process for the conversation and the transcript stamp (modification time and size) taken at settlement is unchanged; otherwise close it and run the ordinary owner checks. Never lengthen that hold or reuse on weaker evidence: Claude Code has no cross-process writer guard. Retain native source, opaque key and disabled rename/reset/delete actions; only an imported conversation whose folder or transcript is proven gone may be deleted from the list. Native IDs of deleted or reset Bridge-created conversations go to the index's bounded additive `hidden` list and stay out of discovery. Opaque mappings and acceptance fingerprints may be stored, transcripts and Claude credentials may not. Live ownership includes idle owners and unknown states fail closed. Keep native consent and question identities, respect abort signals, and declare only supported dialogs. See `../../docs/3.1/claude-code.md`; do not change another backend's process or native ownership protocol.

A Claude run ends for the phone when its reply's last top-level message ends with `end_turn` and text; the native `result` (which follows a summarising model call seconds later) only settles the process. While settling, accept the next send, never release, restart or re-verify the process, and keep process-lifetime decisions (`settled`, kept-process stamp, idle timers) on the native result. Keep cancellation, empty replies and other stop reasons on the native result. Claude reply deltas are interleaved with a whole-text `snapshot` chunk about every 1.5 s (up to 64,000 characters) so lost deltas repair themselves; do not remove it without another resync path.

Model choices retain native aliases and optional resolved IDs. Exclude exact native model-switch and interruption envelopes from human chat history and previews without stripping ordinary text discussing them.

System-written user rows (background-task, side-session, CI and cross-session notices, compaction summaries, client meta rows) never reach history or previews; leading `<system-reminder>` and `<artifact-view-context>` blocks are removed from what the person wrote. `claudeHistory` is the only place that decides this, preferring the native `origin`, `isCompactSummary` and meta fields over wording. It marks the first row after a finished reply with `startsTurn` when no visible prompt precedes it. Keep `end_turn` as evidence too: the SDK omits some of the rows that wake Claude. Notices delivered mid-turn split nothing.

Claude owned model reads use the bounded read-only `getContextUsage({ detail: 'summary' })` snapshot before the first prompt; control initialization alone does not report the selected model. Fence late snapshots against native init and confirmed selections. Persist observations separately from explicit launch pins, preserving legacy pins. Native-session views read only main-session transcript model evidence (bounded tails for large files) and project-scoped catalogs, never resume/adopt an original writer or infer an unknown model from the first catalog row. Native-completed model switches require their actual command argument, not a parsed display label.

Default Claude executable discovery prefers the newest runnable Desktop Code host runtime in macOS/Windows user data, then PATH/native CLI. The GUI and VM guest are not SDK executables. Explicit commands override automatic discovery; selected-runtime version/startup failures must not silently retry another installation. A Windows npm `claude.cmd` resolves to the package's native `bin/claude.exe` (only with a Windows program header; npm's placeholder gets a reinstall hint), then legacy `cli.js`. Version rejections name the found version and the update route. Use that same executable for SDK sessions and native owner queries. Layouts, minimum version and explicit real-model verification are documented in `../../docs/3.1/claude-code.md`.

## DeepSeek Harness ACP

`src/deepseek-harness/` drives the official `dsh --profile acp` automation server (ACP v1) and reads `$DSH_HOME` without writing it: list from log headers and the projection cache, history from session logs v4 (multi-frame zstd; frames are split before decoding). Refuse unknown log versions instead of guessing. A conversation is opened only for a turn, an approval or a model change, then closed after five idle seconds so the desktop can open it; the lease refusal is `in_use`, other refusals `ownership_unknown`. A chat created on the phone has no native conversation until its first message (an opened ACP conversation is persisted even when empty). Desktop-held conversations stay readable and are followed by polling the log while the phone views them. Provider failures reach the phone only as fixed messages. `sign-in.ts` decides which DeepSeek route has a credential, by presence only; every model list, default and turn goes through it (`docs/3.1/deepseek-harness.md`, Sign-in and model). The explicit live test is `CLAWKET_DSH_LIVE=1 DEEPSEEK_API_KEY=… npm run --workspace @clawket/bridge-runtime test:dsh-integration`.

Claude device discovery supplements native session directories with bounded, read-only project keys from the standard `~/.claude.json`; never expose configuration values or use this fallback across a custom `CLAUDE_CONFIG_DIR`. Explicit project pairings do not read the global project registry. Untitled Clawket-owned Claude chats take a bounded first-prompt title when accepting their first send; keep explicit/native titles and roll back metadata if acceptance persistence fails.

Claude metadata commits must flush the writable exclusive-create handle before atomic rename; reopening it read-only fails `fsync` on Windows. Preserve the old index on write/flush failure. Cross-platform IPC tests use Windows named pipes and platform-native path comparisons.

Claude service project scope uses `realpathSync.native` to match the catalog’s asynchronous native realpath; Windows 8.3 and full paths must not create different scope/cwd identities on restart.

## Hooks for the 4.0 engine

`@clawket/bridge-runtime/engine` exports these; no 3.x Bridge calls them.

- `PiRpc.pid` is the running child, so a search for another Pi on the same session file can leave it out.
- `DshService.nativeRef(key)` names the dsh conversation and its folder, and is undefined before the first message.
- `DshService.addProject(path)` makes a folder the user chose usable as `projectId` in `sessions.create` and refuses one that is gone. It stays in memory; dsh's own list of folders is not written.
- `DshService.prepareModel(key, choice)` sets the model and thinking level of the next message. Before the first message it only stores them, so no empty conversation appears in dsh. Later it changes the conversation at once like `models.select`, with the same sign-in rules (`src/deepseek-harness/sign-in.ts`). Model and level are both checked before either changes, so a refusal changes nothing. dsh cannot unset a level: `level: null` in an existing conversation sets the default dsh reported for new ones, and is refused while no new conversation has reported it.
