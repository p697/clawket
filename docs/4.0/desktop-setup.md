# 在电脑上使用 Clawket 4.0

**已有 Clawket 4.0 桌面端？** 打开它，检查自动发现的 Agent，点击连接。可以先在电脑上聊，再决定是否连接手机或网页。桌面和网页无需 Pro。

**还没安装？** 桌面端目前提供源码运行方式。以下操作在电脑上完成。准备好 Git、Node.js 22 和 npm，打开终端并运行以下命令。无需另外安装 Clawket CLI。

```sh
git clone https://github.com/p697/clawket.git
cd clawket
npm ci
npm run desktop:start
```

如果只想连接手机，可以先在手机「其他连接方式」中选择 Agent，按原来的方式配对。

## 先在电脑上聊天

点「先体验一下」，试着发送整理示例截图的任务。演示里的 12 张截图都是示例。无论允许还是拒绝，Clawket 都不会访问你的文件或启动 Agent。退出演示后，示例消息不会出现在真实对话里。

还没安装 Agent 时，点名称查看适合这台电脑的安装方法。已有其他 Agent 时，展开「添加其他 Agent」。登录后点「重新检查」。本机已运行的连接通过验证后会自动出现。

同一组里的 Agent 可以逐个连接，也可以点组内的「一起连接」。需要登录、批准或选择项目的 Agent 单独列出。部分连接失败时，已连上的可以继续用。按出错行里的提示处理后，单独重试这一项。Clawket 不会替你登录或发送第一条消息。

首次连接后，列表底部会提醒你还有哪些步骤需要亲自完成。如果只剩 Pi，点「为 Pi 选择文件夹」。取消选择不会连接，仍可稍后再选。还有多个步骤时，点提示进入「设备与连接」。可以关闭提示，之后从「设备与连接」继续。提示仅在当前桌面窗口显示。

- Codex、Claude Code、DeepSeek Harness 需要本机运行环境和对应的登录。Claude 桌面应用的登录不一定能用于 Claude Code。点「如何登录」查看命令。如果这台电脑的终端能识别 `claude`，可复制 [`claude auth login`](https://code.claude.com/docs/en/cli-reference) 到终端运行。完成登录后点「登录后重试」。展开说明或复制命令不会启动 Agent。
- Pi 第一次连接需要选择项目文件夹，请只选择你希望授权的目录。小窗中从聊天返回时，列表会露出刚才的对话，便于辨认同名项目。
- OpenClaw 需要[本机网关](#检查-openclaw-网关)。首次连接 Hermes 时桌面端可以启动本机 Bridge。两者都能在手机首次配对时建立官方中继。已有 CLI 服务请保持运行。
- 在「设备与连接」勾选自动连接，桌面端会在启动时和发现新 Agent 时尝试连接。项目目录仍需手选。
- 找不到本地模型时，在手机「其他 Agent」里选择「本地模型」。

示例任务只在桌面端，沿用这份[脚本与读屏提示](../../apps/mobile/src/screens/Onboarding/sample-task.ts)。发现与启动本机服务仅适用于电脑。网页版通过电脑授权访问，不提供本机演示或安装检测。

### 检查 OpenClaw 网关

如果已安装 OpenClaw，Clawket 却还在显示安装指南，请先在 OpenClaw 中完成这台电脑的设置，保持网关运行，再点「重新检查」。桌面端根据本机网关设置识别 OpenClaw。只安装应用或命令行工具可能还没有可用的设置。可参考官方的 [Mac 版入门](https://docs.openclaw.ai/start/onboarding)或[命令行入门](https://docs.openclaw.ai/start/wizard)。

看到「本机网关需要认证」时，点「如何检查」。如果已连上其他 Agent，也可以从列表底部的「检查 OpenClaw 网关」或新对话里的「检查网关」打开同一说明。展开和复制都不会尝试连接。

在 OpenClaw 中确认这台电脑的网关启用了认证。使用命令行的用户可在本机终端运行 [`openclaw gateway status`](https://docs.openclaw.ai/cli/gateway/query#gateway-status) 查看运行状态。请勿分享输出。检查后回到 Clawket 点「检查后重试」。如果接下来提示需要批准，请先在 OpenClaw 里核对并批准这台电脑，再重试。

桌面已完成。手机和网页版通过已获授权的连接访问对话，本机网关检查不适用。

## 用手机扫描电脑

1. 在电脑左下角点「设备与连接」→「连接手机」。核对每个 Agent 和项目，取消不想开放的项目，点「生成配对码」。任何拿到完整码的人都可能连接这些 Agent，请勿转发或截图。
2. 在新版手机端点「连接电脑」→「扫码连接」。也可以在电脑上复制完整配对码，在手机的「输入配对码」里粘贴以 `CKD1-` 开头的内容。90 秒内使用。屏幕上的六位数字只用于核对。
3. 核对数字后，在手机上确认要连接的 Agent。免费用户可以连接一个，Pro 可以同时选择多个。直到手机显示结果前，请保持配对窗口打开。「已保存」仅表示已添加连接。失败时检查对应 Agent 的登录、中继与授权，只为失败项重新生成码。
4. 电脑和 Pro 手机都全选并保留自动同步后，手机每次回到前台和使用期间约每分钟检查新增连接。连接时保留原对话。桌面「设备与权限」可移除同步授权，之前已领取的连接需要单独撤销。请保持电脑唤醒。旧版手机使用「单独配对一个 Agent」。

## 在浏览器继续

打开 [Clawket Web](https://web.clawket.ai/)，选择「用电脑连接」。复制网页连接码，在桌面端「设备与连接」→「在网页上打开」粘贴。核对数字并连接整台电脑，当前和以后接入的本地 Agent 会自动出现。默认只读。在自己的浏览器上可选择记住电脑。详见[网页版和手机代为确认](desktop-web.md)。

## Getting started in English

Run the commands above on your computer with Git, Node.js 22 and npm. Try the offline demo or select a missing agent for installation instructions. Sign in to the agents you use and check again. Connect the group of ready agents or choose one at a time. A failed connection can be retried separately. After the first connection, check the bottom of the chat list for any remaining steps, such as choosing a folder for Pi. If you dismiss the prompt, you can still open **设备与连接** (Devices & Connections). Desktop can set up an official relay for OpenClaw and Hermes. Approve new devices if prompted. Pair the entire computer to follow additions on the web or a Pro phone.

Under **设备与连接** (Devices & Connections), choose **连接手机** (Connect phone), review the agents and generate a code. Scan within 90 seconds or paste the full code beginning with `CKD1-`. Compare the six digits on both screens. Confirm one agent for free or multiple with mobile Pro. Keep the computer awake. Older phones can still use individual agent codes.
