# 4.0 phone shell

Follow [the shared contract](../../../../docs/4.0/unified-architecture.md#9-between-page-and-shell) and [native build rules](native-build.md#the-40-phone-page). A build with `EXPO_PUBLIC_CLIENT=0` takes the classic path and never loads the client. Read the interface choice after the fresh-install gate. Only the user's explicit switch writes `clawket.interface.v1`. An unsupported WebView, missing bundle or repeated process failure returns to the previous interface for this run.

`NewApp` keeps the WebView below one native navigator. On an empty installation, show the existing native welcome route. The real registry and phone node stay inside the existing app lifetime. Until each source passes device acceptance, send its conversation key back to the native Thread. Resolve it against both the connection and its actual roster member and apply the same access and paywall checks.

- `PhoneBridge` verifies the last load, sender and per-process run. A process replacement clears the old page's handlers. Send larger responses in up to 128 fragments of 80 Ki JavaScript code units, never evaluating message text as source.
- The Android wrapper stops system and IME insets from reaching the WebView twice. Safe areas and final keyboard height go through the shared bridge. Native surfaces take precedence over page back handling.
- Keep lists, conversation snapshots, outbox and UI in separate files under `Documents/client/page/`. Loading the list never reads all the saved conversations. Store 3.x text only with the existing scoped composer drafts. Cache clearing leaves drafts and outbox intact. Explicit connection removal also removes that connection's saved page data.
- Recover scoped drafts as the roster fills in. A new edit wins over a late read of that conversation alone. Store private picker files in `Documents/client/pics/`, keeping handles in drafts and pending messages. Sweep only unreferenced files after both records can be read and their updates have reached disk. Share through a separate temporary copy with ordered byte ranges.
- Only a development build or app ID `com.p697.clawket.qa` with both `EXPO_PUBLIC_CLIENT=1` and `EXPO_PUBLIC_CLIENT_DEMO=1` can receive the offline demo. Wait for the registry to confirm zero real connections first. The demo receives no real data, writes no files, opens no links and performs no native account or source operations. Its connect action exits to native setup.

Phone implementation is gated for device acceptance. The desktop and browser clients use their own hosts and do not mount a mobile WebView.
