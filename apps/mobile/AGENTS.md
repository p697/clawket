# Clawket Mobile workspace

This Expo/React Native app is the Clawket 3.x client for OpenClaw, Hermes, Codex, Claude Code, Pi, DeepSeek Harness and local models. Repository-wide rules still apply; this file contains only Mobile-specific implementation rules.

## Topic rules

Read the matching file before changing an area; a change that crosses areas reads each of them. They hold the detailed behavior, owner decisions and regressions already paid for. `rg <symbol> docs/rules` finds the rule for a component or field.

| Before changing | Read |
|---|---|
| Connections, pairing, health, recovery, Web Access and device sync | [`docs/rules/connections.md`](docs/rules/connections.md) |
| Chats and Agents lists, unread state, drafts, search, avatars | [`docs/rules/chats-and-search.md`](docs/rules/chats-and-search.md) |
| Sending, acknowledgement, history, reconciliation, streaming state, queue | [`docs/rules/chat-runtime.md`](docs/rules/chat-runtime.md) |
| `src/client`, bundled WebView, old-interface switch and phone recovery | [`docs/rules/client-shell.md`](docs/rules/client-shell.md) |
| `src/inbox-source`: 3.x connections as sources of the 4.0 client | [`docs/rules/inbox-source.md`](docs/rules/inbox-source.md) |
| Message bubbles, tool activity, work dock, chat motion, share posters | [`docs/rules/chat-presentation.md`](docs/rules/chat-presentation.md) |
| Scroll anchoring, history prepend, viewport or geometry capture | [`docs/rules/chat-scroll-qa.md`](docs/rules/chat-scroll-qa.md) |
| Text input, paste, attachments, voice, outbox | [`docs/rules/composer.md`](docs/rules/composer.md) |
| Model sheet, thinking, speed, permissions, tools and channels | [`docs/rules/models-and-tools.md`](docs/rules/models-and-tools.md) |
| Routes, onboarding pages, scanner, announcements, loading and error states | [`docs/rules/navigation.md`](docs/rules/navigation.md) |
| Tokens, sheets, buttons, cards, Companion art, app-wide motion | [`docs/rules/visual-system.md`](docs/rules/visual-system.md) |
| Session panel, previews, titles, paywall, redemption, Pro gates | [`docs/rules/sessions-and-pro.md`](docs/rules/sessions-and-pro.md) |
| Agent profile, documents, skills, Cron pages, backups | [`docs/rules/agent-management.md`](docs/rules/agent-management.md) |
| Widgets, incoming shares, export, archives, reply continuation | [`docs/rules/workflows.md`](docs/rules/workflows.md) |
| Pi, Codex, Claude Code and DeepSeek Harness behavior | [`docs/rules/backends.md`](docs/rules/backends.md) |
| Any visible text, locales, right-to-left layout | [`docs/rules/i18n.md`](docs/rules/i18n.md) |
| Analytics events, stored drafts, subscriptions, ratings | [`docs/rules/analytics-and-privacy.md`](docs/rules/analytics-and-privacy.md) |
| Expo config, native dependencies, install patches, store packaging | [`docs/rules/native-build.md`](docs/rules/native-build.md) |

Record new detail in the matching topic file. This file only takes rules that every mobile task needs.

## Sources of truth

1. For the 3.0 rebuild, read `../../docs/3.0/README.md`, `00-decisions.md`, the relevant specification, `08-milestones.md`, and `PROGRESS.md` before changing behavior.
2. Current implementation, tests, native plugins, and build scripts are authoritative when older documentation disagrees.
3. Read `docs/engineering-baseline.md` before dependency, Expo, React Native, Node, or native-project changes.
   Android paste input 2.0.1 / React Native 0.86.3 requires the reviewed `patch-paste-input-android-state.mjs` install patch: attributed text fragments must release their copied `ShadowView` props/state before entering input state. Keep tag, event emitter and layout semantics; review upgrades rather than bypassing exact-version/source checks. Installed clients need a native rebuild; JavaScript reload does not apply this patch.
