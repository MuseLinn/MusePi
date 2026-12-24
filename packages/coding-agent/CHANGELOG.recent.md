# MusePi Changelog (Recent Releases)

Generated from `packages/coding-agent/CHANGELOG.musepi.md` (latest 10 releases) by `bun run gen:recent-changelog`.
Full history: https://muselinn.github.io/MusePi/changelog.html

## [0.8.5-beta.5] - 2026-12-24

### 新功能

- **IM 渠道统一能力矩阵、实时流式输出与跨端可点击审批卡片**：为全部内置 IM 渠道补齐标准化 `capabilities` 契约、实时流式桥接（飞书/Lark 流式卡片、Slack 原生流与编辑回退、Telegram 私聊草稿与群聊编辑、Discord 消息编辑流、企业微信被动流式帧）、可点击审批/选择交互卡片（飞书、Telegram、Discord、Slack 点击后自动与桌面端双向同步结算，其余渠道平滑回退为 `1` / `2` 文本回复），以及入站文件/语音落盘与语音识别接入（飞书文档评论/表情/入群事件、QQ/Slack `file_share`/微信文件 AES 解密、钉钉语音转写与 Markdown 发送）；桌面端渠道详情展示活跃能力徽标，对话消息上方显示来源渠道标签。
  - EN: Unified IM channel capabilities, live streaming, and cross-device interactive approvals: added a normalized `capabilities` contract across all built-in IM adapters, a live `ChannelStreamBridge` (Feishu/Lark streaming cards, Slack native streams with edit fallback, Telegram DM drafts and group edits, Discord edit streaming, WeCom passive stream frames), clickable approval/choice cards synced both ways with desktop (Feishu, Telegram, Discord, Slack, falling back to `1`/`2` text elsewhere), and inbound file/voice materialization (Feishu doc comments/reactions/bot-added events, QQ/Slack `file_share`/WeChat AES file decryption, DingTalk voice recognition and Markdown sends); the desktop detail view surfaces active capability badges and user messages show a subtle IM origin pill.
- **IM 同平台多账号绑定、品牌图标精修与 Bot 管理全局视图**：支持在同一平台接入多个独立机器人账号（如 `feishu` / `feishu#2`，支持自定义账号备注），各账号拥有独立凭据、配对池与目标 Bot 归属；Bot 渠道页可一键改绑已有账号或新增专属账号，`设置 → Bot 管理` 新增「IM 渠道」总览视图统一调度全部账号；QQ、华为、微信、Discord 切换为 `simple-icons` 原版矢量，飞书、Lark、钉钉、企业微信重绘为平滑贝塞尔轮廓。
  - EN: Multi-account IM channels, official brand icons, and unified Bot-management view: added backward-compatible per-platform multi-instance support (`feishu`, `feishu#2`, … with custom labels, isolated credentials, pairing pools, and bot routing), one-click rebind inside each Bot's Channels pane, a new `IM Channels` tab inside `Settings → Bot management` for global orchestration, exact `simple-icons` marks for QQ/Huawei/WeChat/Discord, and smooth Bézier silhouettes for Feishu/Lark/DingTalk/WeCom.
- **双层实时语音通话与输入框空草稿语音/发送复用**: 工作台与 Bot/群聊模式均接入统一 `voiceCall.*` 服务（优先使用实时全双工对话并将代码/工具操作异步委派给后端会话，不可用时自动回退至通用 STT + 摘要播报 + TTS 回合模式）；输入框为空时主按钮自动切换为语音对话入口，通话中在输入框上方展示可折叠的实时字幕浮层，挂断后在对话流写入开始/结束分割线与可展开的语音转写摘要卡；同时去掉 `TS`/`JS`/`CSS`/`MD` 文件图标的实心底框、修复可点击文件胶囊细描边一致性，并恢复普通反引号行内代码为标准 Markdown 渲染。
  - EN: Two-layer live voice calls and shared voice/send composer slot: Workbench, Bot, and Group modes now share the unified `voiceCall.*` service (preferring realtime full-duplex conversation with asynchronous backend delegation and falling back seamlessly to universal STT + condensed spoken summary + TTS turn mode). Empty drafts swap the primary composer button to the voice call trigger, active calls show a collapsible floating live-caption overlay above the composer, and ended calls persist start/stop dividers plus an expandable transcript summary card. File type badges also replace heavy solid boxes on `TS`/`JS`/`CSS`/`MD` with balanced boxless/outline icons, restore consistent hairline borders on clickable file pills, and keep ordinary backtick inline code as plain Markdown.

### 改进

- **Bot 与 IM 卡片边缘微光及消息来源徽标**：Bot 与 IM 渠道卡片新增悬停边缘光效，对话流中的 IM 与远程协作用户消息展示品牌/设备来源徽标，方便快速区分消息入口。
  - EN: Edge-glow on Bot/IM cards and brand/device origin pills on user bubbles: added subtle hover edge-glow to Bot and IM channel cards, and displayed brand/device origin pills on IM and remote-collab user messages in the transcript.
- **精简应用内近期更新日志与自动化归档**：应用内与安装包的更新日志切换为仅包含最近 10 个版本的精简文件，完整历史通过在线更新日志页面查看；发布页自动汇总非机器人贡献者致谢与变更列表。
  - EN: Slim in-app recent changelog and automatic archiving: bundled in-app and package changelogs now ship a slim file covering the latest 10 releases with full history linked online, and release notes automatically credit non-bot contributors and link pull requests.
- **设置页统一 Button/Card 基础组件，重设计媒体供应商页并补齐 Hooks 管理界面**：在 `@musepi/client-ui-primitives` 中收敛统一的 `Button` 与 `Card` 组件并迁移设置页插件；重做图片/视频生成供应商设置页（双能力卡片、筛选与自定义供应商工具栏、自动保存模型下拉框）；接入完整 Hooks 管理 RPC 与可视化创建/查看界面。
  - EN: Unified Button/Card settings primitives, redesigned Media Providers, and wired Hooks management: consolidated shared `Button` and `Card` primitives in `@musepi/client-ui-primitives` across desktop settings plugins, redesigned the image/video generation providers page (unified dual-capability cards, filter and custom-provider toolbar, auto-saving model selectors), and wired full Hooks management RPCs with a visual editor and viewer.
