# MusePi Changelog (Recent Releases)

Generated from `packages/coding-agent/CHANGELOG.musepi.md` (latest 10 releases) by `bun run gen:recent-changelog`.
Full history: https://muselinn.github.io/MusePi/changelog.html

## [0.9.3-beta.2] - 2027-01-02

### 新功能

- **[桌面端] 桌宠 Point and Chat 与内置浏览器静音开关**：单击桌宠或按 `Alt+Space` 可直接唤起 Point and Chat 快捷栏；内置浏览器标签现在支持音频播放与一键静音切换，并修复展开右面板时的顶栏拖动区域。
  - EN: [Desktop] Pet Point and Chat and browser tab mute: Click the desktop pet or press `Alt+Space` to open the Point and Chat bar; built-in browser tabs now support audio playback with one-click mute, and dragging works across the empty top bar when the right panel is open.
- **[桌面端] 跨版本累计更新说明与图片搜索视图**：检查更新弹窗现在按当前版本至目标版本汇总多版本说明并按端过滤；新增 `image_search` 与 `reverse_image_search` 工具及缩略图卡片结果视图，并支持在启动引导与设置中切换默认 `dsh` ACP 运行时。
  - EN: [Desktop] Cumulative update notes and image search cards: Update prompts now summarize all releases between your current and target versions filtered by surface; added `image_search` and `reverse_image_search` tools with thumbnail card views, plus default `dsh` ACP runtime routing in onboarding and startup.
- **[引擎] 编排模式、QuickJS 沙箱工作流与插件独立重试**：新增 `/boost`、`/swarm`、`/teamwork` 编排模式、`ctx.gate`/`ctx.handoff`/`ctx.verify` 工作流原语、硬预算守卫 `BudgetGuard`、持久共享看板 `SharedBoard` 及默认 QuickJS-ng WASM 沙箱；内置工具与浏览器扩展统一挂载 Cordis 槽位，能力中心支持查看单插件状态与就地重试。
  - EN: [Engine] Orchestration modes, QuickJS workflows, and per-plugin retry: Added `/boost`, `/swarm`, and `/teamwork` orchestration modes, `ctx.gate`/`ctx.handoff`/`ctx.verify` workflow primitives, hard `BudgetGuard`, persistent `SharedBoard`, and default QuickJS-ng WASM sandboxing; builtin tools and browser extensions mount via Cordis slots with per-plugin status and retry in Capability Center.

### 改进

- **[桌面端] 会话管理页重构与工作台/Bot/群聊隔离**：改用共享卡片、堆叠占比条、`GuiSelect`、复选框与动画批量操作栏替换旧 7 列溢出表格；默认隔离工作台、Bot 与群聊分组并隐藏原始 `bot-*` 目录名，支持跨分组匹配提示、按消息数排序、会话 ID 复制与未物化转录补拉，自动清理跳过 Bot 与群聊并优先按 `updatedAt` 判定过期。
  - EN: [Desktop] Redesigned session manager with lane separation: Replaced the overflowing 7-column table with shared cards, stacked lane meters, `GuiSelect`, checkboxes, and an animated bulk action bar; workbench, bot, and room lanes are separated with raw `bot-*` folder names hidden, adding cross-lane search hints, message-count sorting, ID copy, `session.searchSeed` transcript recovery, and bot/group-safe auto-cleanup using `updatedAt`.
- **[桌面端] 连接门禁、侧栏多主机与通知中心体验升级**：统一多主机分组与主机徽标，新增无边框拖动条、品牌标志、可读错误摘要与一键恢复操作；优化通知中心与 Toast 队列的渐进模糊、堆叠分页及退场过渡，并将桌面与移动端剩余 8 处原生 `<select>` 全部统一为 `GuiSelect`。
  - EN: [Desktop] Upgraded connection gate, multi-host sidebar, and notifications: Unified multi-host grouping and badges, added a frameless drag bar with brand mark, decoded error summaries, and recovery guidance; refined progressive blur, stack pagination, and exit motion in notifications and action toasts, and replaced the last 8 native `<select>` controls across desktop and mobile with `GuiSelect`.
- **[移动端] Android 16 沉浸式与渐进滚动边缘模糊**：适配 Android 16 边缘到边缘透明沉浸与全端 `ScrollEdgeBlur` 渐进模糊；统一会话抽屉底部按钮与分段滑块圆角，优化鸿蒙端全宽输入框、`easy_go.json` 布局与 `@Monitor` 绑定。
  - EN: [Mobile] Android 16 immersion and progressive scroll-edge blur: Added edge-to-edge immersion and shared `ScrollEdgeBlur` across mobile sheets and transcripts; unified Sessions footer buttons and segmented pill radii, and refined the HarmonyOS full-width composer, `easy_go.json`, and `@Monitor` bindings.

### 修复

- **[桌面端] 桌宠气泡主题、Bot 引用路由与连接状态修复**：修复桌宠消息气泡深浅色主题与毛玻璃可读性并清除底部多余留白；修复 Bot 模式点击引用链接打不开右侧浏览器面板、Bot 弹窗退出动画期间状态闪烁、连接 RTT 误计业务请求耗时及英文语音引导步骤间距偏紧问题。
  - EN: [Desktop] Pet bubble theming, Bot link routing, and connection fixes: Fixed light/dark frosted readability and bottom spacing on desktop pet bubbles; resolved Bot inline-code links failing to open in the right browser panel, draft/state flicker during Bot dialog exit, RTT measurement using `system.ping` only, and tight `en-US` onboarding voice spacing.
- **[桌面端] 工具卡片、通知动效与工程门禁修复**：修复缺失的 `InlineRemoteSessionItem` 类型导入、工具视图样式规范、过期生成产物与 CSS 令牌/圆角/单轴溢出违规，使 `check:tools` 与桌面、客户端类型检查及单元测试全部恢复通过。
  - EN: [Desktop] Tool cards, notification motion, and guardrail fixes: Fixed the missing `InlineRemoteSessionItem` import, tool-view CSS tokens, stale generated tool views, and CSS token/radius/overflow violations, bringing `check:tools`, client/desktop checks, and unit tests back to green.

## [0.9.3-beta.1] - 2027-01-01

### 新功能

- **群聊支持发送图片附件**：在桌面端、移动端和网页端向群聊房间发送消息时，现在可直接附带图片或仅发送图片，并在共享时间线与成员轮次中完整透传。
  - EN: Image attachments in group chats: Sending messages to group rooms across Desktop, Mobile, and Web now forwards attached images, including image-only posts, to both the shared timeline and routed member turns.

### 改进

- **本地智能体历史持久化、运行模式与持续授权**：本地 ACP 智能体会话现在会持久化远程工具调用与计划记录、支持「始终允许」会话级授权并在工作台提供运行模式切换。
  - EN: Persistent ACP tool history, modes, and always-allow: Local ACP sessions now persist remote tool-call and plan entries, support session-scoped Always allow permission decisions, and expose runtime mode switching in the workbench capsule.
- **更新日志按端筛选并统一标题**：弹窗标题统一为「更新日志」，并按桌面端、移动端、鸿蒙与终端过滤条目，避免在当前端显示无关平台更新。
  - EN: Surface-filtered release notes: Renamed the dialog title to Release notes and filtered entries by Desktop, Mobile, HarmonyOS, and TUI so each client shows only relevant platform updates.
