# 07 · 埋点

PostHog 项目 337268；SDK 与集中式 `src/services/analytics/events.ts` 沿用。原则：业务事件、低基数属性、无消息内容、无原始 id。

## 1. 超级属性（`usePostHogIdentity`）

| 属性 | 值 |
|---|---|
| `app_platform` | ios / android |
| `connection_count` | 数字 |
| `backend_kinds` | 逗号拼接的去重后端列表，如 `openclaw,hermes` |
| `active_backend` / `active_transport` | 当前活动连接 |
| `is_pro` | 布尔（现有 `subscription-context` 已提供 `is_premium`，统一改名为 `is_pro` 并保留旧名一个版本） |
| `theme_mode` / `theme_accent_id` | 现有 |
| `grace_active` | 布尔 |

删除 `gateway_mode`（由上面两项替代，保留一版做过渡）、`current_agent_id`（不再有全局当前 Agent）。

## 2. 页面曝光

`posthog-navigation.ts` 重写为新路由：`Onboarding`、`Roster`、`Thread`、`SessionPanel`（弹层手动上报）、`AgentSettings` 及子页（`Models`、`Skills`、`Cron`、`Files`、`Usage`、`OpenClawManage`、`Tools`、`ChannelsDevices`、`Logs`、`Identity`、`ConnectionStatus`）、`AccountSettings` 及子页、`Search`、`Paywall`。属性：`screen_area`（onboarding / roster / thread / settings / account / search / paywall）、`screen_kind`、`backend`。

## 3. 事件表

`thread_load_state`：仅在可见聊天的加载状态变化或 session 范围切换时记录 `backend`、`phase`（loading/ready/empty/reconnecting/offline/locked/error）、`history_loaded`、`subscription_loading`、`target_session_ready`、`preview_only`、`elapsed_ms`（当前挂载 session 从首次记录起的时间）。用于区分网络、历史和订阅状态；不记录原始 session/连接标识、消息或凭据，不随流式文字刷新重复上报。