- **聊天文件胶囊显示类型图标，Shell 命令支持语法高亮与路径跳转**：对话正文、`file://` 链接和用户附件胶囊按文件后缀显示彩色类型标记（如 `TS` / `TSX` / `JS` / `M↓` / `{}` / `PY` / `RS` / `CSS` / `$_`），同时保留纯文件名复制与无障碍语义；`bash` 工具卡片与 `!cmd` 命令卡片新增轻量语法高亮（命令、参数、操作符、字符串、环境变量、变量、注释）并支持点击命令中的文件路径直接跳转预览。
  - EN: File-type badges on transcript file chips, plus syntax highlighting and clickable paths in shell commands: prose chips, `file://` links, and attachment chips now show colored extension badges (`TS`, `TSX`, `JS`, `M↓`, `{}`, `PY`, `RS`, `CSS`, `$_`, etc.) while keeping clean `textContent` for copy-paste and screen readers; `bash` tool cards and `!cmd` cards now highlight shell tokens and turn file paths into clickable links that open in the preview panel.

### 修复

- **微信扫码登录状态竞态、机主自动配对与配对后跨端闭环反馈**：微信扫码轮询改为单飞长轮询并在连接完成后立即清除二维码与忽略过期响应，同时将扫码本人（`ilink_user_id`）直接自动配对；守护进程新增 `channels.changed` 实时广播与 `channels.testMessage` 连通测试接口，配对与已配对列表保留并展示发送者昵称，批准配对后自动向 IM 端发送确认欢迎消息并重放被拦截的首条消息，桌面端以克制的 iOS 风格呈现「已批准」微反馈、扫码信任脚注与「发送测试消息」行，所有区块均通过 `Reveal` 平滑展开与收起。
  - EN: WeChat QR login state race, owner auto-pairing, and post-pairing cross-device feedback: switched WeChat QR polling to single-flight sequential long-polling that clears QR state on login and ignores stale responses, auto-paired the scanning owner (`ilink_user_id`), broadcast `channels.changed` for live updates, added `channels.testMessage` connectivity pings, persisted and displayed sender names across pairing and paired accounts, sent reverse confirmation messages on approval/QR setup while auto-replaying the stashed first message, and surfaced restrained iOS-style `Approved` feedback, QR trust footnotes, and `Reveal` transitions on desktop.
- **修复托盘菜单 Bot 头像空白，按回合隔离 IM 回复并统一全端来源感知**：托盘菜单补齐伙伴头像样式与上传照片/外观属性透传，各类 Bot 头像均能正常显示；绑定 IM 渠道的会话改为按回合定向推送输入状态、流式预览、审批卡与回复，桌面端对话不再泄露到 IM 频道，同时在每轮请求中以缓存友好方式向模型标明当前客户端或 IM 来源。
  - EN: Fixed blank tray-menu Bot avatars, isolated per-turn IM replies, and unified client-surface provenance: loaded missing companion/photo avatar styles and look overrides in the tray menu so all Bot avatar types render properly; scoped IM typing indicators, live streaming, approval cards, and replies strictly to the IM turn that initiated them so desktop turns never leak into IM; and added cache-friendly per-turn surface provenance so bots always know which client or IM channel the user is conversing from.

## [0.8.5-beta.4] - 2026-12-24

### 新功能

- **IM 渠道管理体验重构与飞书一键扫码接入**：桌面端与 Bot 渠道页共享新版主从式渠道管理界面，支持飞书/Lark 官方一键扫码创建机器人、微信解绑并清除本地凭据、机主配对审批与发送者白名单（`allowFrom` / `dmMode`），群聊默认要求 @机器人，并让 Bot 感知当前对话来自哪个 IM 渠道。
  - EN: Redesigned IM channel management with Feishu/Lark one-click QR setup: the remote-access dialog and Bot Channels pane now share a master-detail manager supporting official Feishu/Lark one-click QR registration, WeChat unlink with credential cleanup, owner pairing and sender allowlists (`allowFrom` / `dmMode`), @mention requirement in groups, and IM channel awareness for bots.
- **单源桌面 Web 网关与分级访问授权**：守护进程新增统一单源桌面 Web 网关（HttpOnly 会话 Cookie 登录、WebSocket 与产物同源代理），并支持按设备签发与即时吊销的 `owner` / `viewer` 分级访问授权；`HostClient` 同步补齐工作区会话列表与直连主机链接支持。
  - EN: Unified single-origin desktop web gateway and scoped device grants: added a single-origin daemon gateway (HttpOnly cookie sign-in, same-origin WebSocket and artifact proxy) with per-device `owner` / `viewer` access grants and instant revocation, plus workspace session parity and direct host links in `HostClient`.
- **实时任务浮窗、Bot 活动面板与插件能力清单**：展开执行状态栏时支持向上弹出液态玻璃详情浮窗并透传 `run_code` 子调用进度，Bot 辅助任务收敛至 Agent 灵动岛并在 `BotManagePane` 新增「活动」标签页；同时新增词法级插槽扫描器、静态/运行时插件清单、CLI 能力输出与更清晰的加载失败归因。
  - EN: Live task popover, Bot activity tab, and plugin capability inventory: added an upward liquid-glass `TailPresence` detail popover with `run_code` sub-call visibility, converged Bot helpers into the Agent Island with a new `BotManagePane` Activity tab, and added a lexical slot scanner, static/runtime plugin inventory, CLI capability output, and failure attribution.
