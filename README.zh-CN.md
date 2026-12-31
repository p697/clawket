<p align="center">
  <img src="./assets/clawket-hero.png" alt="Clawket 3.0 — Agent 列表、聊天与工具调用、Agent 控制台" />
</p>

# Clawket

[![npm version](https://img.shields.io/npm/v/@p697/clawket)](https://www.npmjs.com/package/@p697/clawket)
[![License: AGPL-3.0](https://img.shields.io/badge/License-AGPL--3.0-blue.svg)](LICENSE)
[Follow me on X](https://x.com/cavano697)

[English README](./README.md)

**你的 Agent，随时在身边。**

Clawket 是开源的 iOS / Android App，用手机连接你在自己电脑或服务器上运行的 AI Agent：[OpenClaw](https://github.com/openclaw/openclaw)、[Hermes Agent](https://github.com/NousResearch/hermes-agent)、Codex、Claude Code、Pi 和 DeepSeek Harness。在手机上和 Agent 对话、查看工具调用、批准下一步，并管理它们的工作。

<table>
  <tr>
    <th>iOS · App Store</th>
    <th>Android · Google Play</th>
  </tr>
  <tr>
    <td align="center"><a href="https://apps.apple.com/app/id6759597015"><img src="./assets/clawket-app-store.png" alt="App Store 下载二维码" width="150" /></a></td>
    <td align="center"><a href="https://play.google.com/store/apps/details?id=com.p697.clawket"><img src="./assets/clawket-google-play.png" alt="Google Play 下载二维码" width="150" /></a></td>
  </tr>
  <tr>
    <td align="center"><a href="https://apps.apple.com/app/id6759597015">App Store ↗</a></td>
    <td align="center"><a href="https://play.google.com/store/apps/details?id=com.p697.clawket">Google Play ↗</a></td>
  </tr>
</table>

上图展示 Clawket 3.0 界面，商店版本可能有所不同。

**开发中的 Clawket 4.0** 支持在手机和电脑上点头像筛选对话，用目录跳到长回复中的某一节。需要回答的问题和审批会保留到处理完为止。打开 [Clawket 网页版](https://web.clawket.ai/) 可以继续选定的对话，默认只读，单次最长 30 分钟。详见[桌面与网页使用指南](./docs/4.0/desktop-web.md)及[黑白交互设计](./docs/4.0/monochrome.md)。

## 你可以做什么

- **把 Agent 放在一起。** 在同一列表查看不同连接中的 Agent、最近动态，并快速进入对话。
- **看清每一步工作。** 流式回复和详细的工具调用直接呈现在对话中。
- **带着上下文切换会话。** 查找和继续已有会话；后端支持时，也能查看来自 Slack、Telegram 等渠道的会话。
- **在 Agent 控制台中管理。** 查看用量，进入模型、Skill、定时任务和设置；只展示当前后端支持的能力。
- **自由选择连接方式。** 通过 Relay 远程访问，或使用局域网、Tailscale、自定义端点直连，也可以自建基础设施。
- **使用熟悉的语言。** 支持 19 种界面语言、浅色与深色主题，以及配合可选转写服务的语音输入。

Clawket 连接的是你自己运行的 Agent，需要先安装受支持的 Agent 或运行模型服务。具体工具和管理功能取决于所连接的后端。

## 开始连接

通过上方商店链接安装 App。在运行 Agent 的电脑上（需要 Node.js 20.3+）运行 App 配对首页显示的命令：

```bash
npx @p697/clawket@latest pair choose
```

它会检测已安装的平台（OpenClaw、Hermes、Codex、Claude Code 和 Pi），由你选择一个。在 Clawket 中扫描生成的二维码。

如果想长期安装 Bridge CLI，或者不经选择直接配对 OpenClaw 和 Hermes：

```bash
npm install -g @p697/clawket
clawket pair
```

这条默认命令只检测已安装的 OpenClaw 和 Hermes 后端，为每个后端分别生成带标签的配对结果。默认使用 Relay；Hermes 配对时也会尝试启动由 Clawket 管理的 Bridge 和 Relay runtime。Codex、Claude Code 或 Pi 请使用 `pair choose` 或 `--backend`。

App 配对首页在平台列表下方以「或者自动检测」标题直接展示 `pair choose` 命令和复制按钮。扫码和可展开的输码都在同一页，扫码页里也可以从相册识别二维码；手输码需先选择对应平台。按平台连接时，Codex、Claude Code、Pi 和本地模型默认走终端扫码，OpenClaw 和 Hermes 默认让 Agent 代跑；可切换方式，也可输入配对码代替扫码。`pair choose` 需要交互式终端，不接受参数，不适用于 Preview。

如果希望通过本地网络直连：

```bash
clawket pair local
```

使用 `--backend` 加上 `openclaw`、`hermes`、`codex`、`claude-code`、`pi` 或 `local-model` 可指定后端。使用 `clawket status`、`clawket doctor` 和 `clawket logs` 查看连接状态与诊断信息。

后台连接会在电脑重启后自动恢复。如果让助手替你运行配对命令，加上 `--for-chat`，它只输出一段带链接和配对码的话，助手可以原样转给你。

`status` 汇总所有已保存的 Agent 连接，添加 `--verbose` 可查看路径与能力。使用 `clawket logs --backend codex --last 10m --follow`（或其他后端）实时排查问题。默认生命周期/reset 命令仍管理 OpenClaw/Hermes 服务；其他 Agent 使用 `clawket codex reset`、`clawket claude-code reset` 或 `clawket pi reset`，并保留原配对选项。Reset 保留会话历史。

## 从源码运行

本仓库使用 **Node.js 22.x** 和 npm。iOS 开发需要 macOS 与 Xcode；Android 开发需要 Android Studio 及其 SDK。

```bash
npm ci
# 只生成要开发的平台（Android 不需要 Xcode）：
npm exec --workspace apps/mobile -- expo prebuild --platform ios
npm run mobile:dev:ios
# 或生成 Android 工程并运行：
npm exec --workspace apps/mobile -- expo prebuild --platform android
npm run mobile:dev:android
```

体验 Electron 桌面端，在仓库根目录执行 `npm ci` 后运行 `npm run desktop:start`。请先在电脑上登录要使用的 Agent。复制网页版的一次性连接码，在桌面端「设备与权限」→「在网页上打开」中粘贴，核对数字，选择对话并确认。这里也可以关联手机，之后用手机扫码批准所选范围内的网页访问。

可选的公开配置见 [`apps/mobile/.env.example`](./apps/mobile/.env.example)。复制到 `apps/mobile/.env.local` 后即可配置自己的构建。服务商密钥应保留在服务端，不要放入 `EXPO_PUBLIC_*`。

社区的 Debug 和 Release 构建都可以不配置统计、付费或语音。保持 `CLAWKET_OFFICIAL_BUILD` 未设置；EAS 的 `production`/`testflight` profile 用于 Clawket 官方发行。真机签名使用自己的 Apple 开发团队，云构建使用自己的 EAS 项目，详见[自托管指南](./docs/self-hosting.md)。iOS 还需要 CocoaPods，Android 需要 JDK 17 并设置 `ANDROID_HOME`。

```bash
npm run mobile:config:show
npm run mobile:config:check
```

也支持连接 llama.cpp、Ollama 和 OpenAI 兼容服务提供的本地模型。配置方法与当前限制见[本地模型指南](./docs/3.0/15-local-model.md)。

## 连接方式与自托管

**Relay 模式**下，Registry 负责配对，Relay 在 App 与 Bridge 之间转发实时 WebSocket 流量，Agent 仍运行在你自己的电脑上。**直连模式**下，App 通过局域网、Tailscale 或自定义地址访问后端，不需要 Relay 基础设施。

你可以自行构建移动端并部署服务。OpenClaw 与 Hermes 共用 Relay 实现，但使用独立的服务、存储和配对凭据。

- [自托管指南](./docs/self-hosting.md)
- [Relay 配置](./docs/relay/CONFIGURATION.md)
- [Relay 本地开发](./docs/relay/LOCAL-DEVELOPMENT.md)
- [Relay 架构](./docs/relay/ARCHITECTURE.md)

## 隐私与可选集成

Relay 转发流量，不持久化消息正文。App 在本机缓存消息，删除连接时会清除对应缓存。Agent 后端和模型服务商各自的数据处理规则仍适用。

源码构建可以不配置以下集成，也可以配置自己的服务：

| 组件 | 用途 |
| --- | --- |
| PostHog | 基础使用统计与诊断；分析事件不包含对话正文和提示词。留空统计配置即可关闭。 |
| RevenueCat | 管理商店订阅。未配置的源码构建跳过订阅计费，并开放 Pro 功能。 |
| 阿里云语音服务 | 使用云端语音输入时将音频转写为文字。配置独立的语音服务端点后启用，服务商密钥仅保留在服务端。 |

这些组件与 Agent 连接能力相互独立。详见[配置示例](./apps/mobile/.env.example)和[语音服务说明](./docs/3.0/22-voice-input.md)。商店发行版使用其已配置的集成，相关说明见[隐私政策](https://clawket.ai/privacy)。

## 仓库结构

| 路径 | 用途 |
| --- | --- |
| `apps/mobile` | Expo / React Native 移动端 |
| `apps/desktop` | Electron 桌面端与临时网页访问 |
| `apps/bridge-cli` | 发布到 npm 的 `@p697/clawket` CLI |
| `apps/relay-registry` | 配对 Registry Worker |
| `apps/relay-worker` | WebSocket Relay Worker |
| `apps/speech-worker` | 独立的云端语音转写服务 |
| `packages/agent-protocol` | 共享的后端契约与能力定义 |
| `packages/bridge-core` | 配对、配置与服务管理工具 |
| `packages/bridge-runtime` | Bridge 运行时 |
| `packages/relay-shared` | Relay 共享协议与类型 |

## 参与贡献

请阅读 [CONTRIBUTING.md](./CONTRIBUTING.md)。提交代码变更前运行仓库必需检查：

```bash
npm run check:required
```

真实服务与发布集成检查有单独的前置条件，见贡献指南和对应工作区文档。安全问题请按 [SECURITY.md](./SECURITY.md) 中的方式报告。

## 许可证

除子目录另有声明外，本仓库采用 [AGPL-3.0-only](./LICENSE) 许可证。

Bridge 升级保留现有配对。统一升级命令、运行版本确认及手动部署例外见 [Bridge 升级说明](docs/bridge-updates.md)。