| 事件 | 属性 | 触发 |
|---|---|---|
| `onboarding_viewed` | `source: first_run|add_connection` | 引导页显示 |
| `onboarding_doorway_chosen` | `choice: openclaw|hermes|others|code|no_assistant` | 第一屏的选择 |
| `onboarding_shared` | `what: message|command|install`, `backend` | 把要发的话、命令或安装说明交给系统分享面板或剪贴板，关掉面板不计 |
| `gateway_scan_qr_tapped` | `source: first_run/add_connection`, `entry: any/backend` | 通过准入后点通用或指定平台扫码，早于相机权限判断。 |
| `gateway_scan_step` | `step: camera/denied/cancel/invalid/parsed/photo/error` | 打开扫码页、权限受阻、取消、无效、解析出载荷、选图或异常。一次尝试可以有多个步骤。解析成功不代表连接成功。 |
| `chat_live_reply_completed` | 无业务参数 | 前台手机发起的普通对话收到有效回复，沿用评价资格中的单轮判断，与是否弹窗无关。 |
| `pairing_code_submitted` | `length_ok`, `backend`（还没选平台时为 `unconfigured`） | 提交配对码 |
| `gateway_connect_saved`（现有） | `backend`, `transport`, `source` | 保存连接 |
| `gateway_secure_pairing_finished`（现有） | `method: link|code`, `environment`, `connected`, `reason: connected|declined|network|invalid_code|rate_limited|expired|handshake|invalid_invitation|claim_failed|unknown` | 安全邀请（链接 / 六位码）结束；`reason` 是固定类别，不含码、链接或错误原文 |
| `onboarding_pairing_failed` | `backend`, `method: code|scan|link`, `reason`（页面显示的失败类别） | 引导页发起的配对以页面错误结束 |
| `connect_attempt` | `backend`, `transport`, `reason: launch|switch|foreground|manual|retry` | 传输开始连接 |
| `connect_ready` | `backend`, `transport`, `elapsed_ms`, `attempt` | 三段就绪 |
| `connect_failed` | `backend`, `transport`, `code`, `stage: socket|handshake|ready`, `attempt` | 失败 |
| `reconnect` | `backend`, `transport`, `reason: tick_timeout|socket_close|probe_failed|seq_gap|foreground` | 重连触发 |
| `roster_viewed` | `connection_count`, `agent_count`, `pinned_count`, `unread_count`, `attention_count` | 花名册显示 |
| `roster_row_opened` | `kind`, `unread`, `attention`, `locked`, `cached` | 点行 |
| `roster_pin_toggled` | `action: pin|unpin`, `kind` | |
| `thread_opened` | `backend`, `kind`, `from: roster|panel|search|deeplink|onboarding` | |
| `session_preview_viewed` | `backend`, `kind` | 非主会话免费预览曝光；升级沿用 `blocked_feature=sessionHistory` 的付费漏斗 |
| `chat_send_tapped`（现有） | 现有 + `backend` | |
| `chat_abort_tapped` | `backend` | 停止键 |
| `chat_message_queued` | `backend`, `queue_length`, `has_attachments` | Agent 回复中发送，消息进入本机队列 |
| `chat_queued_message_delivered` | `backend`, `wait_ms`, `remaining` | 队列消息在会话空闲后实际发出 |
| `chat_queued_message_edited` / `chat_queued_message_removed` | `backend` | 队列气泡菜单里的编辑 / 移除 |
| `chat_queue_held` | `reason: abort|run_error|send_failed|preflight_failed`, `queue_length` | 队列因停止或失败暂停自动发送 |
| `chat_add_menu_opened` | `backend`, `photo_access: unavailable|checking|undetermined|denied|granted` | 输入区「+」弹层打开（2026-09-11 新增，补上此前 Prompts 用量未知的缺口） |
| `chat_add_menu_action` | `backend`, `action: photo-library|camera|file|recent-photos|skills|commands|schedule|tools`, `count` | 弹层里选中的动作；`count` 只在 `recent-photos` 时为附加的张数 |
| `run_card_opened` | `kind: subagent|cron` | |
| `approval_resolved` | `kind: exec|plugin|pair`, `decision` | 合并现有两事件 |
| `session_panel_opened` | `session_count` | |
| `session_panel_filter_changed` | `filter: all|channel|direct_group|subagent|cron` | 渠道名不上报 |
| `session_panel_agent_switched` | `session_count` | 头部胶囊切换 Agent |
| `chat_session_selected`（现有） | 现有 + `from: panel|search` | |
| `session_action` | `action: pin|rename|reset|delete|create` | |
| `agent_settings_opened` | `backend` | |
| `settings_row_opened` | `row`, `locked`, `backend` | 技能页右上角 Compass 也上报 `row: skills.discover` |
| `channel_dm_scope_changed` | `scope: main|per-peer|per-channel-peer|per-account-channel-peer` | 渠道 tab 改私聊会话范围并确认后（2026-09-19 找回 2.0 功能时新增；2.0 没有对应事件） |
| `channel_account_toggled` | `channel`（OpenClaw 内置渠道 id，插件渠道归 `other`）, `enabled` | 渠道弹层里拨账号开关并确认后；永不上报账号 id 或名称 |
| `skill_discover_detail_viewed` | `source: clawhub_web`, `backend` | 发现页（ClawHub 网页）里进入一个技能详情页，同一技能只报一次（2026-09-19 新增，配 `skill_install_tapped` 算详情→安装转化；不上报 slug） |
| `skill_install_tapped`（现有） | `source: clawhub_web`, `backend` | 发现页底部「通过 Chat 安装」 |
| `usage_range_changed` | `range: today|7d|30d`, `cached`, `locked` | 用量页切换范围；`cached` 表示该范围已在内存缓存里，`locked` 表示免费用户看到的是 Pro 蒙层（2026-09-16 新增，补上 2.0 没有范围分布数据的缺口；蒙层按钮进入付费墙沿用 `paywall_viewed{ blocked_feature: usage }`） |
| `agent_file_activity` | `action: edit|saved|failed`, `backend`, `document: agents|soul|identity|user|bootstrap|memory|other` | 文件页里编辑 Agent 工作区文件；`document` 是有界枚举，永不上报文件名、路径或内容（2026-09-16 由 `identity_file_activity` 改名并移到文件页，3.0 未发布，无历史数据） |
| `search_performed` | `scope: global|panel`, `has_results`, `result_kinds` | 防抖后 |
| `search_message_opened` | `is_pro` | 触发 Pro |
| `paywall_viewed`（现有） | 现有 + `hero`, `variant`, `trigger_screen`, `launch: bool`, `entry: feature|pro_badge|grace_banner|membership_card|announcement|deep_link` | `entry` 是用户实际点的入口（2026-11-12 新增，所有 `paywall_*` 事件都带）：功能拦截为 `feature`；首页 Pro 徽标、宽限横幅、设置会员卡、更新公告、裸链接此前都记成同一来源 |
| `pro_gate_viewed` | `feature: logs|usage|configManage|openclawPermissions|openclawDiagnostics` | 渐隐遮罩（`ProGate`）出现在屏幕上，每次挂载一次；与 `paywall_viewed.blocked_feature` 相除得到「看到遮罩 → 点解锁」 |
| `paywall_closed`（现有） | + `seconds_on_paywall`, `plan_toggled` | |
| `paywall_package_selected` / `paywall_subscribe_tapped` / `paywall_purchase_succeeded`（现有） | + `hero`, `variant` | |
| `paywall_purchase_failed`（现有） | + `reason` | |
| `app_update_announcement_shown` | `version`, `release_count`, `entry_count`, `source: launch|debug_preview` | 更新公告弹层曝光（2026-09-16 取代 `paywall_launch_shown`；`version` 只接受 `x.y.z`，其余归 `other`） |
| `app_update_announcement_closed` | `version`, `release_count`, `source`, `action: dismiss|continue|entry`, `seconds_visible` | 弹层完全关闭后上报，用于看 2 秒内关闭率 |
| `app_update_announcement_entry_tapped` | `version`, `entry`（条目 id 枚举）, `action: open_url|open_paywall` | 只有链接与 Pro 条目可点 |
| `release_notes_opened` | `release_count` | 账户设置 → 更新日志页打开 |
| `grace_banner_viewed` / `grace_expired` | `days_left` | |
| `app_rating_tapped`（现有） | `source`, `result` | iOS 手动入口直接打开商店；`store_page` 仅表示打开调用成功，不证明评分提交。Android 保留现有行为。 |
| `app_review_request` | `outcome: requested/skipped/unavailable/error`, `reason: eligible/experience/stale/cooldown/annual_limit/version/native/operation` | iOS 和 Android 从线程回首页的空闲机会；requested 仅指持久化后调用原生 API，不是展示或评分成功；未知字符串归 other，无消息、身份、星数。 |

