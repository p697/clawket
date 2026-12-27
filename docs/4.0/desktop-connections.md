# Desktop connections

The trusted main process bundles `apps/bridge-cli/src/desktop/host.ts` separately from the published CLI. It shares native owner locks and phone pairing formats. No global Clawket CLI is required. Clawket Desktop discovers six local Agent backends. Install the Agents you want and sign in on this computer. Claude Desktop’s own sign-in does not authenticate the Claude Code SDK.

## Desktop-first pairing (2026-12-14)

[Setup guide](desktop-setup.md). The old phone chooser routed to one Registry. The host already discovers six backends and binds per-project and per-device owners. A computer is now the entry point for authorizing a set of those connections. It is not a new backend, a shared credential, or an entitlement identifier. Desktop and web have no subscription gate. The phone keeps its existing one free connection and Pro for additional connections.

1. Discovery attaches to healthy existing owners. One explicit action starts eligible local scopes serially. Skip unknown ownership, unavailable login, missing Pi project, remote peers and reconnecting rows. Check the new inventory after attempts. No implicit invitation, chat send or widening of saved project scope.
2. The owner selects up to 12 connected local scopes. The trusted main process checks the catalog and connection generation and creates a random 160-bit CKD1 ticket. Scan or enter the full ticket within 90 seconds. Six digits compare screens only. The existing encrypted single-guest device rendezvous uses the fixed device origin and the enroll lane. A joined room lasts at most five minutes. The browser never receives this authority.
3. The phone requests desktop.list and one desktop.invite per index, serially. With all scopes selected on both screens, Pro can also request desktop.follow once. Only the separate follow key survives the enrollment. Loss of a selected connection, replacement, expiry or closing the panel retires the ticket.
4. The phone confirms the set. Free users choose one available slot. Pro users can deselect any item. Recheck before requesting each invitation and before dispatching its claim. Require the expected official production Registry, transport and backend. Each result follows the existing validate, claim, validate, save, activate and probe path. Keep partial successes. Never replay an uncertain claim. The existing [foreground watcher limits](live-connections.md) still apply. A saved connection is not proof of live inference.
5. The desktop defaults to [computer-wide web access](web-service.md). A limited conversation visit or mobile delegation cannot be upgraded. Browser and desktop remain free.
6. Optional automatic connection checks the owner inventory at startup and every 30 seconds. It starts each eligible device at most once per desktop process. Turning it on saves at once and never holds the window: each row shows the Agent being started and the ones waiting, and setup stays until that batch has finished. Manual starts, exact projects and user approvals remain available. Computer grants dynamically include connected local scopes but never other computers.
7. Electron safeStorage protects up to eight trusted devices. No plaintext fallback. Mobile stores an independent device key and initial connection IDs in device-only SecureStore. Pro checks in the foreground on resume and about once per minute while at least one original connection remains. The encrypted phone lane lists at most 12 unseen local scopes per poll. An acknowledgement after an insert records a keyed scope digest (up to 256 per device). Duplicate identities never replace credentials or switch the active chat. First OpenClaw approval remains interactive. Removal on desktop retires the listener, not already claimed Relay devices.

### Phone setup and first chat