- **对话流式渲染性能与跨端触控热区优化**：优化了消息列表与侧栏渲染开销、缓存了会话快照与设置搜索索引，并补齐桌面、移动端与鸿蒙端的小按钮点击热区与对话框交互。
  - EN: Streaming performance and cross-platform hit-area polish: Reduced transcript, sidebar, and settings-search overhead, memoized session snapshot slices, and aligned touch target sizes and modal interactions across Desktop, Mobile, and HarmonyOS.

### 修复

- **守护进程安全校验与定时任务稳定性修复**：收紧了本地服务的 `Host`/`Origin` 校验，修正了禁用或删除定时任务后的准入保护与失败退避，并增强了异常退出清理与浏览器内存回收。
  - EN: Daemon request validation and schedule resilience: Tightened local `Host`/`Origin` header checks, enforced admission guards and failure backoff for disabled or deleted schedules, added graceful crash teardown, and capped Chromium BFCache retention.
- **工作台文件边界、记忆检索与本地智能体协议修复**：强化了文件编辑与写入的工作区边界校验，修复了本地记忆检索、群聊与 Bot 生命周期边界以及 ACP 进程清理与有序事件传输。
  - EN: Workspace boundaries, memory recall, and ACP protocol fixes: Enforced workspace path checks on file edits and writes, stabilized local memory recall and bot/group lifecycle guards, and hardened ACP process cleanup and ordered event delivery.

## [0.9.2] - 2026-12-31

### 新功能

- **输入框实时渲染 Markdown**：设置 → 通用 → 输入 可开关「在输入框中渲染 Markdown」（默认开启）。输入时标题、行内代码、粗体/斜体/删除线和代码块会即时排版，发送与复制仍使用原始 Markdown；关闭后立即回到纯文本编辑。
  - EN: Live Markdown in the composer: Settings → General → Input toggles "Render Markdown in composer" (on by default). Headings, inline code, emphasis, and fenced blocks format as you type, while send and copy still use the raw Markdown; turning the toggle off returns to plain-text editing immediately.
- **[鸿蒙] 折叠屏与平板可并排对话与检查器**：宽屏上对话与文件、终端、预览并排显示，分割线可拖到 1:2、1:1、2:1；窄屏手机仍用全屏检查器。
  - EN: [HarmonyOS] Foldable and tablet split view: wide windows keep Chat beside Files, Terminal, or Preview with a divider that snaps to 1:2, 1:1, and 2:1; narrow phones still open the inspector as a full-screen sheet.
- **[鸿蒙] 图片预览可按需超分**：HarmonyOS 7 设备在图片预览里提供增强，可在原图与增强图之间切换；旧系统与其他宿主不显示该入口。
  - EN: [HarmonyOS] On-demand image super-resolution: HarmonyOS 7 image preview can enhance a picture and toggle original versus enhanced; older systems and other hosts hide the control.
- **[桌面端] 插件、连接器、技能与规则中心统一**：插件页整合连接器、MCP 操作与邮件入口，支持 `@mcp://`、`@plugin` 与 `@rule` 引用标签及悬停预览、从本地文件夹安装技能、只读规则子视图，以及 MCP 与加载错误一键交由智能体修复。
  - EN: [Desktop] Unified Plugins, Connectors, Skills, and Rules hub: Plugins brings connectors, MCP actions, and mail under one view with `@mcp://`, `@plugin`, and `@rule` mention chips and hover previews, local-folder skill installs, a read-only Rules sub-segment, and one-click agent-assisted fixes for MCP and load errors.
- **[桌面端] 互动看板小组件、PR 看板与叠塔桌宠**：看板支持透明置顶窗口、4 套示例看板、小组件状态与提交及任务中心日历联动；PR 看板新增批量操作栏与 AI 摘要卡；桌宠拖拽支持携塔同行、倾斜碰撞与塔顶落定。
  - EN: [Desktop] Interactive Board widgets, PR board, and stacked pet towers: Boards gain transparent pinned windows, four showcase boards, widget state and submission controls, and Task Center calendar handoff; the PR board adds a bulk action dock and AI summary card; dragging the desktop pet carries stacked towers with tilt, bump, and snap-to-top landing.
- **[桌面端] 长代码块吸顶折叠、安全 README 与用量追踪增强**：代码块支持吸顶标题栏及 48 行以上自动折叠；README 支持安全的内联 HTML 与样式渲染；配额条新增线性进度刻度与滑动窗口追踪，欢迎页用量统计按基础模型家族分组，并支持角色模型回退链。
  - EN: [Desktop] Sticky collapsible code blocks, safe README HTML, and quota tracking: code blocks add sticky headers and folding at 48+ lines, READMEs render safe inline HTML and styles, quotas gain a linear pace reference tick and sliding-window tracking, welcome usage groups by base model family, and role models support fallback chains.

### 改进

- **通知降噪**：同一会话的完成、重试和压缩通知会替换而不是跨会话互相覆盖；正在查看该会话时不再弹出实时卡片或系统横幅；重复的进度行在通知中心只保留最新一条未读；点击桌面系统通知会打开对应会话。
  - EN: Quieter notifications: completion, retry, and compaction notes replace within a session instead of colliding across sessions; watching that session skips the live card and OS banner; repeated progress rows keep one unread inbox item; clicking a desktop system notification opens the matching session.
- **[桌面端] 看板拖拽改走合成器动画**：看板卡片与拖拽预览用 transform 定位，会话列表行跳过屏外布局，减少拖拽与滚动时的整页重绘。
  - EN: [Desktop] Board drags use compositor animation: board cards and the drag ghost move with transform, and session rows skip offscreen layout so drags and scrolling repaint less of the page.
- **[引擎] 守护进程与终端热路径减少拷贝和同步阻塞**：WebSocket 帧解码改为可增长缓冲并按 4 字节去掩码，文件预览/列目录改为异步读取，TUI 状态栏的 git HEAD 解析按引用戳缓存，PTY 输出合并后再回调。
  - EN: Engine daemon and terminal hot paths copy less and block less: WebSocket frame decoding uses a growable buffer and 4-byte unmasking, file preview and directory listing read asynchronously, TUI status-line git HEAD resolution caches by ref stamps, and PTY output is coalesced before the callback.
- **守护进程按需加载重模块**：serve 的静态导入不再包含原生桌面模块、统计聚合、OAuth 登录流和完整模型目录，这些能力改到首次真正用到时再加载。
  - EN: Daemon heavy modules load on first use: serve no longer statically imports native desktop bindings, stats aggregation, OAuth login flows, or the full model catalog.
- **长会话翻历史更快**：向上翻页和读取轮次索引不再先物化整份会话快照，只读取需要的条目页。
  - EN: Faster long-session history: scrolling older messages and loading the turn index no longer materializes the full session snapshot first.
- **流式回复更省刷新**：终端流式输出只重绘正在生成的回复和工具卡片；会话列表标题改为一次批量查询。
  - EN: Cheaper streaming refresh: the TUI redraws only the live reply and tool cards while tokens arrive, and session-list titles are resolved in one batched query.