## 4. 删除的事件

`live_session_opened`、`office_*`、`console_entry_tapped`（由 `settings_row_opened` 替代）、`discover_*`（并入 `settings_row_opened{ row: skills_discover }` 与 `skill_install_tapped`）、`clawhub_*`（同上）、`chat_reply_notification_*`（本地回复通知随 2026-09-19 的设置清理一并删除）、`lifetime_upgrade_announcement_*`、`chat_exec_approval_resolved` 与 `pair_request_resolved`（合并）。

## 5. 看板（人在 PostHog 建，规格只定义）

1. 连接健康：`connect_ready` 的 p50 / p90 `elapsed_ms` 按后端 × 传输；`connect_failed` 按 `code`；`reconnect` 每活跃用户每小时。
2. 激活漏斗：`Application Installed` → `gateway_connect_saved` → `thread_opened` → `chat_send_tapped`，按周队列。
3. 付费：`paywall_viewed` → `paywall_subscribe_tapped` → `paywall_purchase_succeeded`，按 `hero` 与 `launch`；年付占比；Android 成交率。
4. 花名册与面板：`roster_row_opened` 的 `kind` 分布；`session_panel_filter_changed` 的 `filter` 分布与 `session_panel_agent_switched` 的频次。

## 6. 校验

- `events.test.ts` 覆盖每个事件的属性白名单（禁止高基数字段）。
- Debug 模式下的 PostHog 诊断页显示最近 20 条事件（现有 `getPostHogDiagnostics` 扩展）。

## 语音诊断（2026-09-20）

`chat_voice_input_timing{stage: native_started | first_buffer, duration_ms, queue_ms?, activate_ms?, engine_ms?, start_ms?, warm?, input_route?, bluetooth?, other_audio?}` 记录从开始请求（麦克风按钮为按下瞬间）到本机采集启动/首个音频块的耗时（0–60000 ms）；`native_started` 另附原生分步耗时（排队、会话激活、引擎准备、启动）、是否复用已预热的会话/引擎，以及音频端口类别 `input_route`（built_in / bluetooth / wired / usb / car / none / other）和两个布尔值（路由中有蓝牙、有其他 App 在放音）。只记类别，不记设备名。`chat_voice_input_failed{code, stage, request_id?}` 保留白名单错误码；request_id 仅允许语音 Worker 服务端生成的单次随机 UUID，用于关联不含内容的云端日志，不是用户/设备/会话 ID。禁止加入音频、文本、原始 Provider 错误或签名请求头。