Welcome explains that the phone sends tasks to AI assistants on the computer. On small screens the cover gives both setup and the demo room before the installation guides. The [shared sample task](desktop-setup.md#先在电脑上聊天) begins as an unsent draft in local UI state. Sending, declining or approving never touches files, permissions, connections or conversation history.

The computer form accepts a full CKD1 ticket only on Production. Paste is explicit, masks the value and waits for Connect. Ignore clipboard results after an edit, a switch of form or a change of environment. Explain the six comparison digits inline. Switching to a single-agent code requires choosing a platform. This manual picker also includes [Local model](../3.0/15-local-model.md) in either environment. Switching back clears that field. No code, link or scope may be inferred from the other form.

After confirmation show the selected agents and preserve partial successes. A single ready connection offers **Open chat**. Check its ID, backend and availability again on tap, then use the usual onboarding route with its existing approval and session rules. Groups and pending connections go to **View chats**. If none succeeded, **Use a new code** returns to setup. Failure to enable Pro sync leaves saved connections intact. Never replay a claim or send a message on the person's behalf.

Compare the six digits with your own computer before confirming. Free users see the single-choice limit before the list. The action names the selected product or shows the group count. If the short name could mean several projects, the project title stays next to the action. When available, the native switch for future Agents stays beside it too. Only the switch changes sync so a tap on the label below a scrolling list cannot change it. Short windows and large accessibility sizes let both scroll with the list.

If the same product offers several projects with the same name, the desktop chooser distinguishes them by local number. Once the computer issues a ticket, both screens number identical choices in ticket order. If numbering differs, the computer also shows its local number. These labels are for this review only. Never send private identifiers, change the invitation order or renumber remaining choices.

On small phones, keep room for the six usual choices and let long project names wrap. During a group connection, show the current item and progress. If only some fail, explain at the top how to get a new code on the computer for those Agents alone. Only a single ready destination gets a centered confirmation with its own brand and an explicit chat action.

When that connection's live catalog already identifies the first chat, show its Agent's name and local avatar with the reviewed product or project. Omit a repeated name. The action is available immediately with the reviewed name alone during discovery. Never delay entry for a portrait or another request. If the displayed Agent or conversation changes before the tap, return to Chats so the person can choose again.

When the user taps Open chat for the reviewed live recipient, open that chat directly with Chats one step back. Only combine the two navigation steps when the current approval scan, permissions and announcement check are complete and no other launch action is pending. Otherwise keep the regular startup order.

In direct OpenClaw setup, keep both credentials masked. Turn off autofill for a Gateway token and identify a password as the current password. Show Connecting beside the spinner. When the handshake completes, use the current connection's live recipient and the same launch checks to open that chat with Chats one step back. Avoid flashing the inbox and its other conversations on the way in. Without a confirmed destination or when a launch step takes priority, keep the regular startup order.

The phone can start a validated Relay claim while the onboarding camera closes. Save or surface a failure after it closes. On first direct or scanned setup, adding the connection can already select it and complete the handshake. When that single new connection and its exact adapter are ready, probe it without selecting it again. Retries, additional connections and unsettled adapters keep their activation step. Background roster updates should leave the input fields alone.

On a wide iOS window, keep the sidebar hidden from the first welcome frame through the direct connection form. Restore the usual split view when the chat opens.

When an empty phone chat loads, let the Companion finish fading before showing either the greeting or suggestions in that space. Keep the composer mounted and show real messages as soon as they arrive.

On Android, keep the welcome page, demo, connection steps, direct form and computer review above the system navigation buttons throughout scrolling. On a short or wide phone, shorten the welcome illustration before reducing space for the actions. Preserve the keyboard reveal for codes and credentials.

The first tap on **Connect a computer** should open setup even while the welcome artwork is fading in. Size the cover from the current safe-area frame until the pane reports its own size. Keep the buttons still during the fade. When the demo closes, start from the current frame again in case the window changed. Phone implemented. Desktop and web use a different welcome layout.

Other ways to connect opens immediately. On short phones, allow a second tap to close the choices before scrolling new buttons under a finger. Reveal only the missing rows, respect reduced motion and return to the prior position on collapse unless the reader has scrolled. Selecting a platform opens its instructions at the top.

**Phone** done. **Desktop** done for issuing tickets and showing the comparison digits. See the shared sample above. **Web** not applicable because a browser cannot redeem a phone enrollment ticket.

### Pairing code readout

Before scanning, explain that the computer needs at least one connected local Agent for phone pairing. Guide the person from the bottom left of the chat list to the phone and code actions. Translate the instructions, keeping the menu labels exactly as they appear in the desktop app. The same directions work when a ticket expires.

If only part of a group connects, the phone points to **重新选择 Agent** and **生成配对码** on the computer. Name a single failed product only when it is unique on this ticket and has no project title. A number assigned to the current list cannot identify the same project on a new ticket.

After pairing, **Saved** means the phone has the connection. In a group of six, for example, one may be saved while the other five are online under the [foreground connection limit](live-connections.md#limits). Choose **View chats** and open the saved Agent to try connecting. The phone does not need a new invitation for a connection it has saved.

After a completed batch, Pro users can choose **Use a new code** alongside **View chats**. Open a blank add-connection screen above Chats. Back returns to the saved connections. Do not reuse the old code, request an invitation, or access the clipboard on this action. An interrupted batch or sync-only failure does not offer this shortcut.

The phone labels the full computer pairing field with its CKD1 prefix. A single Agent’s field names the chosen platform. Keep the full computer code masked and out of spoken labels.

Both ends of a comparison read all six digits separately, including leading zeroes. The phone review introduces their purpose. Keep the timer separate, preserve the visible number and leave the individual Agent’s pairing code with its original input instructions.

Phone, desktop and web share the digit formatting. The phone and desktop support the computer review. The web uses it only for its own connection and access reviews.

### Connecting a phone from the desktop (2026-12-15)

- Show the selected Agent names and projects. Switching to individual pairing preserves the computer selection. Never pick the first item of a group for the user. If a selection becomes unavailable, explain the reason and offer to remove it or return to device setup. Never add an Agent on refresh. Bind future sync consent to the original set and require all eligible connections.
- Scan the computer QR or explicitly copy the complete `CKD1-` code. Its six digits only compare the screens. Individual invitations keep their own optional input code and expiry. A QR-only invitation offers scanning alone.
- Hide the computer QR and copy action while the local service is unreachable or a selected connection is unavailable. Remove them after a matching phone joins. Keep the check digits until that session ends. The phone reports individual results. Retrying during or after phone review starts with an empty selection so successful connections are not preselected. An unscanned expiry keeps the selection. Both require a separate action to generate another code. A connection generation change returns to device setup. Never infer a successful claim, issue a replacement or replay a failed claim automatically.
- In a short window, scroll the choices and actions together so a person can review the selected projects before generating a code. Keep short selections beside the scan instructions. For a long selection, the count beside the heading moves focus to the full list below the code in ticket order. The list stays open through confirmation, including unavailable items. Keep the dialog title and close control in reach while scrolling.

Desktop done. Phone already supports the computer review and individual invitation paths. Web is not applicable because only the local desktop owner can issue phone invitations.

### Remaining gaps

- Individual Registry revocation remains separate. Temporary shares and older computer tickets do not upgrade silently. Re-pair explicitly for sync.
- Local model servers remain in the manual flow. Custom installations and existing stopped CLI owners may still need operator setup.
- A desktop installer needs a separate distribution decision. The mobile link targets checked-in setup instructions. Preserve CLI and individual QR fallback for existing installations.
- Verify with the desktop local-agents and web-link tests, mobile desktop-pairing, QRScannerScreen, GatewayScannerContext and Onboarding tests. Local web:smoke uses real WebSockets with simulated Agents and no live claims. For device acceptance use a new profile and two authorized Agents, verify one free choice, partial success, Pro multi-select, reconnection after restart and browser revocation.

## Recovery

A local client admits up to 15 ordinary requests plus one serialized health probe. A probe rejected locally by backpressure leaves the socket intact without extending its health deadline. A failed or timed-out round trip still retires it. A lost host child rejects pending RPCs, retires all device epochs and revokes outgoing grants. After confirmed exit, only inventory can start a fresh child. Repeated early exits use a 1–30 second backoff. Discovery never restarts an Agent or repeats an interrupted send. Hiding or quitting the window never initiates recovery.

The native Hermes main and its independent Bridge conversation can share an address. Recheck the catalog after reading a native main or returning a shared main. Discard a changed result and revoke the old authorization even if a phone created the new main before a desktop event arrived.

## Main-process contract

`createDesktopHost(onEvent, onDisconnect?)` returns the following asynchronous operations. The first callback receives a connection ID and a full authenticated event frame. The second reports a lost authenticated socket exactly once while open. Its connection ID travels separately from backend events. A timeout reading a catalog does not trigger it. The desktop revokes grants that include that connection and forgets in-flight projections before a replacement can inherit them. Treat event contents and successful RPC results as private conversation data. The renderer and web client need their own restricted operations and projections. Do not give them the host object, a generic method selector, native paths or credentials.

| Operation | Behavior |
| --- | --- |
| `current(id)` | Check the selected authenticated connection without waiting for other devices. This cannot launch or replace a runtime or reopen a lost socket. |
| `inventory()` | Returns an array with `id`, `backend`, `label`, `installed`, `connected`, optional project basename and optional `issue`. Refresh on wake and after a disconnect. Health is checked when the last proof is older than 20 seconds. |
| `start(id, project?)` | Connects the selected scope or starts its embedded runtime after explicit refusal. Returns a single inventory item. Choose project directories in the trusted native picker. |
| `call(id, method, params)` | Returns an authenticated RPC payload. Match response IDs on one socket. Timeouts and disconnects leave the delivery of a write uncertain. Reconcile session or prompt status before asking the user to retry. |
| `invite(id)` | Returns a one-time `qr` payload, optional secure `code` and optional ISO `expiresAt`. Only an explicit desktop action or a previously approved sync may request invitations. Keep these values in memory and clear them when the pairing view closes. |
| `close()` | Closes this host’s client sockets and stops only its own embedded runtimes. Quitting an embedded owner interrupts its own work. Hiding the window should leave it running. |

Device IDs are backend names. A project scope adds the existing 16-character project hash. Treat the result as opaque. Errors carry fixed categories in `code`. Examples include `project_required`, `sign_in_required`, `update_required`, `unverified`, `disconnected`, `in_use`, `unsupported` and `pairing_unavailable`. `connected` establishes that a local handshake succeeded. A `sign_in_required` issue can still block inference.

## Connection and pairing boundaries

- Codex and Claude Code support device or explicit project scope. Pi requires a project. DeepSeek Harness uses device scope. Reuse the default production CLI layout, exclude Preview, and leave custom paths and LAN bindings under CLI control. New embedded listeners bind only to loopback. Configuration is published after authenticated native readiness, with a fresh random token, an assigned port and exclusive file creation. Only a refused saved endpoint permits startup. Invalid state, a live lock, authentication errors or timeouts cannot authorize replacement.
- With no existing CLI Bridge, an approved Hermes start creates a loopback Bridge on a free port with isolated desktop state. The runtime can start its own Gateway and shares the [ownership record](../../packages/bridge-runtime/docs/rules/hermes.md) with the CLI. It must never replace an unrelated process, and it leaves the Gateway to a CLI Bridge that is paired or being paired. OpenClaw needs a running local Gateway and may require approving desktop and phone. On first authorized phone invitation, if no CLI relay config exists, register an independent official owner for that backend. Restore only that saved identity on a healthy local attachment. No Gateway password or persistent token in invitations.
- Desktop starts an official Relay for an embedded coding Agent only on explicit invitation or when restoring its saved Relay pairing. Refresh reuses the existing identity. A running external CLI with an official Relay pairing can issue a fresh QR without a restart. The desktop never replaces that owner or changes its local files. The QR alone does not prove remote reachability. Offline, LAN-only, Preview and custom deployments retain their own pairing flows.
- Refresh invalidates the preceding unused code and QR. Claimed devices keep their tokens up to the Registry limit, which defaults to eight. Claiming a new device beyond that limit drops the oldest token. External owners get QR-only refresh. An embedded responder offers six digits only after Relay readiness and explicit Registry v2 support. Missing or older session endpoints retain the one-time QR.
- The Electron launch environment must execute JavaScript-based Agent shims as Node when the resolver selects `process.execPath`. Keep the official Claude SDK external and available to the packaged host. Startup never copies user credentials into an app-owned login store.

## Verification

Build Bridge Core and Bridge Runtime before running `src/desktop/host.test.ts` in the Bridge CLI workspace. The isolated suite uses loopback sockets, a disposable home and an offline Pi JSONL child. It exercises ownership, reconnect, RPC correlation, invitations, signed challenges and an interactive tool and question turn.

After bundling the Desktop host, run `node apps/bridge-cli/scripts/desktop-smoke.mjs apps/desktop/dist/host.mjs` from the repository root. To check Electron, use its executable with `ELECTRON_RUN_AS_NODE=1` in place of Node. The harness starts a clean child, supplies a local fixture in place of the Agent, and verifies a second client can answer a pending question and close without interrupting the original client. Neither check establishes native provider inference, an actual phone claim or public Relay reliability.