- **右侧浏览器拖动更跟手**：面板保持打开时，槽位移动只更新页面宿主几何，不再每帧重绘标签栏或重复上报可见性。
  - EN: Right-panel browser drags stay smoother: while the panel stays open, slot moves update only the page host geometry instead of re-rendering tab chrome or re-reporting visibility every frame.
- **浏览器操作胶囊更克制**：默认只显示动作图标、活动脉冲和站点提示，完整说明在悬停或聚焦时展开。
  - EN: Browser action capsule stays quieter: the default view shows the action icon, live pulse and host cue, with full detail on hover or focus.
- **空态用量卡与输入卡像素伙伴**：欢迎页与 Bot 首页的用量卡分段标签不再被截断，展开收起保留双向宽高圆角弹簧形变避免压扁文字与圆角；输入卡上的像素伙伴按会话状态切换动作，悬停与戳弄切为开心帧且不挡输入。
  - EN: Empty-state usage card and composer pixel companion: welcome and bot usage cards keep range labels intact and preserve the bidirectional width/height/radius spring morph without squashing text or corners; the pixel companion on the composer follows session states and switches to its happy frame on hover or poke without blocking typing.
- **[桌面端] Windows 安装器与右栏最大化体验升级**：安装器新增应用图标、任务栏进度条、真实解压进度与分步界面，加固卸载防自杀与重启恢复；右栏单栏与分屏最大化统一至顶栏，采用两阶段收起动画。
  - EN: [Desktop] Upgraded Windows installer and right-panel maximize flow: the installer adds an app icon, taskbar progress, real extraction tracking, a stepper UI, and hardened uninstall and reboot recovery; single and split right-panel maximize controls unify in the top bar with a two-phase collapse animation.
- **[终端] npm 发布包瘦身与校验退避重试**：`@musepi/pi-coding-agent` 发布包排除测试文件、`tsbuildinfo` 与源码映射以减小下载体积，发布后 registry 校验改为封顶渐进退避重试。
  - EN: [TUI] Slimmer npm package and resilient verification: `@musepi/pi-coding-agent` tarballs exclude tests, tsbuildinfo files, and source maps, and post-publish npm registry verification uses capped progressive retry backoff.
- **浏览器打开完整桌面界面**：`musepi serve --web-port` 默认提供与桌面客户端相同的工作区；本机回环访问无需登录，局域网或远程访问仍需令牌。
  - EN: Browser opens the full desktop workspace: `musepi serve --web-port` now serves the same desktop UI by default; loopback access needs no login, while LAN or remote access still requires a token.
- **网页端文件与剪贴板可用**：浏览器中的复制、图片预览、打开/下载主机文件，以及选择主机路径，不再依赖 Electron 桥。
  - EN: Web file and clipboard actions work: copy, image preview, opening or downloading host files, and choosing host paths no longer depend on the Electron bridge.
- **远程连接更顺**：连接 SSH 或 Docker 目标时会自动拉起转发；隧道恢复后清除旧错误；设备授权列表显示到期时间；只读设备看到明确提示，会话被撤销后回到登录。离线、重连和延迟过高时会显示横幅。
  - EN: Remote connections recover more cleanly: connecting to an SSH or Docker target starts the forward automatically, a recovered tunnel clears the old error, grant rows show expiry, view-only devices see a clear banner, and a revoked session returns to sign-in. Offline, reconnecting, and high-latency states show a banner.
- **浏览器隐藏桌面进程操作**：网页端实例菜单不再显示重启守护进程和退出应用，这两项只在桌面壳里可用。
  - EN: Browser hides desktop process actions: the web instance menu no longer offers daemon restart or quit, which only the desktop shell can perform.

### 修复

- **桌面伙伴跟上会话与审批**：Aora 桌宠现在接收完整会话信号，能表现搜索、书写、拖拽、睡眠和提问等待；气泡可就地回答选择型提问，并同步主题色、动效开关与守护进程连接状态。
  - EN: Desktop companion tracks session and asks: the Aora pet now receives full session signals for search, writing, drag, sleep, and waiting questions; bubbles can answer select-mode asks in place and follow accent, motion, and daemon connection state.
- **冻结预览保留伙伴配饰**：引导和设置里的静止矢量伙伴会停掉动画循环，同时继续画出音符和耳机。
  - EN: Frozen previews keep companion accessories: a paused vector pet stops its animation loop and still draws the note and headphones.
- **代码模式、同步与记忆落盘更稳**：后台脚本使用独立沙箱会话，关闭代码模式会中止后台脚本，同步在远端冲突时不再先改本地，记忆整理会先写入主题文件再移出常驻列表，空闲复核不会丢掉进行中的新改动。
  - EN: Code Mode, sync, and memory writes are more durable: background scripts get isolated sandbox sessions, turning Code Mode off aborts background scripts, sync no longer mutates local stores before a remote conflict retry, memory tidy writes the topic file before dropping resident lessons, and an in-flight memory review re-runs when new changes arrive.
- **连接器登录、断开与发信确认更安全**：设备码登录会写入真实过期时间，断开连接会撤销 OAuth 授权，目录会丢掉更多静态凭据头，连接器状态文件损坏时不再被清空，发信改为写操作审批，Google 邮箱登录会强制同意并要求 refresh token。
  - EN: Connector sign-in, disconnect, and mail send are safer: device-code login stores a real expiry, disconnect revokes the OAuth grant, the catalog drops more static credential headers, a corrupt connector state file is no longer wiped, sending mail now uses write approval, and Google mail sign-in requires consent plus a refresh token.
- **例行任务重启与事件排队更可靠**：守护进程重启后会清掉卡住的“运行中”状态，事件型任务不会在创建后被误当成定时任务执行，通道/聊天消息在任务忙碌时会排队而不是被丢弃，非法 cron 表达式会被拒绝，HTTP 监视把非 2xx 当作检查失败。
  - EN: Routines recover after restart and queue busy events: a daemon restart clears a stuck running state, event-only tasks no longer fire as fake schedules, channel and chat messages queue while a run is busy, invalid cron expressions are rejected, and HTTP watches treat non-2xx responses as check failures.
- **[鸿蒙] 设置助手与系统入口补齐**：鸿蒙设置页的 AI 助手会走已连接电脑上的同一套设置代理，小艺意图与系统分享可以进入会话，通知点击会回到对应页面。
  - EN: [HarmonyOS] Settings assistant and system entry points: the HarmonyOS settings AI assistant uses the connected computer’s settings agent, Xiaoyi intents and system shares open the session, and notification taps return to the matching page.
- **[鸿蒙] 审批通知可直接批准或拒绝**：待审批时系统通知提供批准/拒绝按钮，处理结果回到当前审批请求。
  - EN: [HarmonyOS] Approval notifications can approve or deny: a waiting tool approval posts a system notification with Approve and Deny actions that resolve the active request.
- **[鸿蒙] 今日服务说明与连接文案**：通知设置页说明华为今日/负一屏只接收任务完成通知；连接中的取消按钮和配对回退提示改为跟随应用语言。
  - EN: [HarmonyOS] Today service copy and connect labels: notification settings state that Huawei Today only receives task-completion notices, and the in-progress cancel control plus pair-code fallback follow the app language.
