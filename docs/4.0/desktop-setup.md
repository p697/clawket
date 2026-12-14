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

登录要使用的 Agent，再点「重新检查」。本机已运行的连接通过验证后会自动出现。可以一次连接多个已检测到的 Agent，也可以逐个连接。Clawket 不会替你登录或发送第一条消息。

- Codex、Claude Code、DeepSeek Harness 需要本机运行环境和对应的登录。Claude 桌面应用的登录不一定能用于 Claude Code。
- Pi 第一次连接需要选择项目文件夹，请只选择你希望授权的目录。
- OpenClaw 需要本机网关，可能会要求批准这台电脑。Hermes 需要正在运行的本机 Bridge 和可用的 Hermes API。要在手机配对这两类 Agent，还需要已有的官方中继配置。
- 找不到本地模型时，在手机「其他连接方式」选择「本地模型」。

## 用手机扫描电脑

1. 在电脑左下角点「设备与连接」→「连接手机」。核对每个 Agent 和项目，取消不想开放的项目，点「生成配对码」。任何拿到完整码的人都可能连接这些 Agent，请勿转发或截图。
2. 在新版手机端点「连接电脑」→「扫码连接」。也可以在电脑上复制完整配对码，在手机的「输入配对码」里粘贴以 `CKD1-` 开头的内容。90 秒内使用。屏幕上的六位数字只用于核对。
3. 核对数字后，在手机上确认要连接的 Agent。免费用户可以连接一个，Pro 可以同时选择多个。直到手机显示结果前，请保持配对窗口打开。「已保存」仅表示已添加连接。失败时检查对应 Agent 的登录、中继与授权，只为失败项重新生成码。
4. 保持电脑唤醒。退出 Clawket 会中断它启动的服务。旧版手机请在电脑选择「单独配对一个 Agent」。

## 在浏览器继续

打开 [Clawket Web](https://web.clawket.ai/)，选择「电脑连接」。复制网页连接码，在桌面端「设备与连接」→「在网页上打开」粘贴。可以一次选取多个 Agent 各一条对话。核对清单和数字后确认。默认只读，授权最长 30 分钟。详见[网页版和手机代为确认](desktop-web.md)。

## Getting started in English

Run the commands above on your computer with Git, Node.js 22 and npm. Sign in to the agents you use and open Clawket. Select the detected agents to connect locally. For Pi, choose a project folder. OpenClaw and Hermes need an existing official relay setup for phone pairing.

Under **设备与连接** (Devices & Connections), choose **连接手机** (Connect phone), review the agents and generate a code. Scan within 90 seconds or paste the full code beginning with `CKD1-`. Compare the six digits on both screens. Confirm one agent for free or multiple with mobile Pro. Keep the computer awake. Older phones can still use individual agent codes.