- **Slack、企业微信、钉钉与 QQ 官方机器人渠道**：桌面端可通过 Socket Mode、智能机器人长连接、钉钉 Stream 与 QQ Bot API v2 网关把这些会话绑到 Bot，无需公网回调地址。([#90](https://github.com/MuseLinn/MusePi/issues/90))
  - EN: Official Slack, WeCom, DingTalk, and QQ bot channels: the desktop app can bind those chats to a bot over Socket Mode, WeCom long-connection, DingTalk Stream, and the QQ Bot API v2 gateway, without a public callback URL. ([#90](https://github.com/MuseLinn/MusePi/issues/90))

### 改进

- **流式回复与长会话刷新**：流式 Markdown 的围栏/行内标记扫描改为只读新增字符，长回复不再按行重扫全文；转录拓扑表按结构版本复用，token 刷新不再拆掉历史行 memo；工具输出帧合并为窗口内最新快照，活动工具对象按帧替换以便卡片跟上部分结果。
  - EN: Streaming replies and long-session refresh: streaming Markdown fence and inline-marker scans now read only newly arrived characters, so a long reply no longer rescans the whole prefix on every line; transcript topology maps reuse the structure revision so token flushes keep historical row memoization; tool-output frames coalesce to the latest snapshot in the window, and active-tool objects are replaced per frame so cards follow partial results.
- **分支列表、提交身份与切换分支不再卡住守护进程**：`git.branches`、`git.identity`、`git.checkout` 以及提交前读取本地身份改为异步 git 调用，侧栏与设置页在慢磁盘或网络文件系统上刷新时，其它会话的 RPC 仍能继续处理。git 读/写完成后立即清掉超时杀进程计时器，避免短时间内堆积大量空转定时器。
  - EN: Branch lists, commit identity, and branch switches no longer stall the daemon: `git.branches`, `git.identity`, `git.checkout`, and the local identity reads before commit now spawn git asynchronously, so other sessions keep handling RPCs while the sidebar or Git settings refresh on a slow disk or network filesystem. Kill-guard timers are cleared as soon as each git process exits, so a burst of git RPCs no longer leaves a pile of idle timeouts.
- **长列表只挂载可见窗口**：PR/议题看板、工作区变更列表和对端文件树在条目很多时只渲染视口附近的行，滚动时再补上后续行，避免一次挂上成百上千个节点。
  - EN: Long lists mount only the visible window: the PR/issue board, workspace changes list, and peer file tree render the rows near the viewport and fill in later rows while scrolling, so a large board no longer mounts hundreds of nodes at once.
- **回合差异快照一次读完全部变更文件**：整树对比改为对每个修订跑一次 `git cat-file --batch`，不再为每个文件单独 `git show`。
  - EN: Turn diff snapshots read every changed blob in one `git cat-file --batch` per revision, instead of spawning `git show` once per file.
- **飞书/Lark 改走官方 Channel SDK 与 lark-cli**：机器人通道改用 `createLarkChannel` 的 WebSocket、卡片/线程回复和流式输出；连接器目录把远程 MCP 标为弃用，并增加 Lark CLI 行。([#86](https://github.com/MuseLinn/MusePi/issues/86))
  - EN: Feishu/Lark now use the official Channel SDK and lark-cli: the bot channel uses `createLarkChannel` WebSocket receive, card/thread replies, and streaming output; the connector catalog marks remote MCP deprecated and adds a Lark CLI row. ([#86](https://github.com/MuseLinn/MusePi/issues/86))
- **Telegram 支持话题、草稿流式回复与引用回复**：私聊可用 `sendMessageDraft` 显示生成中内容，发送时带上 `message_thread_id` 与 `reply_parameters`。([#88](https://github.com/MuseLinn/MusePi/issues/88))
  - EN: Telegram topics, draft streaming, and quoted replies: private chats can show in-progress text with `sendMessageDraft`, and sends keep `message_thread_id` plus `reply_parameters`. ([#88](https://github.com/MuseLinn/MusePi/issues/88))
- **Discord 注册斜杠命令并处理 Interactions**：READY 后批量注册 `/help` `/new` `/list` `/switch` `/stop` `/now`，网关接收 `INTERACTION_CREATE`，公会消息回复进线程。([#89](https://github.com/MuseLinn/MusePi/issues/89))
  - EN: Discord slash commands and Interactions: after READY the bot bulk-registers `/help` `/new` `/list` `/switch` `/stop` `/now`, handles `INTERACTION_CREATE` on the same gateway, and answers guild prompts in threads. ([#89](https://github.com/MuseLinn/MusePi/issues/89))
- **设置导航按用途分组，窄栏搜索也能命中具体设置项**：设置侧栏从「基础设置」一长列改为基础 / 对话 / 工作区 / Agent 能力 / 数据与统计五组，模型与供应商归入 Agent 能力；窗口变窄后的搜索浮层与宽栏搜索共用同一套 schema 行匹配，点选后仍打开所属页面并定位到该行。
  - EN: Settings nav grouped by purpose, and the narrow-rail search now hits individual settings: the settings sidebar splits the former long Basic list into Basics / Conversation / Workspace / Agent capabilities / Data & statistics, with Models & providers under Agent capabilities; the collapsed search popup uses the same schema-row matching as the wide nav, and choosing a hit still opens the owning page and scrolls to that row.
- **子命令帮助与公式渲染按需加载**：`musepi <command> --help` 只加载该命令的参数元数据，不再连带启动主题、原生模块或完整 agent 运行时；对话里的 KaTeX 在首次出现公式时再加载，冷启动预加载脚本从 5.12 MB 降到 4.85 MB。
  - EN: Faster subcommand help and on-demand math rendering: `musepi <command> --help` now loads only that command's argument metadata instead of the theme, native addons, or full agent runtime; transcript KaTeX loads on the first formula, shrinking the cold-boot preload script from 5.12 MB to 4.85 MB.

### 修复

- **微信 iLink 对齐当前 ClawBot 协议**：请求头改为 `iLink-App-Id: bot` 与版本 `196608`，二维码改为 POST，并处理 PIN、IDC 跳转与轮询退避。([#91](https://github.com/MuseLinn/MusePi/issues/91))
  - EN: WeChat iLink now matches the current ClawBot protocol: requests send `iLink-App-Id: bot` and client version `196608`, QR login uses POST, and PIN, IDC redirect, and poll backoff are handled. ([#91](https://github.com/MuseLinn/MusePi/issues/91))
- **GitHub broker 预览构建补齐 Wrangler 预览配置**：`wrangler.toml` 打开 `preview_urls` 并声明空的 `[previews]`，以便 Workers Builds 在 PR 分支上运行 `wrangler preview`。([#71](https://github.com/MuseLinn/MusePi/issues/71))
  - EN: GitHub broker preview builds now include Wrangler preview config: `wrangler.toml` sets `preview_urls` and an empty `[previews]` table so Workers Builds can run `wrangler preview` on pull-request branches. ([#71](https://github.com/MuseLinn/MusePi/issues/71))
- **Bot 权限切换即时生效，并停止 `xd://` 挂载信息刷屏通知中心**：在运行中切换 Bot 权限档位会立即写入活跃会话的 `tools.approvalMode`（切到全放行时自动放行当前挂起的非敏感工具审批）；信息级的 `xd://: mounted N devices` 与未连接的华为负一屏推送不再刷屏通知中心与日志。
  - EN: Bot permission changes now apply live to open sessions and `xd://` mount telemetry no longer floods the notification center: updating a bot's permission immediately updates `tools.approvalMode` on live sessions (auto-approving pending non-sensitive tool prompts when switched to `yolo`), info-level `xd://` mount notices stay out of the notification center, and task-completion pushes skip disconnected `huawei-today` channels.
- **局域网远程访问支持浏览器界面并过滤虚拟网卡地址**：打包与发布流程现同步携带 `peer-web` 前端资源，修复局域网浏览器访问返回 `426 websocket upgrade required` 的问题；配对码地址改用 `findLanIpv4()` 过滤 Clash/TUN（`198.18.0.0/15`）等虚拟网卡，直接展示真实局域网 IP。
  - EN: LAN remote access serves the browser UI and filters virtual network adapters: daemon staging and release builds now bundle `peer-web` assets (fixing `426 websocket upgrade required` in LAN browsers), and pairing codes reuse `findLanIpv4()` to skip Clash/TUN (`198.18.0.0/15`) and virtual interfaces so the real LAN IP is displayed.
- **桌面窗口不再把伪装成本机的外部地址留在应用内**：主窗口只把真正的 localhost / 127.0.0.1 页面留在应用内，其它 http(s) 地址改由系统浏览器打开；本机 daemon 连接会拒绝来自外部网页的请求；GitHub Runner 安装会拒绝非 https 的 token 地址以及会改写 workflow 的 secret 名；滚动条皮肤导入不再跟随逃出解压目录的符号链接。
  - EN: Desktop windows no longer keep disguised local addresses inside the app: the main window keeps only real localhost / 127.0.0.1 pages in-app and opens other http(s) URLs in the system browser; local daemon connections reject requests from foreign web pages; GitHub runner install rejects non-https token URLs and secret names that would rewrite the workflow; scrollbar skin import no longer follows symlinks that escape the extract directory.
- **本机界面连接 daemon 需要本次启动令牌**：桌面壳从仅本用户可读的 `ws.token` 读取令牌再连 WebSocket；扩展产物服务只向本机页面回显 Origin；Markdown 本地图片只读取工作区、数据目录或你刚选过的路径。
  - EN: Local GUI connections to the daemon now require the boot token: the desktop shell reads the user-only `ws.token` before opening the WebSocket; the extension artifact server reflects Origin only for local pages; Markdown local images are read only from the workspace, the data directory, or a path you just picked.
- **检出 PR 工作树时不再写到仓库外，切换项目后工作区不再显示过期结果**：检出 GitHub PR 到本地工作树时，目标目录必须落在当前仓库内；若只能以 detached HEAD 检出，界面不再显示一个并未签出的分支名。GitHub OIDC 令牌交换会拒绝非法仓库名。切换会话或项目后，工作区面板和 GitHub Runner 卡片会丢掉迟到的旧结果。
  - EN: Checking out a pull request worktree stays inside the repository, and switching projects no longer shows stale workspace results: the worktree target must resolve inside the current repository, a detached fallback no longer reports a branch that was not checked out, GitHub OIDC token exchange rejects illegal repository names, and the workspace panel plus GitHub Runner card drop late results after a session or project switch.
- **展开桌宠消息卡片时控件留在窗口内，安装 GitHub Runner 时拒绝非 https 令牌地址**：展开气泡列表的过程中，窗口按当前可见高度留出边距，卡片和按钮不再画出窗口底边。写入工作流的令牌交换地址必须是不含空白或引号的 https URL。
  - EN: Expanding pet message cards keeps the controls inside the window, and GitHub Runner setup rejects a non-https token URL: while the bubble list expands, the window follows the painted stack height with its padding, so cards and buttons stay inside the bottom edge, and a workflow token URL must be an https URL without whitespace or quotes.
- **IM 通道入站去重、自回声丢弃与凭据文件权限**：同一 `message_id` 的平台重投不再二次驱动会话；`fromSelf` 消息不再进入命令路由；微信通道现在把 `messageId`/`senderId` 交给处理器；Telegram 启动先 `getMe` 校验 token，失败不再显示已连接；Discord 文本发送遇到 429 会按 `retry_after` 重试；飞书入站图片改走消息资源下载接口；`channels.json` 与 `channel-bindings.json` 以 `0600` 落盘。
  - EN: IM channel inbound dedupe, self-echo drop, and credential file mode: a redelivered `message_id` no longer starts a second turn; `fromSelf` messages no longer enter command routing; the WeChat adapter now forwards `messageId`/`senderId` to the handler; Telegram start validates the token with `getMe` and no longer reports connected on failure; Discord JSON sends retry HTTP 429 using `retry_after`; Feishu inbound images download through the message-resource API; `channels.json` and `channel-bindings.json` are written mode `0600`.
- **华为负一屏改为官方生产推送协议并标明仅推送**：默认地址改为 `hiboard-claw-drcn.ai.dbankcloud.cn` 的 today-task 上传接口，鉴权改为请求体里的 `authCode`，不再默认打到 `hwcloudtest.cn` 测试域，也不再要求旧的 `apiKey`/`uid` 请求头；渠道元数据将该通道标为单向推送，而不是双向聊天。
  - EN: Huawei Today now uses the official production push protocol and is marked push-only: the default URL is the today-task upload endpoint on `hiboard-claw-drcn.ai.dbankcloud.cn`, auth is the `authCode` in the JSON body, the `hwcloudtest.cn` test host is no longer the default, legacy `apiKey`/`uid` headers are gone, and channel metadata labels the adapter as one-way push rather than bidirectional chat.

## [0.8.5-beta.3] - 2026-12-23

### 新功能

- **代码审查工作流与个人/仓库设置继承**：`pr-board` 新增 `Agents` 审查者分组、分段检查进度条与耗时、测试文件评审线程默认折叠、`添加到对话` 与可折叠的 `ReviewChatDock` 面板；设置中新增 `codeReview.*` 偏好（`collapseTestFiles` / `triggerPolicy` / `severityThreshold` / `instructions`）并支持仓库级覆盖或继承个人默认。
  - EN: Code review UX and personal-to-repo settings inheritance: added an `Agents` reviewer group, proportional checks progress bar with elapsed time, collapsed-by-default test-file review threads, `Add to chat`, and a collapsible `ReviewChatDock` in `pr-board`; added `codeReview.*` preferences (`collapseTestFiles`, `triggerPolicy`, `severityThreshold`, `instructions`) with repo-level inheritance or override.

### 修复

- **打包版左栏插件消失、主机模块导出缺失与更新器缓存/说明显示**：`extensions.list` 轻量轮询改为保留匹配版本的导航与插槽元数据，防止打包版桌面端左栏插件在轮询后消失；补齐 `@musepi/pi-coding-agent/*` 缺失导出并加入 `stage-desktop-daemon.ts` 导出校验门禁，避免重复挂载 `scope: "host"` 插件；更新器改用按 URL 分键的清单缓存并在切换通道时清理缓存与旧状态，更新说明改为有界滚动容器避免被 `line-clamp` 截断。同时包含 Windows 安装器升级修复（避免旧文件卸载返回码 `2` 卡死、版本检测与清洁安装选项）。
  - EN: Packaged left-rail plugins, missing host exports, and updater cache/notes fixes: preserved version-matched nav and slot metadata across lightweight `extensions.list` polls so packaged left-rail plugins no longer vanish; added missing `@musepi/pi-coding-agent/*` exports with a release gate in `stage-desktop-daemon.ts` and skipped redundant `scope: "host"` plugin mounts; keyed the updater manifest cache by URL and cleared stale state on channel switches, and rendered update notes in a bounded scrollable container instead of clamping. Also ships Windows installer recovery fixes (preventing exit-code-`2` uninstall dead-ends, version detection, and clean-install option).

## [0.8.5-beta.2] - 2026-12-23

### 修复

- **CI 回归测试与 GitHub Actions Runner 预编译二进制启动**：更新 `plugin-install-local.test.ts`、`turn-cards.test.tsx` 与 `turn-files-card-ssr.test.tsx` 以对齐默认拷贝安装与 `TurnFilesCard` 默认折叠契约；将 `.github/workflows/musepi.yml` 改为从最新 Release 下载并校验 SHA-256 的预编译 `musepi-linux-x64` 二进制运行，解决源码检出缺少 `pi_natives` 原生模块导致 `@musepi` 失败的问题。
  - EN: CI regression tests and prebuilt runner binary: updated `plugin-install-local.test.ts`, `turn-cards.test.tsx`, and `turn-files-card-ssr.test.tsx` to match the copy-install default and collapsed-by-default `TurnFilesCard` contract; updated `.github/workflows/musepi.yml` to download and SHA-256-verify the prebuilt `musepi-linux-x64` binary from the latest release instead of running from a checkout without `pi_natives`.

## [0.8.5-beta.1] - 2026-12-23

### 新功能

- **本地目录插件改为默认拷贝安装并支持软链卸载**：`musepi plugin install <本地目录>` 与 GUI 本地安装默认完整拷贝至托管目录（排除 `node_modules` / `.git`），删除源目录后仍可正常加载与卸载；保留 `musepi plugin link <本地目录>` 作为开发期热重载软链模式。能力中心现允许直接移除受托管的本地软链（仅解除链接与锁记录，不触碰源目录），并为不可卸载项补齐原因提示。
  - EN: Default local plugin installs to copy and support symlink removal: `musepi plugin install <local-dir>` and GUI local installs now copy into the managed directory by default (excluding `node_modules` / `.git`) so plugins keep working and remain removable even if the source folder moves; `musepi plugin link <local-dir>` stays available for dev symlinks. Capability Center now lets users unlink managed symlinks (without touching the source directory) and explains blocked removals.
- **回合修改文件卡默认收起并补齐审查入口**：成功回合的 `TurnFilesCard` 默认折叠（失败回合自动展开）并新增顶层「审查」按钮；`PresentFilesCard` 自动去重已在 `TurnFilesCard` 中展示的文件路径，消除回合尾部的重复卡片。
  - EN: Collapsed `TurnFilesCard` by default with Review action and deduplicated `PresentFilesCard`: successful turns now collapse `TurnFilesCard` by default (failures auto-expand) with a top-level Review button, and `PresentFilesCard` filters out paths already shown in `TurnFilesCard` to eliminate duplicate end-of-turn cards.

### 改进

- **Univer 表格样式按需加载与构建脚本工具链并行化**：移除 `UniverSheetEditor` 的静态样式导入，改由 `fix-dist-html.mjs` 复制至 `dist/univer/sheets.css` 并按需注入（冷启动入口 CSS `2.19 MB → 2.07 MB`，`-122.3 KB`，同时消除启动时 Univer 全局 `scrollbar-color` 重置污染），并在 `check-bundle-budget.ts` 中加入冷启动 CSS 守卫；清理 `.fallowrc.jsonc` 及 35 个零引用一次性历史脚本与 498 KB 迁移数据，新增并行 `scripts/check-tools.ts`（38 项静态检查约 35s 完成）。
  - EN: Lazy-loaded Univer stylesheet and parallelized check toolchain: removed the static stylesheet import from `UniverSheetEditor`, copied it to `dist/univer/sheets.css` for on-demand injection (cold-boot entry CSS `2.19 MB → 2.07 MB`, `-122.3 KB`, and removed Univer's global `scrollbar-color` reset from cold boot), and guarded cold-boot CSS in `check-bundle-budget.ts`; removed `.fallowrc.jsonc`, 35 unreferenced legacy scripts, and a 498 KB migration table, and added parallel `scripts/check-tools.ts` (38 checks in ~35s).

### 修复

- **紧凑插槽报错隔离、通知中心加载失败详情与 MCP Apps 侧栏过滤**：`conversation.input.*` 紧凑插槽加载失败时不再渲染撑爆工具栏的多行红框，改为极简警告图标胶囊（悬停看摘要、点击跳插件详情）；插件/插槽加载失败通知携带插件名、插槽与错误摘要并去重；右侧面板 `+` 菜单改为仅收录显式声明 `entrypoints` 包含 `aux_pane` 的 MCP App 工具并按 `serverName` 分组。
  - EN: Compact slot error isolation, actionable load-failed toasts, and strict `aux_pane` filtering: compact `conversation.input.*` slots now degrade to a minimal warning chip instead of a multiline error card that breaks toolbar layout; load-failed notifications now include plugin name, slot, and deduplicated error summaries; the right panel `+` menu now only lists MCP App tools explicitly declaring `aux_pane` in `entrypoints`, grouped by `serverName`.
- **发布说明、更新弹窗与新功能面板渲染优化**：`localizeUpdateNotes` 与 `localizeChangelogMarkdown` 统一处理 CRLF 换行、HTML 注释、多余空行与历史英文小节标题（双向中英文投影），并支持多行 `- EN:` 条目提升；更新提示、更新弹窗与「新功能」面板去除重复的 `## [version]` 标题，展开当前版本详情时不再重复渲染旧版本历史。
  - EN: Release notes, update dialog, and What's New polish: unified CRLF normalization, HTML comment stripping, blank-line collapsing, bidirectional English/Chinese category headings, and multi-line `- EN:` promotion across `localizeUpdateNotes` and `localizeChangelogMarkdown`; stripped duplicate `## [version]` headers from update toasts, dialogs, and What's New panels, and stopped duplicating older versions inside the current version's expanded log.

## [0.8.4-beta.1] - 2026-12-23

### 新功能

- **内联图片操作菜单、GitHub Runner 回退链与内置迁移/自动化技能**：为正文图片与图片叠卡新增右上角悬停 `⋮` 操作菜单（在标签页中打开 / 复制图片 / 保存图片），Lightbox 同步补齐复制与标签页打开按钮；`musepi github run` 新增 `--fallback-models` 并默认切换至 `opencode-go/muse-ember-1.1`（配活跃免费回退链）；新增 `musepi-migrate` 与 `musepi-automation` 两个内置技能（产品技能 7 → 9）。
  - EN: Inline image actions, GitHub runner fallback chain, and migration/automation skills: added a hover `⋮` overflow menu on prose images and image card stacks (Open in tab / Copy image / Save image) plus matching Lightbox actions; added `--fallback-models` to `musepi github run` and switched the workflow default to `opencode-go/muse-ember-1.1` with active free fallbacks; added the `musepi-migrate` and `musepi-automation` built-in skills (7 → 9 product skills).
- **会话树关联回退规划器与自动模型目录同步工作流**：`changes-snapshot.ts` 新增 `turnEntryId` 树节点锚点与纯函数 `computeRevertPlan`（沿活跃分支路径聚合、隔离兄弟分支、识别 `restore`/`delete`/`recreate` 与外部改动冲突）；新增每日定时刷新 `models.json` 并自动提 PR 的 `.github/workflows/sync-models.yml`。
  - EN: Tree-linked revert planner and automated catalog sync workflow: added `turnEntryId` tree anchors and pure `computeRevertPlan` in `changes-snapshot.ts` (aggregates only along the active branch path, isolates sibling branches, classifies `restore`/`delete`/`recreate` and external-edit conflicts); added `.github/workflows/sync-models.yml` to refresh `models.json` daily via PR.

### 修复

- **CI 门禁、插件多语言元数据与官网文案**：为 `DaemonServer` 新增可选 host hook 防护（修复无完整 mock host 的 3 个 `coding-agent` 测试桶失败），为 `ui-settings-project` 补齐中英文 `meta` 标题/描述，同步更新 `agent-island-pods` 与 `appearance-hero` 陈旧断言，并移除官网误导性的“自带 Key / 不抽成”表述与 `#faq-q4` 下载统计说明。
  - EN: CI gates, plugin locale metadata, and landing page copy: guarded optional host hooks on `DaemonServer` (fixing 3 `coding-agent` CI test buckets on partial mock hosts), added `meta` title/description to `ui-settings-project` locales, updated drifted `agent-island-pods` and `appearance-hero` assertions, and removed misleading BYO-key copy and the `#faq-q4` raw-download FAQ from the landing page.

## [0.8.4] - 2026-12-23

### 新功能

- **内联图片操作菜单、GitHub Runner 回退链与内置迁移/自动化技能**：为正文图片与图片叠卡新增右上角悬停 `⋮` 操作菜单（在标签页中打开 / 复制图片 / 保存图片），Lightbox 同步补齐复制与标签页打开按钮；`musepi github run` 新增 `--fallback-models` 并默认切换至 `opencode-go/muse-ember-1.1`（配活跃免费回退链）；新增 `musepi-migrate` 与 `musepi-automation` 两个内置技能（产品技能 7 → 9）。
  - EN: Inline image actions, GitHub runner fallback chain, and migration/automation skills: added a hover `⋮` overflow menu on prose images and image card stacks (Open in tab / Copy image / Save image) plus matching Lightbox actions; added `--fallback-models` to `musepi github run` and switched the workflow default to `opencode-go/muse-ember-1.1` with active free fallbacks; added the `musepi-migrate` and `musepi-automation` built-in skills (7 → 9 product skills).
- **会话树关联回退规划器、纯函数会话树 ViewModel 与自动模型目录同步工作流**：`changes-snapshot.ts` 新增 `turnEntryId` 树节点锚点与纯函数 `computeRevertPlan`；新增纯函数 `buildSessionTreeViewModel` 与分支安全 `revertPathEntryIds`；新增每日定时刷新 `models.json` 并自动提 PR 的 `.github/workflows/sync-models.yml`。
  - EN: Tree-linked revert planner, pure session-tree ViewModel, and automated catalog sync: added `turnEntryId` tree anchors and pure `computeRevertPlan` in `changes-snapshot.ts`; added pure `buildSessionTreeViewModel` and branch-safe `revertPathEntryIds`; added `.github/workflows/sync-models.yml` to refresh `models.json` daily via PR.

### 性能

- **会话快照重载荷剥离、冷启动 I/O 并行化与 `file-index.db` 防膨胀治理**：统一 `session.resume` 活会话与冷历史路径的 `omitHeavyEntryPayloads`（40 轮重型合成快照 `9.86 MB → 13.05 KB`，`-99.87%`）并并行化 `readPauseSidecar` 与 `AppendJournal.readTailSeq`；修复 `FileIndexService` 事务计数器 `tx = 0` 未重置、补充噪音目录/文件过滤与 `256 MiB` 水位线、开启 `auto_vacuum = INCREMENTAL` 并增加 `compact()`（`incremental_vacuum` + `wal_checkpoint(TRUNCATE)`）。
  - EN: Live snapshot omission, parallel resume I/O, and `file-index.db` hygiene: unified `omitHeavyEntryPayloads` across live and cold `session.resume` paths (`9.86 MB → 13.05 KB`, `-99.87%` on a 40-turn heavy snapshot) and parallelized `readPauseSidecar` with `AppendJournal.readTailSeq`; fixed `FileIndexService` missing `tx = 0` reset, expanded skip lists and added a `256 MiB` cap, enabled `auto_vacuum = INCREMENTAL`, and added `compact()` (`incremental_vacuum` + `wal_checkpoint(TRUNCATE)`).
- **桌面安装包与运行时瘦身**：显式 externalize `@musepi/pi-coding-agent/*` 子路径防止 8 个内置插件内联 `models.json`（staged `plugins/` `45.91 MB → 4.62 MB`，`-89.9%`）；过滤 `node-pty` 非当前平台/架构 prebuilds 与 `.pdb`（`26.75 MB → 5.05 MB`，`-81.1%`）；收敛 `electronLanguages` 至 `en-US` / `zh-CN` / `zh-TW`；将 `[profile.local]` 设为 `strip = "symbols"`；懒加载 `RemoteAccessDialog`（冷启动 entry `1.94 MB → 1.89 MB`）；新增 `apps/desktop/scripts/check-bundle-budget.ts` 守卫。
  - EN: Desktop packaging and bundle diet: explicitly externalized `@musepi/pi-coding-agent/*` subpaths so bundled plugins no longer inline `models.json` (staged `plugins/` `45.91 MB → 4.62 MB`, `-89.9%`); filtered foreign `node-pty` prebuilds and `.pdb` symbols (`26.75 MB → 5.05 MB`, `-81.1%`); bounded `electronLanguages` to `en-US`/`zh-CN`/`zh-TW`; set `[profile.local]` `strip = "symbols"`; lazy-loaded `RemoteAccessDialog` (cold-boot entry `1.94 MB → 1.89 MB`); added `apps/desktop/scripts/check-bundle-budget.ts`.

### 修复

- **伙伴动画、CI 门禁、插件多语言与官网静态文案**：补齐伙伴 bob 顶点守恒拉伸与受 `obsidian-prism` 启发的 3 阶段眨眼/双击眨眼辅助函数 `blinkStageAt`；修复 `DaemonServer` 可选 host hook 空指针防护、`ui-settings-project` 多语言 `meta` 与类型、`bun.lock` catalog 同步，更新 `agent-island-pods` 与 `appearance-hero` 陈旧断言；同步清理官网 `faq.a3` 静态 HTML 回退文案并移除 `#faq-q4` 下载统计说明。
  - EN: Companion motion, CI gates, plugin locales, and static landing copy: added volume-conserving top-of-bob stretch and an `obsidian-prism`-inspired 3-stage `blinkStageAt` helper with periodic double-blinks; fixed `DaemonServer` optional host-hook guards, `ui-settings-project` locale `meta` and typing, and `bun.lock` catalog sync; updated drifted `agent-island-pods` and `appearance-hero` assertions; aligned static `faq.a3` fallback copy and removed `#faq-q4`.

## [0.8.3-beta.4] - 2026-12-22

### 新功能

- **项目级扩展管理、Token 预算与双向深链**：新增项目设置页（多工作区目录、分层扩展覆写开关 `builtin < global < repo < local`、确定性 Token 预算仪表盘与超限降级/排除）、`client_introspect` 只读自省工具、受控 `app://` / `file://` 深链注册表与聊天内 `<action-card>` / `<plugin-card>` 卡片；变更会原地热刷新对应项目活跃会话的系统提示词且项目间隔离，写操作经 HITL 交由用户在 UI 确认。
  - EN: Project-scoped extension management, token budgets, and bidirectional deep links: added the Project Settings page (multi-root folders, layered `builtin < global < repo < local` overrides, deterministic token budget dashboard with over-budget demotion/exclusion), the read-only `client_introspect` tool, a validated `app://` / `file://` deep-link registry, and inline `<action-card>` / `<plugin-card>` transcript cards; changes hot-refresh only the matching project's active sessions, and state changes remain user-confirmed in the UI.
- **GitHub Actions Runner 与 OIDC App Broker**：新增 `musepi github run/install/broker` 与 `.github/workflows/musepi.yml`，支持在 Issue / PR 评论中通过 `@musepi` / `/musepi` 触发自动化任务，默认 GitHub App slug 对齐 `musepibot` 并直接从仓库检出执行。
  - EN: GitHub Actions runner and OIDC App broker: added `musepi github run/install/broker` and `.github/workflows/musepi.yml` to trigger runs via `@musepi` / `/musepi` in Issue / PR comments, aligned the default GitHub App slug to `musepibot`, and ran the repository workflow directly from checkout.

### 修复

- **Windows 安装包冒烟与 beta.3 回归修复**：合入 PR #64（`fix/windows-installer-smoke-and-ci`），修复 Windows 安装器冒烟、桌面/客户端回归测试、文档配对与安装锁文件约束。
  - EN: Windows installer smoke and beta.3 regression fixes: merged PR #64 (`fix/windows-installer-smoke-and-ci`), fixing the Windows installer smoke test, desktop/client regression tests, docs pairing, and install lockfile pins.

## [0.8.3-beta.3] - 2026-12-22

### 新功能

- **例行任务增强**：新增频道消息与邮件事件触发器，支持关键词与正则表达式过滤，完善触发条件编辑与校验。
  - EN: Routine task enhancements: added channel-message and email event triggers with keyword and regular-expression filtering, and improved trigger-condition editing and validation.
- **桌面伙伴升级**：内置伙伴扩展至 25 款造型，新增「拼豆（Bead）」像素绘制模式，并将造型与装饰偏好同步至输入框与预览区域；优化多宠舞台的窗口缩放避让、柔和落位叠叠乐与投掷互动物理效果。
  - EN: Desktop companion upgrade: built-in companions now offer 25 looks and a new Bead (拼豆) pixel paint mode, and look and decoration preferences sync to the composer and preview areas; the multi-pet stage better avoids resized windows, with softer landing stacks and improved throw-interaction physics.
- **Office 与文件预览**：将 Office 文档预览与编辑拆分为独立内置插件 `file-viewer-office`（支持 Word、Excel、PowerPoint），并支持对话内联图片直接在右侧文件标签页打开与区域批注。
  - EN: Office and file preview: Office document preview and editing moved into the standalone built-in plugin `file-viewer-office` (Word, Excel, PowerPoint), and inline images in a conversation can open directly in a file tab on the right with region annotation.

### 改进

- **界面与交互打磨**：精简 Web 与移动端顶栏为分组面板菜单，支持折叠屏与平板视口自适应双栏布局；补齐界面与内置插件的中英文词条，修复多处样式与键盘可访问性问题。
  - EN: UI and interaction polish: simplified the Web and mobile top bar into a grouped panel menu with an adaptive two-column layout for foldable and tablet viewports; completed Chinese and English strings for the UI and built-in plugins, and fixed several styling and keyboard-accessibility issues.

## [0.8.3-beta.2] - 2026-12-19

### 改进

- **图片预览新增底部缩放条**：预览底部新增 `− · 百分比 · + · ×` 一排，百分比即当前缩放（点它复位到适应窗口），与已有的滚轮/键盘缩放并存；单图预览也能看到，不再只有多图计数里的一行小字。
  - EN: The image preview gains a bottom zoom bar: `− · % · + · ×` along the bottom edge, the percentage doubling as the fit reset. It exists alongside the wheel/keyboard zoom and now shows on single-image previews too, instead of hiding inside the multi-image counter.
- **对话/地图切换移到右上角**：与消息树按钮同处一个位置，两者都是看同一棵会话树的不同方式，不再占用左上角的标题空间。
  - EN: The Chat/Map switch moved to the top-right, beside the message-tree button: both look at the same session tree in different ways, so they share one seat instead of the switch occupying the title lane on the left.
- **模型列表点选其他模型后保持打开，再点当前模型关闭**：切换模型不再折叠列表（与 opencode 一致），菜单内联的思考等级紧接着就能调整，不用重开菜单；再次点击当前模型或按 Esc 才收起，切换被拒时回滚的勾选在原地可见。
  - EN: Picking a different model keeps the model list open; clicking the current model again closes it. Switching no longer folds the list (opencode parity), so the thinking ladder in the same menu can be adjusted right after the switch without reopening it; a re-click on the current model (or Escape) folds it, and a refused switch's rolled-back check stays visible in place.
- **修改文件卡只在回合结束后出现**：此前聚合卡挂在最新已结算的步上，回合进行中不断移动和增长；现在单步工具的 diff 仍在回合中实时显示，聚合卡（含来源卡、交付文件卡）在回合结束时出现在最底部。
  - EN: The changed-files card now appears only after the turn ends. Previously the aggregate card hung under the latest settled step, moving and growing while the turn ran; per-tool diffs still show live during the turn, and the aggregate card (with the sources and presented cards) appears at the bottom once the turn settles.
- **模式菜单补齐说明并显示专属图标**：极简模式与 PTC 模式此前在下拉里只有名字、没有说明行，现在六种内置模式都有各自的说明；每个模式在菜单行里显示专属图标，输入框模式 chip 的图标会随切换在新旧模式间平滑变形，不再恒为同一个堆叠图标。
  - EN: Every preset now explains itself and carries its own glyph. Minimal and PTC mode previously showed only a name in the picker dropdown; all six builtin modes now have a one-line description, each row shows its own icon, and the composer mode chip morphs its icon between modes on switch instead of always wearing the same stack glyph.

### 修复

- **会话工作时不再被突然切回会话界面**：事件流断档触发的整表重同步、以及重连后的恢复打开，此前都会强制切回聊天视图并关掉设置页——人坐在设置或其他界面时会突然被拽走；现在这类后台恢复只在原地替换数据、不动当前界面（只有你主动点开会话时才切视图）。断档保护计时也改为按进度重置，长回放中途不再误判为无进展而强制重载整表。
  - EN: A working session no longer yanks you back to the chat view. The full resync after an event-stream gap and the reopen after a reconnect used to force a switch to chat (closing Settings on top of it), dragging you out of whatever surface you were on; background restores now replace the data in place without touching the current surface — only actively opening a session switches views. The gap guard timer also re-arms on progress, so a long catchup replay that keeps advancing no longer escalates into a full reload mid-replay.
- **长回合的折叠不再混乱：裁剪按工具单位收、Bot 回复不被折叠吞掉**：尾部裁剪此前按原始行数切分，会把一串工具运行切成两半（摘要被裁走、尾部行单独泄漏，还留下点不动的展开）；现在边界只落在完整工具单位之间，摘要行与思考组随所属单位一同收起或展开，指示行在运行头时挂在摘要行上。Bot 车道里，折叠状态下此前只有最后一句回复可见，中间说的话会被吞进折叠——现在 Bot 的每句回复在折叠时都可见，只有真正的处理过程收起。
  - EN: Long turns fold tidily now: the tail trim cuts between whole tool units, and bot replies are never swallowed by a fold. The live tail trim used to split by raw row count, cutting tool runs in half (the summary trimmed away, tail rows spilling out individually, a toggle that expanded nothing); the boundary now lands only between complete units, summary/thinking rows fold with their unit, and the "+N more" line rides the run summary when the boundary unit is a run. In the bot lane, a closed fold previously kept only the final reply visible and swallowed intermediate spoken replies into the process; every bot reply now stays visible while folded, and only true process collapses.
- **Agent 标签页的花费不再冻结在首步**：此前投影采样缓存只按提示边界的 revision 取键，长回合内每步结算都被回退到第一步的快照，右面板花费停在约一步的金额，与 /context 和上下文圆环差一个数量级；现在缓存随每次消息追加、分支与模型切换失效，投影的 token 与花费改用与 /context 相同的日志索引（压缩记账一并计入），三处读数一致。
  - EN: The Agent tab's spend no longer freezes at the first step. The projection sample cache was keyed only on the prompt-boundary revision, so every settlement inside a long run was snapped back to the first step's snapshot and the panel sat near one step's cost while /context kept counting; the cache now invalidates on every message append, branch move and model switch, and the projection's token and cost totals come from the same journal index as /context (off-transcript compaction accounting included), so all three surfaces agree.
- **Bot 聊天中的表情回应真正生效**：此前目标消息还没有任何服务端回应时，点击表情只会写入设备本地存储，界面显示已选中但不会发给 daemon，Bot 也收不到；现在服务端回应模式下空回应同样走 `session.reactionToggle`，Bot 会在下一次上下文里读到用户的表情及被回应的消息。
  - EN: Reactions in bot chats now reach the bot. When a message had no server-side reactions yet, picking one only updated device-local storage: the UI showed it selected, but nothing reached the daemon or the bot. Server-reaction mode now sends an empty entry through `session.reactionToggle`, so the bot reads the reaction and its quoted message in the next context.
- **每轮对话底部都显示用量统计**：此前只有最后一轮或带工具折叠的回合才显示用量页脚，纯文本回合没有；现在每轮最后一条回复（包括没有折叠的纯文本回合）都显示用量、耗时与吞吐。
  - EN: Every turn now shows its usage footer at the bottom. Previously only the latest turn or turns with a round fold carried the per-turn usage footer, leaving text-only turns without one; each turn's final reply now shows its token usage, duration and throughput, including text-only rounds without a fold.
- **记忆模式按钮显示当前模式并让图标形变切换**：常规模式不再显示占位文案「选择记忆模式」，而是显示「常规」；常规、隐身、临时三种模式通过 MorphIcon 在切换时做图标形变。
  - EN: The memory-mode button shows the active mode and morphs its icon when switching. Regular mode no longer shows the “Choose memory mode” placeholder and displays “Persistent” instead; the regular, incognito and temporary modes morph their icon through MorphIcon when switched.
- **输入框引用标签在粘贴与连续编辑时保持对齐**：引用 chip 的装饰与原子范围现在随文档事务映射，并在宿主重新计算标记后刷新，避免粘贴图片后删改相邻文字时装饰错位或触发编辑器渲染异常。
  - EN: Reference chips in the composer stay aligned through paste and rapid edits. The chip decorations and atomic ranges now map across document transactions and refresh once the host recomputes its marks, preventing misplaced chips or editor update failures when editing next to a pasted image.
- **生成式 UI 放大查看不再闪屏，也不再莫名出现滚动条**：放大时面板反复飞入造成的闪烁源于打开动画随父组件重渲染重启，现只飞入一次；过高的页面此前保持完整上报高度被卡住裁剪或把面板挤进外层滚动，现在按可用高度封顶，改由页面自身的滚动条接管；全屏期间只保留一份活动页面，内联卡先卸下并以原高度占位，关闭后按记忆高度恢复。
  - EN: Enlarging a generated UI no longer flickers or grows a phantom scrollbar. The open flight used to restart on every parent re-render (the panel kept jumping back to the card and re-flying); it now flies once. Tall pages also kept their full reported height inside the card — clipped out of reach, or pushing the panel into the outer scrollbar; they are now capped at the available height so the page's own scrollbar takes over; only one live copy of the page is kept while fullscreen is open (the inline card unmounts behind a height placeholder and remounts at its remembered height on close).