- **[桌面端] 修复 Windows 任务栏图标与应用标识**：Windows 窗口与快捷方式显式绑定 `.ico` 图标和 `com.musepi.gui` `AppUserModelID`，解决任务栏误显示默认 Electron 图标的问题。
  - EN: [Desktop] Fix Windows taskbar icon and app identity: Windows windows and shortcuts now bind the `.ico` icon and `com.musepi.gui` `AppUserModelID` so the taskbar shows MusePi instead of the default Electron icon.
- **[桌面端] 修复操作提示嵌套按钮、复制错误反馈与编排器文案**：拆分操作提示条中的嵌套按钮结构，为代码块与 Mermaid 图表补充复制失败反馈，并完善编排器多语言文案。
  - EN: [Desktop] Fix nested toast buttons, clipboard feedback, and orchestrator copy: resolved nested button markup in action toasts, added error feedback when copying code or Mermaid blocks fails, and completed orchestrator localization strings.
- **[移动端] 加固 Android 原生能力与手机询问卡排版**：完善预测性返回、`ACTION_SEND_MULTIPLE` 多图分享、生物识别与局域网插件清理、实时活动会话深链及旋转时输入法安全区同步；修复手机端询问卡缺少样式导致的图标撑满与按钮被底栏遮挡问题，将停靠区移至输入框上方。
  - EN: [Mobile] Harden Android native bridges and phone ask-card layout: improved predictive back, `ACTION_SEND_MULTIPLE` multi-image sharing, biometric and LAN discovery cleanup, Live Activity session deep links, and rotation IME inset sync; restored phone ask-card styles to keep header icons sized and moved the ask dock above the composer so submit clears the floating tab bar.
- **网页端本机连接走同源通道**：浏览器打开网关工作区后，本机主机通过同源 `/ws` 连接，不再误连 `127.0.0.1:8300` 并弹出失败提示。
  - EN: Web local host uses the same-origin channel: after the gateway workspace opens, the local host connects through same-origin `/ws` and no longer dials `127.0.0.1:8300` or shows a failed-connect toast.

## [0.9.1] - 2026-12-30

### 新功能

- **Code Mode 隔离沙箱执行与实时观测**：`run_code` 接入 QuickJS-ng WASM 沙箱、干跑校验与系统级进程隔离，支持后台运行、按任务热切换 Code Mode 与编排器纯代码执行；桌面端与终端复用统一渲染视图，虚拟形象岛实时穿透展示子调用信号。
  - EN: Code Mode isolated execution and live telemetry: run_code now runs with QuickJS-ng WASM sandboxing, dry-run validation, OS-level confinement, background execution, session hot-switching via setCodeMode, and code-only orchestrator support; desktop and TUI share unified renderers while the avatar island surfaces live sub-call activity.
- **统一外部 API、OpenAI 兼容接口与双栈 MCP 网关**：新增默认关闭的外部访问网关（REST、SSE、OpenAPI 3.1、OpenAI 兼容接口与双栈 MCP），提供加盐哈希作用域令牌、私有 Bot 隔离、只记录元数据的审计日志、幂等运行账本与「设置 → 外部 API 与 MCP」管理页；MCP 客户端支持 2026-07-28 与旧协议双栈自动协商、单工具预算精确淘汰与真实工具数上报。
  - EN: Unified External API, OpenAI-compatible, and dual-stack MCP gateway: added a default-off external gateway (REST, SSE, OpenAPI 3.1, OpenAI-compatible endpoints, and dual-stack MCP) with salted scoped tokens, private-bot isolation, metadata-only audit logs, idempotent run ledgers, and a Settings → External API & MCP management page; the MCP client adds automatic 2026-07-28/legacy protocol negotiation, per-tool budget eviction, and accurate tool counts.
- **局域网一键推送配对与跨端实时终端**：桌面、Android 与鸿蒙三端接入局域网近场雷达与推送确认配对（发起连接后桌面弹窗一键放行），并新增跨端终端输出读取与实时流桥接；移动端同步升级配对管理、Bot 中心、群聊、审批与工作区交互体验。
  - EN: LAN push-to-approve pairing and live terminal streaming: desktop, Android, and HarmonyOS gain proximity-radar discovery with push-to-approve pairing confirmation dialogs, plus a remote terminal read and live-streaming bridge; mobile also upgrades pairing, device management, Bot hub, rooms, composer, approvals, and workspace views.
- **跨端呼吸岛与锁屏一步审批**：移动端顶栏呼吸岛支持思考、工具、待审批与完成四态节奏与触觉反馈，并可在审批卡片内直接允许或拒绝；鸿蒙实况窗同步区分四态配色与提醒；Android 16 起将运行中的会话提升为 Live Updates 实时通知，审批态提供通知栏「允许 / 拒绝」快捷操作。
  - EN: Cross-platform breathing island and lock-screen approvals: MobileAgentIsland now renders distinct thinking, tool, approval, and idle phases with transition haptics and one-tap approve/deny buttons; HarmonyOS Live View reflects all four phases with color, mute, and haptic cues; Android promotes active turns to Live Updates on API 36+ and exposes Approve/Deny notification actions.
- **本地智能体托管安装与统一订阅配额双环**：本地智能体中心支持一键托管安装、自动版本检测、回合间隙安全升级与实时进度浮层，并重绘品牌图标、分段视图与表单弹窗；用量中心整合内置与本地智能体订阅配额为双环卡片，新增按模型、Bot 与项目分组的排行榜视图。
  - EN: Managed local-agent CLI hub and unified subscription quota rings: the Local Agents settings hub adds one-click managed CLI installation, version checks, turn-gated updates with live progress toasts, brand icons, segmented views, and modal forms; Usage unifies built-in and local-agent subscription quotas with dual-ring cards alongside grouped model, Bot, and project leaderboards.
- **插件能力检视器、主题一键预览与配置输入增强**：插件详情与市场页分签展示完整 README、建议提示词、技能、智能体、Hook、MCP 状态告警、侧栏 MCP 应用入口及主题色板一键切换，并支持直接点击整行提示词发起对话；配置表单新增路径浏览与实时探测、密钥脱敏输入、预设下拉与高级折叠区。
  - EN: Plugin capability inspectors, theme swatches, and upgraded config inputs: plugin and marketplace detail views add split tabs for full READMEs, clickable starter prompts, skills, agents, hooks, MCP status/probe alerts, MCP App sidebar launch, and one-click theme swatches; config forms gain path pickers with live executable probing, masked secret inputs, preset comboboxes, and collapsible advanced groups.
- **会话冷压缩、媒体瘦身与自动存储回收**：历史非活跃会话自动进行透明 Zstd 冷压缩（`.jsonl.zst` / `.md.zst`）并支持硬链接分叉，大尺寸截图与文档渲染图入库前自动规范化瘦身，守护进程定期清理过期溢出与孤儿产物并回收数据库空闲页；桌面端新增「存储占用」视图与一键归档压缩。
  - EN: Session cold compression, media normalization, and automatic storage GC: inactive sessions transparently cold-compress with Zstd (.jsonl.zst / .md.zst) with hardlink forks, oversized screenshots and document renders are normalized before blob storage, the daemon periodically sweeps expired spills and orphan artifacts while vacuuming free pages, and desktop adds a Storage Usage card with one-click archive compression.
