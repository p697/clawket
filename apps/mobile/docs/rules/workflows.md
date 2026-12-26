# Mobile task workflows, widgets, sharing and archives

Read this before changing the area it covers. Paths in backticks are relative to `apps/mobile`; links are relative to this file.

## Mobile task workflows

`docs/3.0/24-mobile-task-workflows.md` records the owner's expanded release scope. Installed-skill selection is adapter-authored and scoped to the mounted Agent; selecting only prepares a draft. Conversation scheduling opens the existing editor for review and never creates a job immediately. Incoming native shares are copied to bounded app-owned storage before native acknowledgement, appended only after draft restoration and consumed only after the explicit submission receives a backend acknowledgement. Keep widget shortcuts content-free and route them through normal access checks; a voice widget tap starts the existing recording flow once foreground navigation and the scoped draft are ready. Native widget templates live in `native-widgets/` and regenerate through `plugins/with-home-widgets.js`. Current-run guidance must require an explicit runtime capability and the same run ID; failures retain the draft.

Personal MEMORY.md and USER.md corrections are free. Versioned personal documents and SKILL.md keep bounded local pre-edit snapshots; check current backend content before writing, retain a conflicting draft, and restore historical content into a reviewable editor before explicit save. Arbitrary file editing retains its existing gate.

Memory file rows and document titles use the original filename, including MEMORY.md and USER.md; do not replace filenames with localized display aliases.

Search opens the accessible main conversation and explicitly App-created sessions for free, including cached message details. Resolve connection/Agent access before history entitlements; imported sessions retain their existing Pro boundary. Never trust route params to grant access. Installed-skill draft prefixes are display metadata: restore their compact reference on re-entry, preserve the wire prefix, and clear the reference on send without recreating a hidden skill-only draft.

Dismiss composer focus before opening Add; sheet searches must use `SearchInput inSheet` so keyboard avoidance belongs to the sheet. A post-stream history read waits for an older tool-result read and bypasses its cooldown; abandon that delayed read when another run/session takes over. Model health opens with a configuration-only read, runs native connectivity probes only on explicit tap, and discards results after closing, disconnecting or changing adapters. Local document versions attach a hashed connection owner for connection-removal cleanup.

Long conversation imports in Cron start with a compact prompt preview and reuse the existing full prompt editor. Preserve the complete reviewable payload and keep scheduling controls reachable. Hermes no-delivery maps to native `local`; preserve existing external destinations on unrelated edits. An approval without a server-published deadline has no client expiry timer. Manual-session creation retains a returned backend session through local persistence retries and coalesces overlapping requests.

Conversation export is a client action under the same Agent/history access checks. The 3.x phone and the shared page use `packages/inbox/src/export.ts` for paging, limits and Markdown or JSON output. Export complete stable pagination or show a retryable error; never silently truncate, include system/tool internals, or embed private device paths and attachment bytes. Markdown/JSON sharing is explicit, temporary cache files are cleaned after the native share sheet closes, and connection/session changes invalidate pending loads.

Widget launches wait for navigation, connection restoration and an actual scoped Agent descriptor. Select its real main session and access gate; never open a placeholder main Agent while Hermes roster data is pending. Preserve one pending cold-start action through readiness and consume it once.

Session-list rows expose an accessible actions command and suppress a release click after long press. Session action, rename and confirmation sheets use explicit push stacking: minimizing the owning session panel can dismiss it and invalidate the child action. Export waits for the session panel to close; native sharing waits for the export sheet to close so FullWindowOverlay cannot cover the OS activity controller. Run records render Markdown with the shared chat renderer and omit optional metadata absent from the backend.

Incoming shared files retain at most 100 MiB in 200 owned groups; text-only shares create no directories. Explicit cache clearing removes consumed copies only after cache/favorites cleanup succeeds, holding the share-store queue and preserving every pending draft. Never evict unsent input to free space.

The incoming-share destination sheet previews images as compact thumbnails; do not expose Android content-provider numeric IDs as image titles. Text and document filenames retain their concise previews.

Android incoming text-file support includes the reviewed Expo Sharing parser patch (`scripts/patch-expo-sharing.mjs`); preserve stream URIs as files even for text MIME types. Do not replace it with automatic URL resolution.

Saved conversations are explicit bounded local snapshots of complete stable exports, separate from evictable chat caches. Basic save/read/single export is free after the source conversation's access check; full-text archive search and bulk export use a scoped Pro continuation. Preserve stored copies when capacity is reached or storage is corrupt; do not silently evict or truncate. Connection removal clears only that connection's snapshots. Archive native sharing waits for the owning sheet to dismiss; deletion confirms the saved copy, never the backend session. Document composer attachments use readable horizontal filename tiles; image previews retain square thumbnails.

