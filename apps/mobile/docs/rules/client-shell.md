# 4.0 phone shell

Follow [the shared contract](../../../../docs/4.0/unified-architecture.md#9-between-page-and-shell) and [native build rules](native-build.md#the-40-phone-page). A build with `EXPO_PUBLIC_CLIENT=0` takes the classic path and never loads the client. Read the interface choice after the fresh-install gate. Only the user's explicit switch writes `clawket.interface.v1`. An unsupported WebView, missing bundle or repeated process failure returns to the previous interface for this run.

`NewApp` keeps the WebView below one native navigator. On an empty installation, show the existing native welcome route. The real registry and phone node stay inside the existing app lifetime. Until each source passes device acceptance, send its conversation key back to the native Thread. Resolve it against both the connection and its actual roster member and apply the same access and paywall checks.

- Retry an unanswered phone handshake once at 65 ms, then every 300 ms. Cancel both timers on a valid boot. The page reveals cached titles while other accounts load and withholds message previews until access resolves. For an as-yet empty list, report the settled view or the reading state after at most 1.2 s so an unreachable account cannot trigger shell recovery. Draw the static Companion from the launcher geometry while waiting for the page, without a second bitmap decode. Drop the splash on the first `painted`, with a 1.5 s native fallback. Measure the visible list on screen independently.
- `PhoneBridge` verifies the last load, sender and per-process run. A process replacement clears the old page's handlers. Send larger responses in up to 128 fragments of 80 Ki JavaScript code units, never evaluating message text as source.
- On iOS keep the outer WKWebView scroll view fixed. The page handles the keyboard inset once and only its inner lists scroll.
- The Android wrapper stops system and IME insets from reaching the WebView twice. Safe areas and final keyboard height go through the shared bridge. Native surfaces take precedence over page back handling.
- Keep lists, conversation snapshots, outbox and UI in separate files under `Documents/client/page/`. Loading the list never reads all the saved conversations. Store 3.x text only with the existing scoped composer drafts. Cache clearing leaves drafts and outbox intact. Explicit connection removal also removes that connection's saved page data.
- Recover scoped drafts as the roster fills in. A new edit wins over a late read of that conversation alone. Store private picker files in `Documents/client/pics/`, keeping handles in drafts and pending messages. Sweep only unreferenced files after both records can be read and their updates have reached disk. Share through a separate temporary copy with ordered byte ranges.
- Only a development build or app ID `com.p697.clawket.qa` with both `EXPO_PUBLIC_CLIENT=1` and `EXPO_PUBLIC_CLIENT_DEMO=1` can receive the offline demo. Wait for the registry to confirm zero real connections first. The demo receives no real data, writes no files, opens no links and performs no native account or source operations. Its connect action exits to native setup.

Phone implementation is gated for device acceptance. The desktop and browser clients use their own hosts and do not mount a mobile WebView.

## Saved account actions

For a 3.x connection, pass the actual scoped assistant to native management. The poster sheet uses the same current account, membership and manual-session check as a saved favorite. It accepts one selected assistant reply, takes the identity from the phone and closes if access disappears. Opening the preview must never itself share or save anything. Do not offer these actions for a link with no saved account.

## Saved chat appearance

Use the native bubble and wallpaper resolvers for custom chat surfaces. Only resolved colors, a shared vector tile and an opaque photo handle reach the page. Resolve an old photo name in today's app directory. A new look invalidates the previous photo request even when the handle stays the same. If the file is unavailable, keep the built-in pattern. Plain, default chats keep the page's own styling.

## Linked computers

A 4.0 pair uses the same native camera and photo picker as a saved connection. Only an explicit computer scan or confirmed paste passes the raw string to the invitation reader. Older pairing payloads still go through the existing native parser, confirmation and environment checks. Never record a scan or claim in logs.

Keep private keys in the device-only SecureStore and only public records in the index. A pending key expires after ten minutes. A device removed from this computer cannot rejoin automatically. Commit a new record only after the encrypted hello for the offered key. Use the [upgrade rules](../../../../docs/4.0/unified-architecture.md#16-upgrading-a-3x-pairing) on the already active adapter only. A watcher never joins or starts an Agent. A legacy source remains available until the shared page has proof of replacement.

Wait for the registry to initialize before reconciling a free choice. If the list of linked Agents cannot be read, preserve its current choice and cooldown. Only a confirmed removal can release it. A verified re-pair may use the same id for new drafts, without restoring removed content. A free choice for a linked Agent belongs in the existing entitlement store. It never becomes a registry connection. Keep the original cooldown, grant no new migration grace for linking and carry the accessible member and app-created sessions only for a matching fingerprint. A confirmed phone creation in the outbox also records the exact linked slot, assistant and session. A first turn matching the pending creation nonce can arrive before the command response. Record that confirmation before dropping the outbox entry. A regular reply, unknown result or unpaired source cannot grant access. Only a matching accessible assistant can use those entries. Remove them on unlink while keeping 3.x records. Desktop and web use the shared source and pairing code. Key storage, scanning and subscription state are host-specific.