- **触点光源与高危审批长按蓄力环**：移动端玻璃卡片与按压控件现跟随手指触点实时呈现微光，并在抬手后柔和消退；当服务端评审判定工具审批为高危或建议拒绝时，允许按钮切换为带分档触觉反馈的长按蓄力环确认，低中风险仍保持一键放行。
  - EN: Touch-contact lighting and risk-graded hold-to-confirm approvals: mobile glass cards and pressables now illuminate from the finger contact point and decay after release; high-risk, critical, or reject-recommended tool approvals switch the Approve control to a hold-to-confirm charging ring with stepped tick haptics while normal approvals stay one-tap.
- **离线与云端语音能力全面扩展**：新增本地 Qwen3-ASR（0.6B / 1.7B INT8）语音识别、Kokoro-82M v1.1-zh 多音色与 Matcha-TTS 中文离线合成、Edge Neural TTS 以及 Gemini Transcribe 1 云端转写与朗读支持，记忆检索同步支持 Gemini 向量模型；语音设置重整为三标签渐进展开与首次引导流程。
  - EN: Expanded local and cloud speech capabilities: added local Qwen3-ASR (0.6B / 1.7B INT8) speech recognition, Kokoro-82M v1.1-zh multi-voice and Matcha-TTS Chinese synthesis, Edge Neural TTS, Gemini Transcribe 1 cloud STT and desktop read-aloud, plus Gemini embedding variants for memory search; Voice Settings is reorganized into a three-tab progressive layout with guided onboarding.
- **互动组件预检自修复与文件差异快捷操作**：对话内生成的可视化组件支持渲染前预检、运行时自动修复与多版本产物折叠；读/写/编辑工具行支持悬浮快捷动作与路径直达，代码评审面板新增单次编辑差异模式与行号定位。
  - EN: Widget preflight auto-repair and inline file/diff actions: generated visual widgets run preflight validation, runtime auto-repair, and artifact revision folding; read/write/edit tool rows add hover quick actions and clickable paths, while ReviewPane supports single-edit diff inspection with line-anchored file reveal.
- **会话分叉边界卡片与支线升级工作区选择**：通过整会话分叉、消息分叉或支线提问升级创建的新会话，会在分叉位置持久化一条默认收起、可展开的「会话已分叉」边界卡片，展示来源会话跳转链接与新建 Git worktree 的分支/路径信息（旧分叉会话自动在顶部合成只读来源提示），顶栏同步切换为「分叉自…」跳转按钮；右侧支线提问面板的升级按钮现提供「在当前工作区中继续」与「在新建 Worktree 中继续」，并修复升级后未自动切换至新会话的问题。
  - EN: Conversation Forked boundary card and side-question promotion workspace picker: sessions created via full-session fork, message fork, or side-question promotion now persist a collapsed-by-default collapsible "Conversation Forked" boundary card showing the parent session jump link and optional Git worktree branch/path details (legacy forks synthesize the notice at the top), the header switches to a "Forked from..." jump pill for genuine forks, and the right-panel side-question promote button now offers "Continue in current workspace" vs "Continue in new worktree" while refreshing and opening the promoted session automatically.

### 改进

- **二进制瘦身、启动提速与 Bun 1.5 原生能力升级**：通过打破 UI 原语循环引用将内置工具视图包缩小 30.5%，并启用安全 CLI 裁剪、完整压缩与 ESM 零深度字节码，Windows 独立可执行文件体积下降 18.4%、冷启动与冒烟测试提速 4 倍以上；同时以 Bun 1.5 原生 diff、YAML 解析、ANSI 清理、流式模型下载与孤儿进程防泄漏替代外部依赖。
  - EN: Smaller binaries, faster startup, and Bun 1.5 native upgrades: breaking a UI-primitives barrel cycle cut the bundled tool-views bundle by 30.5%, and enabling safe CLI trim, full minification, and ESM depth-0 bytecode reduced the Windows standalone executable by 18.4% with over 4x faster startup and smoke times; diffing, YAML config I/O, ANSI stripping, streaming model downloads, and orphan-safe worker spawning now use native Bun 1.5 primitives.
- **鸿蒙跨桥转场、单层模糊与回合落定微光**：在鸿蒙原生会话列表中点选会话时，标题可沿共享轨迹顺滑飞入顶栏，原生半模态打开期间自动暂停底层网页模糊以保持清晰层级；对话流中新增工具卡从尾行位置轻柔展开，回合结束时最新回复仅扫过一次柔和微光。
  - EN: HarmonyOS bridged transition, single-layer blur, and turn-settled sheen: picking a session in the HarmonyOS native list or sheet now seeds a shared-element title flight into the web header while native sheets pause underlying WebView backdrop-filter to avoid double-blur; running tool cards ease in from the transcript tail and the final assistant reply receives a single subtle sheen pass when a turn settles.
- **桌面端缩放流畅度、渐进式滚动虚化与经典动效升级**：非核心桌面样式拆分为按需延迟加载，窗口缩放期间合并 ResizeObserver、平滑过渡并消除强制重排卡顿；滚动边缘虚化升级为合成器驱动的渐进式遮罩，工作台接入启动烟雾交接、欢迎页双向变形飞行、经典微动效与透明设置导览；项目设置升级预算视图并展示插件/全局/工作区来源徽标，回滚时保留欢迎页引用与已勾选模式。
  - EN: Smoother desktop resizing, compositor scroll-edge blur, and classic motion polish: non-core desktop stylesheets load lazily while pooled ResizeObservers and layout containment eliminate window-resize jank; scroll-edge blur upgrades to compositor-driven progressive ramps across desktop and mobile; the workbench adds a brand-mark poof boot hand-off, bidirectional welcome composer morph, classic micro-effects, and a transparent Settings tour; project settings upgrades its token budget view with source badges, and rollbacks preserve welcome quotes and armed modes.
- **统一三端动效参数、阈值触觉与 Android 预测性返回**：CSS、JS 弹簧与鸿蒙原生端改为共享同一套动效参数（消除 `--spring-snappy` 结尾跳变），下拉刷新与会话抽屉拖拽越过阈值时提供防抖语义触觉反馈，Android 端侧滑返回支持实时缩放预览与取消弹簧回弹。
  - EN: Unified motion parameters, threshold haptics, and Android predictive back: CSS, JS springs, and HarmonyOS now share one motion scheme (fixing the `--spring-snappy` end snap), pull-to-refresh and session sheet drags fire hysteresis-latched semantic haptics on threshold crossings, and Android edge-back previews live scaling with spring rebound on cancel.
- **[终端] TUI 发布、下载与更新优先走 npm**：修复跨版本线依赖（`@musepi/pi-tui`）随主版本发布时的遗漏并增加发布后 registry 校验，标注 `@musepi/pi-coding-agent` 为 npm 分发通道；补齐 npm 安装形态的内置文档索引与插件发现路径；`install.sh`、`install.ps1`、官网与安装指引改为优先通过 npm 安装和更新，并保留 GitHub 预编译二进制作为回退，修复 beta 更新通道在 npm 仅发布稳定版时跳过 `channel-beta` 的问题。
  - EN: [TUI] npm-first publishing, installation, and updates: include cross-family workspace dependencies (such as `@musepi/pi-tui`) ahead of their consumers during npm publishing with post-publish registry verification, declare `musepi.dist: "npm"` on `@musepi/pi-coding-agent`, ship `dist/docs-index.generated.txt` and resolve npm-installed bundled plugin roots, default `install.sh`, `install.ps1`, docs, and the website to npm with GitHub binary fallback, and check GitHub `channel-beta` when npm only serves a stable `latest` release.
