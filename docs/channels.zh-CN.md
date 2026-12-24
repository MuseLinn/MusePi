# IM 渠道

[English](channels.md) | 中文

MusePi 通过统一的适配器契约（`packages/coding-agent/src/channels/`）将本机守护进程会话与 Bot 接入各即时通讯平台。

## 标准化能力矩阵

每个适配器均声明 `ChannelCapabilities` 描述并随 `channels.list` 返回：

| 渠道 | 模式 | 流式输出 | 交互审批 | 编辑 / 撤回 | 话题线程 | 入站媒体 | 出站媒体 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 飞书 / Lark | `chat` | `native-card` | `buttons` | 是 / 是 | 是 | 图片、文件、语音、表情、文档评论 | Markdown、图片、文件 |
| Telegram | `chat` | `draft`（私聊）/ `edit`（群聊） | `buttons` | 是 / 是 | 是 | 图片、文件、语音 | Markdown（HTML）、图片、文件 |
| Discord | `chat` | `edit` | `buttons` | 是 / 是 | 是 | 图片、文件、语音 | Markdown、图片、文件 |
| Slack | `chat` | `native-card`（自动回退编辑） | `buttons` | 是 / 是 | 是 | 图片、文件、语音 | Markdown、图片、文件 |
| 企业微信 | `chat` | `native-card`（被动 `req_id`） | `text-fallback` | 否 / 否 | 否 | 语音 | Markdown |
| 钉钉 | `chat` | `none` | `text-fallback` | 否 / 否 | 否 | 语音（ASR） | Markdown |
| QQ | `chat` | `none` | `text-fallback` | 否 / 否 | 否 | 图片、文件、语音 | 文本 |
| 微信 | `chat` | `none` | `text-fallback` | 否 / 否 | 否 | 图片、文件（AES-128-ECB）、语音 | 图片、文件 |
| 华为负一屏 | `push-only` | `none` | `none` | 否 / 否 | 否 | 无 | Markdown |

未声明 `capabilities` 的历史或第三方渠道插件会自动通过 `defaultChannelCapabilities()` 获得保守默认值。

## 适配器扩展接口

所有新增在 `ChannelAdapter` 与 `ChannelHost` 上的能力均为可选字段，保持向后兼容：

- **实时流式输出（`openStream`）**：`ChannelStreamBridge` 按会话与对端建立串行队列，将 `SessionHost` 的 `message_update` `text_delta` 实时推送给各渠道。`finish()` 返回 `true` 时守护进程跳过重复 `send()`；Telegram 私聊草稿等临时流或失败流返回 `false` 并自动回退至 `send()`。
- **可点击交互卡片（`sendActionPrompt` / `updateActionPrompt` / `handleActionCallback`）**：工具审批在支持的平台发送按钮卡片，并在桌面端与 IM 端之间双向同步结算、清除失效按钮；不支持按钮的渠道平滑回退为 `1` / `2` 文本回复。
- **消息编辑与撤回（`editMessage` / `recallMessage`）**：在飞书/Lark、Telegram、Discord、Slack 上提供原生编辑与撤回能力。
- **入站文件与语音落盘（`materializeIncomingFiles`）**：非图片文件与语音限制单文件 20 MiB，过滤路径穿越字符并以 `0o600` 写入 `<socketDir>/im-inbox/<sessionKey>`，在提示词中附带安全引用路径或转写文本。
- **平台事件（`handlePlatformEvent`）**：飞书/Lark 转发 `reaction`、`bot_added` 与 `comment` 事件（@机器人的文档评论同时通过 `handleIncoming` 路由并标记 `eventType: "comment"`）。

## 跨端体验

- 桌面端渠道详情页根据 `capabilities` 自动展示已启用的能力徽标。
- 扫码接入渠道（飞书/Lark `open_id`、微信 `ilink_user_id`）会自动将扫码本人加入已配对列表，无需二次配对；凭据接入渠道保留 6 位配对码以防陌生人调用，所有状态与配对变更通过 `channels.changed` 实时推送刷新。
- 来自外部 IM 渠道的用户消息在桌面端转录中显示克制的来源标签（`.tr-im-origin`），不影响正文排版。
- 支持同一平台接入多个独立账号（实例 ID 如 `feishu`、`feishu#2`，支持自定义备注、独立凭据与配对池），可在各 Bot 的「渠道」页一键改绑，也可在「设置 → Bot 管理 → IM 渠道」与「远程访问 → 聊天渠道」全局统一调度。