4. Read `docs/design-system.md` before UI work. Exact product recipes live in `../../docs/3.0/05-visual-system.md`.
5. Read `docs/android-build.md` for Android packaging and `docs/android-onboarding.md` for a fresh build machine.
6. Release/update announcement content lives in `src/features/app-updates/releases.ts`: the complete 1.1.0 → 3.x history, newest first, with real store dates. Every `title` / `subtitle` / `tag` / release `summary` is a `chat` namespace key present in all 19 locales (`releases.test.ts` fails closed); `DYNAMIC_KEY_ORIGINS` in `scripts/i18n-prune.mjs` names the catalog as the origin of the dynamic `t(entry.*)` calls. Entry actions are `none`, `open_url`, `open_paywall`, plus the owner-approved 3.0 `open_bridge_upgrade` guide (2026-09-22); the Release Notes history renders entries inert. Mark bug-fix / store-rebuild versions `silent` so they are listed but never announced.
7. Client version changes must align `package.json`, `app.json`, both workspace lockfiles, and any locally generated iOS/Android projects. Keep the Bridge and shared package versions independent. Android store packaging must compare the computed code with the highest uploaded Play code and use an explicit higher override if needed. The release announcement catalog needs verified store dates and approved copy.

OpenClaw may be inspected at `../../../../openclaw` or `/Users/developer/Desktop/op/openclaw`. Hermes at `/Users/developer/.hermes/hermes-agent` is read-only unless the user explicitly asks to modify it.

`AGENTS.md` is the authored instruction file. Keep `CLAUDE.md` as a relative symlink to it; never maintain a copied sibling.

## Product architecture

- The app has one root native stack with content-owned headers. There is no bottom navigation; `@react-navigation/bottom-tabs` is a forbidden legacy dependency.
- Backend identity answers which product is connected: `openclaw` or `hermes`. Transport identity answers how it connects: local, relay, tailscale, cloudflare, or custom. Never model Hermes or Preview as a transport.
- UI and feature code consume `src/connection/` through the registry, adapters, descriptors, and capability metadata. Do not import wire transports or branch on backend in screens.
- Keep the OpenClaw and Hermes paths equally complete. Shared chat, storage, pairing, retry, and lifecycle changes require tests for both where applicable.

## Design essentials

Business UI consumes semantic theme values and shared primitives; it does not assemble local palettes, type scales, shadows, or sheet chrome.

Canonical structural families are `Space`, `FontSize`, `LineHeight`, `FontWeight`, `Radius`, `BorderWidth`, `ControlSize`, `StatusSize`, `PresentationColor`, and `Shadow`. `createSurfaceStyle` is transitional shared surface plumbing. Do not add aliases or revive removed token members.

Canonical colors are `canvas`, `canvasGrouped`, `surface`, `surfaceFloating`, `ink`, `inkSecondary`, `inkTertiary`, `line`, `accent`, `accentSoft`, `onAccent`, `scrim`, `good`, `goodSoft`, `warn`, `warnSoft`, `bad`, and `badSoft`. Ordinary UI must not hardcode colors. Use `PresentationColor` only for media, exported artifacts, and charts.

Required transitional and input primitives documented by the automated gate are `ActionButton`, `Button`, `Card`, `CompositionSafeBottomSheetTextInput`, `CompositionSafeTextInput`, `FormTextInput`, `PasteCapableTextInput`, `SearchInput`, `SettingsGroup`, `SettingsIcon`, and `ThemedSwitch`. New 3.0 work should prefer the complete canonical set in `src/components/ui/` instead of copying markup.

## Testing and completion

Use the narrowest useful test while iterating, one file at a time in-band. The milestone gate below runs in CI; locally it runs only when the owner asks, never at full parallelism (root Local Test Resource Rule). Mobile changes normally require:

1. `npm run mobile:typecheck`
2. `npm run mobile:test -- --runInBand`
3. `npm run mobile:check:design-system`
4. `npm run check:required`

Connection/protocol changes additionally require recorded adapter tests, relevant integration tests, and `npm run test:compat`. Native changes additionally require clean iOS Simulator and Android Debug builds. Interactive iOS Release acceptance must use simulator signing (`CODE_SIGNING_ALLOWED=YES CODE_SIGN_IDENTITY=-`); unsigned builds lack the simulated Keychain identity and cannot certify persisted preferences or connections. UI tests cover light/dark themes, capability degradation, page states, accessibility targets, token usage, and composition behavior; simulator screenshots are not an automated acceptance substitute.

Checks must report verified scope, fail when inputs disappear or become malformed, and include a corrupted-input regression for new validation logic. Never delete or weaken tests to reduce line counts.

Test transforms for ESM-only dependencies must match both Windows and POSIX separators. Keep `scripts/jest-paths.test.mjs` as the cross-platform path regression; do not mock away real markdown behavior to bypass transformation failures.

`jest.setup-after-env.ts` raises RNTL's `waitFor` ceiling to 5 s because a starved CI runner needs seconds to commit a large mocked list; do not lower it per test, and never pad a test with real sleeps to wait for state.