- **语音录音呼吸球上滑取消与折叠半开审批停靠**：移动端语音录音条现采用呼吸光球并支持触屏上滑 `56px`（含 `8px` 滞回触觉）取消录音，同时保留显式取消与完成按钮；HarmonyOS 折叠屏半开态下审批卡片固定停靠操作区不跨折痕，并为主区、输入区与对话流补充基于共享空间令牌的姿态过渡。
  - EN: Voice recording orb swipe-up-to-cancel and fold-half approval dock: the mobile voice recording bar now renders a breathing orb with a 56px touch swipe-up-to-cancel gesture (8px hysteresis detent) while keeping explicit discard and done buttons; HarmonyOS half-open fold postures now dock approval cards clear of horizontal and vertical hinges and animate pane transitions with the shared spatial motion token.
- **[桌面] Electron 运行时与打包工具链升级**：桌面端升级至 Electron 45.8.3 与 electron-builder 26.18.0，跟进 Chromium / Node.js 运行时安全与渲染修复。
  - EN: [Desktop] Electron runtime and packaging toolchain upgrade: upgraded the desktop shell to Electron 45.8.3 and electron-builder 26.18.0 for upstream Chromium and Node.js security and rendering fixes.

### 修复

- **桌面工作台分屏、顶栏控件与提问交互修复**：固定全局顶栏按钮边缘消除通知铃铛偏移并禁用未分屏单会话标题栏误拖，对齐分屏窗格与右栏标签高度，修正会话拖拽命中区与多会话右栏/待办滚动隔离；改进 AskCard 布局与后台通知聚焦、Mermaid 内联缩放与全屏灯箱、自定义角色模型展示、概览卡片浮动排版、冷会话目标/规划模式激活、Bot 省略图片恢复以及 Bash 退出码为 0 时误显错误徽标等问题。
  - EN: Desktop workbench split, chrome, and transcript fixes: pinned global header controls to eliminate notification-bell drift and disabled accidental drag on unsplit headers, aligned split-pane chrome and right-panel tabs, fixed drag-drop targeting and per-session right-panel/todo isolation, and resolved issues with AskCard layout and focus, Mermaid inline zoom/lightbox, custom role model display, floating overview cards, cold-session goal/plan activation, omitted Bot images, and error badges shown on zero bash exit codes.
- **语音听写快捷键、朗读分段与本地代理更新修复**：修复听写空格捕获竞态并支持纯修饰键快捷键、改键期间暂停监听、中日韩字数触发自动提交并还原输入框焦点，以及设置变更后重置提交触发器；改进流式朗读的分号停顿与代码块边界、补齐 Kokoro 中文离线模型依赖数据文件；修复本地代理并发更新锁竞争、配对撤销持久化、历史会话模型/思考档位读取与 GitLab 抓取异步等待。
  - EN: Dictation shortcut, streaming TTS, and daemon runtime fixes: fixed dictation Space capture races, added modifier-only shortcut support, paused hooks during rebind, counted CJK words for release submit triggers with composer focus return, and reset submitTrigger on settings change; improved streaming TTS semicolon pauses and code-fence boundaries while shipping required Kokoro Chinese espeak-ng data; fixed concurrent local-agent updater locks, pairing revocation persistence, historical session model/thinking inspection, and GitLab scraper async handling.
- **[鸿蒙] 鸿蒙会话删除、深链、局域网扫描与引导修复**：修复鸿蒙端会话删除、深链跳转、局域网扫描、输入框桥接、设置智能体结果回传、引导页按钮重叠与文字裁切，以及本地语音不可用提示本地化问题。
  - EN: [HarmonyOS] Session deletion, deep link, LAN scan, and onboarding fixes: fixed HarmonyOS session deletion, deep links, LAN scanning, composer bridge, settings-agent result reporting, onboarding skip overlap and card text clipping, and localized native-speech unavailable errors.
- **[移动端] Android 导航、状态栏与桥接稳定性修复**：加固 Android 状态栏同步、返回栈深度、胶囊标签滑动、场景转场、桌面快捷方式、小组件与本地化，修复引导期底栏遮挡，并统一 Capacitor 自定义插件注册与传输桥接。
  - EN: [Mobile] Android navigation, system bar, and bridge stability fixes: hardened Android system-bar sync, back-stack depth, tab-capsule glide, scene transitions, shortcuts, widgets, and localization, hid the tab bar cleanly during onboarding, and unified Capacitor custom plugin registration and transport bridges.
- **会话重建内置工具**：上一次插件运行时卸载后，新会话会重新挂载内置工具包并恢复 bash 等已释放的工具，对话预设不再开出空工具面。
  - EN: Session tool slate rebuild: after a previous plugin runtime released built-in capabilities, a new session remounts those packages and restores tools such as bash, so the chat preset no longer starts with an empty tool slate.

## [0.9.0] - 2026-12-28

### 新功能

- **多宿主机统一工作台，远程会话与机器人跨主机协作**：侧栏统一管理本机与远程实例，在线实例合并展示、离线实例收起，远程工作区子会话树完整保留；会话、模型与 Bot 操作按所属宿主路由，分屏窗格跟随宿主打开，Bot 列表跨主机聚合并标注所在实例，右键菜单新增「移动到」跨主机转移，分屏拖放与聚焦窗格操作不再错投到本机。
  - EN: Unified multi-host workbench with cross-host sessions and bots: the sidebar now manages local and remote instances together (online merged, offline collapsed) while preserving remote workspace child-session trees; session, model, and Bot operations route to their owning host, split panes open on the correct host, the Bot list aggregates remote bots with a LivesOn badge, a cross-host Move to menu transfers bots between hosts, and split drop/focus routing no longer lands on the wrong host.
- **WSL、Docker 与 SSH 远程实例一键部署**：新增 Windows 侧 WSL 隐藏入口与离线部署器、Linux 守护进程打包与分发、SSH 一键安装与部署复用、Docker 权限诊断与反向转发预设，连接探测失败分类更明确，发行版与容器可自动选中，手动启动与自动拉起行为对齐，非 Windows 环境自动隐藏 WSL 入口。
  - EN: One-click remote deployment for WSL, Docker, and SSH: added the Windows WSL surface with an offline artifact deployer, Linux daemon tarball staging and distribution, one-click SSH install/deploy reuse, Docker permission diagnostics with reverse-forward presets, clearer probe failure labels, automatic default distro/container selection, aligned manual vs automatic start behavior, and automatic hiding of WSL UI off Windows.