Thread navigation into session/settings surfaces blurs the composer before presenting them. When completed-run history supplies a previously unseen paragraph, place it using the next confirmed transcript row while retaining live text/tool identities; never append pre-tool narration after the final reply.

Incoming-share acknowledgement compares the accepted submission, independent of a newer composer draft. Within one app lifetime, dismissed/handed-off pending shares do not reopen on foreground or unrelated deep links; an explicit OS share can reopen them, and a cold start still restores unconsumed input.

Android RemoteViews layouts must use supported widget classes; use a weighted empty TextView for spacing, never Space. iOS widget images belong in the extension asset catalog so WidgetKit can resolve named images. Compact Session Panel Agent/filter labels and search inputs bound font scaling; conversation names/previews keep full scaling with fresh native row measurements after a system text-size change.

Android widget geometry consumes the launcher-provided exact size set on API 31+, with an older-launcher fallback. Keep icon optical alignment inside the vector viewport; do not offset the circular touch targets to compensate for a bottom-heavy glyph. Scale capsule, circles, avatar and insets together; never center a fixed small control strip inside an expanded host. Validate actual launcher screenshots, including compact resize and night mode; compilation or successful inflation alone is not visual acceptance.

On Android, each visible shared Sheet consumes hardware Back before navigation. Dismiss only the topmost sheet through its current onClose callback; nondismissible sheets consume without closing. Unregister on hiding/unmount so normal chat Back navigation resumes. Cover nested sheets and callback changes.

Documents exceeding the bounded local version archive remain editable; show the version-history limitation when entering the editor, before saving. Keep ordinary document reading free of this extra notice.

Opening an installed skill's detail sheet dismisses the search keyboard first so its source and management actions remain reachable on both backends.

Skill readers render YAML frontmatter as a source block, never accidental Markdown headings; editing and version capture retain the exact original text. Suspend the version-history sheet while its native deletion confirmation is visible, so FullWindowOverlay cannot cover the confirmation.

Long-pressing an execution approval never grants permanent permission directly. Require explicit confirmation, retain the simple once/deny card, and bind that confirmation to the same still-pending request and advertised decisions; cancellation, resolution, expiry or request replacement must not authorize anything.

Session file retrieval is negotiated through `sessionFiles`, never inferred from backend identity alone. Keep listing metadata-only, downloads explicit and chunk-bounded, and temporary-file cleanup on cancellation/failure. Close the owning sheet before the system share sheet and reject stale connection/session completions. Basic file retrieval has no additional paid gate.

Successful scheduled-task creation shows one localized native acknowledgement after the editor’s closing transition. Failed saves stay in the editor; editing and cancellation do not show a creation acknowledgement.

Diagnostics loading mentions that checks may take a few seconds; completed results offer Run diagnostics again as a `card` button beside Attempt Fix; preserve backend capability/repair gates.

Bridge updates stays visible in Settings, marked only by authenticated evidence of an older Bridge. Every Bridge-backed adapter reports authenticated package-version evidence; direct OpenClaw is excluded. The page is state-driven (owner decision 2026-10-06): outdated connections, the command and the rest when an update is needed, otherwise a status page without the command; rows open the Connection page. Cache only credential-free evidence for saved connections and prune removed connections. Never infer age or upgrade success from offline state, copying/sharing, unknown version or Gateway version. Latest stable release checks are live at launch and on every Settings/guide focus (bounded, overlapping checks share one request; the saved result only covers the wait and failures) with manual retry; advertise the unified command only for published `updateProtocol: 1`, pinned to the checked version. Current handshake evidence supersedes saved evidence; retain the shared announcement/detail guide. When the current connection is outdated and negotiated `bridgeRemoteUpdate` (default off, enabled only by the Bridge handshake), the guide leads with `Update now` and folds the command behind a link that returns after a failure; the App-level `useBridgeRemoteUpdate` follows status through the restart and treats a lost poll as restarting. Never treat a start acknowledgement, copying or a reconnect alone as success (owner decision 2026-10-06, `../../docs/3.1/bridge-remote-update.md`). See `../../docs/bridge-updates.md`.

A phone opening from a linked computer waits for a painted, uncovered page and stays queued until that page acknowledges it. A replacement page receives the same pending opening. Route notification taps only by saved room. Leave legacy widgets and conversation links with the original native Thread while the source needs that reader. An incoming share stays in the phone's share store after the page opens and accepts the draft. Only receipt of a matching sent event consumes the accepted item.
