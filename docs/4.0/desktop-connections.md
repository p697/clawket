# Desktop connections

The trusted main process bundles `apps/bridge-cli/src/desktop/host.ts` separately from the published CLI. It shares the installed Bridge’s state layout, native owner locks, protocol and phone pairing format. A fresh installation needs no global Clawket CLI. The selected Agent must be installed and signed in on that computer. Claude Desktop’s own sign-in does not authenticate the Claude Code SDK.

## Desktop-first pairing (2026-12-14)

[Setup guide](desktop-setup.md). The old phone chooser routed to one Registry. The host already discovers six backends and binds per-project and per-device owners. A computer is now the entry point for authorizing a set of those connections. It is not a new backend, a shared credential, or an entitlement identifier. Desktop and web have no subscription gate. The phone keeps its existing one free connection and Pro for additional connections.

1. Discovery attaches to healthy existing owners. One explicit action starts eligible local scopes serially. Skip unknown ownership, unavailable login, missing Pi project, remote peers and reconnecting rows. Check the new inventory after attempts. No implicit invitation, chat send or widening of saved project scope.
2. The owner selects up to 12 connected local scopes. The trusted main process checks the catalog and connection generation and creates a random 160-bit CKD1 ticket. Scan or enter the full ticket within 90 seconds. Six digits compare screens only. The existing encrypted single-guest device rendezvous uses the fixed device origin and the enroll lane. A joined room lasts at most five minutes. The browser never receives this authority.
3. The only allowed calls are desktop.list once (backend and optional project basename) and desktop.invite once per listed index, serialized. No paths, conversation history or reusable secrets. A web delegation cannot invoke these operations. Closing the panel, replacement, renderer loss, expiry, quit or loss of a selected socket retires the room. Discard late results. Closing cannot undo an invitation already delivered or revoke an already claimed connection.
4. The phone confirms the set. Free users choose one available slot. Pro users can deselect any item. Recheck before requesting each invitation and before dispatching its claim. Require the expected official production Registry, transport and backend. Each result follows the existing validate, claim, validate, save, activate and probe path. Keep partial successes. Never replay an uncertain claim. The existing [foreground watcher limits](live-connections.md) still apply. A saved connection is not proof of live inference.
5. Web access retains the separate [temporary grant](web-service.md). One explicit selection suggests one concrete main or recent conversation per eligible local connection. Recheck the list before authorization. Changes clear send permission. Never infer permission for other or future chats. No Pro check on desktop or web.

### Remaining gaps

- This is a snapshot. Newly installed Agents require a new invitation. Durable computer trust, per-phone removal across unrelated Registries and automatic enrollment of future projects would need a separate device identity and revocation design.
- OpenClaw and Hermes still require configured official Relay owners for phone access. A clean computer needs guided owner bootstrap and health verification before those paths can match packaged coding Agents. Never replace a CLI owner or infer permission to restart Hermes from inventory. Local model servers remain in the manual flow.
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
| `invite(id)` | Returns a one-time `qr` payload, optional secure `code` and optional ISO `expiresAt`. Only an explicit action on the desktop may request or display them. Keep these values in memory and clear them when the pairing view closes. |
| `close()` | Closes this host’s client sockets and stops only its own embedded runtimes. Quitting an embedded owner interrupts its own work. Hiding the window should leave it running. |

Device IDs are backend names. A project scope adds the existing 16-character project hash. Treat the result as opaque. Errors carry fixed categories in `code`. Examples include `project_required`, `sign_in_required`, `update_required`, `unverified`, `disconnected`, `in_use`, `unsupported` and `pairing_unavailable`. `connected` establishes that a local handshake succeeded. A `sign_in_required` issue can still block inference.

## Connection and pairing boundaries

- Codex and Claude Code support device or explicit project scope. Pi requires a project. DeepSeek Harness uses device scope. Reuse the default production CLI layout, exclude Preview, and leave custom paths and LAN bindings under CLI control. New embedded listeners bind only to loopback. Configuration is published after authenticated native readiness, with a fresh random token, an assigned port and exclusive file creation. Only a refused saved endpoint permits startup. Invalid state, a live lock, authentication errors or timeouts cannot authorize replacement.
- Hermes requires a running authorized local Bridge and healthy Hermes API. No automatic gateway restarts. OpenClaw uses the local Gateway, its configured token or password, and a separate Ed25519 identity created on explicit connection. The user may need to approve the device in OpenClaw. SecretRef-only configurations and untrusted TLS certificates require the existing setup path.
- Desktop starts an official Relay for an embedded coding Agent only on explicit invitation or when restoring its saved Relay pairing. Refresh reuses the existing identity. A running external CLI with an official Relay pairing can issue a fresh QR without a restart. The desktop never replaces that owner or changes its local files. The QR alone does not prove remote reachability. Offline, LAN-only, Preview and custom deployments retain their own pairing flows.
- Refresh invalidates the preceding unused code and QR. Claimed devices keep their tokens up to the Registry limit, which defaults to eight. Claiming a new device beyond that limit drops the oldest token. External owners get QR-only refresh. An embedded responder offers six digits only after Relay readiness and explicit Registry v2 support. Missing or older session endpoints retain the one-time QR.
- The Electron launch environment must execute JavaScript-based Agent shims as Node when the resolver selects `process.execPath`. Keep the official Claude SDK external and available to the packaged host. Startup never copies user credentials into an app-owned login store.

## Verification

Build Bridge Core and Bridge Runtime before running `src/desktop/host.test.ts` in the Bridge CLI workspace. The isolated suite uses loopback sockets, a disposable home and an offline Pi JSONL child. It exercises ownership, reconnect, RPC correlation, invitations, signed challenges and an interactive tool and question turn.

After bundling the Desktop host, run `node apps/bridge-cli/scripts/desktop-smoke.mjs apps/desktop/dist/host.mjs` from the repository root. To check Electron, use its executable with `ELECTRON_RUN_AS_NODE=1` in place of Node. The harness starts a clean child, supplies a local fixture in place of the Agent, and verifies a second client can answer a pending question and close without interrupting the original client. Neither check establishes native provider inference, an actual phone claim or public Relay reliability.