- **本地智能体与内置浏览器子代理接入工作台**：Claude、Codex、OpenCode、Grok 等外部运行时经统一桥接接入工作台与 Bot，工具调用与执行计划实时转发，运行中可转向并逐个取消，桌面端可直接切换外部运行时模型与审批档位，并可调节推理强度、设定默认模型与热切换；新增沙箱内置浏览器子代理，浏览动作带能力边界与受限页面跳转。
  - EN: Local agents and a built-in browser subagent join the workbench: Claude, Codex, OpenCode, Grok, and other external runtimes connect through one bridge with live tool/plan forwarding, mid-run steering, and per-subagent cancel; the desktop can switch external runtime models and approval modes live, tune reasoning effort, set a default model, and hot-swap models, and a sandboxed built-in browser subagent runs browsing with capability boundaries and restricted navigation.
- **双模型编排器：规划、执行与审查三段协作**：新增只读规划 + 执行 + 审查的双模型编排闭环，桌面端呈现三段进度与结果，日常任务可一键交给编排器分工完成。
  - EN: Dual-model orchestrator with planner/executor/reviewer: added a read-only planner + executor + reviewer dual-model loop, with the desktop surfacing all three stages and their results so everyday tasks can be handed to the orchestrator in one click.
- **会话历史恢复入口**：新增 `history://current` 与归档恢复入口，压缩后的会话可回到原始历史继续工作。
  - EN: Session history recovery entry points: added `history://current` and archive recovery so compacted sessions can return to their original history and continue.
- **[移动端] Android 本地 Linux 运行时、OAuth 多账号与同步**：内置 PRoot + Ubuntu 24.04 本地运行时镜像，WebView 启动更快；新增 OAuth 登录、本地多账号与连接测试，加密同步界面与已读标记、连接意图跨端同步，底部导航形态动画与设置转场更顺滑，发布包签名加固并补齐分享入口。
  - EN: Android local Linux runtime, OAuth multi-account, and sync: bundled a PRoot + Ubuntu 24.04 local runtime with faster WebView startup, OAuth sign-in with local multi-account and connection tests, encrypted Sync UI with read marks and connect intents synced across devices, smoother morph navigation and settings transitions, a hardened signed release build (R8), and share-intent support.
- **[鸿蒙] 鸿蒙本地运行时与沉浸式玻璃界面**：内置 Linux 虚拟运行时提供本机执行环境，OAuth 登录、多账号与加密同步界面齐备；界面升级为沉浸材质玻璃表头、悬浮输入区与模型/思考选择器、会话状态与已读对齐、Agent 能力中心与独立同步页，与桌面 exact-origin 桥接和项目安全门对齐，原生控件与转场过渡到最新系统规范。
  - EN: HarmonyOS local runtime and immersive glass UI: a built-in Linux VM provides on-device execution, with OAuth sign-in, multi-account, and encrypted Sync UI; the interface moves to immersive-material glass headers, a floating composer with model/thinking pickers, session status and read-state parity, an Agent Capabilities hub with a dedicated Sync page, an exact-origin bridge aligned with the desktop project security gate, and native controls/transitions upgraded to the latest system guidance.
- **Bot 工作面与本地引擎绑定，复制对话框保留编辑内容**：新增与归属正交的「在何处工作」工作面并按宿主自动默认，创建 Bot 时可绑定本地引擎；复制 Bot 对话框在父级轮询刷新时不再清空自定义名称与拷贝范围勾选，关闭重开才重新播种。
  - EN: Bot work surface, local engine binding, and a duplicate dialog that preserves edits: added an orthogonal Works-on placement with host-aware defaults and local-engine binding at creation, and the duplicate dialog no longer wipes a custom name or copy-scope toggles when the parent polls with fresh references — it re-seeds only on reopen or target change.
- **插件更新检测与同源一键升级**：插件列表可检测 npm 与 Git 来源的新版本并就地同源升级，详情页签展示变化，更新器支持双通道提示；本地目录安装改为复制而非链接，插件图标改用官方品牌矢量渲染。
  - EN: Plugin update detection with same-source one-click upgrade: the plugin list detects newer npm/Git releases and upgrades in place from the same source, detail tabs summarize changes, and the updater surfaces dual-feed hints; local directory installs now copy instead of link, and plugin icons render official brand vectors.
- **智能体选择器、技能与侧问分叉**：工作台新增智能体选择器与面包屑分屏，技能侧边栏可视化管理，侧问与会话分叉进入对话流，模型中心统一入口，欢迎页引导与 Agent 下拉体验重整。
  - EN: Agent picker, skills, side questions, and fork: the workbench gains an agent picker with breadcrumb split, a visual skills rail, side questions and session fork in the transcript, a unified models hub, and reworked welcome guidance and agent dropdowns.
- **工作台分屏视图恢复与窗格拖拽**：分屏组可恢复并支持拖拽预览，样式与右侧停靠同步，分屏中展示图片栈；右栏面板间距与锚点整理，忙碌编辑器跨欢迎页与会话页复用，输入区不再随场景切换重建。
  - EN: Split-view restore and pane drag preview: split groups restore with drag previews, synced styling and right-dock behavior, and an image stack in split view; right-rail panel spacing/anchors are tidied, and the busy editor is shared across welcome and session skins instead of rebuilding per scene.
- **守护进程单端口健康检查与加密同步服务**：守护进程提供单端口 `/health` 与绑定守卫，端到端加密同步服务落盘，远程连接凭据与令牌脱敏，版本偏差在连接时显式提示。
  - EN: Single-port daemon health endpoint and encrypted sync: the daemon serves a single-port `/health` with a bind guard, an end-to-end encrypted SyncService persists locally, remote credentials and tokens are redacted, and version skew is surfaced explicitly on connect.

### 改进

- **长会话更流畅：转录增量刷新与按需加载**：转录映射按结构版本复用、工具输出帧合并为窗口最新快照、会话路径查找缓存，xterm 与 OpenTelemetry 延迟加载，关闭的活动区间延迟挂载，Monaco 样式与宠物资源压缩，CSS 按需加载，重复绑定不再重复挂载。
  - EN: Smoother long sessions with incremental refresh and on-demand loading: transcript topology maps reuse the structure revision, tool-output frames coalesce to the latest snapshot, session path lookups are cached, xterm and OpenTelemetry load lazily, closed activity spans mount lazily, Monaco CSS and pets are compressed, stylesheets load on demand, and duplicate bindings no longer double-mount.
- **对话呈现更清晰：回合轨迹与统一折叠分类**：意图优先的工具行与瀑布式回合轨迹，工作台与 Bot 模式统一折叠分类，隐藏已完成折叠的同级项，图片成为可点击胶囊并可全屏预览，标注面板全屏不透明，图谱与代码卡片边框阴影精修。
  - EN: Clearer transcripts with turn traces and unified folding: intent-first tool rows with a waterfall turn trace, one fold classification across workbench and Bot modes, hidden succeeded fold siblings, clickable image chips with fullscreen preview, an opaque maximized annotation panel, and refined graph/code-card borders and shadows.
- **侧栏会话与写入状态更可信**：远程子会话树完整保留，待写覆盖层与行状态优先级明确，列表深度封顶，欢迎页与工程选择引导补齐，本机与远程界面偏好互不串扰。
  - EN: More trustworthy sidebar sessions and write states: remote child-session trees are preserved, the pending-write overlay and row-state precedence are explicit, list depth is capped, welcome/project guidance is completed, and local vs remote UI preferences no longer cross-contaminate.
