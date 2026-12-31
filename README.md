<p align="center">
  <img src="./assets/clawket-hero.png" alt="Clawket 3.0 — Agent roster, chat with tool calls, and Agent console" />
</p>

# Clawket

[![npm version](https://img.shields.io/npm/v/@p697/clawket)](https://www.npmjs.com/package/@p697/clawket)
[![License: AGPL-3.0](https://img.shields.io/badge/License-AGPL--3.0-blue.svg)](LICENSE)
[Follow me on X](https://x.com/cavano697)

[中文说明](./README.zh-CN.md)

**Your agents. Always with you.**

Clawket is an open-source iOS and Android app for the AI agents running on your own computer or server: [OpenClaw](https://github.com/openclaw/openclaw), [Hermes Agent](https://github.com/NousResearch/hermes-agent), Codex, Claude Code, Pi, and DeepSeek Harness. Chat with your agents, follow their tool calls, approve the next step, and manage their work from your phone.

<table>
  <tr>
    <th>iOS · App Store</th>
    <th>Android · Google Play</th>
  </tr>
  <tr>
    <td align="center"><a href="https://apps.apple.com/app/id6759597015"><img src="./assets/clawket-app-store.png" alt="App Store QR code" width="150" /></a></td>
    <td align="center"><a href="https://play.google.com/store/apps/details?id=com.p697.clawket"><img src="./assets/clawket-google-play.png" alt="Google Play QR code" width="150" /></a></td>
  </tr>
  <tr>
    <td align="center"><a href="https://apps.apple.com/app/id6759597015">App Store ↗</a></td>
    <td align="center"><a href="https://play.google.com/store/apps/details?id=com.p697.clawket">Google Play ↗</a></td>
  </tr>
</table>

The screenshots above show Clawket 3.0. Store versions may differ.

**Clawket 4.0 in development.** Open a conversation on your phone or desktop, select an agent by its avatar, and jump to a chapter in a long reply. Questions and approvals stay visible until you handle them. Open [Clawket Web](https://web.clawket.ai/) to continue selected chats for up to 30 minutes. Access starts read-only. See the [desktop and browser guide](./docs/4.0/desktop-web.md) and [interface design](./docs/4.0/monochrome.md) in Chinese.

## What you can do

- **Keep your agents together.** One roster for agents across your connections, with recent activity and quick access to conversations.
- **Follow the work as it happens.** Streaming replies and detailed tool calls live alongside the conversation.
- **Switch sessions with context.** Find and resume sessions, including those created through channels such as Slack and Telegram when supported by your backend.
- **Manage from the Agent console.** See usage and access models, skills, scheduled tasks, and settings. Controls follow each backend's capabilities.
- **Connect your way.** Use Relay for remote access, or connect over LAN, Tailscale, or your own endpoint. Self-host the infrastructure if you prefer.
- **Use your language.** The app supports 19 interface languages, light and dark themes, and voice input with an optional transcription service.

Clawket connects to agents you run; you need an existing supported agent or model server. Available tools and management features depend on that backend.

## Get connected

Install the mobile app using either store link above. On the computer running your agent (Node.js 20.3+), run the command the app shows on its pairing home:

```bash
npx @p697/clawket@latest pair choose
```

It detects the installed platforms (OpenClaw, Hermes, Codex, Claude Code, and Pi) and lets you choose one. Scan the generated QR code in Clawket.

To keep the Bridge CLI installed, or to pair OpenClaw and Hermes without choosing:

```bash
npm install -g @p697/clawket
clawket pair
```

This default command detects installed OpenClaw and Hermes backends only and produces a labeled pairing result for each. Relay is the default; Hermes pairing also attempts to start its Clawket-managed bridge and Relay runtime. For Codex, Claude Code, or Pi, use `pair choose` or `--backend`.

The pairing home shows the `pair choose` command and its Copy action directly below the platform list, under **Or detect automatically**. Scan and expandable code entry are available on the same page, and the scanner can also read a QR code from your photos; manual codes require selecting their platform first. Platform-specific onboarding defaults to terminal scanning for Codex, Claude Code, Pi, and local models; OpenClaw and Hermes default to an agent message. You can switch methods and enter a pairing code instead of scanning. `pair choose` is interactive, accepts no flags, and is not a Preview command.

For direct pairing on your local network:

```bash
clawket pair local
```

To select a backend explicitly, use `--backend` with `openclaw`, `hermes`, `codex`, `claude-code`, `pi`, or `local-model`. Use `clawket status`, `clawket doctor`, and `clawket logs` to inspect your connection.

Background connections start again after you restart the computer. If you ask an assistant to run the command for you, add `--for-chat`: it prints only a message with the link and code that the assistant can pass on to you.

`status` summarizes all saved Agent connections; add `--verbose` for paths and capabilities. Use `clawket logs --backend codex --last 10m --follow` (or another backend) for live troubleshooting. Default lifecycle/reset commands retain the OpenClaw/Hermes service scope; use `clawket codex reset`, `clawket claude-code reset`, or `clawket pi reset` with the original pairing options for those Agents. Reset retains session history.

## Build from source

Use **Node.js 22.x** and npm for this checkout. iOS development requires macOS and Xcode; Android development requires Android Studio and its SDK.

```bash
npm ci
# Generate only the platform you are developing (Android also works without Xcode):
npm exec --workspace apps/mobile -- expo prebuild --platform ios
npm run mobile:dev:ios
# Or, generate Android and run it:
npm exec --workspace apps/mobile -- expo prebuild --platform android
npm run mobile:dev:android
```

To try the Electron desktop app, run `npm run desktop:start` after `npm ci` from the repository root. Sign in to the agent you want to use on that computer. Copy the one-time code from Clawket Web. On the desktop, open Devices & Access → Open on web, paste the code, compare the digits and choose the chats. You can also link a phone here to approve future visits within that selection.

Optional public configuration is documented in [`apps/mobile/.env.example`](./apps/mobile/.env.example). Copy it to `apps/mobile/.env.local` to configure your build. Provider secrets belong on the server, never in `EXPO_PUBLIC_*` values.

Community Debug and Release builds work without analytics, billing or speech configuration. Leave `CLAWKET_OFFICIAL_BUILD` unset; the `production`/`testflight` EAS profiles are for official Clawket distribution. Use your own Apple signing team for a physical device and your own EAS project for cloud builds; see [self-hosting](./docs/self-hosting.md). iOS also requires CocoaPods, and Android requires JDK 17 with `ANDROID_HOME` set.

```bash
npm run mobile:config:show
npm run mobile:config:check
```

Local-model connections are also available for llama.cpp, Ollama, and OpenAI-compatible servers. See the [local-model guide](./docs/3.0/15-local-model.md) for setup and current limitations.

## Connections and self-hosting

In **Relay mode**, the Registry handles pairing and the Relay forwards live WebSocket traffic between the app and your Bridge. Your agent continues to run on your own machine. In **direct mode**, the app reaches your backend endpoint over LAN, Tailscale, or a custom URL without Relay infrastructure.

You can build the mobile app and operate your own services. OpenClaw and Hermes share the Relay implementation but use separate services, storage, and pairing credentials.

- [Self-hosting guide](./docs/self-hosting.md)
- [Relay configuration](./docs/relay/CONFIGURATION.md)
- [Local Relay development](./docs/relay/LOCAL-DEVELOPMENT.md)
- [Relay architecture](./docs/relay/ARCHITECTURE.md)

## Privacy and optional integrations

Relay forwards traffic without persisting message content. The app keeps a local message cache; deleting a connection clears its cache. Your agent backend and model provider retain their own data-handling policies.

Source builds can leave these integrations unconfigured or configure their own services:

| Component | Purpose |
| --- | --- |
| PostHog | Basic usage and diagnostics; analytics events exclude conversation text and prompts. Leave analytics configuration empty to disable it. |
| RevenueCat | Store subscription management. Unconfigured source builds skip billing and unlock Pro features. |
| Alibaba Cloud speech service | Transcribes audio when you use cloud voice input. Configure the independent speech endpoint to enable it; provider keys stay on the server. |

These components are separate from Agent connectivity. See the [configuration example](./apps/mobile/.env.example) and [speech service guide](./docs/3.0/22-voice-input.md) for details. Store builds use their configured integrations; see the [Privacy Policy](https://clawket.ai/privacy).

## Repository

| Path | Purpose |
| --- | --- |
| `apps/mobile` | Expo / React Native app |
| `apps/desktop` | Electron desktop app and temporary browser access |
| `apps/bridge-cli` | Published `@p697/clawket` CLI |
| `apps/relay-registry` | Pairing Registry Worker |
| `apps/relay-worker` | WebSocket Relay Worker |
| `apps/speech-worker` | Independent cloud transcription service |
| `packages/agent-protocol` | Shared backend contracts and capabilities |
| `packages/bridge-core` | Pairing, configuration, and service helpers |
| `packages/bridge-runtime` | Bridge runtimes |
| `packages/relay-shared` | Shared Relay protocol and types |

## Contributing

Read [CONTRIBUTING.md](./CONTRIBUTING.md). Run the repository's required checks before proposing code changes:

```bash
npm run check:required
```

Live-service and release integration checks have separate prerequisites; see the contributor and workspace documentation. Report security issues as described in [SECURITY.md](./SECURITY.md).

## License

Unless a subdirectory states otherwise, this repository is licensed under [AGPL-3.0-only](./LICENSE).

Bridge upgrades preserve existing pairing. See [Bridge updates](docs/bridge-updates.md) for unified update support, runtime verification and manual deployment exceptions.