- **全端搜索统一，欢迎页更紧凑**：桌面、移动与鸿蒙共用智能体优先搜索，欢迎页以紧凑构图呈现，Hero 与卡片几何统一，壁纸与桌宠加载零闪烁。
  - EN: Unified cross-device search and a tighter welcome screen: desktop, mobile, and HarmonyOS share agent-first search, the welcome screen uses a compact composition with unified hero/card geometry, and wallpaper/pet loading is zero-flash.
- **动效跟手，发送动画更连续**：弹簧动效原语完善，发送与图片飞行改用 WAAPI FLIP 连续动画，稠密行跳过 SVG 玻璃滤镜，下拉选择器与形态切换过渡统一。
  - EN: Snappier motion with continuous send animation: spring-motion primitives refined, send/image flights use WAAPI FLIP for continuous motion, dense rows skip SVG glass filters, and combobox/morph transitions are unified.
- **启动更快、包体更轻**：移除数百条无引用样式与孤儿模块，回收数十个无消费者客户端导出，移动端剔除桌面专属资源进一步裁剪启动块，本地代理与会话请求流与 React 解耦。
  - EN: Faster startup and a lighter bundle: pruned hundreds of unreferenced CSS rules and orphan modules, retired dozens of consumer-less client exports, trimmed desktop-only assets from the mobile boot chunk, and decoupled local-agent/session/request streams from React.
- **会话切换记住位置**：切换会话或项目时保留转录滚动锚点，用量页脚保持单行，温暖切换保留上一个实时存储，过期状态不再回写覆盖。
  - EN: Session switching remembers your place: transcript scroll anchors survive session/project switches, the usage footer stays on one line, warm switches retain the previous live store, and stale statuses no longer overwrite fresh ones.
- **Bot 头像选择器更快**：头像按家族分签展示、静态 SVG 缩略与乐观更新，选择与预览不再卡顿。
  - EN: Faster Bot avatar picker: avatars are grouped by family tabs with static SVG thumbnails and optimistic updates, so picking and previewing no longer stutters.
- **官方品牌图标与插件文件查看器**：插件图标改用官方版本矢量，插件可声明建议提示与文件查看器，左栏插件在轻量轮询后不再消失。
  - EN: Official brand icons and plugin file viewers: plugin icons use official brand vectors, plugins can declare suggested prompts and file viewers, and left-rail plugins no longer vanish after lightweight polls.

### 修复

- **远程连接与多宿主机细节修复**：修复实例徽章与备用迁移目标、分屏投递错宿主、空模型守卫误关连接、本地外壳状态与远程状态串扰、主持就绪误报，模型探测限时收紧，空状态池切换即时生效。
  - EN: Remote connection and multi-host polish fixes: corrected host badges and standby migration targets, split deliveries landing on the wrong host, empty-model guards closing connections, local-shell vs remote state crosstalk, and premature host-ready signals, with tighter model-probe timeouts and instant empty-pool switching.
- **WSL 启动、令牌与部署修复**：守护进程启动改单飞防并发，WSL 令牌从内存读取不落盘日志，登录 shell 参数不再被吞，发行版改名自动跟随，手动启动与自动拉起一致，远程插件产物转发补齐。
  - EN: WSL startup, token, and deployment fixes: daemon start is single-flight, the WSL token is read in memory instead of logged, login-shell arguments survive, renamed distros are followed automatically, manual vs automatic start paths agree, and remapped plugin artifacts forward correctly.
- **对话不中断：泄漏、滚动与陈旧状态**：修复 ChatView 卸载泄漏与滚动恢复漂移、远程会话误关空模型横幅、专注分屏与远程菜单路由错位、已暂停状态被陈旧快照覆盖。
  - EN: Uninterrupted conversations: fixed ChatView unmount leaks and scroll-restore drift, empty-model banners wrongly closing in remote sessions, focused-split and remote-menu routing to the wrong host, and stale snapshots overwriting paused status.
- **本地代理命令与浏览器能力边界修复**：公网页面限制在标签跳转时生效，主世界执行受限，Bot 通道浏览器工具保持受限，命令发送点击处理器修复，行内代码转义不再吞字符。
  - EN: Local-agent command and browser capability-boundary fixes: the public-page restriction is enforced in tab navigation, main-world execution is restricted, browser tools stay restricted in Bot lanes, the shell send click handler is fixed, and inline-code escaping no longer swallows characters.
- **Markdown 与图表渲染安全净化**：对话 Markdown 的 HTML 与 Mermaid SVG 输出经净化后才渲染，脚本与危险 URL 不再进入 DOM。
  - EN: Markdown and diagram rendering sanitization: dialogue Markdown HTML and Mermaid SVG output are sanitized before rendering so scripts and dangerous URLs never reach the DOM.
- **[移动端] 移动端守护进程契约与连接修复**：移动端与守护进程的会话契约对齐，实时镜像按能力门控，openEuler 直连改用 ws 与凭据持久化，启动引导与同步卡片落位修复。
  - EN: Mobile daemon contract and connection fixes: mobile session contracts align with the daemon, the composer live mirror is capability-gated, openEuler links use ws with persisted credentials, and boot/sync card placement is corrected.
- **界面细节修复：输入区、转录与文件工作区**：修复输入框、转录、文件工作区与统计胶囊的细节问题，顾问建议揭示与欢迎统计胶囊变形统一，高级设置展开改用平滑揭示动画，Bot 表情、开场统计与默认思考档位表现回归修正。
  - EN: Interface detail fixes across composer, transcript, and file workspace: polished composer, transcript, file-workspace, and stats-pill details, unified the advisor reveal and welcome stats pill morph, switched the advanced-settings disclosure to smooth Reveal motion, and corrected Bot reactions, opening stats, and default thinking level behavior.

## [0.8.6] - 2026-12-25

### 修复

- **Bot 会话归属持久化与防泄漏，修复 npm 发布插件编译冲突，正式版更新日志按正式版区间汇总**：将 Bot/群聊的 `kind` 与 `owner` 写入会话 JSONL 头并在重建缓存后从身份指针与工作目录自动恢复（含冷启动激活自愈），杜绝会话泄漏为工作台隐式项目或误触发重复开场白，并补充 Bot 开场白防复读指令提示；修复 `npm-publish` 打包 `@musepi/pi-coding-agent` 时的 `TS5055` 声明文件覆写冲突；正式版发布页、OTA 摘要与软件内「新功能」面板自动汇总上一个正式版以来的全部测试版变更（去重并保留最新措辞），测试版继续保持增量展示。
  - EN: Persist Bot/group session ownership in JSONL headers with cold-activation recovery, fix npm publish `TS5055` plugin build collision, and roll up stable release notes & in-app changelogs across preceding betas: write `kind`/`owner` into JSONL session headers, recover legacy sessions from bot/group identity pointers and workspaces (including cold activation self-healing) to prevent Workbench implicit-project leaks and duplicate opening greetings, and add anti-echo guidance to `botOpeningKickoff()`; run `build:plugins` prior to declaration emission and skip rebuilding inside `bun pm pack` via `MUSEPI_PUBLISH_PACK=1` to eliminate `TS5055`; and roll up preceding `-beta.N` sections into stable release notes, OTA summaries, contributor base tags, and startup What's New while keeping betas incremental.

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
