---
layout: default
title: GUI 实现契约
status: living
summary: 桌面端与共享客户端 UI 的 daemon RPC、Electron IPC、生命周期和验证契约。
scope:
  - apps/desktop
  - packages/client-core
  - packages/coding-agent/src/daemon
lang: zh-CN
---

# MusePi GUI 实现笔记(契约与坑)
[English](implementation.md) | 中文

> 状态:**活文档**(2026-08-06 建立,从 `design.md` 拆出)——`apps/desktop`/`packages/client-core` 实现的**事实记录**:daemon RPC 契约、IPC 形状、算法语义、踩坑与验证方法。与实现同步,实现文件为准。
>
> 设计风格规范(布局/token/动效/组件模式)见 **`docs/gui/design.md`**。

## 0. 伙伴/头像命名

桌面伙伴与会话头像是两个 surface，状态词表不通用。

| 概念 | 规范名 | 是什么 |
| --- | --- | --- |
| 会话头像 | `AgentAvatar` | 聊天 gutter、顶栏、工具栏中每条消息/每个 agent 的头像。 |
| 桌面伙伴 | `Companion`（UI 文案统一称“伙伴”） | 唯一的悬浮/挂靠伙伴窗口。 |
| 伙伴状态 | `CompanionState` | 内置矢量伙伴的完整动画状态机（脸、motion、effects）。 |
| 雪碧图 mood | `SpriteMood` | 7 行雪碧图契约（rest/hover/dragging/error/waiting/working/analyzing）。 |
| 会话事实 | `AgentSignals` | 来自 session/daemon 流的事实；所有 renderer 共同投影的唯一上游。 |
| 美术格式 | `CompanionArtFormat` | `vector` 或 `sprite`，由解析出的 art 推导，不单独存储。 |
| 美术描述符 | `CompanionArtDescriptor` | 解析后的可渲染 art：内置矢量或雪碧图包。 |
| 放置位置 | `CompanionPlacement` | `input`（挂靠输入框）、`desktop`（悬浮窗口）或 `both`（同时显示；无桌面伙伴窗口时退化为 `input`）。`companionPlacementShowsComposer` / `companionPlacementShowsDesktop` 分别约束两个表面，旧值语义不变。 |

命名规则：

- `pet-*` 文件属于桌面伙伴 surface 及其外部契约：`pet.html`、`pet-main.tsx`、`pet-window.css`、`gui-pet.css`、`electron/pet-package.cjs`、`public/pets/*`、i18n key、存储 key、Electron IPC 名。保持稳定。
- `companion-*` 文件属于伙伴模型/美术引擎及其内部模块：`lib/companion.ts`、`companion-face.ts`、`companion-motion.ts`、`companion-effects.tsx`、`companion-decor.ts`、`companion-gaze.ts`、`companion-gesture.ts`、`companion-palette.ts`、`components/CompanionArt.tsx`、`companion-bubbles.tsx`、`settings-sections/companion.tsx`、`i18n/companion-style.ts`。
- `Sprite*` 属于雪碧图格式：`SpritePackage`、`SpriteMood`、`SpriteAtlasGeometry`、`resolveSpriteAnimation`。“Petdex”仍是包/市场名。
- `OrbState` 是 ThinkingOrb 自己的 7 态词表；`thinkingOrbStateFromSession` 把会话事实投影进去。它不是伙伴状态。
- `AgentSignals` 是上游契约，分三层：session facts（`phase`、`activity`、`attention`、`subagents`、`context`、`goal`）、一次性 `outcome`、以及 `interaction`/`personaMood` 信号。`agentSignalsFromSnapshot` 负责派生 session 层；一次性信号由调用方传入。
- 每个 renderer 独立投影 `AgentSignals`：`companionStateFromSignals`（内置伙伴）、`aoraStateFromSignals(signals, surface)`（Aora 44 态）、`thinkingOrbStateFromSession`（紧凑 orb）。Aora 的 44 态按生产者分为 19 session/4 outcome/12 presence/9 persona；`AORA_STATE_SOURCE` 是来源表，测试会断言每个状态都有生产者。`surface` 负责门禁：`workbench` 不出现人格态，`assistant` 可以，`avatar` 只保留紧凑子集。不要把某个 renderer 的状态枚举喂给另一个。

## 0b. Aora 头像（实验性 provider）

`AoraAvatar` 是 `AgentAvatar` 槽位的实验性 provider；内置预置仍是默认。

- `@aora-bot/react` 0.2.0（会带入 `@aora-bot/engine`）装在 `apps/desktop`，与其他依赖一样本地打包。运行时不加载 CDN 脚本，也不调用头像 API 或托管角色服务，所以在桌面壳内离线也能渲染。
- 它是 renderer，不是第二个状态源：聊天槽位消费 `AgentSignals`，用 `aoraStateFromSignals(signals, "avatar")` 投影。桌面伙伴和输入框伙伴使用 `assistant` surface。`aoraSignalsFromCompanionHost` 在投影前合并推送的 `agentSignals`、`companionState`、mood、悬停、拖拽、睡眠、听写、守护进程断开与手势叠加。`avatar` surface 就是 §0 里的紧凑子集，只对 `assistant` 或 `workbench` 有意义的状态会在进入槽位前收敛。不要把别的 renderer 的状态枚举交给这个 provider。
- 上游署名在 `apps/desktop/README.md`（“Powered by Aora Bot”），这是 Aora Bot License 1.1 的要求；升级依赖时保留它。
- 交互与状态接线：引擎侧 `followPointer`（≥32px 槽位）让眼睛跟随鼠标、悬停传 `emphasis`；`AgentAvatar` 自己把 hover/poke 叠加到实时 signals 上（poke 维持 1.5s，只有带信号渲染器的预置才接管点击，宠物预置保留自己的反应）。`ChatView` 传入 `now`（15s 一次，驱动 30s/90s/5min 的 bored/drowsy/sleeping）与回合结果（`working→idle` 边沿：成功 `celebrate`、`stopReason=error` 为 `alerting`，保持 4s）；头像门禁允许 `bored/drowsy/sleeping`、`surprised`，并把 `orbit` 映射为 `working`。

## 0c. 多会话伙伴活动

悬浮伙伴代表整个应用，而不只是当前选中的会话。`CompanionSessionCard` 在原有 `phase`/`statusText`/`replyPreview` 之外，新增 `mood`、`companionState`、`attention`。

- `packages/wire` 的 `SessionPresence` 是公开的会话状态契约。`deriveSessionPresence`（`daemon/session-presence.ts`）是 live runtime + 持久化行的唯一投影；`session.list` 行携带它，`session.presence { sessionId }` 直接返回一个。phase 词表为 `idle/starting/thinking/tool/awaiting-approval/awaiting-input/streaming/compacting/finalizing/error/paused`。
- `SessionPresenceService` 是 L2 服务（`sessionPresence`），注册进 `HostServices`，由 `DaemonHostContext` 挂成 Cordis 插件（`ctx.sessionPresence`）；它认领 `session.presence` 路由，并向 `session.list` 暴露 `derive()`。这与 dsh 的 `ctx.approval`/`ctx.userQuestions` 服务缝一致：能力是 host 侧 Cordis 服务，不是 renderer 局部 helper。
- 当前会话从完整 store 快照经 `agentSignalsFromSnapshot` → `companionStateFromSignals` 派生，因此卡片可以显示 `notifying`/`searching`/`writing`，并带 `attention: "approval"`。
- 后台会话使用 `session.list.presence`：attention → `notifying`/`curious`，有活动工具 → `searching`/`writing`/`working`，未读完成 → `celebrate`，错误 → `alerting`；不虚构流式细节。
- 子代理行通过 `AgentsPanel` 的可选 `renderAvatar(agent, payload, now)` 获得独立头像。桌面端提供 `SubagentAvatar`，把 `subagentSignals` 投影进 `AgentAvatar`，`seed = agent.id`；peer client 不传，保留状态点。
- BitFun 为每个会话保留 `SessionStateMachine`，因为它的渲染端会流式消费所有会话；dsh 把 `user-approval` 与 `user-questions` 做成按会话的 projection。MusePi 的等价事实源是 daemon snapshot（`pendingApprovals`/`pendingAsks`）加 `session.list` 摘要；在后台会话尚未全部流式订阅之前，不需要在 GUI 里再造一台状态机。
- 桌宠按 BitFun Agent companion 同款优先级聚合：mood 为 `waiting > analyzing > working > rest`（`error` 低于 working），state 与之一致：`notifying > thinking/searching > writing/working > alerting/confused > curious/celebrate/idle`。`aggregateCompanionMood`/`aggregateCompanionState` 是纯函数并有单测。
- 气泡仍按会话独立，沿用 `activityKey` 的关闭记忆。会话卡暴露 `data-mood`/`data-state`/`data-attention`，UI 可以直接加状态点或紧凑头像，不必重新推导状态。
- 参考实现：BitFun 的 `AgentCompanionTaskStatus` + `buildAgentCompanionActivity` + `aggregateMood`（`references/bitfun/src/web-ui/src/flow_chat/utils/agentCompanionActivity.ts`），由 `AgentCompanionDesktopPet.tsx` 消费；BitFun 的会话内头像是独立的 `AssistantAvatar`/`SubagentAvatar`，对应我们的 `AgentAvatar`/`AoraAvatar`。dsh 的 `packages/interaction/user-approval` 与 `user-questions` 是这份摘要对应的按会话审批/提问 projection。

## 1. daemon 生命周期

`musepi serve` 由 Electron main **detached spawn**(`daemon.cjs`),GUI 退出后存活、重启 GUI 只重连不复用新代码——daemon 代码变更后必须重启它。实例菜单(header)有 **「重启 daemon」** 项(`daemon-restart` IPC):lsof 找监听 pid → SIGTERM → 等端口释放 → 重新 spawn → 等绑定 → GUI 自动重连(boot 链)。**lsof 参数必须合成单 token `-tiTCP:<port>`**(拆分会被当文件名)。源码开发环境中，`bunExecutable()` 先解析 `BUN_EXECUTABLE`，再从 PATH 解析 Bun 的绝对可执行路径；直接 spawn 裸 `bun` 命令在 Windows 上可能报 `ENOENT`。启动错误包含退出码和捕获的子进程 stdout／stderr。主进程代码(main.cjs/daemon.cjs)不热加载——改动后必须重启 Electron 实例。

## 1b. 空闲回顾(recap,daemon 契约)

TUI `recap.enabled`/`recap.idleSeconds`(schema tab `interaction`、group Notifications)在 daemon 会话的完整对齐实现:

- **daemon 侧**(`daemon/server.ts`):`agentSession.subscribe` 收到 `agent_end` → `#scheduleIdleRecap`(读 `settings.getGroup("recap")`,isCompacting/editorDraft 跳过,计时 `idleSeconds` clamp 1–3600);计时器触发 → `#runIdleRecap`:复查 `isStreaming`/`isCompacting`/`editorDraft`/会话存活/entries 非空 → `runEphemeralTurn`(side-channel,`recap-user.md` prompt) → `previewLine` 280 截断 → 推 `{ kind: "recap", seq, payload: { text, at } }`。**取消时机 = TUI 对齐的活动集**:`agent_start`/`turn_start`/`message_start`/`tool_execution_start`/`auto_compaction_start` 取消,`session.send`(touch)与 `session.setDraft(draft:true)` 取消,**notice/流式 update/retry 等被动帧不取消**——否则 agent_end 后紧跟的 notice 会杀掉刚排程的 recap(实测踩过,goal mode 下必现)。dispose 同样取消。**goal/todo 锚点与 TUI 同源**:`getGoalModeState().goal.objective`(fallback 会话标题) + `nextActionableTask(getTodoPhases())`(tools/todo 同款函数;ModeSessionLike 类型对齐 TodoPhase)。**editor-draft guard 的 daemon 等价物**:GUI composer 草稿经新 RPC `session.setDraft { sessionId, draft }` 上报(`Composer.tsx`:`true` 300ms 防抖、`false` 立即、卸载补发 false);清空草稿**不补排程**(等下一个 agent_end,TUI parity)。**历史会话零消耗**:`session.resume` 是 snapshot-only(不 activate)→ 无 AgentSession/subscribe → 不排程不烧 token;只有 `session.send` 触发 activate 才进入 recap 生命周期。
- **协议**:`@musepi/sdk` `SessionStreamEvent` 联合新增 `{ kind: "recap"; payload: { text; at } }`(envelope TypeBox kind 同步加 Literal)。
- **GUI**:`session-store.apply` `kind === "recap"` → state.recap;任何后续 wire AgentEvent 清空;`ChatView` 在滚动容器外、JumpToBottomButton 旁渲染 `.gui-recap-row`(`※` + 文本,fixed 不随内容滚动 = TUI 状态行语义)。设置:「通知与音效」tab 底部「空闲回顾」section(rpc 读 `settings.get` recap.enabled/idleSeconds,写 `settings.set`,daemon 自动 flush;与 renderer-local 通知偏好不同,这两项在 config.yml)。`Composer` 通过 `session.setDraft` 上报未发送草稿(daemon 侧 editor-draft guard)。
- 验证:ws RPC 直连 daemon(idleSeconds=1)→ send → agent_end 后 1s 收 recap envelope;draft=true 期间 agent_end 后无 recap、清空不补排程;resume 历史会话 5s 零事件(不烧钱),send 继续后才正常 recap;GUI CDP 发消息 → `.gui-recap-row` 出现,新消息 → 消失。

## 1c. 暂停(daemon 契约,2026-08-20)

暂停分两级,状态都只活在 daemon 侧,重连/重启 GUI 不丢:

- **会话级**(每会话一个 `AgentPauseGate`,agent loop 在模型调用/工具调用边界轮询):
  - `session.pause{sessionId}` → `{ engaged, paused, pausedAt }`(已暂停返回 `engaged:false`)
  - `session.pauseStatus{sessionId}` → `{ paused, pausedAt }`(可激活归档会话)
  - `session.pauseRelease{sessionId}` → `{ duration, paused }`(duration = now − pausedAt)
- **全局级**(进程级 `agentPauseGate`,TUI `/pause` 同款语义,跨全部会话):
  - `daemon.pause`/`daemon.pauseStatus`/`daemon.pauseRelease`(返回形状同上)
- **订阅流**:会话订阅收到 `{ kind: "pause-state", payload: { paused, pausedAt } }` envelope(server.ts:1644,gate.onChange 驱动)。
- **持久化**(TUI/GUI 对齐关键):暂停是宿主层状态,不在 agent 事件流里。daemon 把每次 gate 迁移镜像到 per-session sidecar `<journal>/<sessionId>.pause.json`(存在 = 暂停,`{paused:true,pausedAt}`;`release`/`paused:false` 时 unlink = 可逆);`resumeSession`(归档 >30min 或 daemon 重启后的激活路径)读 sidecar rehydrate gate(`AgentPauseGate` 构造 `{paused,pausedAt}`,pausedAt 原样保留,duration 正确)。`deleteSession` 补 unlink,防同名会话复活成暂停。全局暂停是进程内存态,daemon 重启即丢(设计如此,不持久化)。
- **wire**:`SessionState` 新增可选 `paused`/`pausedAt`(live snapshot 与归档 snapshot 都注入,server.ts:2056-2057);`session.list` rows 也有 `paused` 字段。
- **心跳配套**:daemon 新增 `system.ping` RPC(无参 → `{pong:true}`),供 WS 客户端 keepalive。
- 验证:ws RPC 直连 → create → send(落盘 SDK 文件,空会话无文件无法激活)→ pause → 断言 sidecar 存在 → SIGKILL daemon 重启 → pauseStatus 仍 `{paused:true, pausedAt 一致}` → release → sidecar 消失。

## 1d. 连接恢复(2026-08-20,合盖睡眠唤醒冻结修复)

触发:Electron 在系统睡眠时断开 renderer↔daemon 的 WebSocket(electron#19993,localhost 同受);唤醒后必须重连。恢复链三层:

- **renderer keepalive**(`apps/desktop/src/lib/rpc.ts`):请求 15s 超时(`REQUEST_TIMEOUT_MS`)防永挂;每 20s 发 `system.ping`(`KEEPALIVE_INTERVAL_MS`),45s(`KEEPALIVE_DEAD_MS`)无任何响应 → `ws.close()` 强制触发重连(浏览器 WS 无 ping 能力,这是标准替代)。
- **干净恢复路径**(`app.tsx`):`onStatus("closed")` → `recoverFromDrop` = close 旧 client(停退避重试)→ `setBooting(true)` 显示 splash → `boot()` 全新重连(probe/spawn/events.subscribe/pauseStatus/settings 全量初始化)——与「重新连接」按钮同一路径(ce1c9284d 已验证;原自动原地 restore 会冻结 renderer)。`recoveringRef` 防重入。
- **主动唤醒**:`electron/main.cjs` `powerMonitor.on("resume")`(app ready 后注册,electron#32576)→ 各窗口 `app-power-resume` → renderer 收到即触发恢复(visibilitychange/online 在 macOS 唤醒不保证触发)。浏览器标签页用 `visibilitychange` 与 `online` 走同一条 `recoverFromDrop` 路径。
- **桌面 Web 网关**:命令行 `musepi serve --web-port`(无 `--parent-pid`)提供 `apps/desktop` SPA。回环且未设 `--remote-token` 时为所有者会话(`authRequired: false`)。`--remote-token` 或 `--web-lan` 需要 cookie 登录。`/__daemon.json` 从不包含 bearer token。关闭码 `4003` / `device revoked` 回到登录。只读授权保持可读;需要所有者权限的 RPC 失败映射为只读横幅。没有 Electron preload 时,主机文件走 daemon `fs.readBytes`。本机行走同源 `/ws`。进程操作只留在 Electron 壳里。
- **兜底**:共享 `ErrorBoundary` 原语(client-core `components/common/error-boundary.tsx`;桌面根预置在 components/ErrorBoundary.tsx)根崩溃渲染整页 `CrashScreen`,不再无边界静默卸载根树(冻结特征:CPU 空闲、console 活、点击死)。区域作用域(会话列、页面目的地、设置)与槽位按条目挂载共用同一原语的区域/行内作用域——见 design.zh-CN.md §错误界面。每次捕获先写诊断环(`reportGuiError`)再渲染错误脸。
- **服务端心跳**(`ws-transport.ts`):15s PING、3 次 PONG 超时 destroy 连接(清死连接订阅/缓冲区,`teardown` 同步清 interval)。
- **回环 WS / 渲染器 Host 检查**:回环 daemon WebSocket 需要本次启动的 bearer token,写在 `ws.port` 旁的 `ws.token`(权限 `0600`)。桌面壳读取该文件,GUI 为本机 daemon 追加 `?token=`;`/__daemon.json` 把同一令牌交给 compat 渲染器。升级仍拒绝非回环 `Host`,以及不是回环、`file:` 或 `null` 的浏览器 `Origin`。compat 渲染器 HTTP 服务采用同一 Host 规则,`/__daemon.json` 还拒绝外来 `Origin`。LAN 配对端点仍绑 `0.0.0.0`,改为按对端限制失败的 `pair.resolve` 次数。
- **产物 Origin 与本地图片读取**:扩展产物服务只对缺失 Origin、`null` / `file:` 或回环 Origin 回显 `Access-Control-Allow-Origin`,并拒绝其它浏览器 Origin。`gui-read-file-data-url` 解析真实路径后,仅当图片位于配置根、daemon 目录、已登记工作区或原生对话框所选路径内才读取。
- 验证:真实 Electron + CDP 杀 daemon 模拟掉线 → UI 恢复可交互、无 error bar、renderer 日志含恢复路径;暂停状态重连后一致。

## 1d-bis. 连接状态与端点(2026-11-22)

启动门不再是 `if (!rpc)`。事实(`connected`、`attempting`、`disconnectedByUser`、`lastAttemptFailed`、`hasTargets`)经 `lib/connection/state.ts` 的纯函数 `deriveConnectionState` 归约(顺序:已连接 → 连接中 → 用户断开 → 失败 → 未配置),于是每种原因渲染自己的界面。`components/ConnectionGate.tsx` 是唯一把这些事实变成界面的地方(失败文案与 `BootRecoveryActions` 只在 `unreachable` 下),所以应用层测试不必挂载整个壳层就能断言这个选择。`disconnect()` 置 `disconnectedByUser`;`boot()` 与 `connect()` 清除它并结算 `lastAttemptFailed`(`boot` 在每条退出路径结算,`connect()` 仅在非 boot 驱动时结算)。`showsFailureCopy(state)` 同时约束失败文案与 `BootRecoveryActions`,这正是「导出诊断」不会出现在平静界面的原因。

行状态是派生的、从不存储,且只有活的客户端才产生 `connected`:上次成功读作「上次用过」(`settings.connectionStatusLastUsed`),所以列表绝不会与页头的「已断开」自相矛盾,两行都成功过时也不可能同时宣称那唯一一条连接。`unconfigured` 刻意只在「没有存过任何行、且没有尝试失败」时可达:`boot` 在每条失败路径都会结算 `lastAttemptFailed`,所以首次启动遇到一个死掉的守护进程会落在 `unreachable`——这是诚实的答案,因为确实尝试过。平静的首次启动界面因此只在尝试发生之前可达;这一点是刻意接受的,而不是把 boot 的失败特判成「什么都没发生」。

启动的起点是 `initialBootUrl`(纯函数,为测试导出):本机类型返回本机守护进程地址——在那里用存下来的端点等于重新去拨 `bootTargetFor` 刚刚拒绝的那个转发行;其余类型返回 `buildWsUrl(row)`。行本身不保存 token,所以只从 `row.url` 启动会丢掉这个密钥,带 `--remote-token` 的实例下次启动就会 401。

连接错误在存储或显示之前先做脱敏,而且在**每一个写入方**都做,不只是其中一处:`RpcClient` 的拒绝信息是 `cannot connect to <url>`,而那个 URL 带着 token。`settledStatuses` 是「原因变成存储」的唯一位置(在其中抹掉 token),`connectToTarget` 与 `recordBootOutcome`——普通启动退出与 `runBootAttempt` 抛出的原因都一样——全部经过它。`loadTargetStatuses` 读取时脱敏,并在脱敏结果与原值不同时回写该槽位,于是旧构建写下的值会消失而不是一直留着;两个显示位置(`ConnectionGate` 的失败文案、`ConnectionManager` 的行错误)也在输出时脱敏。存下来的错误描述的是产生它的那份凭据,因此 `statusesAfterTargetEdit` 在行的 token 变化或被移除时丢掉该行条目——否则一条关于「行上已不存在的 token」的错误会在编辑之后继续留着。

添加表单在保存前先校验:`normalizeRemoteHostUrl` 接受裸 `host:port`(与实例弹窗一致),拒绝一切非 ws/wss/http/https 的写法,并在表单里报 `settings.instanceUrlInvalid`——这里的端点会成为下次启动的目标,所以 boot 解析不了的值绝不能进存储。boot 的 `try` 也因此补上了 `catch`:每次退出要么记录成功、要么记录失败,抛错(存着一个无法解析的端点、或探测本身失败)再也不能跳过 `recordBootOutcome`、让门在「启动从未连上」之后仍推出 `disconnected-by-user`。`daemonPortOf` 从不抛错,并把非 ws/wss 的协议当作「没有守护进程端口」(`ftp://nope` 会被解析成 80 端口,所以真正的守卫是协议判断而不是解析)。不带端口的 `ws:`/`wss:` **回环**端点解析成守护进程自己的默认端口(`DEFAULT_DAEMON_PORT`)而不是 80:`normalizeRemoteHostUrl("localhost")` 得到的是 `ws://localhost`,若按裸解析走,Electron 的本机探测会去查 80 端口、跳过拨号、永远到不了 `startDaemonViaShell`——首次启动就此无法拉起守护进程。显式端口永远优先,远端主机保留 ws/wss 的 80/443 默认值,因为在那里它确实就是 HTTP(S) 端口。

每次启动尝试的退出都会结算一个结果:`lib/connection/boot-attempt.ts`(`runBootAttempt`)把抛错、或没有结算就返回,都转成一条已记录的失败,于是 `lastAttemptFailed` 绝不会在一次没有连上的启动之后仍为 false。失败总会存下一条行上能显示的原因——有捕获到的连接错误就用它,否则用 `settings.cannotReachLocalDaemon`。普通冷启动在 `connect()` 之前就于 `daemonPortOpen` 短路,没有这条兜底,行上就会在「无法连接」下面显示原始的哨兵字符串 `unreachable`。

存储沿用既有槽位、不新增存储:`lib/connection/target-store.ts` 拥有 `musepi-gui-hosts`(行加宽出 `kind` 与参数;旧行读作 `manual`)、`musepi-gui-url`(上次成功的端点)、`musepi-gui-target-id`(上次尝试起始的行)与 `musepi-gui-target-status`(每行上次尝试与错误,放在列表旁,失败绝不改写行)。`loadTargets` 始终先返回本机行且能承受损坏的槽位;`app.tsx` 里的 `hosts` 由端点列表派生,实例切换器与管理器因此不会漂移。启动从选中行的端点进入,而 `bootTargetFor` 不让一个连不上的 `wsl`/`ssh`/`docker` 行成为下次启动的端点——这些行要靠转发进程才能到达,于是行带着错误留在列表里,启动回退到可以探测和拉起本机守护进程的本机行;之后一次成功的受管启动会清掉该错误。`manual` 行是用户自己的地址,绝不会被静默替换。连接 `ssh` 或 `docker` 行时会先拉起受管转发,与 WSL 一致。一次尝试记在真正应答的那个端点上,而不是传进来的那一行:启动会逐个探测本机守护进程的端口,所以到达守护进程的那一行才是显示结果的那一行。`stripToken` 是这里唯一的去 token 端点比较,归属与当前行标记共用它。
WSL:`lib/connection/wsl.ts` 解析 `wsl.exe -l -q` 输出(UTF-16 按 Latin-1 读出的 NUL 折叠、BOM/CRLF、`*` 与 `(Default)` 标记、`-v` 的列截到名称、拒绝表头行),并区分 `ok`/`unsupported`/`unavailable`。renderer 没有命令执行通道(沙箱化,preload 未暴露),所以默认 runner 读取文档化的 `window.musepiShell.listWslDistributions` 接缝;该桥现已存在(`electron/preload.cjs` 与 `ipcMain.handle("remote-wsl-distros")`,见 §1d-ter)。

验证:`test/connection-targets.test.ts`(状态纯函数、目标命令、持久化往返、WSL 解析 + 三种 runner 结果)、`test/connection-manager.test.tsx`(每个状态的界面、主动断开不出现失败文案、失败尝试带诊断、从已存端点连接、上次成功读作「上次用过」而非「已连接」、两行都成功过时不会同时显示已连接、WSL 两/零/失败/无桥/非 Windows、无嵌套滚动条)与 `test/connection-gate.test.tsx`(门本身对每个状态的选择——也就是这起报告出问题的那一层)。

## 1d-ter. 受管远程目标与 SSH 主机目录(2026-11-22)

**进程归属是本节存在的理由。** 转发型端点所需的每个进程都由主进程 spawn、记录在 `electron/remote-targets.cjs`,并以 `ChildProcess` 句柄加每次 spawn 的令牌标识——绝不用 pid。pid 会被复用,对复用后的号码调用 `process.kill(pid)` 等于给别人的进程发信号;supervisor 只对自己创建的句柄调用 `kill`,且调用前重新核对 `child.pid`、`exitCode`、`signalCode`。由此得出的每条结论都有测试钉住:

- **绝不接管。** 启动前先探测 `127.0.0.1:<本地端口>`;若已有应答,以 `port-in-use` 拒绝,且**不 spawn 任何子进程**(测试断言假命令的 argv 日志根本没被写过)。对未知 id 调 `stopTarget` 返回 `{ stopped: false, reason: "not-owned" }`,不发任何信号。
- **同一目标只允许一条隧道。** 第一条还活着时再次启动以 `already-running` 拒绝。这项检查在端口探测**之前**依据归属记录完成,因为仍在连接的隧道还没占住端口——只看端口会让两次 `-L` 绑定互相竞争;该用例用一条永不绑定的假命令覆盖。
- **崩溃是失败,不是静默。** ssh/docker/wsl 把原因写到 stderr;其尾部成为目标的 `stderr`,子进程非零退出时还成为 `error`。行上显示进程自己的话(`Permission denied (publickey)`、`bind: Address already in use`),通用摘要只在 stderr 为空时兜底。`stopped` 与 `failed` 区分开:按下「停止」的用户得到了他要的结果,所以 `managedRowState` 把它映射为 `idle`——与 §1d-bis 对「主动断开」的处理同理。
- **退出时拆掉本次运行启动的东西。** `before-quit` 在守护进程拆除之前调用 `stopAll()`,于是残留的 `ssh -N` 不会占着本地端口,让下次启动把它当成别人的。

**确切命令。** ssh:`ssh -N -o BatchMode=yes -o ExitOnForwardFailure=yes [-p <sshPort>] [-i <keyPath>] [-J <proxyJump>] -L <本地>:127.0.0.1:<远端> <目标>`。用 `BatchMode=yes` 是因为后台子进程没有终端——密码或主机密钥提示会把连接挂死,而不是带着原因失败;`ExitOnForwardFailure=yes` 让绑定冲突立刻失败。主机密钥绝不自动接受。**可复制**的命令刻意不是这条 argv:它去掉批处理选项,好让用户自己的 shell 仍能弹出提示,只补上行已知的事实。Docker:`docker run -d --name <名称> -p 127.0.0.1:<端口>:<端口> musepi` 创建,`docker exec <容器> musepi serve --port <端口>` 在已有容器内启动。WSL:`wsl.exe -d <发行版> -- musepi serve --port <端口>`。检测命令为 `docker info --format {{.ServerVersion}}` 与 `wsl.exe -l -q`;容器列表为 `docker ps --format "{{.Names}}\t{{.Image}}\t{{.Ports}}"`,再筛出发布守护进程端口的容器。

**只停我们自己启动的。** 经 `docker run` 由本壳层创建的容器在停止时用 `docker rm -f` 删除;只是 `exec` 进去的容器不删——只给 exec 客户端发信号,容器继续存在。两者都由假命令的 argv 日志断言。

**SSH 主机目录,以及它从哪里读。** 用户早已为 `ssh(1)` 配好的主机此前在两个界面里都看不见,因为目录只来自 MusePi 的 `ssh.json`。现在 `electron/ssh-config-read.cjs` **只读**地读取 `~/.ssh/config`(绝不写入),按 ssh(1) 的方式就地展开 `Include`,同时受深度**和**已访问集合约束(自包含的文件会停下而不是递归),缺失文件视为空目录,某个 include 读不到只损失它自己的主机。`readMusepiSshHosts` 读的是 `<dataRoot>/agent/ssh.json`——也就是 `getSSHConfigPath("user")` 解析出的、`remote.hosts`/`remote.hostAdd` 实际使用的那份文件,而不是一个谁都不写的同级路径。

目录**由两个界面共享同一次读取**:`lib/connection/use-host-catalog.ts` 每个窗口读一次,`app.tsx` 把这份值传给 `ConnectionGate`、头像菜单里的 `ConnectionManager` 以及两处 `ConnectDialog`——更早的形态只在向导里读取,于是实例表单的选择器拿到空列表,功能在打包后的壳层里等于不存在,而测试因为自己注入了 prop 仍然通过。`ConnectionManager` 的 SSH 表单提供选择器,选中后把主机、名称、SSH 端口、`ProxyJump` 与私钥路径填进新建的行(该行经 `targetFromCatalogHost`/`catalogEntryFor` 构造,主机事实只有一处来源)。目录的两半都携带这条链——`readMusepiSshHosts` 从 `ssh.json` 读 `proxyJump`,桥的类型声明它,`fromMusepi` 映射它——而合并把「MusePi 胜出」理解为对行身份的判断,而不是让它缺失的字段抹掉另一来源:胜出的条目保留自己的 host/user/port,并在自己没有时借用被遮蔽的 ssh-config 条目的 `proxyJump`/`keyPath`。整体丢弃被遮蔽的条目,会把一条链只存在于 `~/.ssh/config` 的主机降级成直连;`ConnectDialog` 把同一份目录合并进 `remote.hosts`(同名时守护进程的条目胜出)。当 `remote.hosts` **被拒绝**时,列表改由目录填充,错误横幅仍然可见:这正是本地读取存在的意义,而在那里返回 `null` 会让界面永久停在加载中,同时丢掉已经从磁盘读到的主机。`ProxyJump` 链一路携带——`RemoteHostEntry` → `remote.hostAdd` → 存储条目 → `buildSshfsArgs` 的 `-J`(以及每条 ssh 命令的 `buildCommonArgs` 的 `-J`)——因为「列出来、登记时丢掉链、于是挂载失败」正是登记步骤本要避免的「看得见但用不了」。由于 `remote.connect` 是从守护进程自己的存储里解析主机的,向导会在连接前用 `remote.hostAdd` 登记仅存在于目录中的主机——否则用户看得见的主机会以「Host not found」失败。没有桥时目录为空,手动表单的行为与以前完全一致。`src/lib/connection/ssh-config.ts` 解析这些文档(`Host`、`HostName`、`User`、`Port`、`IdentityFile`、`ProxyJump`;`Key=value` 与 `Key = value`;注释;首个 `Host` 之前的指令作为全局默认),`mergeHostCatalog` 在一处声明优先级:**同名时 MusePi 的 `ssh.json` 条目胜出**,ssh config 补齐其余所有名称。通配或取反的 `Host` 模式不会成为行——它没有单一地址——而取反旁边那个具体别名仍然会。主进程也自己读取 MusePi 那一槽,因为连接管理界面恰恰在守护进程连不上时出现;那是同一个文件,不是第二个存储。`ProxyJump` 链原样进入 `-J`,所以用户配好的跳板机照常工作。

**两条轴,刻意不合并。** *实例*目标(`lib/connection/targets.ts`)说的是守护进程跑在哪——本机、ssh 主机、容器、WSL 发行版;*工作区*(`ConnectDialog` 的 sshfs `mountPath`,按会话持久化)说的是文件在哪。常见情形是两条轴指向同一位置,而挂载远程这一情形仍作为自己的行类型被支持;只共享主机事实(`sshHost`、`sshPort`、`proxyJump`、`keyPath`),并且这个区分就写在行类型定义处。

**平台注意事项,写出来因为它们确实会咬人。** WSL2 的 localhost 转发默认开启,但 `.wslconfig` 可以关掉,较早的配置也从未有过,所以端口没应答会报成超时并点名这种可能,而不是报成隧道已关闭。ssh 主机密钥绝不自动接受:`BatchMode=yes` 让未知主机直接退出并打印原因。Docker 套接字权限是 `docker ps` 失败的常见真因——失败会报成 `daemon-unreachable` 并附守护进程自己的文字,绝不报成空容器列表。

没有真实基础设施就无法验证的部分:真实 ssh 主机(认证、主机密钥提示、真实 `ProxyJump` 跳转)、Docker 守护进程(套接字权限、真实端口映射)与 WSL 发行版(localhost 转发)。这些路径由会真正绑定端口并输出真实 stderr 的假命令覆盖,所以 supervisor 的判断都有覆盖;没覆盖的是真实工具是否如其文档所述。

验证:`test/remote-targets.test.cjs`(隧道 argv、启动→running→停止、重复启动拒绝含尚未绑定端口的用例、ssh stderr 作为失败原因、不接管已在监听的端口、拒绝停止未知目标、启动后崩溃的隧道、`docker ps` fixture 解析、空列表与失败列表之分、只删自己创建的容器、WSL argv/解码/启动/失败命令/缺失二进制)、`test/remote-lifecycle.test.ts`(解析器的默认值/`=` 语法/通配/重复/畸形、合并优先级、经桥加载目录、受管行判定、状态裁剪)与 `test/ssh-config-read.test.cjs`(缺失文件、`Include` 顺序、glob、自包含、互相包含、深度上限、读不到的 include、名为 `config` 的目录)。渲染用例在 `test/connection-manager.test.tsx`(失败的隧道在行内显示 ssh 的 stderr、运行中的隧道读作「已由 MusePi 启动」而非「已连接」、已停止读作 idle、启动→停止标签、没有桥的行保留命令并照实说明、Docker 探测把「列表失败」与「空列表」分开、目录部分证明仅存在于 ssh config 的主机可选且其事实进入行内)。有三个套件专门存在,因为「没有消费者」这个缺口当初没被发现,最省事的补救就是让下一位评审去查界面而不是查函数:`test/connection-manager.test.tsx` 的目录与 docker 探测块(实例表单真的提供了目录)、`test/connect-dialog-catalog.test.tsx`(向导列出仅存在于 ssh config 的主机、不重复守护进程的条目、并且 `remote.hosts` 被拒绝时仍然列主机——本地读取存在的那个守护进程挂掉的场景)以及 `test/connection-catalog-wiring.test.ts`(壳层里每一处 `ConnectionManager`、`ConnectDialog`、`ConnectionGate` 调用点都拿到 `useHostCatalog` 读的那一份目录;这是渲染测试抓不到的,因为它自己提供了 prop)。

## 1e. 自定义供应商模型发现(models.discover,2026-08-22)

「获取可用模型」按钮的 daemon 契约:配置期对**草稿**端点的一次性询问,不写任何配置、不入缓存。

- **RPC** `models.discover { baseUrl, api, apiKey?, provider? }` → `{ models: [{ id, name }] }`(daemon `server.ts` handle 分支,`models.listCustom` 旁;动态 import `config/model-discovery` 的 `discoverDraftModels`——按 AGENTS.md 禁止 inline import 规则,daemon 层动态 import 是既有模式)。
- **协议门禁**:仅 `openai-completions`/`openai-responses` 可问;`anthropic-messages`/`google-generative-ai` 抛「protocol "X" has no model listing this build can read; enter this provider's models by hand」。理由:OpenAI 兼容端点(官方 + 网关 + 自建)共享 `GET {base}/models` 形状,其余协议无统一列表。
- **实现**:`discoverDraftModels(request, fetchImpl?)` 构造 `DiscoveryProviderConfig`(discovery.type = `openai-models-list`)+ `DiscoveryContext`(fetch 可注入供测试,默认 globalThis;`getBearerApiKeyResolver` 返回草稿 apiKey 字符串——**仅本次询问,绝不落盘**),复用既有 `discoverOpenAIModelsList`(同样的 baseUrl `/v1` 归一化、Bearer 认证、bundled-reference name 富集、超时)。
- **name 语义**:bundled catalog 命中的 id 富集为规范名(`gpt-4` → "GPT-4");未命中的保持裸 id;端点自报 name 字段**不采纳**(既有 discoverOpenAIModelsList 行为)。
- **错误**:HTTP 4xx/5xx 抛 `HTTP <code> from <url>`;端点无模型返回空数组(GUI 提示「该端点没有返回可用模型」)。
- **GUI**:「自定义供应商」tab 内点「添加自定义供应商」→ **配置弹窗**(DialogFrame `gui-dialog--settings`,旧 add-tab 已移除;用户反馈:添加自定义供应商应是有设计规范的弹窗)——弹窗内「获取可用模型」按钮(无 baseUrl 禁用)→ **候选 DialogFrame 嵌套于配置弹窗内**(均 portal 到 body,互不冲突;勾选 + 全选/取消全选 + 添加所选)→ `adopted` 并入 `models.add` 的 models 数组;校验「至少一个模型」(手工单条或采纳列表)。保存成功:关弹窗 + 「自定义供应商」tab 添加按钮原位置短暂「供应商已添加」反馈(`addedName` state,2.5s 清除)。**引导界面**(OnboardingOverlay `ProviderSetup`)自定义表单同款「获取可用模型」+ 候选弹窗,节省手填 model id;`EMPTY_FORM` 抽为模块级常量供两个表单共享重置。引导第三页与设置页共用 `lib/session-tabs.ts` 的 `musepi-gui-session-tabs` 偏好和变更事件：仅首次启动且键不存在时推荐开启，显式关闭优先；开关立即写入并联动顶栏和右侧预览，关闭或完成引导时保存当前选择，手动重开读取已有值。语音输入页通过 `stt.modelStatus`、`settings.set stt.modelName`、`stt.modelDownload` 和 `stt.download*` 事件完成模型选择并读取真实状态与进度。`recommendedSttModelKey` 在中文界面选择 `sensevoice`，其他语言选择 `balanced`；推荐仅用于首次引导，父级浮层在语音页卸载期间保留选择，改选本身不会启动下载。`probeMicrophone` 仅在用户点击检查后请求设备，停止所有已取得的轨道，不保留音频。

## 2. 扩展控制中心(daemon 契约)

设置「扩展」tab + 侧栏「扩展」入口共用 `components/ExtensionsCenter.tsx`,TUI /extensions parity。UI 形态(见 design.md 无——此处只记契约):顶部 provider tabs(`buildProviderTabs` 排序:ALL → 有内容的 enabled → disabled → 空,disabled 灰显可点)+ 左侧 provider→kind(计数)→item 三级树(provider 级开关走 setProviderEnabled,native/内置节点只读;kind 折叠记忆)+ 右侧详情(名称/类型/描述/触发/来源 via X (等级)/路径/状态/指令内容/raw inspector 折叠)。列表行、详情标题、设置卡片的分组名与搜索命中都经 `extensionDisplayName(item, locale)` 取名——包内 `locale/<tag>.json` 的当前语言 → 清单里那一句 → 模块名(见 `docs/i18n.md`);模块名留在行的悬停提示里,因为标签是给人读的,而 id 是提 issue 时要的。

daemon RPC:
- `extensions.list`(TTL 10s 缓存,复用 state-manager 的 loadAllExtensions,返回 10 种 kind 统一 Extension 形状,无 raw——raw 走 `extensions.raw{id}` 16KB 截断)
- `extensions.setEnabled{id,enabled}` 写 `settings.disabledExtensions`(TUI 同 key 同 `kind:name` id;`mcp:` 前缀走 mcp.json canonical denylist + legacy 对账;flush + 缓存失效)
- `extensions.remove{id,path?}` 属于扩展清单（Track B/兼容面），不在插件 tab：仅当 `extensions.list` 把该行标为 `removable`（受管 `extensions/` 根的直接子项）时删除用户模块：卸运行时、删入口所属目录，并清理 `disabledExtensions`/`disabledExtensionComponents`/显式 `extensions` 路径。内置与外部配置的模块仍会列出，但拒绝删除。
- `plugins.uninstall{name,marketplace?,management?,scope?}` 按行来源分派:marketplace 安装清自己的登记表,profile bundle 先从 `musepi.profile.bundles` 取消选择再卸包,普通 npm/link 包走 `PluginManager`。
- `extensions.setProviderEnabled{providerId}` 用 enableProvider/disableProvider(native 拒绝;**capability 层只 settings.set 不 flush,daemon 补 flush**)
- `skills.setEnabled` 已删除(迁移到 extensions.setEnabled),`skills.list/read/delete` 保留

语义:状态三色点 绿 active/灰 disabled/橙 shadowed(详情显 shadowedBy)。provider 关闭后其条目从列表消失(loadCapability 层行为,与 TUI 同源,不是 bug)。内置判定 provider native|omp-managed|builtin-defaults。

- **组件配置态与生效态**：`PluginComponentDesc.enabled` 只表示组件不在自己的黑名单中。详情弹层仅在 `item.state === "active" && !item.loadError && component.enabled` 时显示绿色/开启；父插件停用后保留组件选择，但开关不可操作并显示继承停用原因，不清空黑名单。
- **profile/bundle 组合**：`bundles.composition` 同时返回组合层/行和 `availableBundles`，已选但缺失的包也在内。`bundles.setEnabled{name,enabled}` 串行写入当前 profile 的 `musepi.profile.bundles`，保留其他清单字段，其他 profile 字段直接忽略；启用要求包已安装且 `dsh.bundle.patch` 可读，缺失的已选项仍可停用。`bundles.rows.setEnabled` 仍把行覆盖写入 `cordis.patch.yml`。读取组合不创建文件。普通插件启停仍归 runtime lock。同一组合中的 Agent preset 声明按文件 > profile > 扩展的顺序进入 `presets.list` 与 SDK；`presets.getDefault`/`presets.setDefault` 读写 `agent-preset-registry.config.selectedDefault`，出现首条消息后拒绝切换 preset。
- **卡片、详情与设备检测**：普通包和模块行共用 `PluginHorizontalCard`：左侧图标，中间垂直排列标题、说明和标签，右侧开关或其他操作。清单中字面值 `experimental: true` 会传到两类卡片并显示本地化「实验性」标签。详情页只展示已声明组件和配置，不再附加通用组件说明。语音包详情与设置「语音」共用 `VoiceInputDevicePicker`；所属界面处于活动状态时枚举设备、监听热插拔、打开所选麦克风并显示真实 RMS 电平，不需要独立检测按钮。关闭或隐藏界面会停止音轨并关闭音频上下文。
- **市场详情与持久化**：`marketplace.detail {name,marketplace}` 返回卡片字段以及 `displayName`、`longDescription`、`capabilities` 和按名称排序的技能 frontmatter。`MarketplaceManager.getPluginDetail` 与安装共用 `#preparePluginSource`；首次读取生成常规 marketplace 克隆，后续读取复用，不安装或启用插件。`MarketplaceListEntry.enabled` 反映活动安装状态。详情页通过 `plugins.setEnabled` 启停，保留安装/移除/升级确认，并从 `musepi-gui-marketplace-detail-v1` 恢复打开的详情；`musepi-gui-marketplace-view-v1` 保存视图、搜索词和分类。渲染端只保存插件 id 和界面偏好，源码字节由 daemon 缓存持有。
- **插件即时生效**：安装、卸载、市场升级与包启停会把受影响入口路径交给每个已打开会话，改动不必等新会话才可见。`PluginInstallDialog` 只订阅本次所装包的 `plugins.apply.state`，在能力摘要下显示一行：已生效会话数、回合结束后生效的会话数，或失败数。流式会话报 deferred，这是时机事实而非错误；没有任何会话需要改动时不发事件。
- **每轮用量脚注、空白工作行与活动对齐（W525）**：结算后的助手回合保留紧凑的 `tr-usage` 脚注，整条即按钮。它不再带墙钟时间：时间只由消息自己的时钟承担，Bot 聊天里这枚常驻时钟直接搭在同一脚注行上（`.tr-usage-wrap > .tr-bot-time`），不再另起一行；不显示用量行时时钟仍独占消息下方一行。脚注依次是「本轮用量」、带标签的 token 数值（输入 = 未缓存输入 + 缓存写入，输出，读到缓存时的缓存命中率；等宽数字，token 数值强于耗时）以及时钟/仪表图标加耗时与 tok/s。明细弹层顶部是标题与「总用量 … tok」，下面按细线分组：「输入」（未缓存输入、大于 0 时的缓存读取/缓存写入、缓存命中 N% 徽标）、「输出」、「耗时与速度」（耗时、`ttft > 0` 时的首 token、可算时的生成速度）与「模型与提供方」（有则列提供方，模型长名在值列内换行）；首轮无缓存或首 token 时只省略这些行，不会被读成缓存未命中。点击按钮、点击外部或 Escape 都会关闭；按钮暴露 `aria-expanded`/`aria-haspopup` 并带可朗读摘要。wire 的 `AssistantMessage` 带可选 `provider`；没有该字段的历史条目只显示模型。只有空白的助手文本块不算答复（不再生成空的内边距气泡）；一个工作消息若在当前活动策略下所有块都不可见（隐藏工具活动时只有工具调用/空白文本，思考已折进 ThinkingGroup），整行都不渲染，不再留下孤立时间；宿主按行画真实头像栏时，拥有头像的行仍保留。宿主不画 gutter 栏（ChatView 传入的 `agentGutter` 为空）时，活动折叠标题与合成的 ThinkingGroup 行同回复左缘对齐；外观预览的模拟折叠行也使用同样的空 gutter 普通行（不再保留 `--railed` 列）。
- **本地编码引擎的用量记账（W533）**：经 `engine: local:<engineId>` 绑定的本地引擎现在与内置模型一样把每轮用量、耗时与上下文窗口带入同一条脚注与上下文读数。ACP 引擎上报的 `PromptResponse.usage`（输入/输出/缓存读写/思考）和/或 `usage_update` 通知（`used` 成为锚定的 `usage.contextTokens`，`size` 成为该回合的 `contextWindow` 与合成模型的窗口，USD `cost` 填入 `usage.cost.total`）；Codex app-server 的 `thread/tokenUsage/updated`（`last`，或只有 `total` 时按回合差值，连同 `modelContextWindow`）与 `turn/completed` 里的 usage 映射到同样的分桶；Claude stream-json `result` 带入 `usage`、`total_cost_usd`、`duration_ms` 与 `modelUsage[*].contextWindow`。引擎未上报耗时时由 provider 测量耗时（prompt 开始 → 结束）与首 token 延迟（首个文本/思考/工具更新）。`contextBreakdown` 优先采用回合消息上报的窗口而不是合成模型默认值。transcript 脚注与弹层显示映射后的 token、缓存命中、耗时、tok/s、提供方与模型；`session.contextUsage` / ContextRing / `/context` 在上报时显示真实窗口、缓存命中与花费。测到了耗时但没有 token 用量的回合不渲染用量脚注（Bot 聊天里时钟仍独占一行），不再显示全 0 行；非零引擎用量照常显示，为 0/缺失的桶仍按既有规则隐藏。本地引擎没有任何可锚定上报时（`breakdown.anchored === false`），圆环弹层与 `/context` 弹层保留本地估算并标注「估算」/“Estimated”（`general.contextEstimated`），不把它当成实测值。
- **插件页面**：能力中心是唯一管理面。下方管理列表是多卡片网格，按 dsh 插件页口径分三段——内置插件配置（只有声明了 `config` 字段的插件）/ 实验性插件/已安装插件，带开关与详情。设置里的插件页是**只读库存**：四张统计卡（会话/全局/实验性/已安装）概括库存并兼任筛选——点击已选中的卡片即清除筛选，预设选择单独一行标明会话口径；分组成员卡片按 dsh 的两个平面（会话插件/全局插件）排列，行内带 id、只读/预设专用、配置数与组件数等技术身份，但不给启停开关——启用状态是能力中心的管理动作。单个「添加插件」菜单承载三条路径：市场、spec 安装、让 Agent 创建插件（把欢迎页预设切到 Creator，不创建会话也不发消息）。`enabledInPresets` 仍只是每个条目的「启用于」事实。
- **Curated 与 Cordis 图标**：两个内置目录按插件版本固定远程 logo URL。`third-party-cordis.ts` 读取 `.codex-plugin/plugin.json` 的 `interface.logo`，仅接受缓存内已存在的路径，并把对应 `file://` URI 写为 `musepi.icon`。`MarketplaceCard` 以 `alt=""` 和 `loading="lazy"` 渲染 http(s)/file 图片；命名图标、emoji 与加载失败仍由 `resolveCardIcon` 回退。
- **外部子 Agent 配置检测**：五个实验性外部产品包各自通过 `ext.call` 命名空间注册 `probeExecutable`。`PluginManifestSections` 只传当前草稿值，不额外持久化；共享 daemon 探针按调用方 cwd 解析 PATH 或显式路径，并以 5 秒超时运行 `--version`。成功返回 `{ available:true, path, version }`；路径缺失与进程失败保持明确状态，诊断限制为 400 字符。`ext.call` 桥接使用 `item.path`（入口文件），`extensions.setConfig` 则保留 `item.id`，两种身份不可混用。渲染端在详情挂载、路径失焦和手动重检时执行，丢弃过期响应，并在失焦时校验环境变量 JSON。探针不证明原生模型 id、凭据或后续任务可用。
- **Creator 快捷创建载荷**：设置「预设」只通过 `createAndSend(text, "creator")` 发送去除首尾空白的自然语言需求。Creator 预设的 system prompt 持有操作流程：先用 `presets.save` 保存完整定义，再按已落盘 id 调用 `presets.validate`，修复失败后才可报告完成。操作指令不再拼到可见用户消息后。

## 2b. 连接器设置页(2026-11-08)

设置 → 智能体 → 连接器 渲染 `connectors.catalog.list`,通过 `connectors.connect`/`disconnect`/`setEnabled` 变更(目录契约见 `docs/connectors.md`)。行内展示认证模式与 manager 的实时状态;状态不在客户端持久化。连接 OAuth 连接器时,经 `settings-sections/use-mcp-oauth.ts` 走与 MCP 页相同的 `mcp.oauth.start`/`status`/`cancel`;桌面端会请求 `redirectUri: musepi://oauth/callback`,shell 注册该协议(`electron/oauth-deep-link.cjs` 在渲染器就绪前排队回调),渲染器再把 URL 经 `mcp.oauth.callback` 转给 daemon。授权 URL 只存在 hook 状态里,仅交给系统打开器。页面不接收 header、token 或凭据 id;重新扫描来源唯一入口是 `connectors.catalog.refresh`。CLI 连接器先展示安装/认证命令等待批准,随后在行内显示返回的 URL/设备码,并轮询 `connectors.cli.status` 直到成功或取消。

## 3. Git 设置与功能(实现)

- **GitHub OAuth 令牌** = `github.authStatus`(已存活跃账号用有界 5s `/user` 探测校验；401/403 标记失效并返回 `authenticated:false` + 重新连接提示，直到新 token 替换；仅网络失败时保留缓存身份并带 detail 提示；无存储账号才回落到 `gh auth status` 文本 + `gh api user`——**勿用 `gh auth status --json`**,字段名随 gh 版本变)+ 认证卡片(头像字母/用户名/邮箱/设备授权或 gh CLI 来源/「断开全部」)。`github.accountSetActive` 切换主机的活跃账号（`github.accountList` 掩码 token，并返回 `userId` 与失效原因）；`github.accountRemove` 提升同主机最近使用的剩余账号并回传 `promoted`；`github.authLogout` 是明确的「断开全部」：移除所有主机上的 daemon 账号，并对每个主机尽力执行 `gh auth logout --yes`。`github.repoBindingList` / `github.repoBindingSet` / `github.repoBindingClear` 管理按仓库绑定（规范化的 `remote:<host>/<owner>/<repo>` origin 键，或 `path:<仓库根>` 回退；账号必须与仓库同主机；移除账号会级联清理绑定）。
- **gh 解析**:`ghPath()` 工具函数——PATH 优先,再探测 `/opt/homebrew/bin/gh`、`/usr/local/bin/gh`(darwin)与 `%ProgramFiles%\GitHub CLI\gh.exe`(win32)——GUI/launchd 拉起的 daemon 常缺 `/opt/homebrew/bin` 于 PATH,仅 `Bun.which("gh")` 会误报未安装。4 处 gh spawn(prs/authStatus/authPoll/authLogout)全部走 ghPath()。
- **Device Flow 卡片**(openchamber 原生感):「授权 MusePi」标题 + 提示 + 大号等宽 code 块(24px/800/字距 3px)+ 复制按钮(clipboard,1.5s「已复制」反馈)+「打开 GitHub」主按钮(external-link 图标)+「取消」链接 + 等待行(自绘 spinner + 「等待批准…(自动刷新)」)。CSS 见 gui.css `.gui-github-flow*`。
- **GUI 错误映射**:`github.authStatus` RPC 失败(如 daemon 早于该 RPC 的旧代码)≠ gh 未安装——catch 时保留 detail,`installed:false` 分支显示 `({detail})` 区分「daemon 太旧」与「真没装 gh」。**坑**:gh keyring token 失效时 `gh auth status` 卡网络验证(10s kill cap → detail 空串)——GUI 用 `||` 回退「未认证」文案;网络差(API EOF)同样卡 gh——用户侧先终端 `gh auth status` 自查。**Device flow 网络错误分类**(2026-08-06,实测坏代理验证):`classifyNetworkError`——TLS/certificate/handshake = **fatal**(友好提示「无法验证 TLS 证书——检查代理/VPN」,停止轮询);其余(EOF/ECONNREFUSED/ETIMEDOUT/ENOTFOUND/Unable to connect 等)= **transient**——authPoll 返回 `{pending, interval+5}` **继续轮询**(GitHub device-flow 规范)。
- **gh 认证存储模式**（W528/W557 更新）：账号元数据存放在 `agentDir/git-accounts.json`（`activeByHost`、账号 id／身份／掩码尾号、稳定 `credentialRef` 与 `repoBindings`）；设备流/PAT 原始 token 只进入 OS 安全存储，由 `daemon/git-token-vault.ts` 提供 Windows DPAPI（CurrentUser，密文位于 `agentDir/git-tokens.dpapi/`）、macOS Keychain（`security`）与 Linux Secret Service（`secret-tool`/libsecret）。旧的 `github-token.json` 与内联 `token` 字段首次读取时迁移：先把 token 写入安全存储，再原子重写不含 token 的元数据并删除旧文件，重复读取幂等。安全存储不可用或条目损坏/缺失时读取 fail-closed（不返回 token、不回落明文），写入/删除返回清晰错误，`github.accountList`/`github.authStatus` 携带 `warning`、`storage.issue`、`storageError` 并显示在设置 → Git；重新连接覆盖条目后警告清除。**不再 `gh auth login --with-token`**：daemon `github.*` RPC 与 agent 工具通过子进程 env 取得活跃账号，gh CLI keyring 仅在该主机没有任何已存账号时作为回落。设备流仍先解析身份再唯一一次 `upsertGitAccount`；`updateGitAccountIdentity` 把 `host/pat` 改名为 `host/login` 时保持 `credentialRef` 稳定，加载归一化清理重复僵尸账号。`removeGitAccount`/`removeAllGitAccounts` 先删除对应安全存储条目，再级联 `repoBindings`；删除失败保留元数据以便重试。设备流登录默认只申请 `repo read:org`（`repo` 覆盖公开/私有仓库读写、push/pull、PR/issue 与 Actions 运行读取；`read:org` 保证 gh 的 PR GraphQL `reviewRequests` 团队评审读取和 PR 编辑可用）。`gist`（私密 Gist 分享）与 `workflow`（推送 `.github/workflows` 文件）改为按需申请：`github.authStart` 接受 `extraScopes`（`gist`/`workflow`，未知值会被拒绝），设置 → Git 显示令牌实际权限，在未确认拥有两项权限时提供显式的「重新授权附加权限」设备登录；scope 失败会映射为重新连接 / `gh auth refresh -s …` 的可操作提示，而不是笼统 403；没有权限元数据的旧令牌仍然有效（视为未知而非缺失），GitHub Enterprise 继续走 PAT / gh CLI 路径（无设备流）。内置 GitHub MCP 连接器保留自己的 OAuth client id，不受影响。认证卡头像 = `<img className="gui-github-avatar-img">`（34px 圆，object-cover）+ onError 字母 fallback（`avatarUrl` 变化时重置 `avatarFailed`）。
- **Agent 会话 GitHub 认证注入（W528，按仓库绑定 W543）**：此前 agent 工具只能看到 `process.env` / gh keyring，拿不到 daemon 已连接的账号。现在 `resolveWorkspaceRepoOrigin(cwd)` 探测 `git remote get-url origin` 与 `git rev-parse --show-toplevel`（无 origin/非 git/不可识别 URL → host 为 null，**不隐式回退 github.com**），`resolveAgentGithubAuth(cwd, agentDir)` 按顺序解析工作区凭据：① 规范化远端键（`remote:<host>/<owner>/<repo>`，小写并去掉 `.git`，使 HTTPS 与 SSH origin 命中同一绑定）上的仓库绑定；② 仓库根路径绑定（`path:<root>`，用于没有可用 origin 的仓库；origin 主机不同则跳过）；③ 该主机的活跃账号。被绑定的账号若标记失效会**直接不注入（fail closed）**，不会回退到主机活跃账号。`github()`/`git()`/bash/git.push/fetch/pull/daemon `runGh` 只把身份注入**子进程 env**：github.com 用 `GH_TOKEN`，企业版用 `GH_ENTERPRISE_TOKEN` + `GH_HOST`，并追加一次性的 git HTTPS `http.https://<host>/.extraheader`（保留已有 `GIT_CONFIG_COUNT/KEY_n/VALUE_n` 项）。不写 daemon 进程 env、不落盘；由 token 派生的字符串（原始 token、`x-access-token:<token>`、Basic header/base64）会从工具输出脱敏，并注册进会话 secret obfuscator；`github-cache` 的 auth key 按工作区 cwd 用同一「绑定优先于活跃账号」规则解析，切换账号或绑定不会复用另一账号的缓存。**边界**：所有审批档位都获得同一注入，因为工具仍受既有审批策略约束（yolo 不放宽权限，只是像以前一样自动批准命令）；HTTPS remote 使用解析出的 token，SSH remote 继续走 SSH 密钥。
- **GitHub 头像同步到聊天用户头像**(2026-08-06):Git 设置页 `refreshAuth` 成功时把 `auth.avatarUrl` 写入 `localStorage["musepi-gui-user-avatar"]`(无则移除——登出自动清除);ChatView 的 `UserAvatar` **同步读**该 key(每条消息一个实例——per-instance RPC 会扇爆,localStorage 零成本),渲染 `.gui-user-avatar-img`(20px 圆 object-cover,容器百分比尺寸,媒体查询 28px 自动跟随),onError → 首字母 fallback,avatarUrl 变化重置失败态。**E2E 验证**:隔离 daemon(mock gh + token)→ Git tab 写入 `https://github.com/MuseLinn.png` → 打开历史会话(user 消息)→ transcript 用户气泡 img 渲染且真实加载成功(imgLoaded true)。**测试教训**:fake SDK 会话文件与 `session.create` 的 live 会话**同 id 冲突**——点击 row 打开的是空 live(welcome 态);历史会话要在 daemon 启动前写好 fake 文件,点击走 reactivate 路径(snapshotFromJsonl)才有消息。`#retry()` 连接失败时**reject 全部 pending 请求**并清空——否则 reload/daemon 重启窗口发出的请求**永久挂起**(旧 ws 的响应永远不来,新连接响应 id 匹配不上),Git tab 的 authLoading 永 true(用户「loading 加载蛮久」的一个来源)。**实测**:kill daemon 后 Git tab 3s 内显示 `(not connected)` 错误而非永转圈。GUI Git tab 的 loading 行为:`authLoading && !auth` 显示「loading」行,**同时**「添加账号」按钮也渲染(`!auth?.authenticated` 对 null 成立)——是预期组合,非 bug。
- **RPC 重连窗口死挂修复**(rpc.ts,2026-08-06):`#retry()` 连接失败时**reject 全部 pending 请求**并清空——否则 reload/daemon 重启窗口发出的请求**永久挂起**(旧 ws 的响应永远不来,新连接响应 id 匹配不上),Git tab 的 authLoading 永 true(用户「loading 加载蛮久」的一个来源)。**实测**:kill daemon 后 Git tab 3s 内显示 `(not connected)` 错误而非永转圈。GUI Git tab 的 loading 行为:`authLoading && !auth` 显示「loading」行,**同时**「添加账号」按钮也渲染(`!auth?.authenticated` 对 null 成立)——是预期组合,非 bug。
- **Provider 登录卡片**(SettingsView 供应商 tab,2026-08-06):`loginState` 面板从简陋版(URL 链接 + 文本)升级为 **device-flow 同款原生卡片**(`.gui-github-flow` 样式族)——标题 + 「打开登录页」主按钮(external-link)+ 取消链接 + 「等待登录…」spinner(非 waitingInput 时)+ 粘贴 code/URL 输入框(waitingInput 时)。渲染路径与 git device flow 卡片同构(事件驱动 provider-login → loginState)。
- **供应商认证元数据与注册表所有权**：`providers.list` 暴露 `loginKind`（`oauth` 或 `api-key`），由 OAuth 流程字段和显式设备授权声明决定；纯 API Key 卡片不再显示重复登录动作。无会话的供应商 RPC 直接复用 daemon 缓存的发现结果取得共享 `ModelRegistry`，不再创建并销毁临时会话，因此注册表持有的凭据数据库在登录和导入时保持可用。导入 RPC 错误以弹窗警示显示，不再被吞掉。
- **Windows 安装器接线**：electron-builder 的 `build.nsis.include` 加载 `release/installer-branding.nsh`，该脚本包含快捷方式辅助逻辑并启动 WebView2 安装向导。宿主全程留在前台：`customInit` 启动它，宿主收集全部答案并写入 `answers.ini`；安装器随后应用答案、发布 `phase=installing`，并在任何页面创建之前切为静默模式——因此普通安装不会出现原生目录页、进度页或完成页，OTA 的 `--updated /S` 则完全跳过该路径与状态文件。回归拦两道：`apps/desktop/scripts/check-installer-branding.py` 在编译 NSIS 测试骨架前校验时序契约；`apps/desktop/scripts/capture-installer-pages.ps1` 跑预览（`installer/preview/installer-preview.nsi`）并断言安装器进程全程没有可见窗口。静默段无法给出百分比，宿主因此只显示不确定进度条、安装器发布的阶段（`customInstall` 写 `phase=done`）以及目标目录里真实写入的字节数；完成页也由宿主负责，宿主关闭后安装器才退出。产物生成后，`apps/desktop/scripts/wrap-windows-installer.mjs` 把 NSIS 载荷嵌入原生引导程序。引导程序在 `%LOCALAPPDATA%` 下创建私有临时目录、把 `MUSEPI_ANSWERS_DIR` 指向它，以该目录作为子进程的 `TEMP/TMP` 启动 NSIS，转发更新参数，并优先返回宿主回执里的退出码（0 成功/2 取消/3 失败），没有回执时用子进程退出码；随后重新生成 blockmap 与 `latest.yml`/`beta.yml` 校验值。这样无需修改系统 `%TEMP%` 或自绘安装向导即可避开损坏的临时目录。
- **添加账号** = GitHub OAuth Device Flow(client_id `178c6fc778ccc68e1d6a` 即 gh CLI 公开客户端;`github.authStart` POST /login/device/code → GUI 显示 user_code + 打开 verification_uri + 按 interval 轮询 `github.authPoll`(pending/slow_down 续轮询;拿到 access_token 后先解析身份，再以一次 `upsertGitAccount` 写入规范 `host/login` 账号，所有 daemon `github.*` RPC 与 agent 会话立即可用；不再 `gh auth login --with-token`)。仅拿到 token 时由下一次身份刷新把 id 迁移为规范 id；加载时归一化会清理旧的同 login `host/pat` 僵尸账号。gh 配置/keyring 仍在 `$HOME/.config/gh`(macOS Keychain)——**隔离 HOME 的 daemon 看不到用户 gh 认证**(测试用 mock gh + GH_CONFIG_DIR)；只有该主机没有任何存储账号时才回落到 keyring。
- **身份** = 提交身份列表(localStorage `musepi-gui-git-identities` + `musepi-gui-git-default-identity`,两步 prompt 新建,默认徽章,confirm 删除)——**git.commit 消费**(`-c` 注入)。`GitService.commit` 的提交身份优先级：显式单次 `identity` 参数（调用方/GUI 选择）> 仓库本地 `.git/config` 的 `user.name`/`user.email` > 仓库绑定账号的 GitHub noreply 身份（`<id>+<login>@users.noreply.github.com`，名称 = login；共享实现 `githubCommitIdentity` 位于 `@musepi/pi-utils`）> git 全局/系统配置。绑定身份只通过 `-c` 注入，绝不改写仓库 `.git/config`。`git.identity` 仍返回 local→global 的 git 配置（`{name, email, source}`），并在仓库已绑定时附带可选 `bound` 元数据（`accountId`、`host`、`login`、`name`、`email`）。已连接账号可一键生成 GitHub noreply 提交身份；手填邮箱会校验格式，身份说明中提示 noreply 归属格式。**系统身份行**：设置 Git tab 身份区顶部是一行只读的系统身份——daemon RPC `git.identity`(spawnSync `git config user.name`/`user.email`,local→global 链解析;`--local --get` 探测来源)返回 `{name, email, source}`;非仓库目录退化为全局配置且不报错。未写自定义身份时该行挂「默认」徽章,`source === "local"` 时挂「当前项目」徽章。`packages/client-core/src/lib/git-user.ts`（`AppRail` 头像/标题）改为按工作区 cwd 调用 `git.identity`，不再在渲染进程猜 `.git/config` 路径（旧实现按 `/` 切分且全局回落只认 `/Users/...`，Windows 必然失效）。
- **Issue/PR 阅读与评论**：`github.issueView`/`github.prView` 为独立详情列供数；gh 状态串按大小写不敏感处理（`OPEN` 与 `open` 都表示开放）。PR 详情请求 gh 支持的 `reviewRequests` 字段，并归一化为 GUI 的 `reviewers` 数组。同时，`readGithubPrReviewComments()` 调用 `gh api --paginate --slurp repos/{owner}/{repo}/pulls/<number>/comments?per_page=100`，展开全部分页，保留 diff 位置和回复关系，并返回 `pr.reviewComments`；行级评论失败时改返回 `pr.reviewCommentsError`，绝不伪装成没有讨论。`github.prs` 包含供列表计数使用的 `comments`。GUI 分组显示审查结论和评论线程，保留找不到根评论的回复，并支持折叠 diff。只有当前 `RIGHT` 侧、具有有效行号且路径安全的工作区相对位置，才能用 `{path,line,column:1,pin:true}` 派发 `musepi-open-file`；过期、删除侧、缺少行号、绝对路径和越界路径均不能打开本地代码。引用通过 `createFileQuoteContext` 携带 diff hunk 与评审正文。`github.issueComment` 和 `github.prComment` 接收 `{cwd, number, body}`，要求 number 为正整数、body 非空白，经 host-aware `runGh` 调用 `gh issue|pr comment <number> --body <body>`，返回 `{ok:true}` 或 `{error}`，daemon 不落盘评论内容。客户端按仓库 + 编号在 localStorage 保存逐条评论/评审草稿，切换条目或离开看板都不丢已输入文字；发表成功清草稿，失败保留。渲染的正文（详情与评论）经 `stripHtmlComments`，agent 的 HTML 标记不以正文形式露出。看板以 `state:"all"`（上限 100）拉取 `github.prs` 并在客户端按范围收窄。`github.summary` `{cwd, kind, number}` 只在用户点击时生成详情的 AI 摘要（模型未配置时在触碰 gh/供应商之前直接报错）；边栏的 AI 审查动作改为把 prompt 写进聊天输入框——两者都不会在打开详情时花费 token。会话侧栏的分组/项目切换已换成共享 `Segmented`（compact，量宽图标化形变保留）；冗余的 ⌘K 搜索行与恒关的底部页脚（实例+账户）已删除——全局搜索归顶栏胶囊、实例归顶栏胶囊钮、账户归 AppRail。`Segmented` 与设置开关 `Switch`（`@musepi/client-ui-settings-form`，取代全部手写 `gui-toggle` 按钮的唯一实现）都像阶梯一样可拖：手势中分数跟随、松手提交一次、单击语义不变。发表成功后清空输入框并刷新列表与详情，失败时保留草稿。Ctrl/Cmd+Enter 可发表普通 PR 评论，IME 组合输入不会误触快捷键。`github.prReview` 接收 `{cwd, number, event, body}`，其中 `event` 为 `"approve" | "request-changes"`，调用 `gh pr review <number> --approve|--request-changes [--body <body>]`，返回 `{ok:true}` 或 `{error}`。批准允许空正文，要求修改必须有正文。GUI 仅对开放且非草稿的 PR 提供这两个操作，提交期间禁用，并采用相同的草稿成功清空、失败保留规则。列表和详情请求用序号防止选择/筛选竞态，mutation 完成后不得重新加载已卸载条目；窗口焦点在列表陈旧 60 秒后触发刷新，且仍受这些竞态守卫约束。
- **工作区变更面板**(openchamber GitView/ChangesPanel parity):三组(已暂存/未暂存/未跟踪 + 可选已忽略),每行 hover stage/unstage(`git.stage` = `git add -- <paths>`;`git.unstage` = `git restore --staged --` fallback `git reset HEAD --`),header 有平铺/树形视图切换 + Gitignored 开关(`git.status {ignored}` → `--ignored` 标志解析 `!!` 行)+ 提交按钮。
- **项目笔记面板**(ContextPanel NotesPane,2026-08-06 openchamber 对齐):快速笔记(daemon notes.get/set,3000 字符上限 + `{n}/3000` 计数,**400ms debounce 自动保存 + blur 立即落盘**)+ **待办列表**(localStorage `musepi-gui-todos:<cwd>`;**openchamber 语义**:header「待办 {count} 项」、每项 120 字符、添加插入到第一个已完成项之前、勾选完成移到末尾(completed-last)、清除已完成按钮(0 完成时 disabled)、删除 ✕)+ **计划文件**(daemon `plans.list/get/save/delete`,存 `agentDir/plans/<cwdHash>/<时间戳>-<slug>.md`,格式 `# 标题\n\n内容`——标题从首行 `# heading` 解析;GUI:「计划 {count} 个文件」header + `+` 新建(两步 prompt:标题+内容)+ 列表(标题+日期+删除)+ 打开查看(等宽 pre))。**存储设计**:与 openchamber 的 `~/.config/openchamber/projects/<id>.json` 不同——musepi 用 agentDir 文件(与 notes 同款,不碰用户项目)。**未做**(说明):dnd 拖拽排序、待办发送到会话、文件导入、聊天消息「保存为计划」按钮、CodeMirror PlanView。
- **prompt 对话框修复**(prompt-dialog.tsx,2026-08-06):确定按钮对 prompt 分支原来 `finish(true)` → 返回 **null(等于取消)**——prompt 只能靠 Enter 确认,点确定无效——改为 `state.kind === "prompt" ? finish(value.trim()) : finish(true)`。**bun build CSS 坑**:bun 的 CSS 解析器**不支持 `@layer` 裸语句**(`@layer a, b, c;` 报 Unexpected token,错误位置漂移到注释里的 `*` 误导调试)——**块形式** `@layer a {} @layer b {}` 可以(语义等价,声明层顺序)。base.css 的层顺序声明已用四空块替代。
- **会话页插件边界**：`plugins/chat-view/index.ts` 注册 keyed `main` 会话页与 `conversation.composer.bar` 席位（single），该席位的默认占据者是本插件的统一 Composer 条目。ChatView 从会话 store 与工作区状态构建 composer props 契约并渲染席位出口；挂载中的 composer 持有草稿/编辑器本地状态。空态席位（`conversation.hero.*`）与输入卡上下的整行挂在 composer 内部，无贡献时显示内置默认。小窗和主窗口共用这一挂载。插件停用时不保留静态备用 ChatView。仅欢迎态存在的 composer 字段（预设/模型默认值、模式、记忆模式、设计提交、提醒）只挂在 hero props 上：bot 会话只恢复、从不新建，bot 车道也不提供模式切换或新建会话入口，因此刻意不把这些字段穿进会话 composer props。非空 → 非空的场景切换（包括 bot ⇄ workbench）从不 FLIP composer 宿主——bar 只换 props；这是已定行为，不是缺失的守卫。打开 bot 会话时按 session id 播种角色（`seedAgentRole`，30s TTL），首帧直接渲染 bot 车道，不会在 `session.list` 行还在途时闪一下 workbench 外壳；未播种的入口（深链、collab）首帧仍回退到 `coder`。
- **侧边会话 surface**：`session` 是三级右侧面板 surface，target 为普通会话 id，dedupeKey 同 id。`SideSessionView` 用 `session.resume`（失败回退 `session.subscribe`）创建 `GuiSessionStore`，注册到 `lib/side-session-stores.ts`，随标签页销毁。应用事件泵在活动 store 的跨会话守卫之前调用 `applySideSessionEvent`，因此侧边会话持续流式更新，主聊天仍只由自己的 store 消费；提问信封交给视图，审批信封走 store。会话列表行派发 `musepi-gui-open-session-side`；`ChatView` 持有面板标签，负责打开/聚焦标签并展开面板。打开当前主会话会被拒绝，因为它已经是主聊天。
- **Agent 信息表面（`session.agent`）**：`surfaces/registry.ts` 持有描述（`group:"tertiary"`、`requiresSession`、默认宽度 0.42）与 `sessionAgentTabDescriptor`，以 target/dedupeKey 按会话 id 收敛成一段会话一个标签页。`ChatView` 的胶囊按钮持有「打开或收起」规则：打开/聚焦标签页并展开收起的面板；它已是可见标签页时则收起面板。胶囊是 40px 两层药丸（28px 小球旁一列文案：第一行名称 + 角色标签，第二行状态点 + 实时状态 + 最近活动时间）并落在 52px 头部带内；竖版身份头属于标签页——`AgentAvatar` 64px 居中，名称/角色/状态/标题依次堆叠，`position: sticky` 的整幅玻璃带让下方分区从它下面滚过（`test/agent-info-head-geometry.test.ts`）。点击胶囊时小球经 `lib/view-transition.ts` 共享元素转场到那个 64px 头像：胶囊头像是旧快照，标签页头像在 CSS 里承接 `view-transition-name: agent-identity-avatar`；胶囊再点收起面板时由 `morphSurfaceBack` 反向播放。两处都经 `lib/surfaces/agent-role.ts` 读角色：`useAgentRole` 用 `{ sessionId }` 定向请求 `session.list` 的单行（不带整份工作区载荷），daemon 从转录身份推导 `agentRole`（主会话 `coder`，子代理 `subagent` 加它的定义名，顾问 `advisor`），历史行回退 `coder`，只读顾问转录则先用 app 已知的 `advisor`。`id` 驱动 `data-agent-role`，可读标签来自 i18n（`general.agentRole*`）。`ContextPanel` 为活动标签页渲染 `lib/surfaces/agent-info-pane.tsx`；面板读取 `session.thinkingInfo`（档位、auto、已解析档位、上限、真实 efforts）与实时快照（小球状态、审批、plan/goal 标志）；上下文用量与花费来自 host 计算的 `contextUsage` 会话投影（`packages/coding-agent/src/session/session-projections.ts`）——resume 快照带 baseline，之后每个改变了单元 view 的已提交事件推一帧 `projection`；输入框圆环、Context 标签页、Agent 标签页与会话信息卡读同一份 `GuiSessionState.projections` 条目，没有任何界面再轮询 `session.contextUsage`。投影采样得到的 token 与花费总量取自与 `session.contextUsage` RPC 用量块相同的日志索引（含压缩等离线记账），采样缓存除提示 revision 外还随消息追加、分支与模型切换失效——只按 revision 取键会在长回合的每个后续边界返回首步统计并把折叠累加回退到首步，使本标签页花费冻结而 `/context` 继续累计。身份、状态与小球状态来自 `lib/agent-identity.ts`，与 `ChatView` 共用，胶囊和身份头不会再各自漂移。切模型由 `ModelSelector` 自己写入——只有一处 `session.setModel` 调用——被拒绝时先把乐观的列表勾选退回 daemon 保留的旧模型再报告；成功后面板重读 `thinkingInfo`，重读失败会明说而不是留下过期数字。两处读取都有独立的「无法读取」状态与重试，不会一直停在加载中。思考写入在滑块松手后调用 `session.setThinkingLevel`，按旋钮移动顺序串行执行，先乐观移动读数，失败回滚到 daemon 上一次的答案（只有最新一次写入能回滚，迟到的旧拒绝不会覆盖更新的选择）。待批准行派发 `musepi-gui-focus-approvals`，`ChatView` 收到后把聊天里的批准卡片滚入视野并聚焦第一个动作。`ModelSelector` 的 `inline` 属性原地复用它的分组/收藏/最近/搜索，因此标签页不带第二份列表、也不复制第二个 RPC 拼写；`onSwitchError` 让标签页在列表旁显示拒绝原因。列表按预算窗口渲染（`MODEL_LIST_INITIAL_ROWS`，16 行），滚动到距末尾 `LIST_GROW_AT_PX` 以内时再补 `MODEL_LIST_GROWTH_ROWS` 行——滚动本身就是「要更多」，模型与 ladder 之间不再有「显示更多」行；新查询会重置预算。收藏/最近保持全量，因此几百个模型的目录不会在打开时挂载整表。菜单主体是左 rail + 右列表，rail 沿用参考几何：43px 宽、31px 方块，原生滚动条隐藏（`scrollbar-width: none` 加 `::-webkit-scrollbar { width: 0 }`），因为只有 `.gui-model-rail-thumb` 会动。`filter` 为 `all`/`fav`/单个 provider id，provider 分组由过滤后的行组成——收藏模型仍留在其供应商分组里（图钉是快捷入口，不是迁移）；收藏过滤只渲染收藏，最近不在供应商分组里重复。滑块按活动行自己的盒量两个轴（`offsetLeft`/`offsetTop`/`offsetWidth`/`offsetHeight`），不用带 padding 的常量：rail 的内边距、分隔线和隐藏滚动条槽都会挪动内容盒，此前写死 `left: 5px` 让滑块偏离每个图标 3px。两个滚动容器都挂 `useScrollShadow` 并带 `gui-fade-scroll`。菜单里每个圆角都是阶梯上的 token——行、rail 方块和 rail 气泡以前写死 `7px`/`8px`/`6px`，`check-radius-tokens` 会报，而行那个 7 根本不在阶梯上（layout effect 与 rail ref 两处测量，因为弹窗 portal 晚于父级 layout 挂载），切换筛选时滑动（`gui-motion-off` 下瞬切）。行名来自 rail 自绘的 tip：`railTip` 状态保存 `{ text, left, top, flip }`，首个悬停起 450ms 计时，400ms 内换到相邻图标即立刻显示，`onScroll` 与每次 `onPointerLeave`/`onBlur` 都清掉它；贴近窗口边缘时翻到图标左侧（CSS 用 `translate(-100%)` 定位，不量宽度）。`switchFilter` 用参考的数字做列表交叉转场——75ms 向离开的一侧滑出、行在透明时替换、190ms 从进入的一侧滑入，每次先 `listAnimRef.cancel()` 以免连点叠两层——减少动态效果时退回直接 `setFilter`。rail 内 ↑↓ 移动 rail 焦点并阻止冒泡，列表的 roving 高亮不跟着动。「这个分区的行是否显示」只有一个归属：`isSectionOpen(key)`——`secClosed[key] !== true`，唯一例外是左侧栏当前选中的供应商永远展开，因为选中它就是「要看它的模型」。平铺的 ↑↓ 索引和渲染出来的 `Reveal` 都读它，所以键盘遍历不会走进折叠区，而筛选中的供应商一定有行。`inline` 不渲染 rail。快捷分区（`sec.labelKey !== null`）混了多个供应商，行会传 `showProvider` 在名称下渲染 `.gui-model-opt-provider`；`.gui-model-opt:has(.gui-model-opt-provider)` 把该行抬到 42px，供应商分组仍是参考的 34px。列表在自己的盒子里绘制（`contain: paint`），过滤的是**实时** `query`（行已按窗口挂载，一次按键只是一遍过滤加最多一窗行；`useDeferredValue` 副本会让 ↑↓/Enter 读到上一个查询的列表），滚动条用主题 faint/muted 配色自绘细圆滑块而不是系统轨道，provider 行按位置做 key 让筛选改写现有节点而不是重建每个品牌 SVG。这里不挂 `useScrollShadow`/`mask-image`：它曾让每帧滚动多付约 90ms。活动会话的 `SessionComposer` 不再渲染 `ModelThinkingCapsule`；欢迎页与右侧面板的侧会话保留它——侧会话没有胶囊（`session.agent` 只寻址活动会话），因此用 `keepModelChip` 要回 chip。保留的是模型选择；思考等级仍在 Agent 标签页调整，侧会话不提供该控件。
- **头像岛 pod 层（`components/agent-island/`）**：`island-deck.tsx` 持有载体——`IslandDeck` 渲染各 pod，并用 `HeightMorph` 包住它们，morphKey 取 `pods.map(id).join(",") + openId`，因此「pod 出现」「面板展开」「面板收起」是同一个弹簧。单开状态由调用方持有（`ChatView` 的 `openIslandPod`），切会话或打开的 pod 不再成立时清空。`island-pods.tsx` 把三个 pod 构造成数据（`IslandPodModel`），无话可说时返回 `null`；审批 pod 是跳转（派发 `musepi-gui-focus-approvals`，已停靠的审批卡本来就响应这个事件），不是折叠面板。`use-session-todos.ts` 从转录推导待办板（`composer/todo-from-transcript`），经 `session.todo` 落改——不轮询，也不存第二份列表；`use-modes.ts` 不再持有待办状态。`ChatView` 只在有任务运行时按秒轮询 `session.jobs`（用于计时读数），并把 deck 静高以 `--gui-island-deck-h` 写到转录滚动容器叶子上（与 composer inset 同一条叶子写规则；`.gui-chat-column .gui-transcript` 把它加到 52px 头部内边距上）。展开的面板是浮层，不预留高度。`test/agent-island-pods.test.tsx` 钉住 pod 显隐、单开 + Esc、审批跳转，以及旧输入框 dock 已不存在。
- **右栏与浏览器边界**：`plugins/panel` 通过 `panel.shell` 持有完整右栏壳；`plugins/browser-ui` 分别持有 `panel.tab.browser` 和应用根部的 `browser.host`。daemon 入口只做声明，不导入 GUI 模块。组件编译器把 `managed-browser-host` 映射到 `window.MusePiManagedBrowserHost`，因此页面和常驻宿主共享同一 store。快捷入口使用带原生 `href` 兜底的链接。最大化只有一个所有者：应用根部的 `installPanelMaximizeController`。它匹配 `[data-panel-maximize]`，用 `flushSync` 提交 store，使按钮图标、tooltip 与 `aria-pressed` 在同一次点击内更新；在应用 maximized class 前测量停靠行矩形并记住停靠宽度，读取目标矩形前清除旧内联宽度。动效进行中再次点击会从当前可见矩形反向，而不是丢弃点击；还原回到记住的停靠宽度。面板不再渲染内部标签条，右侧面板标签由宿主标签投影而来。纯菜单模型在无活动标签或 `about:blank` 时禁用页面和设备操作，下载、历史、清数据与设置保持全局可用；系统打开额外限定 HTTP(S)。页内查找使用 webview `findInPage`，打印走 `managed-browser:print`，截图通过 `managed-browser:save-screenshot` 按下载策略保存 PNG，标注截图仍复用 `managed-browser:capture-page`；下载动作打开配置的下载目录。复制网址使用中央剪贴板桥接，原生动作失败通过渲染端 toast 反馈。
- **浏览器投影与动态 chrome**：浏览器面板项使用 `browser::<managedTabId>`，并与旧 `settings.browser` 一起在面板恢复时排除；受管宿主恢复 peer 后，由 `reconcileBrowserPanelTabs` 重建一对一投影。注册表图标、favicon 回退和忙碌/已派发 Agent badge 均来自宿主状态，不改变标签键盘行为。通用 tooltip 每次交互重新读取标题，不覆盖外部更新的新标题；最大化文案与 `aria-pressed` 都由 store 驱动，控制器与按钮不会不一致。空白页通过共享 `Segmented`/`GuiSelect` 禁用路径停用设备模拟输入，工具栏折叠/展开仍可使用。
- **受管扩展 IPC 与外部偏好**：`lib/browser-preferences.ts` 持有设置子视图和完整网址偏好，并用同一个变更事件同步已挂载的浏览器与设置页。`managed-browser-extensions.cjs` 校验解压 manifest，并在 Electron `userData/managed-browser-extensions.json` 持久化 id/名称/版本/路径/权限。`managed-browser:extensions-list` 读取受管 Session 的真实清单；`extensions-choose` 只返回候选，不加载；`extensions-install` 要求 `confirmed:true`；`extensions-remove` 按 id 卸载并只删除持久化记录。启动按记录重新加载，失败不会阻止浏览器启动，也不会伪造已安装行。`BrowserImportCard` 和 `BrowserExtensionsPanel` 仍是设置里的外部集成组件。Relay 安装/状态/操作和受管标签/Agent 状态仍归原所有者，webview 生命周期不变。
- **外部 Profile 数据组件**：设置导航事件接受 `browser:data` 和 `browser:extensions`，先选中子视图再打开浏览器设置。`browser.importChrome` 保持既有契约：默认 Chrome Profile 的 Cookie 和 LocalStorage 进入共享自动化 Chromium，而不是受管分区。
- **结构化浏览器工具结果与提示词**：既有 `browser` 工具新增 `status`、`read`、`screenshot`，不改变 `open`/`run`/`close` 或标签所有权。主进程通过 `/musepi/state` 提供真实面板/标签状态并对 URL 凭据脱敏；非 GUI 状态只使用受监督标签的已知事实。`read` 不滚动页面，读取渲染后的 DOM 文本，默认 `viewport` 和 12000 字符（2048–24000），通过 `nextCursor` 续读，文本块 id 与元素 ref 不混用。`browser.ts` 发布 `status`、`pageText`、`pageScreenshot` details；client-core 的 `browser-structured.tsx` 渲染专用卡片和折叠原始数据。静态 `prompts/tools/browser.md` 分别指导状态发现、游标续读、文本读取、元素观察和视觉截图。
- **整轮来源聚合**：`collectTurnSources` 从持久化浏览器结果读取顶层 `action`/`url`、`pageText` 和旧 operations。结构化 `read` 与旧 `observe` 标为已读，`open` 和完成的 `goto` 累计经过次数。其它操作只能更新已知页面标题，不能创建来源，因此只有截图、点击或 `status` 的调用不会生成页面。`TurnSourcesCard` 及宿主能力保持不变。
- **快照操作与回执**：`snapshots.ts` 持有 60 秒标签级元素/视觉记录，负责过滤、分页和截图到 CSS 的坐标映射。`snapshot-actions.ts` 把显式 ref/坐标操作编译到既有运行环境。`elements` 在同一观察结果上续读，`visual` 保留真实图片/视口比例，所有操作都返回 `actionReceipt`，包括过期 ref 等失败。client-core 渲染独立元素、视觉与回执卡片。
- **安全视觉输入、元素文本与面板激活**：`click_if_interactive` 只在请求点本身可交互时点击；附近候选只返回给 Agent 和用户，不触发鼠标输入，候选半径默认 48、限制为 8–128，候选坐标与距离均使用返回截图的像素。`visual_type` 聚焦视觉坐标后输入，可在输入前选中已有文本；带坐标的 `press` 先聚焦再发送按键。`page-text.ts` 对 `scope:"element"` 使用同一观察缓存的 `tab.id(n)`，只遍历该 handle 的子树并复用标准分页器。`ManagedBrowser.activatePanel` 只设置 `panelVisible` 并发布 `agentActivity`，不创建、选择或重定向标签；supervisor 与 `control` details 返回该结果，client-core 渲染候选、文本和面板状态卡片。
- **原图裁剪、路径与设备**：`visual-crop.ts` 校验返回图像素区域，并映射到保存图像的真实尺寸。`visual_crop` 在既有页面的离屏 canvas 解码原图并裁剪，返回 `sourceSnapshotId`、原始捕获时间与 PNG 字节，不创建另一份快照。`drag_path` 映射 2–500 个点、逐段插值，并在 `finally` 释放指针和修饰键。`devices.ts` 持有预设目录与校验；`set_device` 使用 `page.setViewport`，禁用时传 `null` 清除模拟，fit/fixed 缩放仅作为显示元数据。client-core 使用同一 details 渲染裁剪、目录与配置卡片。
- **历史与下载留存**：`managed-browser-records.cjs` 在 Electron Profile 中以原子写持久化校验后的记录，历史最多 200 条、下载最多 100 条，最新优先。提交的导航按标签和 URL 去重并脱敏；`will-download` 创建一条记录，`updated`/`done` 更新其状态、字节和完成时间。loopback 提供 `/musepi/history` 与 `/musepi/downloads`；coding-agent 的 `history`/`downloads` 必须读取该权威来源，不会虚构 headless 记录。client-core 使用同一记录渲染历史与下载卡片。
- **导航与条件等待**：`navigation.ts` 将 navigate/search/历史移动/reload/stop/加载状态动作编译到既有 run 环境，搜索引擎映射与地址栏一致。`wait.ts` 以 30 秒上限和 0–5000ms 稳定窗口轮询 element/text/URL 条件，返回 `waitResult { outcome, condition, lastObserved, timeoutMs }`。超时把工具结果标为错误并保留证据。client-core 使用这些 details 渲染导航与等待卡片。
- **对话框与标签控制**：`tab-worker.ts` 通过 Puppeteer 的 `page.on("dialog")` 记录待处理/已处理对话框，经 supervisor 发布，并在对话框打开时结束当前操作。存在待处理对话框时，运行清理不修改请求拦截状态，就绪元数据也避免读取会阻塞的标题。`dialog`/`dialog_respond` 复用既有运行通道；自动策略结算记录 `answerer:"auto"`。`activateTabTarget` 仅在 `switch` 时显示真实目标，`releaseManagedAgent` 清除 Electron 实时的 `agentTabId` 并分离控制而不关闭页面。client-core 使用返回给 Agent 的同一份 details 渲染对话框与控制卡片。
- **文件工作区插件边界**：`plugins/file-workspace/index.ts` 注册 `panel.tab.files`；`page.tsx` 把通用面板插槽适配到现有 `FilePane`。`ContextPanel` 为持久化的 `files` surface 挂载编译后的组件，不保留静态备用实现。`RightRail`、新建标签菜单和 `ChatView` 外部打开路径都检查该槽位，因此停用插件会移除所有文件入口，已打开标签仍可关闭。宿主拥有 `filePreviewBuffers`、dirty 关闭守卫、外部定位请求和编辑历史；插件只拥有文件树、编辑器、查看器和引用 UI。历史导航把 `EditorLocation` 返回插件适配器，再由适配器调用插件图的 `revealEditorLocation`，避免宿主包与插件包分别维护草稿或定位队列。
- **HTML 预览资源边界**：页面预览／源码切换只显示一个全宽表面，编辑器以原生 `hidden` 属性保留挂载。`srcdoc` 使用 opaque sandbox，仅注入 `<base href="file://…">` 不能授权本地子资源。相对样式表按 HTML 文件路径解析，经 `fs.read` 读取并内联；读取失败保留原链接。TypeScript／JSX 模块页面显示构建提示，不再无说明空白。预览控件使用 `settings.filePreview`，不再误用音效的 `companion.preview`「试听」。
- **文件预览与编辑器交互**（`plugins/file-workspace/FilePane.tsx`，2026-08-06）：文件树支持**目录折叠**(点目录行 toggle,caret 旋转)、**点击文件预览**(内嵌右栏)、**右键菜单**(打开预览/在应用中打开/复制路径/刷新,复用 ContextMenu 组件)。预览分类经 `fs.readBytes`(base64+mime+size,8MiB 默认 cap/32MiB 硬 cap)读取:文本(TEXT_EXT + 前 4KB 无 NUL 判定)、图片(Blob URL + `<img>`)、下述内嵌 PDF 阅读器,其他二进制交给系统程序。**坑**:workspace.tree 的 entry.path 是**相对会话 cwd**,而 fs.readBytes 按 **daemon cwd** 解析——FilePane 必须显式拼接 `${cwd}/${entry.path}`;复制路径同样使用绝对路径。预览 blob URL 在 preview 变化时 revoke 防泄漏。
- **peer 文件面板预览**（`packages/client-core/src/components/panels/FilePanel.tsx`，2026-11-15）：手机与浏览器面板按 mime 经 `fs.readBytes` 预览——文本（前 256 KB，截断会说明）、图片、音频与视频走 object URL，其余二进制给出下载。刻意不用 `fs.read`：daemon 对它的回答是 UTF-8 文本，协作宿主回答的是字节，按任一边写的预览在另一条传输上必然失效。树路径统一为工作区相对路径，所有写操作都带 `cwd` + 相对路径——协作宿主拒绝绝对路径，daemon 则相对该 cwd 解析。object URL 在切换选择时释放。
- **PDF 阅读器**(`FilePdfPreview.tsx`、`PdfToolbar.tsx`、`build-embedpdf.mjs`):EmbedPDF 2.15.1 在 Worker 中运行 PDFium。`build:embedpdf` 把 WASM 和本地拉丁／简体中文 Noto 回退字体复制到 `dist/embedpdf`;渲染端 CSP 只在 `script-src` 增加 `'wasm-unsafe-eval'`,不允许 JavaScript `eval`。`Scroller` 只挂载可见页范围,不为整份文档保留所有页面图像;缩略图、缩放、旋转和全文搜索分别使用对应的 EmbedPDF 插件。工具栏按最后一个可见控件的实际边界测量溢出,把放不下的尾部命令收进锚定的「更多操作」菜单,同时保留页码和核心缩放控件。自定义 `PdfViewport` 通过 `useViewportRef()` 和 `ViewportElementContext` 提供真实视口；`PdfViewportMetrics` 始终挂载在 `useIsViewportGated()` 页面门锁之外，通过 `useViewportElement()` 读取视口，并在 `useLayoutEffect` 中同步发布尺寸。尺寸就绪后对每个文档执行一次 `requestZoom(ZoomMode.Automatic)` 初始化，避免文档加载早于非零视口尺寸时首页一直被锁定。引擎与文档加载共用 `usePdfLoadTimeout()`，可见超时均为 30 秒；重试通过新的 attempt key 重挂整个引擎，不复用已结束的加载任务。关闭阅读器会卸载引擎并终止其 Worker。Electron 验收覆盖真实有效、损坏和加密 PDF，以及重试、恢复和 Worker 清理；聚焦组件测试使用有界测试时限覆盖超时状态和重挂重置，不注入 Worker 或网络故障。PDF 选区在 `PdfQuoteAnchor` 中发布从 1 开始的起止页码、字符索引和每页格式化矩形几何；点击引用直接恢复起始页和原选区，失败时显示提示再使用规范化文本搜索。输入框按文件、会话和网页来源聚合计数芯片，完整引用在锚定弹层中查看、展开或移除，PDF 引用显示页码范围。共享 `SelectionToolbar` 监听展开后的宽度并水平内移,在窗口边缘保留 8px。高亮只存在应用层,绝不写回 PDF。
- **内嵌文本编辑器 + office 预览**(FilePane.tsx,2026-09-16):预览面板对文本文件可编辑了。`openPreview` 的文本解码分支把已解码源码存进 `PreviewState.raw`(仅当 `size <= EDIT_MAX_BYTES` = 2 MiB——更大文件保持只读),文本直接进入 `FileEditor`(Monaco,支持语法高亮、行号、折叠、两空格缩进和明暗主题跟随)，不再有预览到编辑的切换。纯文件树标签直接消费首个文件；`ContextPanel` 按面板标签 id 为每个 `FilePane` 设置 key，因此在文件树与文件标签之间切换不会残留上一个标签的预览状态。文件页可展开非模态树，后续选择通过 `ContextPanel` 把 `{newTab:true}` 转成 `panelTabs.open` 的 `forceNew`，因此保留原文件；选择当前文件不执行任何操作。`buildTree()` 先按 `entry.path` 去重，父目录缺失的后代保持隐藏；显式 `browseRoot` 的直接子项仍作为根节点。文件读取请求 RPC 允许的完整 32 MiB 查看上限；可编辑文本仍使用独立的 2 MiB 上限。路径目录层级使用 `FileDirectoryMenu`、`workspace.tree`（`maxDepth:1`）、`useFloatingMenu` 和 `FadeScroll`；可搜索的非模态菜单锚定到对应路径段，目录在菜单内继续导航，文件在新标签中打开。HTML 把当前 `edit.text` 实时渲染在 Monaco 旁，并可切到只看源码。Markdown 默认使用 `FileMarkdownEditor`（Crepe）提供带顶部格式工具栏的单栏可视化编辑界面；`installMarkdownToolbarOverflow()` 保持单行，只隐藏溢出的尾部命令，并把「更多操作」的激活转发给 Crepe 原控件。切换源码时以全宽 Monaco 替换可视化界面。离开可视化模式前，FilePane 通过 `FileMarkdownEditorHandle.getMarkdown()` 同步实际修改，但不会把未修改文档重新序列化后覆盖原始源码；卸载时也会补偿同步实际修改。YAML Front Matter 会显示提示和立即查看源码的操作，Crepe 初始化失败也会切到源码。FilePane 通过宿主注入的草稿存储协调磁盘读写；Crepe 只拥有文档视图和 DOM 资源。图片代理只修改 DOM URL，不改写 Markdown 源文本；图片上传明确不支持。README 风格的原始 HTML（`<p align="center">`、`<img>`、徽章链接）由 `markdown-html.ts` 的白名单节点视图渲染：居中块、图片和可点击链接替代标签文本，相对图片路径按文件所在目录走同一套 data URL 桥，脚本、事件处理器和不安全 URL 会被丢弃，节点源码仍原样序列化，保存不会把 HTML 改写成 Markdown。Markdown 的 `markdown-docx.ts` 使用共享 marked lexer 和按需加载的 docx-js，从当前缓冲区导出标题、行内格式、列表、代码、表格、引用和安全外链，包括未保存修改。Monaco 选区直接供 `SelectionToolbar` 执行引用、询问、复制、新建会话和添加笔记；只读预览保留 DOM 选区捕获。`FileCodeEditor` 动态加载 Monaco,只拥有 model/view 生命周期;`FilePane` 仍是文本权威。Monaco 的修改流入 `edit.text`;React 不把任何值回写到已挂载的 model,因此光标、选区、撤销历史和 IME 组合输入不会重置;切换到其他路径时重挂编辑器并创建新文档。初始 CRLF 和末尾换行保持不变。Ctrl/Cmd+S 保存当前 model 快照。Escape 只关闭 Monaco 自身的悬浮提示、补全或诊断浮层；退出编辑使用 FilePane 的显式退出控件。开发环境由 Vite 解析 ESM worker;生产环境把 Monaco 的五个预构建 worker 复制到 `dist/monaco-workers`,因为 Bun 会保留基于包路径的 worker URL,而不会生成对应产物。**语言智能**：`monaco-lsp.ts` 按语言注册带引用计数的悬浮、补全、定义、实现、类型定义和引用 provider，并按 model URI 路由。daemon 的 `EditorService` 暴露 `editor.sync`/`editor.saved`/`editor.hover`/`editor.completion`/`editor.definition`/`editor.implementation`/`editor.typeDefinition`/`editor.references`，复用 `lsp/client.ts`，因此编辑器与 Agent LSP 工具共享服务器进程和文档版本。服务器缺失、禁用或失败时返回不可用的软结果、清除 daemon 拥有的标记，并保留基础编辑能力。客户端声明不支持 snippet，因此忽略 snippet 补全。通过顶层 `monaco.typescript` 禁用内置 TypeScript／JavaScript 的补全、定义和引用 provider，让 daemon 成为这三项能力的单一来源；内置诊断和悬浮提示保持启用。**编辑位置历史**：`ContextPanel` 持有按工作区隔离的运行时历史，并在 cwd 变化时清空；`editor-navigation.ts` 负责有上限的纯状态转换、当前位置更新和前进历史截断。`monaco-lsp.ts` 上报每次定义跳转的源位置和目标位置，并通过共用的 `revealEditorLocation()` 立即恢复位置，或把位置排队到目标 model 挂载后。后退／前进会把标签中的绝对路径和 cwd 相对路径解析为同一绝对路径，Windows 下按大小写不敏感比较；优先复用已有文件标签，标签已关闭时才重新打开。外部 `musepi-open-file` 请求可携带正整数 `line`/`column` 与 `pin:true`；ContextPanel 按请求打开固定标签，FilePane 等待匹配路径的编辑缓冲就绪后，才对每个 nonce 定位一次。Markdown 可视化目标先同步真实草稿并切换到源码模式，下一次 effect 再定位 Monaco，不丢弃未保存文本。**保存**走既有 `fs.write`：`filePreviewWorkspacePath` 把预览绝对路径转成 cwd 相对的斜杠路径，覆盖 Windows 盘符大小写和 UNC 根路径。软结果 `{error}`/`ok:false` 会显示错误并保留未保存状态；只有磁盘写入成功后才发送 `editor.saved`。**dirty 状态镜像到面板 tab**:`onDirty(path, dirty)` → ContextPanel 解析 `panelTabId({surface:"files", target})` → `panelTabs.setDirty`,驱动 tab 条圆点并门控关闭(✕/右键关闭/关闭其他/关闭全部 都逐个确认 dirty tab;「关闭全部」保留用户拒绝的)。`PanelTab.dirty` 只在运行时存在——`serializePanelTabs` 从不持久化,恢复的布局是干净的。**离开守卫**:切换预览(树点击、tab 激活、外部 reveal)前确认丢弃;`activeFile` 效果在守卫被拒时**回滚 `lastLoadedRef`**,被拒绝的 tab 之后仍可激活。**缓冲缓存**：注入的宿主 `filePreviewBuffers` 以绝对路径为键，跨 tab 切换和插件卸载保留，否则未保存的编辑缓冲会被重置成磁盘内容；保存后删除条目。**新建文件流**:以前新建文件会弹「GUI 无内置编辑器」——现在直接打开进编辑器。**Office 编辑与结构化引用**（`FileOfficePreview.tsx` + `office-documents.ts`）：`.docx` 通过 docx-preview 渲染并保留内嵌媒体。只有完整文本位于一个 `w:t` 且不含 drawing 或 object 的段落可编辑；保存只修改 `word/document.xml` 中这些文本节点，保留其他 OOXML 包部件。`.pptx` 明确是文本形状版式预览，不是完整的 PowerPoint 渲染器；只有包含一个 `a:t` 的形状可编辑，保存保留媒体和其他包部件。`.xlsx` 使用 SheetJS 提供工作表和单元格编辑。公式单元格只读；超过 1000 行，或含图表、drawing、批注、外部链接、透视部件或 VBA 的工作簿只读。Office 草稿序列化后进入与文本相同的宿主 `{text,saved}` 缓存，因此标签切换、未保存圆点、关闭确认、顶部保存和 Ctrl/Cmd+S 共用现有生命周期。保存把所得二进制编码为 base64，经 `fs.write` 写入；写入失败或结构不安全时保留未保存状态。选区发布 `OfficeQuoteAnchor`：Word 段落 id、工作簿工作表与单元格范围，或演示文稿页码与形状 id。激活历史引用会重新打开文件、恢复目标表面和选区，并在输入框聚合引用卡片中显示紧凑位置。旧版 `.xls` 和其他非 OOXML 格式保留既有只读预览或系统应用回退。旧 SheetJS 表格路径仍在本地构建转义 HTML，因为 `sheet_to_html` 不转义值；没有任何非空单元格的退化工作簿回退到 `openWith`。旧版 `.doc` 仍使用系统默认应用。
- **定义／引用速览的 model 桥接**：Monaco 原生 `editor.action.peekDefinition` 和 `editor.action.referenceSearch.trigger` 复用已注册的 provider 并展示多个结果，但其 model resolver 不会从磁盘读取文件。Alt+F12／Ctrl/Cmd+Shift+F10 或 Shift+F12 触发原生命令前，`prepareMonacoDefinitionPeek()` 或 `prepareMonacoReferencesPeek()` 先调用 `editor.definition` 或 `editor.references`，再经 FilePane 的有界 `fs.readBytes` 加载器为每个缺失的文件创建 model。引用速览传递原生的 `includeDeclaration:true` 过滤条件。加载期间源编辑器光标必须保持不变。FilePane 拥有 2 MiB 读取上限、按路径保存的草稿、`fs.write` 和保存后的 `editor.saved`；速览修改以 `{path,text,saved}` 写入同一个未保存缓存。保存只推进 saved 基线，因此后续输入仍保持 dirty。正式打开文件时，`createFileEditorModel()` 复用同一 URI，`adoptMonacoPeekModel()` 转移 model 生命周期所有权，避免磁盘旧文本覆盖草稿，也避免速览清理释放已接管的 model。内嵌编辑器获得焦点时，Ctrl/Cmd+S 保存其 model 且不切换当前文件标签；Escape 和 F12 分别保留原生关闭和记录历史的跳转行为。限定作用域的 CSS 提供共享玻璃材质并覆盖 Monaco 内联的头部／主体颜色，不改变结果列表的几何尺寸。
- **跨文件符号重命名**：`EditorService` 新增 `editor.rename`，请求前同步当前内存文档，拒绝空白名称并返回原始 LSP `WorkspaceEdit`。`monaco-lsp.ts` 注册 Monaco 原生重命名 provider 和 F2 输入框，并禁用重复的内置 TypeScript／JavaScript 重命名 provider。`toMonacoRenameEdit()` 同时接受 `changes` 和 `documentChanges`；资源操作和损坏结构在修改任何 model 前整次拒绝。`prepareMonacoRenameTargets()` 先加载全部目标 model。应用编辑后，每个受影响文件都发布到同一草稿缓存，分别保留未保存状态并独立保存；文件自身执行保存前不写入磁盘。`filePreviewBufferKey()` 在缓存读取、发布和确认丢弃时统一斜杠方向并忽略 Windows 盘符大小写，避免不同路径写法恢复磁盘旧文本。原生 `.rename-box` 使用共享玻璃材质，宽高按内容自适应，不继承编辑器的全高规则。
- **Monaco 工作区差异**(`git-panel.tsx` + `MonacoDiffEditor.tsx`):`git.diff {path, cwd, content: true}` 保留有长度上限的已暂存／未暂存补丁,并可增加 `stagedContent`/`unstagedContent`。已暂存内容读取 `HEAD:path` → `:path`;未暂存内容读取 `:path` → 工作区;未跟踪文件读取空原文 → 工作区。blob 读取使用共享的异步 `utils/git.ts` `readBlob()`。仓库外路径返回 `contentError`。任一侧读取失败、含 NUL 或超过 2 MiB 时不返回内容对,因此 `DiffBlock` 仍是降级视图。Monaco 沿用现有 `musepi-gui-chat-difflayout` 偏好,折叠长段未修改区域,并提供上一处／下一处导航。每个编辑器拥有并释放自己的两个 model。`DiffPane` 中的请求序号防止迟到响应填入新选中或已折叠的文件。
- **内嵌浏览器（已退役）**：最初的 ContextPanel BrowserPane 是第二套、更弱的浏览器：Electron `<webview>` 加 web 构建的 iframe 回退，自带地址栏、历史栈、视口预设，以及注入 `BROWSER_INSPECT_SCRIPT` 把「网页元素 <tag>：text + 选择器」追加到草稿的元素选取。它已连同 `lib/browser-scripts.ts` 一起删除；内置 `browser-ui` 插件的 `panel.tab.browser`（`ManagedBrowserPane`）是唯一的浏览器表面，挂不上时显示「插件已停用」而不是回退面板。当初塑造它的三家对照仍然成立：bitfun = Tauri 原生 webview eval 注入 + context pill；openchamber = Electron webview + 截图高亮附件；craft-agents = BrowserView+CDP、agent 驱动 ref 点击、无用户点选 UI——musepi 采用 bitfun/openchamber 的用户点选模式，现在这套模式落在受管面板里。下面的测试教训对任何 `<webview>` 工作仍然适用：CDP `dispatchKeyEvent` Enter 不带 text 时不触发表单 implicit submission（用 `form.dispatchEvent(new Event("submit",{bubbles:true,cancelable:true}))`）；React 受控输入需要 native setter 加 input/change 事件；webview 是独立的 CDP target。
- **提交对话框**:textarea(⌘⏎ 提交)+ **19 个内置 gitmoji**(carloscuesta/gitmoji 子集,离线可用——openchamber fetch remote JSON 7d 缓存,musepi 选择内置)+ 身份(`git.commit` 用 `-c user.name/email` **注入不落 repo config**——openchamber 写 local config,musepi 桌面设置不该静默改用户仓库;身份来自设置 Git tab 默认身份)。
- **树形视图**:按首个路径段分组(`changesTree` 简化版),目录行可折叠。
- **daemon cwd 语义**(2026-08-06 修复):git RPC 原作用于 `#host.cwd()` = **daemon 启动目录**(非会话 cwd)——git 视图显示的是 daemon 所在仓库,切换项目会话不改变它(既有设计)**——已修复**:5 个 git RPC(log/diff/status/stage/unstage/commit)接受 `params.cwd`,优先 `path.resolve(params.cwd)`,空则 fallback `#host.cwd()`;GUI 的 GitLogPane/DiffPane 传 `snap.state.cwd`(会话权威 cwd,与 FilePane/NotesPane 同源),load 的 useCallback 依赖补上 `cwd`。**E2E 验证**(隔离 daemon cwd=/tmp/git3 + /tmp/gitrepo):无 cwd → `not a git repository`(不再误读 daemon 仓库);status 显示 a.txt M/c.txt ??;`ignored:true` → x.log;stage a.txt+c.txt → staged 2;commit `-c user.name/email` → 身份注入成功且 **repo config 未被写**(git config user.name 仍 Test User);unstage/diff/log 正常;daemon cwd 零泄漏。**tsgo 幻影错误教训**:tsgo 增量缓存可能拿旧源文件做类型检查(354 行 `"completed"` 报成 `"done"` 无重叠)——遇到不可能的错误先 `rm -rf node_modules/.cache/tsgo` 重跑。
- **Git 偏好设置**(设置页 Git tab):更改视图 radio/gitmoji 开关/显示 Gitignored 开关——localStorage `musepi-gui-git-view`/`musepi-gui-gitmoji`/`musepi-gui-git-show-ignored`,与 DiffPane 同 key 联动。

## Shell 精简可观测性

- `executeBash` 为真实 native 精简暴露 `details.minimization {filter,inputBytes,outputBytes,artifactId?}`，并向 `shell-minimizer-savings.jsonl` 只追加时间戳、过滤器和字节数。`settings.shellMinimizerStats` 返回聚合字节与加权压缩率，不估算 token，也不保留命令文本、cwd 或输出。设置 → Shell 通过同一 RPC 展示摘要和原生 `<progress>`，并通过共享 schema 暴露全部高级精简设置。
- `ToolRenderHost.openArtifact?(id)` 是可选能力。Bash 渲染器兼容旧结果并保留数字 artifact id，但只有 artifact 与该能力同时存在时才显示「查看原始输出」。桌面端将其绑定到当前会话，并通过 `DialogFrame` 常驻挂载 `SessionArtifactPreviewDialog`；切换会话会关闭旧预览。
- `session.artifactRead {sessionId,id}` 只接受数字 id，并通过该会话的 `SessionManager` 解析。返回 `{text,truncated,totalBytes}`，预览上限 8 MiB，绝不暴露后端路径。会话或 artifact 缺失、id 非法都会明确失败。PTY 与客户端终端执行仍不经过 minimizer。

## 4. 会话设置与清理(算法)

- **会话默认值组** = 默认模型(`ModelSelector` 无 sessionId → `models.listAvailable`,写 `musepi-gui-default-model`——WelcomeComposer 读同 key)+ 默认思考等级(segmented,`musepi-gui-default-thinking`)+ 自动标题(`musepi-gui-autotitle`)+ 显示删除对话框(`musepi-gui-confirm-delete`)。
- **一个触发、一个菜单、ladder 在内**(ModelThinkingCapsule + `ThinkingSection`):composer/欢迎页胶囊是一个按钮(品牌图标 + 模型名 + 等级读数);思考 ladder 坐在模型菜单底部,和头像岛面板同一条 `LadderSlider`,数据来自 `models.detail`(欢迎页)或 `session.thinkingInfo`(会话)——ladder 为空则不渲染,模型 id 未解析时保留按轮 `auto` 分类作为最后一档。`BotChoicePicker` 的列表不再内嵌 ladder（W435）：设置对话框与右侧管理面板都在模型字段下方的面板上渲染 `BotThinkingRow`（用 `useModelLadder`，即 DS Bot 内联模型菜单给滑块的座位），因为 bot 的等级属于它的 `provider/id:level` 选择器（`bot-model-level.ts` 负责拆分/合并，后缀白名单与 daemon 的 `splitThinkingSuffix` 一致）；本地引擎绑定把档位保存在身份单独的 `effort` 字段：`useModelLadder` 用 `local:<engine>[/<model>]` 选择器请求 `models.detail`（LocalAgentsService 懒探测引擎 ACP 会话配置选项并缓存；不提供 ACP effort 选项的原生驱动返回空阶梯并隐藏该行），本地阶梯显示「引擎默认」档与引擎真实 efforts、不伪造 `auto`；ACP 驱动按先模型后档位写入会话配置选项，保存的 `effort` 变更会推送给已运行会话（`setEffort`），否则驱动下次启动时读取新值。面板里的 ladder 提交是串行的(`session.setThinkingLevel`),bot 字段上是一次写入(每次选择一个 `bot.upsert`)。锚点仍走 `useFloatingMenu`,胶囊只保留触发器与容器查询收缩。设置对话框与右侧管理面板共用引擎切换确认说明（`engineSwitchNotes`）：只有 `local:` 目标才出现本地告警，模型行如实写明目标——本地为「引擎名 · 模型 id 或引擎默认」（保留斜杠，可带档位文案），内置为所选内置模型选择器。本地模型枚举使用独立的 256 KB 输出上限与按引擎计时的有限预算；`models` 命令失败或为空时回退读取 ACP 会话的模型配置选项，缓存中受支持行没有模型时选择器会自动重探一次。
- **会话保留组** = 启用自动清理(`musepi-gui-autoclean`)+ 保留时长 stepper 1-365 天(`musepi-gui-autoclean-days`,默认 30,关闭时行 `gui-settings-row--disabled` 降透明+pointer-events:none)+ 过期动作归档/删除(`musepi-gui-autoclean-action`)+ 手动清理(`gui-btn` + 「当前可清理:{0}」)。
- **动作语义**:归档 = `session.close`(live 会话转 daemon 快照;**SDK 文件会话 close 报错被吞**——daemon 刻意不碰 workspace 文件);删除 = `session.delete`(**2026-08-11 起永久删除**:journal 文件 + materialized.db 物化行 + SDK transcript 主文件(`<sessionsDir>/<project>/<timestamp>_<sid>.jsonl`)+ 同名 artifacts 目录——修复前只删 journal/db 行,jsonl 残留导致 `listAllSessions()` 文件扫描重新列出、历史列表"复活"已删会话)。**已知语义**:`knownSessions` 的 `listAllSessions()` 有 10s TTL 缓存(`#historyCache`)——删除后列表最多延迟 10s 刷新;`session.list` 也可能显示"已删但缓存未过期"的会话,非 bug。**实现坑**:删除 transcript 用 `Bun.Glob.scanSync()` 返回**相对路径**,必须 `path.join(sessionsRoot, f)` 再 unlink/rm——裸相对路径按 daemon cwd 解析 → ENOENT 抛错中断循环。
- **删除确认统一在 `deleteSession`**(`useConfirm()` 弹窗,Escape/backdrop/取消/确定都可关;GuiHeader 与 SessionSidebar 不再自弹——避免双弹;开关关=直删)。

## 4a. 移动端远程访问

- `RemoteAccessDialog` 沿用现有 `remote-access.*` 和 `channels.*` RPC 契约。共享范围由打开它的入口绑定（`initialScope`：会话菜单分享该会话，左栏环境入口分享工作区），面板内没有范围切换；工作区分享启动时不带 `sessionId`，会话分享始终携带当前会话。网络方式逐项来自 `collab.exposures`；条目不可用时按其 probe 返回的 `install` 渲染逐平台命令与文档链接，指南经 `openExternalUrl` 打开——渲染器不安装可执行文件。打开对话框会先清空上一次的状态与链接，避免面板关闭期间结束的分享闪出旧二维码。
- 渠道启动、配置、停止和解绑共用按 kind 区分的忙碌守卫。切换渠道 kind 会重置配置草稿，保存失败则保留草稿；列表请求失败提供重试，不显示为空配置状态。聚焦组件测试覆盖入口绑定的作用域与 start 载荷、安装指引、`lastEnd`/degraded 分享、仅局域网配对码、列表失败和凭据常驻标签。
- 共享 `Segmented` 根据标签固有宽度及 padding、图标和间距计算 `--seg-min`，不再使用分段被拉伸后的 `clientWidth`。flex 空闲空间不会推高最小宽度并阻止控件随父列收窄。回归测试使用实际只需 52px、却被拉伸到 156px 的分段；桌面浏览器套件同时验证等宽分段、标签不裁切和滑块几何。
- `RemoteAccessDisclaimerDialog` 在远程控制和实例管理之间共用一份版本化同意记录（`musepi-gui-remote-access-consent = "1"`）。`requestRemoteAccess` 先保留目标打开动作，同意后才调用一次；关闭会清除该动作且不允许进入，同意后记录当前版本。`InstanceButton` 把自己的实例管理打开动作传入同一门禁，因此顶栏胶囊与侧栏底栏后备入口行为一致。缺失、旧版本和非法值均不视为同意。测试覆盖存储、首用同意/拒绝和同意后查看行为。
- 对话框每个状态只有一个决定：底栏承载该状态唯一决定性动作，缺失的前置工具折叠在需要它的选项下，未运行的渠道显示「未连接」。几何见 `docs/gui/dialogs.md` §4；测试：`test/remote-access-dialog.test.tsx`、`test/remote-access-geometry.test.tsx`。

## 5. 伙伴实现细节（pet.html + bubbles.html）

- **窗口归属**：`pet.html` 是透明窗口，包含 sprite 和唯一的气泡模式／数量控件。经典样式使用 320×290；胶囊样式恢复上次持久化尺寸。`bubbles.html` → `src/bubbles-main.tsx` → `src/companion-bubbles.tsx` 在独立的透明内容定尺窗口中承载会话卡片、审批通知和 AskCard 提问。渲染器通过 `setBubblesContentSize`/`bubbles-set-content-size` 报告布局尺寸，通过 `setBubblesVisible`/`bubbles-set-visible` 报告是否有内容，通过 `setBubblesHitbox`/`bubbles-set-hitbox` 报告交互区域。`layoutBubblesWindow()` 将气泡窗口水平居中于 sprite，把底边放在 sprite 上方 8px，限制在工作区内，并跟随宠物移动。工作区顶部放不下时，卡片改停在伙伴下方。无内容时隐藏窗口。隐藏会等到伙伴溶解结束再收起气泡。原单击交互面板和 `pet-set-panel`/`pet-set-content-size` 通道均不存在。
- **显示/隐藏是过渡而非硬切**（2026-11-05）：`setPetVisible(false)` 先发 `pet:animating-out`，只把 `petWindow.hide()`（连同点击穿透轮询与置顶看门狗的停止）推迟 `PET_HIDE_DELAY_MS`（280ms），让球体先碎成粒子；`petVisible` 与审批热键立即生效；气泡等到 `hidePetWindow` 隐藏伙伴后才收起。延迟内再次 `setPetVisible(true)` 会清除定时器并保留窗口。定时器在 `closed` 与 `before-quit` 中清除。每次显示都发 `pet:showing`（渲染器仍在加载时跳过——挂载本身会播放入场）。渲染器用 `.pet-window[data-pet-transition]`（`enter` 420ms、`leave` 280ms）驱动叠在 sprite 框上的 `ThinkingOrb` 层；该层 `pointer-events: none` 且位于 `.pet-window__pet` 内，上报的命中区不会移动。渲染器通过 `pet-reduced-motion` 上报「减少动态效果」，此时主进程立即隐藏，样式表同时去掉粒子与缩放。过渡只属于内置球体——Petdex 精灵图保持瞬时切换。启动页在开机时运行同一个粒子光球，就绪后在 `SPLASH_HANDOFF_MS`（300ms）内交叉淡入 `BrandOrb`；`useSplashDismiss` 让启动页层在就绪门放行后正好多停留这么久。
- **通知优先级与关闭记忆**：`buildSessionCards()` 根据会话更新时间和消息数生成 `activityKey`。`companion-bubbles.tsx` 记录已通知的活动版本和请求 id，让每个新完成／出错活动或可操作请求只置顶一次，并且只在新活动到达时离开计数状态。渲染时按 React key 把对应项移到首位，重复轮询快照不会再次抢顶。关闭映射保留当前活动版本或请求 id；版本变化只解除该会话的抑制。完成会话卡片的 ✓ 调用 `petMarkRead(sessionId)`，由主窗口清理实时提醒、侧栏和桌宠角标共享的未读集合，再移除卡片。单卡 ×、停止和清除全部只更新本地气泡状态，不标记已读；只有显式批准／拒绝操作可以决定请求。
- **宠物窗口拖拽与持久化**：`pet-drag-client` 在每次拖拽开始时锚定光标和窗口，后续位置只由光标位移推导，不在拖拽中回读位置形成反馈环。渲染器的指针移动与 sprite／hitbox 回报均按 RAF 合并。`ResizeObserver`、`MutationObserver` 和动画／过渡生命周期事件会触发矩形回报；sprite 动画运行期间逐帧持续回报，避免原生 hitbox 和气泡锚点停留在动画前位置。持久化位置使用 `{x,y,w,h,dock}`，恢复前按显示器工作区校验。全局审批热键 `Ctrl/Cmd+Shift+Y/N` 仅在有待审批项且宠物可见时注册；`pet:approval-resolved` 移除已处理的气泡。连续 60 秒空闲后，sprite 调暗并显示「z z z」；任何手势或 mood 变化都会唤醒。

- **Petdex 市场内嵌搜索/预览/安装**(2026-08-06):设置「伙伴」section 底部常驻 **PetMarket**(搜索框 + 结果网格 + 安装)。**数据源逆向**:petdex.dev 是 Next.js 站,CORS 全拒(renderer fetch 必失败)→ 全部走主进程 IPC——`pet-search`(net.fetch `https://petdex.dev/api/pets/search?q=&limit=24&includeMeta=0`,参数集从 JS chunk 逆向:q/kinds/vibes/colors/batches/sort/cursor/limit/includeMeta;响应 pets[]:slug/displayName/description/spritesheetPath/zipUrl/soundUrl/featured/kind/vibes)+ `pet-install-url`(下载 zip → 复用 importPetdexFromZip 解压路径 → dataURL 返回)。**预览**:`<img src=远程 spritesheet>` 是 CORS `*`(assets.petdex.dev 有 ACAO 头——canvas 可读)→ PetMarketCard 里 Image decode → measurePetdex → SpriteSheetArt 动画;远程测量是异步的(24 卡并行 ~2-5s),meta 未就绪显示 spinner。**安装**:点按钮 → 下载+解压 → measure → savePetdex + 自动选中(pickPet)。**细节**:主进程用 net.fetch 非全局 fetch(走系统代理);zipUrl 校验 `^https://assets\.petdex\.dev/`;搜索 debounce 350ms(清空即时)+ seq guard 防乱序。**同时移除内置 bitfun**(BUILTIN_SPRITE_PRESETS 条目 + public/pets/bitfun.webp,预设 10→9)。
**市场预览尺寸**(2026-08-06 二修):SpriteSheetArt 归一化后渲染 ~97px 宽,64px thumb 里被 overflow 裁切(看起来"放大局部")→ 每卡按 `fit = 56/(frameW × 100/contentH)` 算 scale 传入(56 = thumb 64 − 8px 内边距),**完整显示、不裁切**(帧比例不同所以 per-pack 计算,不能固定系数)。**已安装网格 + Reveal**:`{expanded && …}` 条件渲染改为 `<Reveal open={expanded}>`(useCollapse 240ms + 160ms 淡入,关闭态 aria-hidden+inert、节点保持挂载——与设置其他条件区块同动效语言);市场区常驻不折叠。**spinner 命名坑**:`.gui-pet-market-card__loading` 曾引用不存在的 `@keyframes gui-flow-spinner`(实际叫 `gui-flow-spin`)——远程测量 2-5s 窗口里环是静态的,改后正常旋转。
- **帧循环必须跳过空列**(2026-08-06 闪烁根因):BitFun 的 sheet 行 = N 个有效帧 + 透明填充列——rest/waiting/working/analyzing 行只有 6 帧有效(cols 6-7 全透明),hover/dragging/error 行 8 帧;panda-pix 例外全 8。`steps(7)` 会把空列实打实渲染 343ms/周期——宠物每 2.4s 消失一次("一直在闪烁")。正确公式 = 行有效帧数 N:`steps(N)` + `--gui-petdex-cycle-end: -(N×帧宽)px`(与 BitFun `steps(6)+85.714%` 数学等价,终点列只出现在 t=100% 的不可见瞬间)。有效帧数来源:内置 pet 走 `PETDEX_ROW_FRAMES_DEFAULT=[6,8,8,8,8,8,6,6,6]`(panda-pix 显式全 8),导入包在 import 时用 `measurePetdexRows()` 扫 alpha(<1% 不透明视为空)存进 `PetdexPackage.rows`。旧存包无 rows → 回退默认。**"列 md5 不同 = 8 个独立帧"是错误结论**——空帧的 md5 也与其他列不同。
- **显式状态图集契约**：`electron/pet-package.cjs` 是 ZIP／目录导入共用的清单读取器。它接受 `name`／`displayName` 和 `spritesheet`／`spritesheetPath`，要求精灵图 realpath 留在包内，校验正数图集几何和命名状态，把 `idle_random_*` 与自定义状态默认设为不循环；无效图集会被拒绝，不按 Petdex 重新解释。渲染器用解码图片尺寸核对 `frameWidth×columns` 和 `frameHeight×rows`，按声明的帧数／fps 播放，不重新扫描帧数，只测 rest 内容高度用于尺寸归一。`resolveSpriteAnimation()` 把现有 mood 轴映射到标准状态，并以 `idle` 兜底；拖拽直接选择 `running_left/right`。`pet-main.tsx` 只在平静空闲时调度包内空闲动作和双击自定义动作。`gui-petdex-cycle` 的有限 `animationend` 清除动作或重新安排空闲调度，无关 transform 动画事件不会误触发完成。切换包 id 会清理待播动作。`spriteBubbleTheme()` 只接受三个六位 hex 且 WCAG 对比度 ≥4.5:1 的配色。随后 `companion-bubbles.tsx` 把 `--color-text`、`--pet-package-bubble-bg`、`--pet-package-bubble-border` 限定在气泡栈上；无效主题不写任何变量，错误／问题语义规则仍然优先。
- **拖拽方向翻转 + hover 冻结**(2026-08-06):拖拽行帧是**固定方向走路循环**(BitFun 原版也无翻转——往右拖会"倒着跑")→ pet-main.tsx 跟踪 `ddx = e.clientX - s.lastX` 增量方向,`flip = ddx > 0`(帧本为往左跑,只镜像右移),翻转放**独立 wrapper** `.pet-window__pet-flip--mirror { transform: scaleX(-1) }`(transform-origin 50% 80%)——绝不能放 `.pet-window__bump` 上(动画覆盖静态 transform,见下条);resetDrag 清 flip。**抖动脉冲修复(两轮)**:①逐帧增量方向噪声 ±1-2px——`setFlip(ddx > 0)` 让拖拽中宠物左右横跳→ 改**累计位移 + 阈值** `dirAcc += ddx; |dirAcc| > 5px 才翻转并清零`(DIR_FLIP_THRESHOLD_PX=5);**②真正根因——主进程 `pet-drag-client` 增量算法累积漂移**:`abs = 移动后窗口位置 + clientX` 而 `petDragLast` 存的是**移动前**位置+clientX——窗口每次移动都把自身位移二次计入,越追越快→ 超调 → 指针相对窗口反向 → clientX 增量方向振荡 → flip 反复切(合成 CDP 测试测不出:注入的是窗口内坐标,窗口移动不反噬 clientX;cliclick 真实指针才暴露)。修复:**锚定式拖拽**——`pet-drag-client` 改用 `screen.getCursorScreenPoint()`(物理指针):首个 move 锚定 `{cx, cy, wx, wy}`,之后 `setPosition(锚定wx + (指针x - 锚定cx), …)`——窗口位置只由物理指针推导,与窗口自身位置零反馈,无漂移无振荡;`movePetWindow` 复用节流持久化。cliclick 实测:右拖 200px flips=1 + 窗口精确跟手;左拖 flips=1 + mirror 正确移除。边界(原设计):拖拽中指针移出窗口会断事件流(pointerup 丢失 → 陈旧锚定),真实使用窗口跟手不会触发。**hover 冻结帧**:hover 行的帧循环在多数包上是走路内容,悬停播帧 = "没有方向语境地在跑"→ SpriteSheetArt 加 `frozen` prop(animation 只留 `gui-petdex-{mood}` transform 弹跳,background-position 停在 hover 行帧 0;`--gui-petdex-cycle-end` 省略),pet-main 传 `frozen={displayMood === "hover"}`。E2E(CDP 合成鼠标):往右拖 mirror ✓ 往左拖无 ✓ 释放清 ✓ hover animation 只有 `gui-petdex-hover` ✓。**拖拽状态机对齐 clawd-on-desk/openpets(2026-08-06)**:用户报"鼠标失去焦点后,不拖也一直跟着鼠标走"——根因:**pointerup 被吞后 `pressed` 卡死 true**(窗口失焦/pointer capture 被系统抢走时 up 事件丢失),之后任何 hover move 都走拖动分支。参照两项目状态机补齐:①`onLostPointerCapture={resetDrag}`(clawd: lostpointercapture → stopDrag);②**window blur → resetDrag**(clawd blur 兜底);③resetDrag **幂等化**(clawd stopDrag guard: pressed&&dragging 双 false 直接 return,防 up/blur 双触发);④**RAF 合并 move IPC**(clawd queueDragMove 模式:pointermove 120Hz+,每事件一发 IPC 会在 setPosition 后排队积压→窗口滞后追赶噪声;RAF 帧合并、只发最新 client 点);⑤**主进程 did-finish-load 清 petDragLast**(openpets resetForNavigation:renderer 重载后 pressed 全新,陈旧锚让首个 hover move 拖动窗口)。cliclick 真实指针验证:RAF 拖拽跟手 ✓;blur 中途→ hover 移动窗口不动 ✓;lostpointercapture 中途→ 停止 ✓。参考实现:clawd-on-desk hit-renderer.js(五复位路径+RAF+dragLock)、openpets pet-preload.cjs(document 级监听+主进程快照+导航兜底)。**input 模式宠物定位**(2026-08-06):宠物从 ComposerFrame `footerLeft`(输入框内左下)移到 **`.gui-composer-pet` 槽**(frame 内 absolute,`right:10px; bottom:calc(100% + 4px)` = 输入框上边界外右上角,pointer-events:none + z-index:1)——welcome/会话共用 ComposerFrame 一处实现(FLIP morph 一起动);设置文案同步(「输入框内」→「输入框上方右上角」)。**踩坑:几何验证 ≠ 视觉可见**——BorderBeam 注入 CSS `[data-beam] { overflow: hidden }` 把溢出宠物顶边裁掉(welcome + 会话两场景都有 beam)——getBoundingClientRect 不受 overflow 影响,纯几何 E2E 全绿但用户看不到;修复 `.gui-border-beam.gui-border-beam--pet { overflow: visible }`((0,2,0) 压过 (0,1,0),beam 装饰层 clip-path 自裁所以安全)。验证必须截图(captureScreenshot + 视觉确认),不能只信 rect。
- **bump 动画必须保留基座 transform**:`.pet-window__pet` 靠 `translateX(-50%)` 居中,而动画会覆盖基座 transform——`gui-pet-stage-bump` 每个关键帧都要带 `translateX(-50%)`,否则每次 mood 切换宠物横跳 48px。
- **mood 切换的微弹** `gui-pet-bump` 用 classList 重触发(remove → reflow → add),**不能靠 key 重挂载**(会重启帧循环)。
- **click-through 机制**（macOS 和 Windows）：窗口默认 `setIgnoreMouseEvents(true)`；main.cjs 通过 120ms 光标轮询（`screen.getCursorScreenPoint` 对比窗口位置与 renderer 上报的 hitbox 并集）切换 ignore；**hover 状态由主进程 `pet:hover` IPC 推送**（click-through 下 renderer 的 pointerleave 不可靠）。Hover 是光标与 hitbox 的判定，不是点击穿透的反面：输入框聚焦会保持窗口可交互，但不会钉住悬停脸。`pet-composer-focus` 会立刻刷新点击穿透。命中区并集包含输入框添加菜单和附件状态。渲染器在每次布局变化（气泡增减）时重报 hitbox（`pet-set-hitbox`，并置 `petIgnoreState=null`，强制下一 tick 刷新）。
- **拖拽三铁律**(2026-08-06 交互审查后确立):①**拖拽中绝不切回 click-through**——`updatePetClickThrough` 在 `petDragLast !== null` 时跳过整个翻转逻辑。快速拖拽时光标会瞬间逃出 hitbox,一旦翻转 ignore,pointer capture 失效、pointerup 丢失、`petDragLast` 残留,下一次拖拽第一帧按旧 delta 跳窗。②**锚点必须在所有丢指针路径上清理**——renderer 的 `resetDrag`(pointerup 与 pointercancel 共用)必须调 `pet-drag-end`,main 侧 `setPetVisible(false)` 与窗口 `closed` 也清。③**位置持久化必须节流**——sync fs 每 pointermove 一写会卡主进程,拖拽中 ≤1 次/150ms(`petLastPosWrite` + `petPosDirty`),`pet-drag-end` 时 `flushPetPos()` 兜底最终位置。
- **hitbox 归属与外伸控件**：`pet.html` 上报 `.pet-window__pet`，并在快捷栏、输入框菜单和附件状态可见时把它们并入；`bubbles.html` 独立上报 `.pet-bubble`、`.pet-bubble__dismiss`、`.pet-bubbles__head` 与 `.pet-bubbles__clear` 的并集。× 按钮位于 `top:-7px; right:-7px`；只并 `.pet-bubble` 会让外圈 7px 成为点击穿透死区。清除胶囊也必须保持可交互。
- **桌面胶囊样式（W480）**：设置页与共享预览承载`classic`/`pure`/`muse`选择，行为见`companion.md`。
- **已知取舍**：120ms 轮询意味着进入 hitbox 后 ≤120ms 内的快速点击会穿透（与 BitFun 相同，可接受）；矩形并集会吞掉气泡栈与宠物之间空隙的点击。Linux 不启用 click-through；macOS 和 Windows 使用渲染器上报的 hitbox。
- **pet-pos.json 校验**:加载时若持久化位置不完整落在任一 display workArea 内则拒绝回默认位(macOS 会把越界 frame 钳回,导致存储与实际脱钩、click-through 翻转时跳回旧帧)。
- **气泡测量与材质**：气泡窗口在所有平台均为透明窗口（`transparent: true`、`hasShadow: false`）。`bubbles-main.tsx` 除 `pet-window.css` 和 `gui.css` 外，还必须导入共享 `tokens.css` 与 `overlay-fallback.css`；否则 `--glass-*` 声明会静默丢失边框、光泽和阴影。卡片、背卡、清除胶囊和控件将共享 token 与桌宠表面底色组合，而不是通过 `backdrop-filter` 采样操作系统桌面。`.pet-bubbles` 在全局 token 加载后将共享 `--radius-xl` 重设为 20px，使气泡几何不受全局圆角值影响。`ResizeObserver`、`MutationObserver`、动画结束回调和延迟重报只让 `setBubblesContentSize` 持续对齐 `.pet-bubbles`；不存在独立 fab、badge、展开头部或 body 的 60px 阴影留白。`setBubblesHitbox` 报告卡片、外伸关闭按钮和清除胶囊的并集，使透明留白仍可点击穿透。
- **气泡栈几何与减少动态效果**：独立窗口中的 `.pet-bubbles` 使用 `position: relative` 留在文档流中，使绝对定位的近层／远层背卡和计数标记以优先卡片所在气泡栈为包含块，而不是以整个窗口为包含块。背卡与卡片具有相同的 offset 宽高，且不接收输入。344px 外框在 320px 卡片两侧各预留 12px。320ms 宽高形变读取 `--spring-liquid`；减少动态效果或应用关闭动画时，移除形变、入场和控件过渡，并立即补全打字机文字。
- **引导页个性化预览连接**：`PersonalizeSetup` 将 `BUILTIN_VECTOR_ART_ID`、`BUILTIN_SPRITE_PRESETS` 和导入包依次组成支持键盘操作的 radiogroup，每个选项都是真实 `CompanionArt` 卡片。选择结果写入与设置页相同的伙伴和装饰存储。`OnboardingOverlay` 监听 `musepi-pet-changed`，通过 `companionArtForId(companionArtId())` 解析伙伴，并用 `useCompanionDecor()` 读取装饰。桌面分支渲染所选伙伴和玻璃气泡；输入框分支在 composer 中渲染同一伙伴与配饰。引导页保留两值放置位置预览（已存储的 `both` 映射到输入框分支，用户未选择放置位置前不改写存储）；设置页提供全部三值（`input` / `desktop` / `both`），并在 `both` 下继续显示桌面样式行、挂靠开关与预览。
- **挂靠态可交互(2026-09-19,`.gui-composer-pet` 五处缺陷)**:该槽长期是 `pointer-events:none` 的纯装饰,且尺寸写死 `size={30}`。以 **CDP 对真实 React 组件**逐项实测(自建 DOM 与 `element.click()` 都看不见 blur,只有真实事件源有效),修掉:①**尺寸低于可辨识度下限**——嘴 stroke 仅 0.80px,改为容器查询定尺寸 `width: var(--gui-composer-pet-size, clamp(44px, 4.6cqw + 26px, 60px))`(`.gui-composer-frame` 已带 `container-type: inline-size`),配 46px 地板 `--micro` 降级(mouth/eye-filter/antenna 全 `display:none`,只留两个眼灯);实测 320px 视口 stroke 1.13px、980px 下 1.70px。②**天线 mast 亚像素**(`stroke-width:4` face 单位 → 0.58px)挂靠态隐藏,接地感交给 wrapper 的 drop-shadow。③**viewBox 底部死区**浮空约 6px——`margin-bottom: calc(var(--gui-composer-pet-size) * -40/298.5)` 按 `FLOOR/VIEW_H` 折算收回。④**点击夺焦**——mousedown 在任何不可聚焦元素上都会 blur 当前焦点,点桌宠会把光标踢出输入框(实测 `activeElement` 从 `#ta` → `body`);`onPointerDown` 里 `e.preventDefault()` 抑制由 pointerdown 派生的**兼容鼠标事件**,blur 不再发生而 `click` 仍照常触发。⑤**金色污渍**(截图才发现)——`ground`/`thrust`/`bounce` 三个地面层锚在轮廓**下方**(`bounce` 在 `cy=ORB_C+78`),溢出球底约 4.7px,挂靠成一团金污;挂靠态三者全隐藏。**验证纪律**:①必须对真实组件 + 真实指针事件测,`element.click()` 不产生兼容鼠标事件序列,blur 永不触发;②必须 1:1 像素截图判可辨识度——6× CSS zoom 会重新光栅化 SVG,必然好看,会掩盖亚像素失败;③每次修复都做**撤回验证**(移除修复→变红→恢复→绿),本轮撤回 ④ 时实测 `FAIL caret preserved through the click (activeElement=#)`。
- **折叠↔展开宽高双轴 morph**(2026-08-11,修复"宽度跳变"):`stackMorph = { from: {width,height} }`；`switchMode` 捕获旧矩形，渲染分支通过 inline 样式锁定旧尺寸，effect 解除锁定、测量目标、恢复旧矩形，再用 320ms overshoot 同时过渡宽高。**关键坑**：测量时必须用 `el.style.width = ""`（清除 inline，恢复 CSS `max-content`）；**`"auto"` 对块级元素表示撑满包含块**，会覆盖 max-content，使目标宽度退化为窗口宽并静默跳过宽度过渡。卡片内容宽度固定为 320px，不得从 `vw` 推导，否则会在内容定宽窗口中形成收缩振荡。
- **动画中的尺寸报告**：内容尺寸报告对正在播放 CSS 动画的元素使用 `offsetWidth/offsetHeight`（布局盒，不含 transform）。`getBoundingClientRect` 包含动画值，若用它上报，窗口会在 `animationend` 后再次跳变。通过 `el.getAnimations().some(a => a.playState === "running")` 检测动画。堆叠↔展开尺寸形变期间，同一上报函数还会逐动画帧运行，并在清除 inline 尺寸锁定后立即补报一次。`layoutBubblesWindow()` 因此在整个过渡中持续重钉原生窗口底边，而不是等待观察器或延迟上报，使 sprite 上方的 8px 间距在最终内容尺寸到达前也保持稳定。
- **mount effect dead code**(2026-08-11,biome noUnreachable 报出):`return bridge?.onPetActivity?.(...)` 提前 return 吞掉后续 `requestPetState`——订阅 teardown 用 `const off = ...; void sideEffect(); return off` 模式。

- **win32 桌宠原生集成(koffi FFI,2026-09-19,修「桌宠漂移/下沉/变大」)**:`electron/win32-native.cjs` 是**全失败放行(fail-open)**的原生模块(koffi → `user32`/`dwmapi`),暴露 Electron 拿不到的三个探测:**① 前台全屏**(`GetForegroundWindow` + `GetWindowRect` + `MonitorFromWindow` + `GetMonitorInfoW` + `GetWindowLongW` + `GetClassNameW`)——`BrowserWindow.isFullScreen()` 只报**自家窗口**,全屏游戏对它不可见,于是 topmost 看门狗每 5s 把 z 序从游戏头上抢回来;**② 每显示器 DPI**(`GetDpiForWindow`)——权威因子,取代 display-matching 猜测;**③ DWM cloak**(`DwmGetWindowAttribute(DWMWA_CLOAKED)`/`DwmSetWindowAttribute(DWMWA_CLOAK)`)。五处根因,逐项实测:① **`setPosition` 无读数回校**——win32 的 `SetWindowPos` 按显示器把 DIP→物理像素并取整,窗口管理器还可能在边缘吸附/夹取;该修正从未回写到拖拽锚点,于是误差每帧都从陈旧假设重新推导并累积(本机 `GetDpiForWindow` = **144,即 150% 缩放**——正是这种取整最大化的配置)。修法:`setPetBounds()` 成为**唯一**位置写入点——先读实时 rect,有差异才写,且用 `setBounds`(不是 `setPosition`)让宽高随写一起走。② **无显示器拓扑监听**——`display-removed`/`display-added`(立即)与 `display-metrics-changed`(**400ms 去抖**——DPI/RDP 事件成串到达,逐事件夹取会让桌宠整段过渡期抖动)→ `reconcilePetWindow()`,只有 rect 的**中心点**离开所有工作区时才动位置。③ **`powerMonitor` resume 只重连 daemon**——唤醒时的 DPI 通量正是把尺寸棘轮放大的元凶(clawd #408,"越睡越大"),故 resume 现在延后一个去抖节拍按 `PET_WINDOW_SIZE` 校正尺寸。④ **`setAlwaysOnTop` 只设一次**——被边缘吸附与睡眠唤醒降级后永久失效;改为 `"pop-up-menu"`(高于任务栏级 UI)并由 **5s 看门狗**重断言,外加拖拽/挂靠跑到 `isNearWorkAreaEdge()`(容差 2)时立即重断言。⑤ **cloak 自愈**——被 cloak 的窗口不可见,而所有 JS 可见信号全是绿的;只恢复 `APP`(自身造成)的 cloak:从不碰 `SHELL`(常是用户在别的虚拟桌面,且没有 `IVirtualDesktopManager` 时两者无法区分),失败按指数退避。**两处值得留存的判断**:(a) **必须排除桌面/Shell 窗口类**(`progman`、`workerw`、`xamlexplorerhostislandwindow`、`windows.ui.core.corewindow`),否则「点桌面」会被判成全屏、桌宠乱隐藏;(b)`MAXIMIZED ≠ FULLSCREEN`——有任务栏时 `rcWork != rcMonitor` 几何即可分辨,但**无任务栏显示器上 `rcWork == rcMonitor`,geometry 彻底失效**,只能靠 style 位(`WS_MAXIMIZE && WS_CAPTION` = 最大化普通窗口)。`GetWindowRect` 返回的是**含 DWM 不可见边框**的物理像素(实测 `-8,-8`),故比较一律用容差、绝不用相等。**验证**:13/13 条 `classifyFullscreen` 断言(含反向输入——返回常量的桩必须失败),以及一次真实 Electron 探针确认 `dpiForWindow` = 144 = Electron 自己的 `scaleFactor`、cloak = 0,且关键的是——三个探测在**窗口已销毁时全部失败放行而非抛错**(看门狗是按定时器轮询它们的)。**打包陷阱(不得回归)**:koffi 的原生二进制放在**独立的按平台分包**里(`@koromix/koffi-<platform>-<arch>`),加载方式是朴素的 `require("@koromix/koffi-win32-x64")` → `win32_x64/koffi.node`。必须同时满足两个条件,否则模块**只在打包产物里**静默降级成 stub——开发态照样能用,这正是它危险的地方:① 平台分包必须是**声明过的**依赖;已写进 `optionalDependencies`(六个桌面目标),这样它才会真正被链接到 `apps/desktop/node_modules/@koromix/`。此前它只在 bun store 里而**从未被链接**(`bun install` 报的 `EEXIST … failed to symlink` 警告),koffi 只是靠往上走进 store 目录结构才找到它——纯属开发态巧合;② electron-builder 的 `files` 是**白名单**,故 `node_modules/koffi/**/*` 与 `node_modules/@koromix/**/*` 显式列入,并在 `asarUnpack` 里重复一遍(原生 `.node` 必须与加载器同处)。验证方式是插桩 `Module._resolveFilename` 后真实加载 koffi,不要靠推断——并确认 `koffi.version` 有返回。

- **内置球体指针手势**：`pet-main.tsx` 将按下/拖拽状态、CSS 像素速度和 `performance.now()` 时间戳写入 `gestureRef`；高频 pointermove 不进入 React state。`useMascotEngine` 每帧采样该 ref。`companion-gesture.ts` 以指数趋近计算带符号的倾斜（±11°）、拉伸和提起目标，丢弃超过 120ms 的速度样本，把帧间隔限制为 64ms，并在释放后产生阻尼落地冲量。`companionGestureTransform()` 写入独立的 `.gui-pet-svg__gesture` 组，绕身体中心旋转、绕地面点缩放。该组与会话 motion、交互动效和眼动复合。只有 Petdex 使用悬停/拖拽行、`flip`、挂靠镜像和外层交互 squash；内置球体不使用 `scaleX(-1)`，也不叠加第二层 squash。
- **眼动跟随(gaze,2026-09-19)**:`pet:gaze` 搭载 main.cjs 里既有的 120ms `updatePetClickThrough` 轮询——光标相对窗口中心,按 `PET_GAZE_RANGE_CSS = 420` css px 归一化到 ±1、夹紧到单位圆、`PET_GAZE_EPSILON = 0.02` 死区节流(光标不动就零 IPC)。渲染链:`preload.onPetGaze` → pet-main 写入一个 `GazeVec` ref(**绝不走 React state**——IPC 流不允许触发重渲染;引擎在 `useMascotEngine(mood, gazeRef)` 里逐帧读 ref)。pet-main 与头像的指针处理器都用渲染端的 `performance.now()` 为样本写入时间戳。`companion-gaze.ts` 处理 0.06 中心死区,并将 3000ms 未更新的样本转为回中目标,但不释放注意力,避免闲视漂移立刻再次拉走眼睛。仅 Petdex 在**写入侧**做镜像补偿：`gazeMirrorRef` 同步 `flip || dockSide === "left"` 并对 x 取反，抵消 CSS `scaleX(-1)` 刚体，使视线对着真实光标。内置球体从不镜像，直接接收原始向量。引擎混合常数(CompanionArt.tsx):渐入 220ms/渐出 380ms/眼球滑动 τ 120ms/头部滑动 τ 240ms;不传 ref 会释放注意力并回到原生闲视漂移。各状态的 `blinkMs` 增加 ±28% 抖动;为零时仍严格禁止眨眼。主窗口的头像预设直接监听 `window.pointermove`——每个挂载的 `CompanionAvatar` 一个监听器,120px 视距,写各自的 ref。Petdex 精灵图忽略 gaze(位图帧,眼睛动不了)。
- **gaze 头部滚动 + 配饰的分摊(2026-09-20/21)**:只有眼睛动会读作"滑动",所以 rig 本体朝光标方向微滚——`rotate(headGx·GAZE_ROLL)`(0.05 ≈ 满偏 ±1°)追加在 shell 的 motion transform 之后;配饰只承担 rig 没带的那部分(配件组 translate(0.3·headGx, 0.24·headGy) + rotate 0.06°·headGx):耳罩挂在壳面上,免费继承壳的滚转,再叠一遍就会转过头。耳机的整体放大(`HEADPHONE_SCALE` 1.08,已按 TOP 24/SIDE 20 核验——1.10 时 canopy 圆帽出界)搭乘同一个每帧配件属性;在那里写静态 transform 会被引擎每帧覆盖。
- **orb 状态单一来源(2026-09-19)**:`thinkingOrbStateFromSession(snap)`(lib/companion.ts)——`approvals.length > 0 → "waiting"`,否则沿用旧的 `working/streaming` 三元式,否则 `"listening"`。ChatView(聊天 orb)与 GuiHeader(工具栏 orb)都改为消费它;两者各自的重复三元式早已和 `companionMoodFromSession` 漂移、从未反映待审批。vendor `OrbState` 联合类型新增 `"waiting"`(`STATE_TO_MODE.waiting = "wave"`——零新引擎工作,同 ModeKey;区分靠钉住不轮播)。`waiting` 不得加入 AgentAvatar 的空闲 `IDLE_CYCLE`,pet 预设则完全退出轮播(`THINKING_ORB_TO_SPRITE_MOOD` 绑定是权威的——脚本化轮播会与会话状态打架)。
- **主题跟随色板契约(2026-09-19)**:`lib/companion-palette.ts` 的 `companionPaletteVars(accent, theme)` 派生 8 个变量(`--gui-pet-shell-a/b/c`、`--gui-pet-gold-a/b/c`、`--gui-pet-rim`、`--gui-pet-glow`)。dark:壳 L .56/.36/.19 @ C .045–.05;光族 = tint(accent L+0.12,C×1.1+.02 ≤ .14)/ accent/shade(L×.62,C×.9);rim = tint @ .3 透明度,glow = accent @ .8。light:壳 .78/.58/.38,tint L+0.15(≤ .8),shade 地板 L .3;rim L .3 C ≤ .1 @ .22,glow shade @ .55。色度地板 C0 ≥ .055(mono 近中性 accent 仍有染色)。**chroma-js 只用于解析**——它的颜色对象以 RGB 为底,构造时即钳制到 sRGB(会旋转本色板亮 tint 的色相),所以派生是纯通道算术、输出为手工格式化的 `oklch()` 字符串;Chromium 对其做规范的色域映射(hex 则会逐通道钳制、旋转色相)。应用点:app.tsx 挂载 + MutationObserver(`attributeFilter: ["data-theme", "data-accent"]`)+ 桌宠窗口 `applyScheme`;桌宠窗口从不设 `data-accent`,因此 `CompanionActivity` 增加 `accent`(解析后的 `--accent` 字符串),pet-main 先内联到 `--accent` 再重派生。依赖:`chroma-js ^3.2`(+ `@types/chroma-js`)——bun isolated linker 把它解析到 `.bun/` 下,直接 `ls node_modules/chroma-js` 看不见属正常。测试:`test/companion-palette.test.ts`(10 条)——色相断言解析**写入的 oklch 字符串**,绝不做 chroma 往返(chroma 解析时即钳制出界颜色,会伪造色相漂移)。
- **状态系统是对 blobstudio 的原文级吸收,不是语义复刻(2026-09-20 晚)**:用户指令「不能靠语义来复刻,直接吸收源码——语义相似但效果千差万别」。权威底本是反解出的引擎源码(`.workbuddy/tmp/blob/idx.js`,注释完整):COMPANION_STATE_MOTION 每一处值都换成 bundle 字面量(`sending:{dash:[66,1500],scale:.21}`、`receiving:{dash:[66,-1500],scale:.21}`、`uploading:{bob:[3,1000],scale:.74}`、`loading:{sway:[2.2,1500],pulse:[.012,1500],scale:.72}`、`progress:{pulse:[.022,1600],scale:.74}`、`thinking-dots:{}`),外加 `dashPoint()`(Lissajous:cos r/sin 2r·0.44)与源码自己的语义("balled up and thrown along a flight path, [travel radius, period ms]")。`test/pet-state.test.ts` 钉死这些字面量,防止日后"清理"悄悄重新推导。
- **dash 把身体飞行与尾巴焊在同一个时钟上**:`motionTransform` 用 `entryElapsed`(逐入场)推进 `dash`,`CompanionEffects` 拿同一个 `entryClockRef`——尾巴采样的是头部真实飞行的路径。换成持续相位钟,每次状态切换后头尾都会落在环路的不同点。
- **特效层是运动 rig 的兄弟,绝不是子节点**:三处 `<g translate(SIDE TOP)>` 挂载——特效后层/shellRef rig/特效前层。继承身体的 motion transform 会把 dash 头甩到 2 倍飞行偏移处、拖着尾巴追一个已经飞走的球;特效层按世界系授权,球遮住后层才读作环绕。
- **bodyRef + htmlBodyRef:一个身体,两条通道**:dots/glyph 不再 CSS 压暗脸——直接驱动共享身体组(SVG `setAttribute` transform/opacity;HTML `style.transform`/`style.opacity`,同一 shed 公式 `target = radius/(FACE_BOX/2)`)。HTML 通道存在的原因:petdex 状态宠的身体是 div 不是 SVG 节点;`PetdexStateStage` 把 motionRef(外层,引擎 transform)嵌在 bodyRef(内层,特效 transform)外面,两个变换复合而不是互写清空。
- **PetdexStateStage:导入 SVG 获得完整状态轴**(`SpriteSheetArt` state 分支):`u = frameH·k/FACE_BOX` 是唯一的 face-unit 缩放——任意宿主尺寸下运动振幅与特效坐标都保持源码比例。它的 overlay svg 逐字重声明 `gui-pet-grad-shell` 径向渐变:dots/pops/glyph 填充 `url(#gui-pet-grad-shell)`,而该渐变定义在 builtin Silhouette 的 defs 里——纯导入页没有这个 def,特效会画成空白。(重复 id 解析到首个;两处定义一致,builtin 页不受影响。)
- **SHAPE 契约 + 「无配饰系统」(blobstudio 实测结论)**:引擎天然 shape-agnostic——`MascotShape {fit, body{{GRADIENT}}, clip, anchor}`,注释原文 "All of this is shape-agnostic — it moves whatever silhouette it is given, so an uploaded logo behaves exactly like the built-in circle"。源码里没有配饰系统(headphone/hat/outfit 零命中):一切附属于身体的东西都活在身体组里、随身体变换。这就是耳机的规范——AirPods Max 全套(canopy 三弧 r 123.3/128/118.5 + 玫瑰金轨 2.6 + 滑杆 9×30 + 耳罩 12.6×25 含网垫/深腔/边缘高光 + 右耳罩 Digital Crown 7×10;白 `#f6f5f2→#dfdeda`,玫瑰金 `#e5bdaf→#cf9485→#9f6b60`,固定身份、刻意不从 accent 派生)整体住在 `bodyRef` 里:dash 飞行带着耳机走,dots 消解连球带耳机一起化掉,而不是让一堆硬件悬在彗星头上。

## 6. CSS 反模式清单(全部踩过坑)

1. **自定义属性自引用/循环**(`--border: var(--border)`)→ guaranteed-invalid,静默消失。**同坑复发**:浮层 scrim 想写 `--gui-glass-overlay: max(95%, var(--gui-glass-overlay))` 是自引用,静默回退继承值——必须直接覆盖 `background` 本身。
2. **calc 长度×百分比**(`calc(28px * 100%)`)→ 非法,静默回退 0。
3. **transform 动画 keyframes 替换静态 transform**(`translate(-50%,-50%)` + scale 关键帧)→ 动画期间锚点丢失跳位;纯 opacity 或把完整 transform 写进关键帧。
4. **backdrop-filter 首帧闪烁** → 两阶段挂载(先 opacity 0 上屏,下一帧加动画类)。
5. **挂载即动画会杀死磨砂**(2026-08-06 实测,与 4 同根):带 `transform: scale` 的 `gui-menu-in` 若在**挂载帧直接播放**(ContextMenu/Pop 旧实现),Chromium 真实屏幕合成器**跳过 backdrop 采样,且动画结束后不重采样**——菜单永久渲染成普通半透明(背后文字直接透出,无磨砂);`useFloatingMenu` 的两阶段(挂载帧无动画类,下一帧 rAF 加 `--entered`)不受影响。**CDP 截图(offscreen 合成)仍显示模糊,是最大误导源**——曾据此误判"transparent 窗口 blur 全失效"(electron#30412 是长期未解决的独立问题,但本 GUI 的菜单 blur 一直可修),错误地用 95% scrim 覆盖全部浮层(用户立刻发现"全都不是磨砂了",已回退)。修复:ContextMenu/Pop 两阶段进入(`--pending`/`--entered` 类),Pop 调用方类移除自带 animation。**验证浮层磨砂必须真实屏幕截图(screencapture -l 窗口 ID),CDP 截图/计算样式不算数。** **全浮层统一(2026-08-11)**:共享 hook `useTwoPhaseEnter(active)`(apps/desktop/src/lib/use-two-phase-enter.ts,两 rAF 后返回 `--entered` 后缀,close 时重置)——接入此前越轨的 5 处:Board 放大/小组件任务/引导遮罩/⌘K 命令面板(改常驻挂载+退出动画)/选区工具条(补入场退场);base `opacity:0` + `--entered` 使 motion-off 自然瞬现。这些点此前是**挂载帧直接播 `gui-fade-in`(纯 opacity,无 scale)**——属本条风险类的轻度变体,未在真实屏幕实测失效,但契约上违反两阶段,统一后消除差异。
5. **flex 子项缺 `min-width:0`** → 内容撑破/尺寸不一致;flex 子项 `margin-inline:auto` 会击败 stretch。
6. **popup/浮层被祖先 overflow/transform 裁剪** → portal 到 body。
7. **rAF 节流闩锁未在帧回调内释放** → 后续事件被吞。
8. **SVG stroke 渐变必须 `gradientUnits="userSpaceOnUse"`**(2026-08-06 图标渲染实测):`stroke="url(#g)"` 配默认 objectBoundingBox 单位在 Chromium 渲染器(Chrome/Electron headless)整条 stroke **渲染为空白**,同渐变 fill 正常;显式坐标 + userSpaceOnUse 即恢复。描边渐变的 SVG 仍会踩中。现在的 `build/icon.svg` 是光栅嵌入，没有 stroke 渐变。
9. **无层(unlayered)规则压制所有 @layer 规则**(2026-08-06 侧栏 tabstrip 贴边根因):peer-client base.css 的 `*{margin:0}` 是 unlayered,Tailwind v4 utility 全部在 `@layer utilities`——cascade 里 **unlayered 恒胜所有 layer**,于是侧栏 `mx-2.5/mt-3/ml-auto` 等全部 margin utility 静默算成 0px(胶囊贴左边缘、右侧按钮簇紧跟胶囊、`mt-3` 间距消失),而 padding utility 正常(没有 universal padding reset),症状极具迷惑性。修复:reset 移入 `@layer base`,前置空 `@layer theme/base/components/utilities {}` 块钉死顺序(tailwind CLI 会把 `@layer a,b,c;` 语句规范成这种空块形式,构建幂等)。教训:**GUI 里 Tailwind margin utility 不生效先查 unlayered universal margin reset**。
10. **误截断源文件的恢复路径**(2026-08-06 事故记录):`head -c <N>` 按**字节**截断大 CSS(8251 行 ≈ 370KB),git 无 WIP 提交、无 sourcemap、无 TM 快照时,唯一完整恢复源是**上次 `bun run build` 的 dist 压缩 CSS**(含全部规则):①选择器集合 diff(HEAD vs dist)枚举 WIP 规则;②从 dist 提取每条规则(压缩单行,按 `{` 平衡扫描 + 向前回溯选择器列表起点,合并逗号组合块);③`@media` 内规则记录上下文;④@keyframes 逐一比对(注意 `ag-*/tr-*/tv-*/spin` 等属 peer-client,勿混入 gui.css);⑤格式化重排后追加,带恢复注释。恢复后功能等价,格式/注释丢失。**教训:大文件截断前先 `wc -c`;**给重要 CSS 定期 `git add`(index blob 可救)。
11. **legacy keyframes 烤静态 transform 在 flow 布局下错位**(2026-08-11):面板 keyframes 烤 `translateX(-50%)`(旧 absolute 居中残留),新布局已 `transform: none`(flow + margin 居中)——动画播放时把元素左移半宽,"先露右半再突现左半"。**教训:改布局定位方式时必须同步审计 keyframes 里的静态 transform;动画与静态布局解耦用 flat keyframes(只动位移/缩放/模糊的相对量)**。
12. **动画中 `getBoundingClientRect` 含 transform**(2026-08-11):scale(0.98) 入场动画中 rect 是缩小值——内容驱动窗口按它报告会把窗口定小,animationend 后跳变。**内容尺寸报告对动画中元素用 `offsetWidth/offsetHeight`(布局盒)**;检测 `el.getAnimations().some(a => a.playState === "running")`。
13. **锁宽测量 `width:"auto"` 覆盖 CSS `max-content`**(2026-08-11):morph 测量目标宽度时 `style.width = "auto"` 对块级元素=撑满包含块(覆盖 CSS `width:max-content`),toW 退化为容器宽 → 宽度过渡静默跳过(高度正常,视觉"只缩高不缩宽"再跳变)。**必须 `style.width = ""`(删 inline 声明回 CSS 值)**。
14. **浮层卡面 class 双应用 = 嵌套双画圆角**(2026-08-15,自定义强调色选色器):`useFloatingMenu(…, { className })` 的 class 落在**外层 portal 容器**,内容组件根若带**同一卡面 class**(ColorPickerPanel 根 `gui-color-picker`),两层同时拿到磨砂+圆角+阴影 → 背景多画一层圆角容器(`div.gui-menu-popup.gui-color-picker.gui-menu-popup--entered > div.gui-color-picker`)。规则:**卡面 class 只能出现在一层**——传 className 时内容平铺(proj/todo/queue/creds 类);不传时内容根自持卡面(quota/context/color-picker 类)。验证:`document.querySelectorAll('.gui-color-picker').length === 1` 且外层 computed `border-radius: 0`、`background: transparent`。

15. **逐组件写 `-webkit-app-region` = 一条默默拖不动的带**(2026-11-22,设置页左栏死带):在 Chromium 里这个属性是**继承**属性——`drag` 元素让所有后代都算 `drag`,只有显式 `no-drag` 的后代才能逃出——所以一条带能不能拖,取决于作者可能根本没见过的那一层。它曾在六个样式表里被声明 25 次,而设置导航(portal 进未声明任何区域的 `.gui-settings-nav-slot`)直接从标题栏那一行开始绘制:一路 `getComputedStyle(...).webkitAppRegion === "none"`,返回/搜索 上方整条带拖不动,主界面同位置那条带却可以。由此的规则:**组件样式表永不写这个属性**——在真正绘制那条带的元素上标 `data-gui-window-drag="band"`,在其内部每个交互子树上标 `"off"`(`gui-window-drag.css` 是唯一归属,契约测试拒绝任何其它声明)。**带只画空 chrome**:带里的卡片或列表无论看起来如何都点不动,而把卡片本身当带则会让每一行都变成窗口拖动输入。**portal 内容的 shell 要把带标在槽位上**,而不是 portal 进去的那一列——并且该槽位必须预留标题栏那一行,否则第一行就落在系统绘制的带里、被平台控件盖住。验证方式是对每一列顶部做 `document.elementFromPoint(x, y)` + `getComputedStyle(...).webkitAppRegion`,绝不靠读 CSS 判断。**没有系统标题栏的窗口只有那条带**:置顶卡片是 `frame: false, transparent: true`,也没有任何 IPC 移动通道,所以 2026-11-22 那次重构删掉它唯一的 `drag` 声明后,它就再也无法移动——带清单必须对每个窗口入口(`index`/`pin`/`pet`/`dictation`/迷你窗)逐一核对,而不只是主 shell。


## 6b. 浮层材质、降级与 modal 栈

- **材质归属**：tooltip、toast、alert/approval 与 drawer/sheet 容器使用 L2（`--glass-bg-strong` + `--glass-border` + `--glass-shadow`）；modal、palette 与 confirmation 卡使用更高层级的 L3，token 集合相同。对角 sheen 洗层已全量退役——平底 + 边缘光带即材质本身。阴影 token 同时拥有上下内缘，包括底缘；不得再叠加第二套 rim 或阴影。`ConfirmDialog` 使用 `ss-card--confirm`，避免与 SessionsSheet 的 L2 角色混用。`ApprovalCard` 使用语义文字/动作色，不使用固定深色底。
- **回退归属**：`client-core/src/styles/overlay-fallback.css` 集中定义 `prefers-reduced-transparency`、不支持 `backdrop-filter` 与 `[data-platform="win32"]` 的浮层规则。所有使用共享浮层样式的入口都在组件样式之后导入它，确保回退在真实 desktop 级联中胜出，不被后续卡片/scrim 声明夺回。桌面 `initTooltips` 在安装桌面 tooltip 行为之前先写入 `shellPlatform()` 的 `data-platform`，因此 main、pin、pet 窗口都能匹配 Windows 规则。pet 在 `pet-window.css`/`gui.css` 后加载 tokens 与回退，并设置 `data-transparent-window`，使页面豁免 Windows/Linux 不透明工作区背板，同时不影响 tooltip/overlay 规则；只有这些浮层表面转为不透明。这些路径关闭背景采样，使用不透明 `--color-surface-raised` 底，同时保留共享边框和阴影；scrim 使用不透明 `--color-bg`。桌面浮层正常路径仍使用 `--gui-glass-blur`/`--gui-glass-saturate`。任何规则都不得给常驻 transcript 或 composer 新增 blur。
- **动效**：此浮层族的入场和出场都同时受 `.gui-motion-off` 与 `prefers-reduced-motion` 禁用；关闭定时器仍可负责卸载，但不得留下 1ms 动画或中间视觉帧。tooltip 显隐 transition 和 SketchPad 关闭 transition 同样包含在内，不只检查 CSS keyframes。
- **共享栈**：`useModalFocus` 记录 opener 并压入每个活跃 dialog；`isTopModal` 门控 Tab 与 Escape。仅栈顶锁焦或响应 Escape，底层保持打开。关闭栈顶后归还可连接的 opener；关闭底层或组件卸载不得从剩余栈顶抢焦点。消费者包括 `DialogFrame`、Promise prompt/confirm、client-core `ConfirmDialog`、`AgentDrawer`、`SessionsSheet`、`TaskModal`、能力抽屉、Board 放大卡、SketchPad、Onboarding/Announcement 与 ImageLightbox。RewardOverlay 自己注册共享栈并提供 dialog ARIA；AnnouncementOverlay 仅在非 reward 分支激活卡片 hook，因此 reward 切换到 Markdown 后仍会入栈。SessionsSheet 将 backdrop portal 到 `document.body`，带滤镜的 header 不得成为其 fixed 定位包含块。`CommandPalette` 保留自己的输入框焦点、方向键导航和 Escape 处理，不因名称含 palette 就隐式加入共享栈。它在开关过程中保持挂载，`open` 可能先于可见 DOM 出现，因此焦点陷阱必须由 `open && visible` 激活，不能只看 `open`；Tab 不得离开可见面板，Escape 后焦点返回触发按钮。`apps/desktop/scripts/verify-shell-accessibility.mjs` 在隔离 Electron 中验证这一时序和 640px 覆盖式抽屉。
- **确认键**：普通确认允许 Enter。Promise confirm 与 client-core `ConfirmDialog` 在 `destructive: true` 时都抑制 Enter；Promise 版本初始聚焦 Cancel，显式激活确认按钮仍可执行。只有确认框位于共享栈顶时 Escape 才取消。Promise prompt/confirm 在 180ms 出场后 settle；请求被替换或宿主卸载时也会 settle，不留下悬挂 Promise。
- **临时表面**：桌面 tooltip 初始化保留既有 `aria-describedby` token，以触发元素的矩形做 flip/shift 定位，不再使用指针坐标。悬停与焦点共用 150ms 打开延迟；触屏静止长按 500ms 打开，移动取消，释放关闭。可见提示在滚动/缩放时跟随锚点；指针移到提示内容上时保持打开，离开锚点与内容后才关闭。`RailTooltip` 还在捕获阶段监听滚轮移动并重新定位，窗口失焦或定位时发现锚点断开便关闭。Escape 取消等待中或可见的提示并认领按键，不移动焦点。提示本身不可聚焦。两类 tooltip 共用 L2 材质并保持既有 z-index 层级；Electron 拖拽区显式把提示控件标记为 `no-drag`。toast 在悬停或焦点内暂停，恢复时续算剩余时长；错误持续显示并 assertive 播报，其他级别使用 polite status 播报。
- **面板空态与标签动效**：右侧零标签时，`.gui-panel-empty` 通过现有 flex 高度链让限宽自适应卡片 grid 垂直居中。`useTabMotion` 为 surface 与托管浏览器标签统一展示层 entering/closing：恢复不重播，打开 130ms、关闭 140ms；关闭中重开会取消退场，卸载会清理全部定时器。closing 项 inert、对辅助技术隐藏，并退出 roving tabindex 与 dnd items。业务标签仍立即关闭；浏览器 ref detach、peer-gone 和 main dispose 顺序绝不等动画。motion-off 与 reduced-motion 同时取消两类动画。
- **Cordis 能力页**：keyed `main` 的 capability 键是能力页槽位。桌面 `capability-center` 插件拥有技能、插件和市场页面；`app.tsx` 通过 `SlotComponentHost` 的嵌套 `page` 属性传入导航：`page.tab`、`page.onTabChange` 和 `page.onBack`。它们不是组件顶层 props，也没有静态备用页。2026-11-08 起页面**不再**在 `WorkspacePageHeader.tabs` 里渲染三个 tab 按钮：它把 `tab` 与 `skillsCount`/`pluginsCount` 发布到 `lib/capability-nav`，消费来自 rail 的 `sidebar.panel.capability` 二级左栏面板的 `select`/`add` 动作；页面与面板是两个独立 React 子树，都经宿主模块表绑定 `capability-nav` 以共用一份 store。`app.tsx` 通过 `useSlotComponents` 读取 keyed `main` 的 capability 键可用性，据此控制所有入口和外部导航；页面打开时最后一个组件消失会返回聊天。`UnifiedPluginsView` 管理列表按「已安装」「官方」排序，不重复请求 preset 分组或渲染重复错误分组。`builtin-registry.ts` 只在来源 provider 为 `musepi-extensions` 且 level 为 `native` 时判定官方模块，桌面源码目录不改变身份。官方模块继续使用 `extensions.setEnabled` 与槽位生命周期，不加入 `plugins.packages`。普通包与 bundle 仍共用 `plugins.packages`，启停分别路由到 `plugins.setEnabled` 与 `bundles.setEnabled`。插件 tab 的模块 lane 只收 Track A（`plugin-module`）；Track B 的 `extension-module` 留在扩展清单/兼容面，旧扩展不会被呈现成 Cordis 插件。管理列表内，同属一个包的官方模块（daemon 上报的 `packageName`/`packagePath`）收进一个包头之下；带配置项的官方插件在顶部以卡片区呈现（吸收 dsh 内置插件配置卡、与下方模块行互斥不重复）；清单声明 `listedByDefault: false` 的官方插件默认扣在「更多官方插件」区，启用后 pin 回主列表。插件管理只有一个界面：插件页签自带「管理面/全部库存」模式切换（经页面属性 `pluginsMode` 受控，也可由 `musepi-open-capability` 事件载荷写入），设置里的「扩展与诊断」不再渲染第二份库存，原插件与插件市场页签已删除，只在概览页留一个直达这里库存模式的入口。
- **面板实例注入**：`SlotComponentMount` 向扩展组件传入 `panelTab` 与共享 `fmtTokens`。`ContextPanel` 按当前列的 `bodyView` 解析扩展内容，不使用全局激活 view，分栏不会挂载彼此内容。压缩标签描述只保存 `surface/target/dedupeKey`；`session.compaction` 返回当前会话与 id 对应的条目，`tokensAfter`、`method`、`warning` 对旧记录均为可选。bundled `compaction-summary` 插件通过 `panel.tab.compaction` 注册，不新增第二套标签存储，也不让 Cordis 进入 `wire` 或 `agent`。
- **会话提供的扩展标签**：`panel.tab.*` 组件默认提供 rail 启动入口；`availability: "on-demand"` 只移除启动入口，不影响已打开标签的内容挂载。成功的工具结果可通过 `details.panelTab` 请求打开标签；`ChatView` 校验描述符，忽略打开会话时已存在的历史请求，只处理新到达的请求。压缩摘要和 Android 模拟器都使用这一模型。
- **Android 模拟器面板**：`android-emulator` 围绕一个插件自有的 ADB 服务注册 `panel.tab.android-emulator`、扩展隔离的 RPC 方法、`android_emulator` 工具和插件自有 skill。Android 工具调用进入既有会话工具调用链。成功的截图结果携带以设备为目标的 `panelTab` 描述符。面板同时最多请求一帧并丢弃旧设备响应；服务串行采集 PNG，只保留最新帧。指针坐标从画面显示矩形映射到原始像素，APK 路径必须位于会话工作区内。卸载时取消订阅和轮询；插件销毁会等待截图，并且只终止由插件启动的模拟器进程。dsh 宿主保留通用工具行，并对 `meta["dsh-go/view"]` 使用原生专用卡片；Android 插件工具不代表所有 dsh 活动都是 Cordis 插件。

## 7. macOS 应用图标处理(2026-08-06 查证 + 修复)

三条独立路径,规则完全不同:

1. **打包版 Dock/Finder 图标** = bundle 内 `Contents/Resources/icon.icns`(electron-builder 默认 `buildResources/icon.icns` = `build/icon.icns`)。LaunchServices 解析 bundle 时**自动应用系统 squircle 遮罩** → icns 必须全出血 1024 方形、**绝不能自画圆角**(否则双重圆角)。生成链:SVG → 1024 PNG → `iconutil -c icns`(10 档 16-1024 @1x/@2x)。release 打包后手动同步 bundle icns(md5 一致)。
2. **dev 模式 Dock 图标** = `app.dock.setIcon(image)`:官方语义只是"贴图到 NSDockTile",**不经过 LaunchServices,系统遮罩不生效** → 传全出血方形 PNG 就是方角(用户看到"图标是方的"的根因)。dev 必须用**预圆角 PNG**(`build/icon-dock.png`)。**填充率以 kimi 实测为准 = 80.5%**(2026-08-06 `/Applications/Kimi.app/Contents/Resources/icon.icns` 解出 1024,alpha bbox x100-923):深色卡 824/1024 居中 + 四角 superellipse n=5 切圆 + 四周对称透明边距。**全出血 100% 会让 Dock 里图标比 kimi 大 ~24%**(用户"始终大一点"根因;92% 内缩版仍 >80.5%);"禁止内缩"的上一版结论错误——kimi 官方桌面资产就是卡中卡,与邻位 app 视觉统一优先。Python/numpy 生成。打包版 icns 同样带 80.5% 边距(卡中卡是设计,不是遮罩错误)。
3. **窗口 icon**(`BrowserWindow icon`)= Linux/Windows 窗口 chrome;macOS 上 Cmd+Tab/窗口预览由系统按 bundle/Dock 图标渲染(全出血 + 系统遮罩),窗口预览显示"大方块"是**窗口内容预览**而非图标,系统行为。

**启动页与 UI 就绪门**：启动页的材质是品牌光球（`BrandOrb`/`ThinkingOrb`，共用 `gui-pet-*` 色板）与 `gui-composer.css` 里的弦——一根细线、五个按启动顺序排列的小音符（`probe` → `spawn` → `connect` → `gate` → `compose`）、一颗由内联 `--gui-splash-pos` 按阶段索引定位的金珠，以及只长到珠子位置的轨迹。样式只用主题 token（`--radius-full`、`color-mix` accent 光晕）；呼吸脉冲是有限 5 次，`prefers-reduced-motion`/`gui-motion-off` 下移除全部动效但阶段仍可读。隐藏原生 `<progress>` 不带 `value`（不确定态）。状态文案经共享 `StatusText`(client-core `shell.css`)交叉淡入淡出：一个 grid 单元、外层 `role="status"`、退场层 `aria-hidden`、token 驱动的 160ms 淡入淡出，`gui-motion-off` 下退化为瞬换。`useBootStatus(booting, phase)` 并行三路 `useSlowBoot`：本阶段 slow 预算、本阶段 stalled 预算（`预算 + BOOT_TIMINGS.stallExtraMs`）与阶段无关的整次启动兜底。`useSlowBoot` 的 `resetKey` 即阶段，阶段一变两路阈值同时重置，先前阶段的累计耗时无法触发它们；`slow` 只渲染信息性的 `general.bootPhaseSlow`，只有 `stalled` 才挂载 `BootRecoveryActions`。`BootPhase` 新增 `compose`（预算 12s）对应连接后的就绪门。`apps/desktop/src/lib/boot-ui-ready.ts` 负责就绪判定：`bootUiBlockers`（纯事实列表：booting、connect、registry、restore、destination、surface）；`destinationSettled`（注册表已到、启动恢复已有终局、贡献目的地已注册、恢复的车道会话落到车道且 coder 会话离开车道）；`firstScreenSurfaceReady`（没有可见 `.gui-chat-boot`；真实 `.gui-chat-body`/`.gui-welcome-card` + `.gui-composer-host .gui-composer-editor`，或 `.gui-bot-firstrun-title`，或聊天槽隐藏时已填充的 `.gui-page-card`；且当前 `[data-panel]` 有真实内容——bot 的磁贴/行/空态提示/错误 alert，或已填充的非 bot 面板）；`useBootUiGate`（按动画帧轮询外壳根节点，连续 `SURFACE_PAINT_FRAMES` = 2 帧完整才判定已绘制，锁存揭示结果使后续导航不会重新盖上启动页，boot 重启或断连时重置，并在 `UI_READY_FALLBACK_MS` = 35s 兜底交出已挂载外壳——此时启动页已升级到 `stalled` 并显示恢复控件）。主外壳在就绪前以 `inert`、`aria-hidden`、`data-ui-ready="false"` 压在遮罩下；`splashSettledFor` 也负责把启动页交接到 `!rpc` 连接/恢复页与 mini 窗口。启动页层在 booting → gate → shell/mini 各分支间保持同一个元素实例（每个顶层 fragment 的第二个子元素），因此入场动画不会重播；`useSplashDismiss(settled)` 在 300ms `SPLASH_HANDOFF_MS` 交叉淡出期间保持挂载、新 boot 时取消（`data-splash-reveal="wait"` 不透明且接收指针，`fade` 状态不接收指针并 `aria-hidden`）。就绪门的 `registryLoaded` 事实直接读取 W488 的轻量导航元数据（`useExtensionNav`——`extensions.nav`，并镜像在 light/full `extensions.list` 响应中），因此它先于编译后的载荷到达，而表面探针仍等待真实的对话/面板模块挂载。既有 `!rpc` 分支仍是真实连接失败时的恢复页。renderer 不等待 `system.prewarmStatus`；`boot.done` 后以非阻塞方式调用 `system.prewarmStart`，若会话操作先需要 SDK，daemon 也会按需加载同一模块。欢迎页的模型、语言和思考默认值也在后台到达，慢 `settings.get` 不再阻塞首屏。主动重启 daemon 时，被替换客户端记入 `ExpectedDisconnects`，其关闭不会再触发第二次 boot。能力探测没有副作用，只有明确的 unknown-method 错误，或必需插件清单条目返回 unknown-extension 错误，才算能力缺失；超时和其他错误不算。换图标仍需同步 `build/icon.icns`（打包）与 `build/icon-dock.png`（dev Dock）。最短启动页时间仍为 650ms（覆盖 620ms 的 orb 入场）；快启动时外壳在 `booting` 翻 false 后立即在就绪门下方挂载。Electron 主进程在 `app.ready` 时并行预热 daemon——`start()` 会接管已存在的监听并合并进行中的 spawn，renderer 之后的 `daemon-start` 复用同一个 promise。

## 8. 验证工作流(改 UI 的必做项)

- 启动隔离实例:`electron . --remote-debugging-port=9223 --user-data-dir=/tmp/<name>`(同 daemon 只读连接,不打扰用户实例),CDP 驱动(`browser` 工具 `cdp_url` 连接)。
- 布局/动画断言:采样 getBoundingClientRect/background-position/getAnimations 帧轨迹;动画平滑度受窗口遮挡影响(后台窗口 rAF 节流),对比要同条件。
- 视觉确认:`tab.screenshot({selector})` + 视觉模型检查;重建用 `bun run build`(`desktop:run` 不重建,吃旧 dist)。
- 宠物验证:设置页 CDP attach 断言 10 卡 + 选中态 + 图标 14px;帧循环用 100ms 采样 `backgroundPosition` 枚举所见列(必须 ⊆ 有效列);真实光标用 Swift `CGEvent(mouseMoved/leftMouseDown/leftMouseUp).post(.cghidEventTap)`(AppleScript `set mouse position` 在 macOS 26 报 -2740);`screencapture -l <windowID>` 偶发全空帧是捕获伪影,验证闪烁用 `-R` 区域截图。
- **桌宠手势与气泡验证**：在隔离的真实 Electron 实例中调用 `window.electronAPI.setPetVisible(true)`，推送内置桌宠活动，再推送会话与审批卡片。分别附加到 `pet.html` 和 `bubbles.html` target。对桌宠输入指针事件，断言连续带符号旋转，且无 Petdex 拖拽类、镜像或外层 squash；释放后断言手势 transform 清空。在气泡 target 中断言 20px 圆角、玻璃填充／边框／阴影已解析、近层与远层背卡不参与交互且与优先卡片 offset 尺寸相同，以及正文使用共享 liquid spring 切换 `stacked`／`expanded`。验证 ↗ 独立打开会话、回复操作保持展开，以及审批和 dismiss 不触发正文。减少动态效果时，断言完整文字立即出现，且无入场或残余尺寸形变动画。相对 `innerWidth`／`innerHeight` 测量气泡栈、fab 和可见控件；原生窗口截图用于视觉检查。驱动引导页个性化分支，并截图核对所选矢量形象与桌面玻璃气泡预览。CDP 输入验证的是渲染器与 Electron 窗口路径，不能证明原生 OS 指针投递。
- 注意:CDP 附加实例偶发 React onClick 委托失效(按钮无响应、键盘/直接 fiber 调用正常)——判定为环境产物,换键盘路径验证,勿当应用 bug。

### Esc 归属与中断回合（2026-09-12）

- **窗口级只有一个绑定，靠归属门控**：无修饰键的 Esc 中断正在跑的回合（TUI parity）。`app.tsx` 把它交给 `shouldEscapeStopTurn`（`lib/escape-stop.ts`），仅在**无人认领**（`defaultPrevented` 为假）、**无归属面**（`escapeOwner(target)` 为 null）、**非连发**、**确有回合在跑**（`storeRef.current.getSnapshot().working`）时才中断。空闲时 abort 并非无害：带用户中断标签的 `AgentSession.abort` 会锁上顾问自动续跑抑制，并把会话标记为 user-interrupted。
- **任何自行处理 Esc 的面都必须认领该键**（`e.preventDefault()`）——只关自己的 UI 而不认领就会把按键漏给中断绑定，这正是「菜单关闭却中断了回合」的成因。结构归属由 `escapeOwner` 兜底识别：`[role="dialog"|"listbox"|"menu"|"tooltip"]`、`[aria-modal="true"]`、`[data-escape-owner]`（→ `"overlay"`），以及 `[data-chat-input="true"]` **之外**的 `input`/`textarea`/`select`/`contenteditable`（→ `"field"`）。composer 刻意不算归属面：那里的 Esc 保持中断语义。焦点在菜单触发器上（在 portal 之外），结构识别看不到已打开的弹层——这类只能靠认领。
- **`session.abort` 必须传 `USER_INTERRUPT_LABEL`**，不能用相近字面量：`AgentSession.abort` 以 `reason === USER_INTERRUPT_LABEL`（"Interrupted by user"）严格比较来决定是否设 `AIError.Flag.UserInterrupt` 并抑制顾问自动续跑。契约由 `coding-agent/test/daemon/session-abort-rpc.test.ts` 锁定（断言该 reason 满足 `isUserInterruptAbort`，而非仅「看起来像」）。
- **验证安全（共享 daemon）**：隔离 `--user-data-dir` 实例仍连**同一个** daemon，窗口里是同一批会话。它只要显示着你关心的会话，就绝不能向它发 Esc、点停止按钮或调 `session.abort`——按一次 Esc 已经中断了用户正在跑的回合。探针请指向临时会话，或指向它自己的 daemon（`PI_CONFIG_DIR=<临时根> musepi serve --port <n>` + 预置 `localStorage["musepi-gui-url"]`）。离线回合夹具：`apps/desktop/scripts/fake-openai-server.mjs`（流式桩）+ 临时根 `agent/models.yml` 里的 `fake` provider，不消耗任何真实配额。驱动脚本：`apps/desktop/scripts/verify-escape-guard.mjs`。
- **已知隐患**：(1) **启动路径不再误杀别人的 daemon（2026-10-18 修复）。** `daemon-start` 过去先 `await kill(port)` 且不看归属，`daemon-restart` 至今仍按监听 pid 硬杀——而 `daemon-restart` 正是启动期版本门控触发的（`shouldRestartDaemon` → `api.restartDaemon`），所以开发实例包版本与「安装版或终端启动的 daemon」不一致时，一连上就会杀掉那个 daemon（本轮 Esc 验证期间 `:8300` 就是这么没的）。`daemon-start` 现在只回收自己登记过的孤儿，未登记的监听者不再被杀：外来 daemon 占着端口时以 EADDRINUSE 暴露，而不是被替换掉。`daemon-restart` 保留硬杀是刻意的——它只由用户显式操作、启动版本/能力门控或启动接管门（§8b）触发，这些路径在请求重启前都先验证 daemon 是我们自己的。(2) 被 SIGTERM 的 daemon 若其子进程继承了监听 socket，端口会永远接受 TCP 而背后没有进程——`connect()` 永不 settle，壳停在启动闪屏且必须手动终止（恢复：重启机器，或找出持有句柄的孤儿进程）。启动还会先试默认 `:8300` 再探测，且该次尝试不设超时。(3) **Windows 上 `SIGTERM` 就是 `TerminateProcess`，不可捕获**，所以 daemon 侧 `process.on("SIGTERM", shutdown)`（`commands/serve.ts`）在那里永远不执行，`kill()` 里那 3 秒宽限是空等。真正的优雅关闭需要 IPC spawn 模型（§8b，未实现），或让 daemon 轮询关闭标记文件。

### 滚动边缘 progressive blur（2026-11-10）

- **渐进模糊已自包含且默认开启，保持零 tint、紧裁层高、滚动驱动渐入与边缘溶解；安卓移动端走零成本 mask 溶解（2026-11-11，2026-12-30 更新）。** `ScrollEdgeBlur`（`@musepi/client-ui-primitives`，`ScrollEdgeBlur.css`）承接基础 `.gui-scroll-frame` / `.gui-edge-blur*` 规则（并在 `gui.css` 引入），默认 `progressive = true`。带子保持为滚动体的**兄弟节点**。在 Chromium 145+ / Electron 45+ 中，父级 `mask-image` 或 `opacity < 1` 都会创建 Backdrop Root 并抑制子级 `backdrop-filter`。`progressive` 模式因此保持外层无 mask 且 `opacity: 1`，由 5 层各自携带 `backdrop-filter`、`mask-image`、按遮罩归零位紧裁的高度（`solid = 0px` 时减少 42% 采样面积、约 64% 半径加权模糊开销）以及错峰滚动驱动 `opacity`（`timeline-scope: --edge-scroll` + `scroll-timeline`，`--edge-blur-ramp: 36px`，顶边 `p1 → p5` 依次进入、底边镜像退场，`0%` 静止态 `visibility: hidden` 跳过无效 GPU pass）实现连续空间与时间渐进（`1 → 2.5 → 5 → 9 → 14px`），`.gui-edge-blur-tint` 保持 `background-image: none`（`ΔRGB = 0`）。能力中心在 `@supports` 下保持 `.gui-edge-blur--overlay` 常驻 `display: block`，避免 `scrollTop > 2` 时从 `display: none` 硬弹出。针对 Chromium 145+ 两项实测行为——关键帧内的 `mask-image` 会冻结 `var()` 且列表收缩至不溢出时 `fill: both` 滚动时间轴可能残留末帧——将 `@property --edge-dissolve-top-p` / `--edge-dissolve-end-p` 直接写在 `[data-scroll-dissolve-target]` 元素规则上，并在两端均不可滚动时（`data-top-scroll="false"][data-bottom-scroll="false"]` 或 `:not([data-edge-start]):not([data-edge-end])`）显式清零模糊层与 `mask-image`。不支持滚动驱动动画的引擎以及 `prefers-reduced-motion: reduce` / `.gui-motion-off`（`gui-base.css` 会将 `animation-duration` 折叠为 `0s`）自动回退到布尔边缘状态。为消除模糊墨迹在滚动边界被硬裁切，在容器加 `gui-scroll-frame--dissolve` 并在滚动体标记 `data-scroll-dissolve-target="top" | "end" | "both"`（已覆盖能力中心、插件/插件包弹窗、命令面板、快捷键弹窗、远程访问弹窗、自定义 Provider 弹窗、侧边会话、会话侧栏底边，以及通过 `ScrollHeaderHost` + `ScrollFloatingHeader` 抬升的右栏 Agent/Bot 身份头）。安卓/鸿蒙移动端（`packages/client-core`）的全宽带维持 `backdrop-filter: none`（规避真机 33ms 帧耗时与 ArkWeb 采样限制）：深色 `--header-ground` 对齐 `color-mix(in oklab, var(--bg) 88%, #05080f 12%)`，并对宽屏平板/折叠屏 `.sh-transcript .tr-root` 以及 `.ams-body`（`AdaptiveModalSheet`）、`.bm-hub-body`（`BotManageSheet`）应用零成本 `mask-image` 边缘溶解。通用桌面滚动区（`FadeScroll`、设置内容/导航、模型列表）、横向 tab 条与代码行继续用 mask。
- **已实测：放在滚动容器里完全可行（2026-11-10）。** 并排对照页（sticky 带在容器内 vs 带在容器外，同为 12px 模糊）两边模糊一致。此前"滚动容器内部的 backdrop-filter 采样不到内容、只画得出 tint"的结论，实际是带子的遮罩斜坡太陡、高度又几乎盖不到文字，与放置位置无关。不要因为这个理由再加包装容器。

### 浮层滚轮归属（2026-11-10）

- **菜单在输入框上沿停下。** `positionMenu` 在菜单的水平区间与输入框卡片相交时，把展开侧的高度压到输入框上沿；不与输入框相交的菜单仍用普通视口边界。否则从右侧面板打开的长菜单会伸到输入框下面，被输入框自己的卡面盖住最后几行。
- **滚轮永远不关闭菜单。** 此前「滚轮即关闭」会把模型/思考档位/`GuiSelect` 弹层关掉——只要光标停在短列表上、页面在滚，菜单就消失。打开中的菜单本来就会随滚动跟随锚点重新定位，没有关闭的理由。
- **滚轮归浮层所有，边界处也不例外（2026-11-19；无可滚动容器 2026-11-29）。** 浮层 portal 到应用根节点，背景表面不是它的滚动祖先：只有这段代码主动转交时页面才会动，而到边界时绝不转交。`useFloatingMenu` 分三步确定归属：`scrollableUnder(event.target, popup)` 从滚轮自己的目标向上找——滚动列表套在不可滚动的包装层里也照样归它——找到即原样放行：该容器原生滚动，边界由它自己的 `overscroll-behavior: contain` 截断。指针落在浮层的非滚动部分（搜索框、标题行、内边距）时找不到滚动器，改由 `firstScrollableWithin(popup)` 驱动浮层内第一个滚动容器；归属按放置缓存，并在每次滚轮时用 `isConnected` + `isVerticalScroller` 复核，重渲染过的、或已不再溢出的容器会重新解析。浮层内完全没有可滚动容器时，滚轮由浮层自己吸收——此前转交 `nearestScrollable(anchor)`，于是「＋」菜单（输入框上方的一列纯按钮）上的滚轮会滚掉背后的会话列表与对话正文。只有允许页面滚动的浮层（`blockPage: false` 的引用卡片）继续转交。`test/floating-menu-wheel.test.tsx` 锁定各分支：列表中段自己消费、两端停住不转发、非滚动 chrome 上的滚轮转动内部列表、短浮层吸收、`blockPage: false` 照常转交；`test/attach-menu-wheel.test.tsx` 直接锁定被报告的「＋」菜单。

### 8b. daemon 归属与孤儿回收（2026-10-18）

**daemon 是刻意 `detached` + `unref` 的**：这样 GUI 崩溃后它还活着，正在跑的回合能跑完（崩溃永远走不到退出路径）。代价是 GUI 被硬杀会留下没人认领的 daemon，而过去的唯一回收手段是 `daemon-start` 的盲杀 `kill(port)`。注册表把「端口被占 → 杀掉」换成证据，对齐 openchamber 的 `managed-process-registry`。

- **存储**：`<MUSEPI_DAEMON_DIR>/managed/<pid>.json`，我们 spawn 的 daemon 一个进程一个文件。之所以一 pid 一文件而非共享 JSON：多个壳/工作区并发运行，共享文件的读改写在并发下会互相覆盖。在监听成功后才写（从未就绪的进程不值得回收），写临时文件再 rename，崩溃不会留下截断的 JSON。
- **启动协调**：`start()` 先接管已在监听的 daemon，不再重复 spawn；同一 daemon 目录与端口的并发调用共享一次启动。开发循环是例外：`bun run desktop` 的重启清扫与 `desktop:dev` 的 daemon 源码监听（`scripts/repo-daemons.mjs`）会终止命令行指向本仓库 `cli.ts` 的 serve 进程，因为上面的版本/能力门看不见开发期代码变化（同版本号、无新 RPC），被收养的旧 daemon 否则会一直服务旧代码；打包版 daemon 从 app 包拉起、不会命中这条路径。首次编译允许 60 秒，不再在 10 秒时误报失败，超时仍保留子进程 stderr。能力探测统一使用 `daemonMethodProbeParams`，其中 `session.compaction` 使用无副作用的 `entryId`，避免把参数校验失败误判为 daemon 陈旧并触发重启循环。
- **回收条件——三条同时成立，缺一不可**：① pid 在我们的注册表里（我们 spawn 的）；② **身份双向绑定 pid↔端口**——`ws.port`（daemon 自己写的）仍指向记录的端口 **且** `listenerPid(port) === 记录的 pid`；③ 记录的 owner pid 已死。任何无法证实的一律不动：验证必须是正向的，绝不假设。
- **回收走完整终止阶梯，不是裸信号（2026-11-09）**：被回收的 daemon 走 `kill(port)`——先 `system.shutdown`，再 `taskkill /T`，最后按快照补刀——因为在 Windows 上单个 `SIGTERM` 只结束根进程，继承了监听 socket 的子进程仍占着端口；新 daemon 随即 `EADDRINUSE`，而死的根进程早已不在，界面就停在「正在启动本地 daemon」。注册表记录只在端口真正释放后才删除；回收失败则保留记录，让下次启动重试，而不是忘掉一个仍占端口的 daemon。`kill()` 还会注销它终止的那个 daemon 的记录，`daemon-restart` 不再留下指向死 pid 的条目。
- **为什么要双向校验**：端口活着只能证明「有个 daemon 在跑」，不能证明「记录里这个 pid 就是它」。一个被回收的 pid 恰好活着、而端口被无关服务占着时，纯存活性校验会放行并把它 SIGTERM 掉——把这个校验削弱成只查存活性时，测试立刻把它自己的 bun 进程杀了（`test/daemon-registry.test.ts` 有 revert-verify）。
- **永远不会成为候选**：别的 GUI、开机自启、终端 `musepi serve` 起的 daemon 从不登记，回收器根本看不见。退出路径仍用 `ownsDaemon()`（`client.pid`），未改动。
- **启动接管门（2026-10-22 修复）：probe→connect 启动路径从不跑回收器。** 回收器只在 `daemon-start`/`daemon-restart` 里运行。GUI 启动时探测 `ws.port` 后直接连上一个「上一个 GUI 已死」（崩溃，或被不可捕获信号杀死——见隐患 (3) 与 §8c）的 daemon，两条 IPC 都不会走到：孤儿被无限期沿用，`client.pid` 永远指向死进程，之后每次正常退出 `ownsDaemon()` 都是 false，daemon 随一次次重开客户端不断累积——正是「退出客户端时 daemon 没有跟着退出」的症状。修复：本地连接成功后，渲染端（`app.tsx` tryUrl）询问新增的 `daemon-orphaned` IPC——证据标准与回收器相同（注册表验证身份 + owner 已死，外来 daemon 永不报告）——随后分两种处置：daemon 空闲时重启（新代码 + 本 GUI 取得所有权）；`session.list` 显示有 working 会话时改用新增的 `daemon-adopt` IPC **收养**（回合跑到一半重启会丢回合）：收养把 `client.pid` 与注册表 `ownerPid` 改写为本 GUI，daemon 继续服务，之后的退出会把它拆掉。重启走 `daemon-restart`，同一启动 URL 有既有的 `capabilityRestarted` 集合兜底防重启循环。
- **dev 重开现在走优雅退出（2026-10-22）——`--quit-request` 经单实例锁转发。** `relaunch-gui.mjs`/`dev-desktop.mjs` 过去用 `process.kill(pid, "SIGTERM")` 停掉旧 GUI；Windows 上那是 `TerminateProcess`（不可捕获），`before-quit` 从不触发，于是每次 dev 重开都恰好制造出上面那种孤儿。现在两个脚本先 spawn 壳自己的 main 入口并传 `--quit-request`：单实例锁把请求转给运行中的实例，其 `second-instance` 处理器看到标志后走正常退出路径（活跃会话防护跳过——程序化重开本身就是显式的重启意图，且旧的兜底行为是无对话框直接强杀；`killOwnedDaemon` 照常执行）。若没有实例在跑，helper 自己拿到锁、看到标志、在建窗之前退出。早于该处理器的实例或卡死的退出，会在约 9 秒宽限后落入旧的 SIGTERM/SIGKILL 清扫。
- **退出路径**：`before-quit` 先挂起退出并现场询问 daemon 的 `system.quitInspection`（dsh 的 `quit-inspection`）——正在生成/压缩/跑工具的会话、排队消息、存活的异步 job、已武装的定时提醒——再按「活动任务/定时任务」给出对应文案。询问发生在退出当下，所以托盘最后一次轮询之后才开始的回合也算数；超时未答按有活动任务处理，没有 daemon 则没有可中断的工作。确认后：`killOwnedDaemon()` → 协作式 `system.shutdown` → 自己 spawn 的 daemon SIGTERM 进程树 → SIGKILL 升级。所有权现在同样覆盖收养的孤儿：本 GUI spawn 过**或收养过**的 daemon 随退出销毁；外来 daemon（终端 `musepi serve`、开机自启、其他存活 GUI 的）照旧存活。
- **关闭到托盘改为可选（2026-10-23），默认关闭即退出。** 窗口 `close` 门过去在非 darwin 上一律把窗口藏进托盘，于是应用（连同 daemon）在没有可见窗口的情况下继续跑、用户无从察觉——「我关了它但后端还在跑」。现在该门还要求 `readWindowBehavior().closeToTray === true`；默认（文件缺失）放行关闭，落到 `window-all-closed` → `before-quit`，上面那套 daemon 销毁必然执行。偏好存于 `<userData>/window-behavior.json`（由主进程持有——关闭门不能等 daemon 或渲染端），IPC 为 `window-behavior:get`/`window-behavior:set-close-to-tray`，`lib/electron.ts` 暴露为 `getCloseToTray`/`setCloseToTray`，开关在 设置 → 常规「关闭窗口时最小化到托盘」（仅 Windows/Linux；macOS 维持 Dock 持有窗口的惯例）。与 openchamber 对齐：其 `desktopMinimizeToTrayEnabled` 同为可选，默认关。
- **崩溃存活是刻意选择，位置介于两家参考实现之间。** dsh 根本没有 daemon（一个 owned child，`process.once('disconnect')` 自尽，硬杀壳就带走 host）；openchamber 的后端同样随 app 退出，它的回收器只服务于外部 spawn 的 OpenCode 子进程。我们让 daemon 在崩溃后存活（丢一个正在跑的回合太贵），代价就是这套回收器——这正是 openchamber 对它无法掌控的那个 child 所做的同一笔交易。
- **测试**：`test/daemon-registry.test.ts`（绝不误杀：未登记监听者、owner 存活、pid 被回收、死 pid 记账）+ `test/daemon-reaper-reclaim.test.ts`（确实回收：真实子进程监听、owner 已死、回收后端口关闭）+ `test/daemon-orphan-adopt.test.ts`（接管门：身份完整且 owner 已死时报告孤儿；owner 存活/外来监听/缺 ws.port 一律拒绝；收养把 `client.pid` 与注册表 `ownerPid` 移交给本进程、daemon 保持存活、非孤儿时无动作——测试使用私有 `MUSEPI_DAEMON_DIR`，绝不触碰真实注册表）。

### 8c. 合作式关闭 + 杀树（2026-10-18）

**信号解决不了的问题。** 关闭 daemon 过去只有 `process.kill(pid, "SIGTERM")`。POSIX 上它可捕获（`commands/serve.ts` 会干净收尾）；**Windows 上 Node 把 SIGTERM 映射成 `TerminateProcess`，不可捕获**，所以 daemon 自己的 handler 从未执行，每次关停都是硬杀，正在跑的回合直接丢失；那 3 秒「宽限期」在主要桌面平台上纯属空等。

- **`system.shutdown` RPC**（`daemon/server.ts`）—— 合作路径。几条契约都是承重的：
  - **传输走 daemon 自己的换行分隔 JSON-RPC socket**（`daemon.sock`，unix socket/Windows 命名管道），**不是 WebSocket 端口**。两条通道共用同一个 `handleRpcLine` 分发器，但 WebSocket *客户端* 在对方不是 WS 服务端、或已消失时，会抛出**无法捕获的进程级错误**——实测表现为 `Unhandled error. (ErrorEvent)`，会带走同进程的所有测试（`addEventListener("error")` 与 `onerror` 都拦不住）。普通 stream 错误则归我们处理。
  - **先应答再拆除**：回包在 socket 仍开着时写入（`setTimeout(0)` 把 `close()` 推到 flush 之后）。先拆再答会与关闭中的连接竞争，调用方超时后照样退回硬杀——正是这个 RPC 要避免的。
  - **应答语义是「已受理」而非「已完成」**：完成以监听消失为准；`busy` 报告有多少活跃会话正在干活，供壳层提示。
  - **没有 hook 就报错，不装成功**：未 `setShutdownHook` 的实例（嵌入式/测试）抛出错误，而不是谎报成功。
  - **进程退出是宿主的决定**：`DaemonOptions.onShutdownComplete` 默认 `process.exit(0)`（真实 `musepi serve` 需要——只释放 socket 继续跑会留下一个半死进程占着陈旧 pid），嵌入方可注入自己的实现，从而在不杀宿主的前提下观测完整拆除。
- **`kill()` 阶梯**（`electron/daemon.cjs`）：① 探测端口（启动路径无条件调用 `kill()`，不能在没人监听时还去建连接）→ ② 经 `daemon.sock` 发 `system.shutdown` + 宽限窗口 → ③ Windows 上**在根进程仍存活时**执行 `taskkill /F /T` → ④ SIGTERM + 3s → ⑤ SIGKILL/`taskkill /F` + 2s 确认。
- **Windows 监听 PID 识别**：`listenerPid()` 保留 `netstat -ano` 快速路径，在 netstat 失败或没有返回监听项时回退到 `Get-NetTCPConnection`。Bun 的监听项可能不出现在 netstat 输出中；此时返回 null 会让 `kill()` 不执行任何操作，导致请求重启后仍静默接管旧 daemon。
- **为什么 Windows 上 `/T` 必须早于信号**：`/T` 沿**活着的**父子链遍历，而 daemon 刻意把子进程 spawn 成 `detached`（PTY 宿主、扩展 sidecar）。根进程一退出这些链就断了，事后再杀树什么也找不到，幸存者继续持有继承来的 socket——端口一直接受连接却没有服务在背后。把 `/T` 提到任何信号之前，才是升级能回收它们的原因。
- **后代快照是兜底而非主力**：读 Windows 进程表要启动一次 PowerShell（实测空闲 ~2.7s、负载下 ~5.5s），退出不该付这个代价。常规情况由 `taskkill /T` 处理，`descendantPids` 只补 `/T` 看不见的部分。
- **为什么不照抄 IPC spawn 模型**（dsh 的形态：`stdio: [.., 'ipc']` + `disconnect` 自尽）：dsh 能那样做是因为它**没有 attach 场景**——一个 server 进程对一 owner，压根没有 daemon 概念。我们有实例切换、开机自启、终端起的 daemon，所以 daemon 必须活过它的壳。RPC 给出了同样的有序拆除，且不改变归属模型。
- **测试**：`coding-agent/test/daemon/system-shutdown.test.ts`（应答顺序、监听释放、重复关闭幂等）+ `desktop-app/test/daemon-kill-tree.test.ts`（端口释放、后代回收、空闲快路径、旁观进程不受影响）。每个 daemon 测试文件的端口都向 **OS** 申请（`listen(0)`）：套件会并行跑多个 `bun test` 进程，任何固定或 pid 推导的端口段都会跨 runner 撞车。

### 8d. 营销预览 demo（2026-11-05）

站点落地页的交互预览跑的是真实桌面渲染器，只把对端换成夹具 daemon，而不是另做一套假 UI。`apps/desktop/scripts/build-web-demo.mjs` 从 `dist/` 组装 `web/app/`（外壳 chunk 与样式表，字体裁剪到外壳实际绘制的字面），再用 daemon 自己的编译器把 keyed `main` 的 conversation 组件、`conversation.composer.bar`、`panel.tab.files`、`panel.shell` 四个插槽组件编译进 `web/app/plugins/`。注册项按插槽收集，不是每个插件只取一个；产物先组装在 `.tmp/web-demo-build`，全部检查通过后才替换 `web/app`，raw 体积与传输体积各有预算。Pages 工作流每次 push 都会跑这两步构建，所以线上预览始终跟着 `main`；仓库里的 `web/app/` 只是本地便利，不是部署来源。`web/demo-src/` 提供假 daemon：`transport.js` 用页面内 JSON-RPC mock 替换 `window.WebSocket`，夹具模块应答启动、会话、文件与 git 的 RPC，`push()` 发出脚本化回合所流经的订阅信封。

- **页面不再套一层模拟窗口**：预览直接挂渲染器；每个视图有一行引导说明该看什么，「下一步」按欢迎 → 对话 → 文件 → 看板推进，访客不需要自己漫无目的地试。
- **socket 目标刻意指向死端口**：`demo-boot.js` 在渲染器 bundle 之前把 `musepi-gui-url` 固定为 `ws://127.0.0.1:9/demo`。夹具传输层安装失败时，demo 只能停在连接页，绝不能落到本机 8300 的 daemon 上。改夹具时不要把这个 URL 改成活的。
- **夹具形状是录制的，不是编的**：`web/demo-src/fixtures/` 里的 RPC 应答照隔离 daemon 的真实形状（会话 tree/list/resume 快照、工作区树、`fs.readBytes`、git 状态），渲染器解析的就是生产环境那一套。演示值全部虚构，不含真实路径或人名。
- **验证**（`apps/desktop/scripts/verify-web-demo.mjs`）：在系统分配的本地端口上服务 `web/app/`，用无头 Edge 启动，断言真实外壳（侧栏导航 + 状态栏）、欢迎输入框、某个演示会话的 transcript、零个发往 8300 的请求，以及 socket 目标不可达时零个真实 WebSocket 连接。每项打印一行 PASS/FAIL，失败以非零码退出，并把 `welcome.png`/`session.png` 写到 `.tmp/verify-web-demo/`。先跑 `apps/desktop` 里的 `bun run build:web-demo`；产物缺失时脚本以 2 退出。`apps/desktop/scripts/verify-site-preview.mjs` 覆盖它外面的发布页——四个标签、逐视图引导与「下一步」、1440/1024/848 的缩放契约、回退面板与网络预算。

## 9. 平台适配(2026-08-11)

- **原则**:跨平台特性按平台实现,不因"当前只有 macOS 实现"就把特性/设置项砍掉;只有**硬件层面 macOS 独有**的才隐藏。
- **haptic(macOS 唯一真正专属)**:Taptic Engine 是 macOS 硬件能力,Windows/Linux 无对应用层 API——渲染层 `lib/haptic.ts` 先查 `shellPlatform() === "darwin"`(preload 暴露 `platform`,web 构建为空串)再发 IPC;设置「通知与音效」的开关行**非 darwin 直接不渲染**;main.cjs handler 顶部 darwin 守卫。helper:`electron/haptic-helper.m`(clang 编译的常驻 stdin 进程,NSHapticFeedbackManager;JXA 桥对私有类 NSTrackpadHapticFeedbackPerformer 不暴露方法,osascript 方案 100% 失效),`build:haptic` 编译进 `bun run build`,asarUnpack 出包,dev 缺二进制时 main.cjs 懒编译。
- **keep-awake(跨平台)**:`caffeinate -i`(macOS 二进制)换成 Electron `powerSaveBlocker.start("prevent-app-suspension")`——macOS 映射 `kIOPMAssertionTypePreventUserIdleSystemSleep`(同 caffeinate -i),Windows `ES_SYSTEM_REQUIRED`,Linux ScreenSaver Inhibit;进程退出自动释放,无需杀子进程。
- **open-in-apps/open-with(跨平台)**:`appName` 统一为**绝对路径**(macOS `open -a` 同时接受显示名与路径),open-with 按平台启动——darwin `open -a <path> <dir>`/默认 `open <dir>`、win32 直接 spawn exe 或 `explorer.exe`、linux spawn 绝对路径或 `xdg-open`。发现列表:darwin 扫 /Applications 的 .app;win32 探测常见安装目录(Code/Cursor/Zed/JetBrains/notepad/wt);linux `which` 探测(nautilus/dolphin/终端/code/cursor/zed/kate/gedit)。空列表走渲染层既有 "no apps" 空态。
- **vibrancy/玻璃(跨平台)**:CSS 磨砂(backdrop-filter + 半透明 scrim + `--gui-glass-overlay`)全平台生效;原生 under-window 材质是 macOS 增强,别处 `setVibrancy` 静默 no-op——设置项保留。

## 10. 受管浏览器（Proma 吸收，2026-08-11）

右侧 Browser 工具是**受管浏览器**:页面是渲染进程持有的 DOM `<webview>`(每 tab 一个,跑在持久分区上),agent 的 browser 工具通过本地 CDP 桥**驱动同一批页面**——用户在面板里看到的就是 agent 操作的页面,登录状态天然共享(Proma browser-controller 模式)。当前架构、peer 生命周期协议与 `<webview>` 的实测约束见 §23。

### 架构
- `electron/managed-browser.cjs`:`ManagedBrowserController` —— tab 簿记 + peer 绑定(渲染端上报 `peer-ready`/`peer-gone`)、导航/加载状态、**活动账本**(脱敏:不含页面文本/Cookie/脚本全文)、分区守卫(`persist:musepi-managed-browser`:权限 deny-all、`musepi-file://` 预览)、loopback CDP 桥,以及 `agentActivity` 事件(agent 驱动隐藏 tab 时自动唤起面板)。
- **CDP 桥**：loopback HTTP+WS，仿真 Chrome `/json/version` + browser 级 `Target.*`（relay bridge 子集：setDiscoverTargets/setAutoAttach/attachToTarget/createTarget/closeTarget/getTargets）。每个 tab 一个 `webContents.debugger` 会话，puppeteer 多连接复用。WS 帧编解码手写（无 `ws` 依赖）：mask/unmask、分片、ping/pong/close。
- 桥只暴露受管 tabs（`TAB<n>`/`PAGE<n>` 目标 id），**不暴露 GUI 自身窗口**；upgrade 拒绝带 Origin 的请求（网页无法驱动）。
- 前端 `ManagedBrowserPane.tsx`：占位 div + `useLayoutEffect` 投影（ResizeObserver + overlay 生命周期 MutationObserver，流式文本不触发 IPC）+ 工具栏/标签条（Agent 徽标）/活动行；`ContextPanel` 监听 `agentActivity` 自动切到浏览器工具。这个面板是内置 `browser-ui` 插件的 `panel.tab.browser` 组件，也是唯一的浏览器表面：挂不上时显示「插件已停用」（`surfaceUnavailable()`），不再回退到第二套内嵌浏览器（旧的 `LegacyBrowserPane` 与它的 `lib/browser-scripts.ts` 已删除——两套面板等于两份要维护的实现，而且回退那套为了画标签条还会去轮询共享无头浏览器）。
- 接线：`main.cjs` whenReady 后 `managedBrowser.start(mainWindow)`；`preload.cjs` 暴露 `managedBrowser*` API；`env.d.ts` 类型。

### 配置（settings-schema + 设置 → 工具 → Grep & Browser）
- `browser.gui`（默认 false）：agent 浏览器工具改用受管浏览器（`connected` kind → `browser.guiUrl`，默认 `http://127.0.0.1:9230`）；优先级 app.cdp_url/path > relay > cdpUrl > cmux > **gui** > headless。
- `browser.policy.restrictToPublic`（默认 false）：仅公网 http/https + DNS rebinding 复查（`tools/browser/policy.ts`，Proma browser-policy 移植；默认关——localhost 是核心功能）。启动浏览器加 `--deny-permission-prompts`。

### 踩坑（验证过的）
1. **about:blank 初始态 debugger 挂死**：对未完成初始加载的 webContents `debugger.attach` 后所有命令永久 pending，导航后才活。修复：`backgroundThrottling: false` + `loadURL("about:blank")` 强制 renderer 启动 + `whenDebuggerReady()`（等 did-finish-load）后再 attach。
2. **`Target.setAutoAttach`（waitForDebuggerOnStart:true）转发到真实 debugger 会 wedged**：Electron 单会话 debugger 无子 target；page 会话里拦截 setAutoAttach/setDiscoverTargets/runIfWaitingForDebugger 本地应答 `{}`。
3. **`Page.captureScreenshot` 在 webContents.debugger 上超时**：改拦截 `capturePage()`（Proma 同款）。
4. **tab 级 attachedToTarget(page) 事件必须带消息级 sessionId**（scope 到 tab 会话），否则 puppeteer 的 `#targetsIdsForInit` 永不完成、`connect()` 死等。

### 验证
- 单测：`browser-policy.test.ts`（URL/私网/DNS）、`browser-gui-kind.test.ts`（kind 优先级，19 断言全过）。
- E2E（`/tmp/managed-browser-e2e.cjs`）：隔离实例 `electron . --remote-debugging-port=9229 --user-data-dir=/tmp/...` → renderer IPC 开面板 → puppeteer `connect({browserURL: 9230})` 驱动（goto/evaluate/title）→ 投影布局 → `fromSurface:false` 截图采样确认页面真实渲染（投影区 #EEEEEE=example.com 底色，区域外 GUI 深色主题）。

### 边界项落地（2026-08-12，均 E2E 验证）
- **agentTabId 分离**：桥维护专用 agent tab（`ManagedBrowser.ensureAgentTab` 浏览器级命令，supervisor 在 gui kind 下经 `browser.target().createCDPSession()` 请求），默认回合不会收养用户标签页，首次 open 自动建 agent tab（`openedByAgent` 徽标 + 自动激活显示）。唯一的收养路径是显式 `app.target`：`ManagedBrowser.findTabTarget` 按 url/title 子串命中已打开的用户标签页并直接返回，不选中、不聚焦、不新建；未命中则报错，不静默退回 agent tab。配套：桥公告 `type:"browser"` 的 browser target（`attached:true`，puppeteer 的 `CdpBrowser.target()` 依赖它）并支持对 `browser` targetId 的 attachToTarget（browser-kind 会话路由到 handleBrowserCommand）；新 tab 的 attach 事件等 `whenDebuggerReady` 后再发（已连接客户端也能收养新建 tab）。
- **musepi-file:// 本地预览协议**：`registerSchemesAsPrivileged`（standard+secure+fetch+stream）+ `ses.protocol.handle` 按 pathname 服务本地文件。**规范形式必须带 host**：`musepi-file://localhost<绝对路径>`——空 host 会被 Chromium 规范化成 `musepi-file://tmp/x`（首段并入 host），handler 拿不到绝对路径。旧 `omp-file://` 不再注册或接受；渲染端在读取面板标签与受管浏览器标签持久化状态时把它重写为 `musepi-file://`，旧标签仍能打开且不会暴露旧 scheme。
- **风险告知门**：agent 车道（CDP Page.navigate/Target.createTarget）导航到 file://、带凭据或异常 scheme 时先问 renderer（`managed-browser:confirm` + `confirm-result`，30s 超时自动拒绝，一次一问）；http/https/musepi-file 直接放行。拒绝时 CDP 回 `Navigation blocked by the user`，agent 立即看到失败。
- **停止按钮**：账本状态 dispatched→completed/failed/canceled；`managed-browser:stop` → `webContents.stop()` + **关闭 agent tab**（Electron debugger 接受 `Runtime.terminateExecution` 但不中止脚本，关 tab 是唯一可靠硬中止——pending CDP 调用随 target 关闭而拒绝，daemon 工具快速失败）。detach 会让 pending sendCommand resolve 而非 reject，成功标记需在 tab 存活时才写（否则覆盖 canceled）。`Runtime.callFunctionOn` 已映射到 evaluate 活动。
- 9229 remote-debugging 会把受管 view 也列成 target（agent 默认不会碰到；桥面只暴露受管 tabs）。

### 10.1 Agent 活动、接管与操作快照（2026-10-25）

- `electron/managed-browser-activity.cjs` 以 `${connectionId}:${cdpMessageId}` 为活动键。`dispatched → completed|failed|canceled` 只结束对应项，start/settle 都推送状态，`did-stop-loading` 不再结束无关输入。`state()` 优先投影当前 tab 的运行项，再选其他运行项，并给出 residency 使用的完整 `busyTabIds`；后台 tab 不会遮住或解冻其他 tab 的工作。
- `managed-browser:takeover` 只把目标 tab 的运行项标为 canceled，不停止或销毁 peer；`ManagedBrowserPane` 随后调用现有会话 `onStop`。旧的 `managed-browser:stop` 硬中止（含关闭 agent tab）保持独立。回调沿 `ChatView → ContextPanel → BrowserPane` 传递。
- worker 的 `BrowserOperationTracker` 经 `WorkerOutbound.activity` → `tab-supervisor` → `BrowserTool._onUpdate` 发出累计快照。`tab.*` helper 与增强句柄只上报动作/状态/目标，不含填写或输入文本。`RunResultOk.operations` 与最终 `BrowserToolDetails.operations` 保留同一列表，非取消失败也不丢。cmux 复用同一 tracker。原始 `page.*` 调用不猜测为高层动作。
- `ToolCard` 把结构化 browser partial result 适配给共享 renderer；`browser-activity.ts` 为单卡步骤和 `buildToolRuns` 聚合提供解析。重试恢复要求 agent/tab、规范化参数（排除 timeout）、action 和 target 全部匹配且后续成功。已恢复失败仍留在展开历史中，但不计入汇总错误数。
- `BrowserDeviceToolbar` 负责预设、宽高、显示比例和背景。`resolveViewportScale(fitScale, displayScale)` 只覆盖呈现；`syncDevice` 仍负责仿真布局，`managedBrowserSetZoom` 仍负责页面缩放。宽限制 320–7680、高限制 480–4320；`viewportOverflow` 让放大页面滚动。`BrowserControlOverlay` 经 portal 挂到根级、位于 z-900 页面宿主之上，分别呈现当前标签的接管状态与后台标签的越界提示，支持切回 agent 标签，在取消完成前阻止重复接管，并为最后一条活动保留 180ms 退出过渡。默认胶囊保持紧凑：动作图标、脉冲、主机提示和图标接管。悬停或聚焦才展开详情芯片；live region 仍播报完整状态句。账本动作映射为 navigate/click/type/scroll/wait/capture/inspect/script/hold/error。overlay 几何放在 `browser-control-action.ts`，直接写到 portal 出来的 frame 上，不重建面板 chrome。当前标签态还会在细环内挂 `.gui-browser-control-blocker`：一个 `aria-hidden`、`pointer-events: auto` 的层，取消 pointerdown／click／dblclick／contextmenu／dragstart，因此 agent 驱动期间页面无法被操作。被拒绝的交互给外层 frame 打上 1.4 秒的 `data-blocked="true"`——危险色描边、胶囊危险色轮廓，以及用 `translate` 属性做的抖动（不能用 `transform`，它承载胶囊的 `translateX(-50%)` 居中）——紧凑提示换成 `tools.browserBlockedShort`，live region 播报 `tools.browserBlockedHint`。滚轮与键盘不拦截：滚动是被动阅读，而在 peer 上打字本来就是主进程自己完成的移交。后台标签态不挂拦截层，那张页面属于用户。frame 的几何只由内联的实测 rect 决定；类里不再声明 `position`/`inset`，避免类级 `inset` 与内联 `width`/`height` 在层叠里互相覆盖。文档隐藏时暂停光谱、脉冲与扫描动画。`HostRect.clip` 在 transform 前的宿主本地坐标中应用 `viewportClip`，放大页面始终裁在真实 scrollport 内，不覆盖相邻 UI；webview 生命周期约束不变。

### 10.2 最佳实践（使用 + 工程）

**使用（desktop）**
- 模式选择：看得到 agent 的页面/在面板里登录 → `browser.gui`；用自己的 Chrome 登录态/扩展/2FA → `browser.relay`；终端或无 GUI → headless（默认）；本地开发服务器 → 保持 `restrictToPublic` 关。
- 凭据：**面板登录 = agent 立即可用**（同分区持久）；从 Chrome 一次性迁移 → 设置 → 浏览器数据 → Import Chrome Data；relay = 你 Chrome 真实 profile。所有凭据仅本地（面板恒显"仅本地存储登录状态"）。
- 登录协作（配额/看板场景）：agent 开登录页 → 面板里手动登录 → agent `waitFor`（URL/元素）或等你说"已登录" → 继续抓数据 → `board` 工具写 `~/.musepi/boards/boards.json`，`data.task` 挂刷新。
- 坑位：`browser.gui` 开而 GUI 未运行 → connected 连不上会报错（非静默 fallback，属预期）；GUI 端口被占会自动试 9230–9239，daemon 侧 `browser.guiUrl` 需对齐非默认端口；改主进程代码要重启 Electron、改 daemon 源码要重启 daemon。

**工程**
- **CDP 桥铁律**：① attach 必须等 renderer 就绪（`whenDebuggerReady`/did-finish-load），否则 debugger 永久挂死；② `Target.setAutoAttach`/`setDiscoverTargets`/`Runtime.runIfWaitingForDebugger` 永远本地应答、不转发（单会话 debugger 无子 target）；③ `Page.captureScreenshot` 拦截走 `capturePage()`；④ tab 级 `attachedToTarget`(page) 事件必须带消息级 sessionId（否则 puppeteer `#targetsIdsForInit` 永不完成）。
- 仿真面以 relay bridge 为基准（browser 级 + tab 级 setAutoAttach 双通道、TAB/PAGE 双 target、createTarget 返回 PAGE id）；升级 puppeteer 版本后先跑 E2E。
- 状态单一权威在主进程：renderer 只投影/读；layout 用单调 revision 丢晚到；URL/账本脱敏只在 main。
- 新设置：settings-schema（ui 组 "Grep & Browser"）+ GUI 设置页 + 优先级链注释 + kind 解析测试（`browser-gui-kind.test.ts` 模式）。
- 验证：单测（policy/kind）→ 隔离实例 E2E（open → puppeteer connect → 驱动 → 投影 → `fromSurface:false` 像素采样：投影区=页面底色、区外=GUI 主题）。
- i18n：键先进对应域文件 `peer-client/src/i18n/zh-CN/<domain>.ts`（英文 pass-through，en 域须同步，详见 `docs/i18n.md`），`t()` 只在 render 时，状态文案复用已有键。

## 12. 用量视图(usage.reports/托盘/ContextRing,2026-08-16)

**daemon RPC** `usage.reports`(server.ts,`session.askAnswer` 之后):会话态(`params.sessionId` → live session 的 `fetchUsageReports`)+ 全局态(无 sessionId,空态 composer 用 `ensureRegistry()` 起 registry)。返回 `{ reports, unreportedAccounts, disabledCredentials, reloginDeadlines, activeAccount? }` —— 与 TUI `/usage` 同源(`usage-shared.ts` 共享聚合),`activeAccount` 仅会话态有(● 标记)。

**数据形状**:每**凭据**一个 `UsageReport`(`provider` + `limits[]` + `metadata`);同 provider 多凭据 → GUI 端必须合并,否则:
- 渲染 key 用 `provider` → React 重复 key 警告(托盘历史 bug);
- 每凭据一个折叠区块 → 视觉上堆叠重复块(/usage 面板历史 bug)。

**合并算法**(`apps/desktop/src/components/composer/usage-panel.tsx` `UsageProviderSection`,托盘 `tray-menu-main.tsx` `buildUsageRows` 同款):
- 按 `provider` 分组 → 一个折叠区;按 `label|windowId` 分窗口 → 每个窗口一行;
- **列序是 provider 级固定序**:跨窗口平均用量降序、同分按标签 —— **禁止每窗口独立 worst-first 排序**(凭证会"左右乱窜",用户感知为错位)。列上限 4(`.slice(0, 4)`);
- 最右侧 `合计` 列:该窗口各凭据分数的**均值**(TUI 聚合语义),带分隔线;provider 排序 least-pressure 升序(TUI parity);
- 合计列 pct 只显示数字(`55%`,不带 "used")——52px 列宽放不下 "55% used"(截断过)。

**托盘菜单**(`gui-tray-menu`):固定窗口高 `TRAY_MENU_HEIGHT = 440`(main.cjs)——**不要动态 resize**(`tray-menu:set-size` IPC 已删);内容内部滚动(`__scroll` flex:1 + overflow-y:auto);footer padding `10px 10px 14px`(按钮距窗底有呼吸感)。窗口自身 acrylic(DWM),页面内容 chrome 即可。

**用量缓存**(`packages/ai` `AuthStorage.fetchUsageReports`,GUI/TUI/托盘共用):SQLite `cache` 表磁盘持久化 + 5min TTL(`USAGE_REPORT_TTL_MS`,±25% 抖动防 per-IP 429 fan-out)+ 上游失败 last-good 兜底(24h)+ in-flight 合并(多界面并发请求只打一次上游)。daemon 重启后缓存仍在;冷缓存首次查看会阻塞上游一轮(合并保证只一轮)。

**验证套路**:组件级 headless(bun build 临时 entry + 桩 `electronAPI.trayMenu`/props)→ 断言 DOM 列序/合计/无 key 警告;真实托盘需重启 Electron(主进程改动不热重载)。

## 13. slash 补全排序(2026-08-16)

`apps/desktop/src/lib/slash-rank.ts` `rankSlashEntries(entries, query, guiNative)`(会话 Composer `use-completion.ts` + WelcomeComposer 共用):
- 排序 tier:name 全等 > 名前缀 > 名子串 > 描述子串;层内 **GUI 原生命令优先**(usage/context —— composer 拦截开面板的命令,同层压过 `clear`/`compaction` 等 daemon 命令);
- 空 query 保持目录序(裸 `/` 列表不重排);非匹配项沉底保序(skill: 查询的幸存者不被丢弃);
- 纯函数 + 单测 `lib/slash-rank.test.ts`(tier/GUI 决胜/稳定序/沉底)。

## 14. 轨迹 Overview 时间轴 + 选择检视(2026-08-21)

设计规范见 `design.md` §1(轨迹时间轴与检视)。此处记数据契约与坑。

### 数据契约

- **`TrajectoryView` 新 props**:`roundDurations?: RoundDurationMap`(即 `ReadonlyMap<number, number> | readonly (readonly [number, number])[]`;GUI store 暴露 Map 形态,持久化快照/测试以数组形态出现)。来源 = daemon `agent_end` 冻结的整轮用时,键 = 该轮**末条 assistant 消息 tsMs**(`session-store.ts`/`MaterializedView.#roundDurations` 同源)。
- **`trajectory-data.ts`**:事件新增 `tsMs`(数值时间戳);`buildTrajectoryTree(entries, roundDurations?)` 输出的 `TrajectoryTurnGroup` 新增 `startMs`(组内首事件)/`endMs`(组内末事件;**roundDurations 命中时闭合为 `startMs + roundDurationMs`**)/`roundDurationMs`。未命中的 turn **绝不虚构**回合时长(replay/历史会话无 agent_end 即无)。
- **`isTrajectoryEventInRange(ev, startMs, endMs)`**:闭区间判定;**无 `tsMs` 的事件永不命中**(区间模式从不误亮未知时刻)。纯函数,组件与测试共用。
- **`usage`/`durationMs`/`ttftMs`(2026-08-21 补)**:wire `AssistantMessage` 自带 `usage(WireUsage)`/`duration`/`ttft`(settled 回合才有)——MaterializedView **整存 wire message**,所以 `snap.entries[].message` 原样携带,轨迹事件直接提取,**零 daemon 改动**;与 transcript usage 行(`peer-client Transcript.tsx usageRow`,`display.showTokenUsage` 门控)同源。未 settled 的 assistant 事件不虚构统计。
- **`TimelineOverview`**:时间域 = 全部 turn 的 [最早 startMs, 最晚 endMs];无有效时刻(max ≤ min)直接返回 null 不渲染。
- **系统事件细节**：`model_change` 与 `thinking_level_change` 的 body 包含前后模型、角色或思考级别。这些值保存在 `TrajectoryRunState` 中，因此增量派生仍能生成正确的旧值 → 新值变化。事件行和检视器都会显示该 body。
- **历史窗口身份与拓扑**:事件 id 来自源 entry/tool-call id,不来自加载窗口内的 journal 轮号。`TrajectoryTurnGroup.id` 是轮起始 entry id,`parentId` 记录最近的父轮,`trajectoryTurnKey` 是共享 UI 状态键;因此地图展开、轨迹折叠/选中、React key 和区间滚动目标在历史前插后仍指向同一轮。无 active-path 时的分支回退索引所有 entry 类型,包括 advisor `custom_message` 链节;嵌套分支边使用记录的父轮,即使父轮自身也在支线。
- **当前 UI 生命周期契约**：`Transcript` 按会话 id 设置 key，顾问会话的局部 UI 状态不会在返回主会话后残留。`TurnMapCanvas` 接收 `composerInset`，并将其用于适配、聚焦、裁剪、迷你导航几何和控件位置。`conversation.input.left` 在输入框上方与连接器并排挂载，队列状态行不增加额外左内边距。Markdown 所见即所得使用较窄页边距和紧凑工具栏。`HtmlPreview` 注入文件的基础 URL，并使用明确的全高 iframe。
- **内置浏览器就绪与关闭**：`ManagedBrowserController` 在发送 `create-tab` 前等待 `managed-browser:host-ready`。peer 绑定比较受管 Session 的存储路径，而不是 `Session` 对象身份。`Page.close` 和会话级 `Target.closeTarget` 共用卸载 → 销毁链；`handleTabDestroyed` 为所有已连接 session 发出 `Target.detachedFromTarget`，比较前把数字和字符串 tab id 统一为字符串。Puppeteer 原生 `page.close()` 必须依赖该事件才能完成。

### 组件行为

- 拖拽区间:**pointer capture** + 位移 ≥3px 才提交;单击段 = 选中该整轮、单击空白 = 清除;`msAtClientX` 经 `getBoundingClientRect` 反算,零 re-render 依赖。
- Esc 键:**先清区间、再清选中**(`window` keydown,依赖 [range, selectedId]——与模态键盘契约同序)。
- 聚焦 = **置灰不裁剪**(`.traj-event--dim` 0.35 + saturate .6)。
- 地图数据增长不会强制重新 fit:仅初次适配、显式重置和真正切换横/纵方向会触发 fit。Overview 轮段、地图轮卡、可跳转事件行和独立分支折叠按钮都把单击操作暴露给 Enter/Space,并带可见焦点样式。

### 坑

- **TS 属性收窄不进闭包**:`onPointerEnter={() => d(group.startMs)}` 内 `group.startMs` 被 TS 判回 `number | undefined`——处理器用前先拷局部常量(`const start = group.startMs`)。
- **图标**:oc-icons sprite **无 `focus-3`**——聚焦 chip 用 `target`;新增图标需进 `vendor/oc-icons/sprite.ts`(脚本生成,勿手改文件头)。
- **`fractionalSecondDigits` 不走 TS lib 保证**:精确时刻提示手动拼 `.mmm`(`getMilliseconds().padStart(3,"0")`)。
- **跳转按钮包裹整行 = 行宽塌缩 + 点击吞并**(2026-08-21 真实渲染回归,已在隔离实例 CDP 实测定位):
  1. **flex 塌缩**:把 `.traj-event`(flex,内容 pre-wrap)包进 `display:flex` 的 `.traj-event-jump` 按钮后,行被按 min-content 收缩到 **~83px 宽**(`traj-content` 塌到 11px)、`pre-wrap` 文本逐字换行叠成 **~1000px 高**;加 `flex:1 1 0%` 反而更糟(4px)。**改用 grid `1fr auto`**(`.traj-row { display:grid; grid-template-columns:1fr auto }` + `.traj-event{min-width:0}`)一次性撑满 227px,运行时验证通过。教训:窄面板里 flex 自动收缩 + pre-wrap 内容 = 灾难,1fr 网格列最稳。
  2. **点击语义错位**:按钮包裹行后,点行 = 触发按钮 onClick(跳转 transcript),`traj-row` 的"选中"永远点不出来 → 检视器不可达。修复:行是普通 div(点击选中),跳转改为**独立 hover 显现的小箭头按钮**(`.traj-row:hover .traj-event-jump{opacity:1}`,按钮 `stopPropagation`)。
  3. **提示被裁**:`.traj-ov-tip` 原来放 `overflow:hidden` 的 `.traj-ov-track` **内部**,顶部被裁(实测 tipY 紧贴 trackTop)。移到 wrap 层(track 的兄弟,同宽同坐标空间),`bottom: calc(100% + 6px)` 悬浮条上方。
  - **验证套路**:隔离实例(`electron . --remote-debugging-port=9224 --user-data-dir=/tmp/<name>`)连接→点会话→点轨迹 tab→CDP `Runtime.evaluate` 量 `.traj-event`/`.traj-content`/`.traj-ov-tip` 的 `getBoundingClientRect()`(行宽应 ≈227、内容 ≈155、tipY 在 track 上方);构建用**完整 `bun run build`**(`build:bundle` 只产哈希名 html,缺 `index.html`,reload 会 ERR_FILE_NOT_FOUND)。

### 验证

`apps/desktop/test/trajectory.test.ts` 10 用例(tsMs 提取/turn 时序/roundDurations Map+数组形态/未命中不闭合/范围判定/usage·duration·ttft 提取);`tsgo -p tsconfig.json --noEmit` 全绿;`bun run build:bundle` 通过。CDP/截图验证按 §8 工作流。

## 15. 消息树数据 seam(/tree 语义,2026-08-21)

命名规范化见 `docs/gui/design.md` §0(会话列表/消息树/轨迹 术语表)。此处记数据契约:

- **现状分裂**:TUI 消息树靠会话级 `session-manager` 的 `leafId()` 在建 entry 时写死 `parentId`(`session-manager.ts:1091`);wire message 事件**全程不带 parentId**;`MaterializedView` 投影消息时硬编码 `parentId: null`(`materialized-view.ts`),仅历史/持久化快照(`fromSnapshot` 原样存储)与老版 transcript 读取路径(server.ts ~397)保留真实 parentId。
- **已落地(向前兼容)**:
  - `wire/src/index.ts`:User/Developer/Assistant/ToolResult 四角色 message 加可选 `parentId?: string | null`(live 事件暂缺)。
  - `MaterializedView.#upsertMessage`:`parentId: message.parentId ?? null`(带即保留,缺即 null)。
  - `apps/desktop/src/lib/message-tree.ts`:`buildMessageTree(entries)`/`flattenMessageTree`——从 entry 的 id/parentId 建分支树(孤儿作根、自环安全、兄弟保序);历史快照立即可用,测试 6 用例。
- **live 消息树的剩余 seam**:daemon 发射端在 message 事件上打标(`agentSession.sessionManager.leafEntry()?.parentId` 于转发点 server.ts `agentSession.subscribe` 处)——落实后 GUI 轨迹面板即可加「时间线/分支树」切换(复用 `buildMessageTree`)。
- **2026-09-24 更新**:`buildMessageTree` 唯一的画布消费方(`SessionTreeCanvas`)已下线——会话地图收敛为单一轮级视图(§24)。数据 seam 保留:TrajectoryView 的分支树模式仍从 `buildMessageTree` 渲染,live `parentId` 打标依旧是 live 分支视图的前置条件。

- **2026-11-07 打标只连到消息祖先,投影层补回卡片链**:`stampLiveMessageParentId` 把新消息挂到「最近的 MESSAGE 祖先」上(该函数还要服务 model_change/thinking_level_change 这类没有 messageKey 的叶子),于是顾问卡与它之后的助手回复成为**同父兄弟**——卡片一拿到回复就掉出活跃路径(转录里闪过即消失),地图把它读成上一轮的「重答」分支,画布比轮数标签多一格(实机回归,会话 01a1a5a1)。修复放在投影层而非打标层:`MaterializedView` 在日志序相邻 + 同父 + `display` 可见三条同时成立时,把新消息重新挂到那张卡片上(`#attachToSplicedCard`),user 消息永不重挂(撤回后旧分支的建议不能复活);卡片自身被 `message_end` 重投影时保留已解析的父链。`apps/desktop/test/advisor-live-chain.test.ts` 把「投影 → 活跃路径 → 轨迹 → 地图」整条链路串起来,并保留一份未修复形态的对照,断言它会复现消失与假分支。仍待处理的同类缺口:`DaemonServer.#leafMoveSnapshot` 的活跃路径只收 message 行,树操作(撤回/切分支)后卡片仍可能从 pinned 路径里掉出去。

## 16. 转录自定义消息渲染 + 流式 markdown 契约(2026-08-22)

`peer-client` `components/transcript/Transcript.tsx` 的 `custom_message` 分支按 `entry.customType` 分派,已处理:

| customType | 渲染 | 数据来源 |
|---|---|---|
| `collab-prompt` | 用户行 + 来源 badge | `details.from` |
| `ttsr` | `TtsrBlock`(警告折叠) | `details.rules[]` |
| `irc:*` | `IrcCard`(`.tr-irc`):路由由 `details` 组成、按 kind 分级、正文 3 行截断;同双方连续行共享一次表头 | `details.from/to/message/body/replyTo`;`content` 的路由头/提示模板永不渲染 |
| `async-result` | `.tr-async-result` 卡片(每 job 一行「✓ 后台任务已完成 [type] id (耗时)」) | `details.jobs[]` |
| `advisor` | `AdvisorBlock`(severity 色 rail + badge、blocker 计数、>3 条折叠) | `details.notes[]` |
| 其他 | 默认 `tr-custom`(chip `customType` + `content` markdown) | — |

**铁律**:模型-facing 模板(`<system-notice>`、`<advisory severity=…>`)只存在于 `content`(给 LLM 的 payload),GUI 渲染器**只读 `details.*` 干净文本,绝不把模板正文渲染给用户**——`async-result`/`advisor` 都是 2026-08-22 补上 GUI 渲染(此前落入默认 `tr-custom`,把 `<system-notice>`/`<advisory>` XML 原样显示,与 TUI 的 `buildAsyncResultBlock`/`createAdvisorMessageCard` 不对齐)。

**IRC 行**(`client-core/src/lib/irc.ts` + `components/transcript/irc-message.tsx`):`irc:relay`/`irc:autoreply` 的 `content` 自带 `[IRC a → b]` 路由头,`irc:incoming` 的 `content` 是渲染后的 `irc-incoming.md` 模板。`ircPresentation` 优先读 `details`,旧快照缺失时剥离这两种形状;会话自己一侧的 `from`/`to` 留空,由各端自行命名。`ircPairKeyOf` 不区分方向,回复沿用上一条路由,一段连续消息只在首行显示表头。正文超过 3 个非空行时截断并提供显式展开。Markdown 导出(`desktop-app/src/lib/session-markdown.ts`)复用同一份 presentation,输出 `## IRC · from → to`,导出的记录不再丢失 IRC 流量。

**行高由虚拟列表独占**:transcript 行不得使用 `content-visibility` 或内在尺寸兜底。行高会异步变化——widget iframe 在挂载后才上报高度、图片解码、折叠 morph 运行——Chromium 会把被跳过的行按 `contain-intrinsic-size` 计高,于是虚拟列表按折叠后的 60px 行布局(实测 686px 的 widget 行只量到 72px):相邻行重叠、尾部出现空白。虚拟列表自己的窗口化是唯一的离屏优化,`tr-row` 保持正常布局。widget 页面通过 `widgets/html.tsx` 的探针上报内容高度:root 只在内容溢出视口时采用;否则取 body 内容范围(仅统计在流子元素,因此 `body{height:100%}` 的拉伸页也能缩回);贴在 frame 底边的滚动容器会撑高 frame 而不是内部滚动(只保留一个滚动条,其撑高值在该容器自身高度不变期间被记住);只有当宿主封顶 frame 时,页面才拥有自己的滚动条与滚轮所有权。

**bot 聊天 reaction 停靠药丸（W440/W464）**：已选 reaction（用户与 bot 的条目聚合为 emoji + ×N 计数，mine 高亮）不再作为 chip 坐在 hover 动作行里。它们渲染在 `.tr-body` 内的 `.tr-bot-reaction-dock`，作为在流 flex 行贴齐气泡右下角（右侧外悬 5px；首行横跨气泡底边——12px 压在气泡上、12px 落在下方，由 `--tr-reaction-dock-overhang` 控制），用户/助手气泡、房间行与手机 flex 列布局因此共用同一个锚点。2px 画布底色分隔环（box-shadow spread）加渐变/内高光/投影给每颗 24px 药丸贴纸浮雕质感。换行时停靠层向下延伸到气泡下方并撑高 body，不再向上盖住文字；`.tr-row--has-reactions` 只在有 chip 时出现，用 `--tr-reaction-hit-pad + 3px` 给 `.tr-actions` 留净空（粗指针保持 24px 视觉药丸，通过不可见 `::before` 把命中区扩到 44px，停靠层间距同步放宽到 20px；减少动效与 `gui-motion-off` 照旧关闭过渡/按压）。每颗 chip 保留回应者：`aggregateReactionChips` 聚合条目（用户排前），hover/键盘聚焦经共享 title 提示显示 `reactionChipSummary`——「你、小研 用 ❤️ 回应了」/「You, Xiaoyan reacted with ❤️」（`by:"user"` 显示本地化的你，bot 用显示名、缺省回退 id；legacy 仅自己的 pick 显示「你 用 … 回应了」）；文案键为 `settings.botReactedWith`、`settings.botReactYou`、`settings.botReactListSeparator`，共享 `.gui-tooltip` 为 `pointer-events: none` 且在触屏外壳抑制。服务端投影（`serverReactions`/`onToggleReaction`）继续拥有聚合与切换；复制 HTML 的克隆会剥掉该停靠层。面向模型的 reaction 上下文（安静备注、空闲关闭会话的 outbox 回放、视图键条目 id）见 [bot-lane.zh-CN.md](../bot-lane.zh-CN.md) § 消息表情回应（reaction）。皇冠与模型品牌盘（`.gui-agent-avatar-badge`）统一为同一套浮雕材质：径向表面、内高光/暗边、投影，以及 2px 面板底色环（`--color-surface`）把固定 17px 的跨越式徽章从头像图案中切出来（tile/row 宿主只裁剪图案子元素）。契约：`packages/client-core/test/bot-reaction.test.ts`、`packages/client-core/test/transcript-interactions.test.tsx`、`apps/desktop/scripts/gui-probe-scenarios/bot-reactions.tsx`（桌面、双方气泡、无 reaction、hover、换行）、`bot-reactions-mobile.tsx`（≤640px 布局 + 粗指针命中区）、`bot-crown-badge.tsx`（tile/row 分隔环与材质）与 `bot-avatar-badge.tsx`。

**bot 聊天时间/未读槽与单张通知卡回退（W479）**：bot 聊天的时钟与未读标记是 `.tr-body` 的直接子元素，排在消息内容与在流的 `.tr-bot-reaction-dock` 之后。用户行把它们右端对齐（`align-self: flex-end`、文字右对齐）；助手/房间自定义行左端对齐，房间行的前导头像列会让它们缩进 `28px`，与气泡左缘对齐。气泡 `display: none` 与 `.tr-row--dm` 的隐藏规则已删除（#W230/#W236 被替代），因此时间在气泡/平铺布局和私聊房里都常驻，换行的反应胶囊向上方撑开而不是盖住时钟。时间用 `hourCycle: "h23"`，渲染为 `<time className="tr-bot-time" dateTime={title}>`。已读跟踪把人的提示视为普通 user 消息或 `room-message` 人声行；它之后的任何 assistant 消息或 bot 房间行都会消费它，正在流式回答的最新提示按已读处理。`EntryRow` 的 memo 比较器加入 `unread`、`botChat` 与 `directRoom`，因此提示被消费后能从「未读」刷新为对应时间。房间消息行在私聊房和群聊房都把 `botChat` 与人声的 `unread` 传给 `Row`；群聊房仍不传 `id` 和动作处理器（不生成反应存储键/控件），私聊房保留引用/更多动作。契约：`packages/client-core/test/transcript-interactions.test.tsx`、`apps/desktop/scripts/gui-probe-scenarios/w479-bot-clock.tsx`（桌面与手机宽度的气泡、平铺、私聊房和群聊房）以及 `bot-lane-layout.tsx`（`visibleTimes: 4`）。另外，`packages/client-core/src/styles/overlay-fallback.css` 在减少透明度与无 backdrop-filter 的回退里命中 `.gui-action-toast-pane`、`.sh-toast-pane` 与 `.gui-update-toast-pane`（绝不命中方形动画外盒 `.gui-action-toast`/`.sh-toast`/`.gui-update-toast`），而 win32 回退块不列出任何通知卡，因此桌面实时通知、手机底部条与 OTA 更新 toast 在 Windows 上保留真实液态玻璃的 tint、warp 与 frost（与 KiroCrew 材质一致；win32 回退填色先打在动画外盒上会露出矩形底板，改打在卡面上又会把玻璃换成实色卡）。减少透明度还会隐藏 `.gui-liquid-glass-warp`，并给 frost 的 `backdrop-filter: none` 加 `!important`，避免运行时写入的 `[data-lg-filter]` 规则压过它而继续采样。`apps/desktop/scripts/gui-probe.ts` 现已拼入这份入口导入的样式表，契约在 `apps/desktop/test/action-toast.test.ts`、`apps/desktop/test/update-toast.test.tsx`、`apps/desktop/test/glass-fallback.test.ts`、`apps/desktop/scripts/gui-probe-scenarios/w479-single-toast.tsx`（忙碌/柔和背景上的桌面单卡，明暗主题）、`w479-mobile-toast.tsx`（手机底部条单卡）与 `w479-update-toast.tsx`（忙碌背景上的 OTA 更新 toast）。Chrome 159 headless 与离屏/软件合成的 Electron 截图都会把过采样的 `backdrop-filter` 溢出圆角（本材质与 KiroCrew 原语皆然）；真实 GPU 合成的可见 Electron 45.3.4 窗口（`gpu_compositing: enabled`、ANGLE D3D11）两者都渲染干净，圆角裁切请以该路径验证（`.tmp-verify/electron-glass-probe/`）。

**bot 聊天消息工具栏与头像岛形变（W444）**：hover 动作行（`.tr-actions`：快捷表情、全量面板 `+`、更多、引用）与右下角 reaction 停靠药丸只属于真正的消息行。`Row` 的 `messageActions` 默认为 true；`EntryRow` 对 assistant 消息传入 `hasTextBlock(msg.content)`，因此只有思考内容或只有工具调用的 assistant 行（归类为 `work`）不再画工具栏和停靠药丸，用户提示与正文回复保持原样；合成的活动折叠行与工具汇总行没有动作处理器，也从不画工具栏。另外，头像岛到右侧面板身份头的共享元素转场此前失效：`gui-chat.css` 同时给 `.gui-agent-island-avatar` 和面板身份头像挂了 `agent-island-surface`，而头像岛在面板打开后仍然挂载，新快照里出现两个同名元素，Chromium 跳过了这组转场（`Unexpected duplicate view-transition-name`）。现在 CSS 只命名目标面板头像；起点由 `morphSurfaceFrom` 在旧快照内联命名（`morphSurfaceBack` 在同方向给头像岛内联命名）。契约：`packages/client-core/test/transcript-interactions.test.tsx`、`apps/desktop/scripts/gui-probe-scenarios/agent-island-morph-pair.tsx`（打开与收起都产生 group 动画且只有一个命名者）与 `vt-name-scoping.tsx`。

**实时通知与桌宠上的 bot 形象（W445）**：来自 bot 会话的实时动作通知（`meta.member` 为 bot id）会在图标位显示该 bot 的头像，并在标题上方以该 bot 的配置配色显示名称——`ActionToastStack` 接收外壳注入的 `botSender` 解析器，把名单中的 `avatar`/`color` 与取回的照片数据映射为 `NotificationFace` 的 `avatar`/`senderLabel`/`senderColor`。铃铛行共用同一个 `NotificationFace`，并通过 `useMemberResolver` 给名字上色。桌宠气泡窗口在属于 bot 车道的 `CompanionSessionCard`/气泡载荷里收到 `CompanionBotIdentity`（由 `app.tsx` 通过 `companionBotFor` 从 `session.list.agentRole.ownerId` 加 bot 名单与照片解析），在卡片正文上方画出一行头像 + 染色的名称；工作台卡片保持原样。提问／子任务的伴侣派发现在会带上会话 id，因此它们的气泡也能解析出对应 bot。契约：`packages/client-core/test/companion-bot-identity.test.ts`、`apps/desktop/test/action-toast.test.ts`、`companion-bubbles.test.tsx`、`notification-center.test.tsx`、`gui-probe-scenarios/w445-bot-identity.tsx`。

**头像岛实时活动与 DM 胶囊动效**：`useMorphWidth`（`packages/client-core/src/lib/scene-morph.ts`）改用共享 JS 弹簧（`spring-motion`）驱动岛体宽度，重定目标时保留实时宽度/速度，落定后释放内联几何；`gui-vt-bot-marker` 期间保持目标胶囊自然宽度，避免 View Transition 快照被钉在旧药丸宽度。`IslandDeck`（`packages/client/ui-agents/src/client/island-deck.tsx`）对 `HeightMorph` 传 `fade={false}`，折叠时追加脱离文档流的 `.gui-island-deck-exit`/`.gui-island-pod-panel-exit` 快照让行/面板在收起过程中保持绘制；`HeightMorph` 暴露 `onSettled`（钉住期间带 `data-morphing`），`ChatView` 据此把实时舱高逐帧写入 `--gui-island-deck-h`，不再只在首尾跳变；其中途重定目标改为临时解除 pin 同步测量自然内容高度（浏览器会把 `scrollHeight` 夹到钉住的 `clientHeight`，导致收起到 0 时重定到旧高度并在第 1 帧就落定），写入的高度夹在 0 以上，避免弹簧下冲写出非法负值。`gui-chat.css` 修复通知入场动画（`gui-island-notice-in`、`--ease-appear-snappy`；旧 `--gui-island-stretch-ease` 未定义导致整条简写失效），补舱线/退出样式与 `bot-marker-capsule` 旧/新 VT 曲线；`gui-side-panel.css` 补 DM 胶囊/分段过渡与 `.gui-dm-close-row` 入场动画；`shell.css` 补移动端 deckwrap/backdrop/notice 动画及减少动效关闭。契约：`apps/desktop/test/island-motion.test.ts`、`dm-room-hover.test.ts`、`gui-probe-scenarios/island-notice-stretch.tsx`（`island-deck-collapse-motion`、`island-deck-fold-animate`、`island-pod-collapse-motion`、`island-dm-switch-motion`）。

**bot 车道菜单、DM 悬停交互、DM 标签过滤与群聊胶囊（W447）**：主 bot 的车道菜单现在只有一个「替换主 bot」入口，打开 `ReplaceMainDialog`（`replace-main.tsx`，`DialogFrame` + 带形象与标题的候选行），不再平铺多条「替换主 bot 为 X」；选中候选执行同一条 `setMainBot` 提升写入。DM 房间头部胶囊（`BotDmCapsule`）现在是整个悬停面：`pointer-events: auto` 让 `:has(> .gui-bot-dm-capsule:hover)` 能驱动岛体悬停底色并在胶囊任意位置显示 `DmIslandCloseButton`（不再只在 bot 名字段或关闭钮角落出现），`:has(> .gui-bot-dm-capsule .gui-bot-dm-capsule-seg:active)` 复刻岛体按压缩放。`DmCloseCapsule` 补了悬停抬起/加重阴影与按压缩放过渡（含减少动态效果与 `gui-motion-off` 关闭）。daemon 的 `session.list.agentRole` 现在为双 bot 私聊房带上 `dm`（`groupAgentFacts` 读取房间记录 → `groupDm`，`agentRoleOf` → `dm`），`isDirectRoomSessionRole` 把这些行从 bot 车道顶栏标签条里滤掉，只保留 bot 与群聊。普通群聊房在同一个岛体内渲染 `BotRoomCapsule`——成员头像堆 + 房间名（活动目标时换成目标文案）+ 箭头，无角色标签/状态行，点击切换房间详情（goal/hold/works 舱不变）；只剩一名成员的 DM 残存房仍回退到岛药丸。契约：`bot-lane-plugin.test.tsx`、`bot-lane-open.test.ts`、`chat-view-agent-island.test.tsx`、`dm-room-hover.test.ts`、coding-agent 与 client-core 的 `agent-role.test.ts`、`session-kind.test.ts`、`gui-probe-scenarios/w447-bot-menu-dm-room.tsx`。

**bot 列表对齐与分组用户侧（W450）**：Bot 面板的「群聊」与「Bot」两组现在共用同一条左边线——`.gui-bot-list` 去掉重复的水平 inset（旧的双重 inset 让所有 bot 行/标题比上方群聊行/标题右移 10px），6px 卡片间距改为与共享 2px 行律一致；所有分组标题统一用 `.gui-side-panel-section-title.gui-bot-section-title`（首个以外上边距 10px，加 2px 列表间距=组间 12px）。`.gui-side-panel-row.gui-bot-row` 静息为扁平行（透明背景、无描边/阴影），只有当前行（`aria-current="true"`/`aria-selected="true"`/`.gui-side-panel-row--active`，含悬停态）带着色底 + accent 发丝外框；悬停只是轻微底色、无边框，选择器优先级压过后加载的 `gui-glass.css` 通用行规则。群聊行也有当前态了（`activeGroupId` 用房间 `sessionId` 对照宿主会话）。分组用户侧打通：空分组带 0 计数照常显示；默认「Bot」标题移入与行相同的 `rowItems` 流（旧实现标题在自定义分组上方、行却在下方，导致未分组 bot 看起来像属于最后一个分组）；分组标题是折叠按钮（`aria-expanded`、`data-collapsed`、箭头旋转，localStorage 键 `musepi-gui-bot-sections-collapsed`，删除分组时清理）；bot 菜单补齐 DS Bot 式移动面——「移至分组」标题 + 可勾选分组行（`role="menuitemcheckbox"`/`aria-checked`，点当前分组=移出）、显式「移出分组」以及「移至新分组…」（没有分组时直接显示此项；弹窗输入名称后把 bot 直接放进新分组保存并采用 daemon 生成的 id；取消不写任何东西）；分组标题菜单隐藏不可用的边界上/下移。新增中英词条（`botsMoveToSectionLabel`、`botsMoveToNewSection`、`botsUnsection`、`botsSectionExpand`、`botsSectionCollapse`）在 `agents.ts`。契约：`bot-lane-sections.test.tsx`（渲染/空分组/折叠/本地持久化、移入移出、移至新分组与取消、新建/重命名/排序/删除/生成 id/重载往返、群聊当前态）、`bot-lane-list-style.test.ts`（puppeteer 真级联对齐、静息无框、悬停轻底、仅选中带外框）与 `gui-probe-scenarios/w450-bot-list-sections.tsx`。分组模型侧工具/提示词留给另一单。

**群聊行像 bot 一样拖拽置顶/隐藏（W452）**：群聊行现在可拖拽（`groupDragProps`，自有 MIME `application/x-musepi-group`，拖拽图像取 `[data-group-face]` 头像堆），复用 bot 车道的三个投放区：置顶区（tile/pinned zone）进入 armed 并显示群聊 ghost（`[data-group-ghost]`，成员头像 + 群名；投放后 `group.upsert` 写 `pinned = true`，该群聊排到群聊区最前），列表区给已置顶群聊取消置顶，底部隐藏区用于隐藏群聊（armed 文案 `agents.groupsDropToHide`「拖到这里隐藏这个群聊」）。`draggingRef`/`dragging` 改为带类型的 `{ kind: "bot" | "group"; id }`，投放区按载荷类型 + kind 判定，bot 拖拽不会被当成群聊（反之亦然），置顶区内的手动排序处理器忽略非 bot 拖拽。群聊位置写入在 `room-flags.ts`：`pinRoom`/`hideRoom` 共用一次 `group.get` → `group.upsert` 的读改写，只翻目标布尔值，保留兄弟标记（隐藏时保留 `pinned`，置顶时保留 `hidden`）以及 responder/bulletin/todos/goal；`dropRoomPinChange`/`dropRoomHiddenChange` 决定投放区是否接受。群聊菜单在打开/设置/置顶/删除之外新增「从列表中隐藏/在列表中显示」（`data-group-action="menu-hide"`，title 用 `agents.groupsHideHint`「搜索仍然能找到它。」）。隐藏的群聊立即离开普通群聊列表，但搜索（房名/动态/成员名）仍能找到，与隐藏 bot 规则一致；隐藏/显示/置顶/取消置顶都经 `group.upsert` 落盘，daemon 会保存显式 `false` 并清掉被清除的标记，`group.get`/`group.list` 往返一致。契约：`apps/desktop/test/bot-lane-room-drag.test.tsx`（helper 规则、缺失房间拒绝、读写保留整份身份与双向切换、真实 dragstart/dragover/drop 的置顶→取消置顶/隐藏全流程含 armed/over/ghost、搜索找回隐藏群聊及菜单恢复、pinned+hidden 往返）、`group-service.test.ts`（pinned/hidden 落盘往返与整份替换清除）、`gui-probe-scenarios/w452-room-drag.tsx`（拖拽中状态、投放结果、群聊菜单帧、bot 拖拽回归）。

**bot 列表拖拽目标与列表视觉（W478）**：`.gui-bot-list` 改为 `flex: 1 0 auto; min-height: 72px`，空列表或全部置顶时仍铺满面板剩余高度作为取消置顶落点；隐藏区从 `.gui-side-panel-scroll` 移到面板底部，并在 W492 起改为只在拖动可隐藏的 bot／群聊时渲染（`dropHiddenChange`/`dropRoomHiddenChange`；静息没有隐藏条、文字占位或占位高度，拖拽中 `--armed`/`--over` 40px，主 bot 与已隐藏对象不会让它出现）。`BotLanePanel` 新增 `sectionDropProps`/`sectionArmed`/`sectionOver` 与 `sectionDropKey`：拖动列表 bot 时其余分组（以及拖拽中临时出现的空未分组标题）进入 armed，放下调用 `moveBotToSection`；置顶磁贴不参与分组目标（`sectionDragBot` 跳过 `tiles`）。列表行头像改为 `AgentAvatar size={46}` 配 46px 槽位（群聊头像堆同为 46px、成员头像 28px，名字保持同一 x），行高 `min-height: 72px; padding: 10px; gap: 12px`；列表头像角标缩到 0.68、未读圆点 5px；`.gui-bot-row-name:has(.gui-bot-row-main, .gui-bot-row-private) .gui-bot-row-title` 在带状态胶囊的行隐藏角色标签，主 bot 名字不再被挤成「鲸…」。`BotManagePane` 的 hero 与设置身份头像去掉 `badge`/`modelBadge`（右侧面板不显示角标）。契约：`apps/desktop/test/bot-lane-plugin.test.tsx`（静息无隐藏区、仅拖动可隐藏对象时在滚动列外出现、分组／未分组拖拽与同组空操作、置顶磁贴不点亮分组标题）、`apps/desktop/test/bot-lane-list-style.test.ts`（W492：静息无隐藏条、拖拽中 40px 在滚动列外、reduced-motion 关闭动画）、`gui-probe-scenarios/bot-lane-drag.tsx`（改前／改后几何：行高 47→72px、头像 32→46px、静息无隐藏区、拖拽中滚动列外 40px armed、全部置顶时列表落点 0→约 300px、hero 角标 1→0）。

**冷启动恢复目的地 + bot 交回状态（W485）**：持久化的活动会话 id 旁边新增车道提示 `musepi-gui-active-lane`（`{ id: "bot" | "group", name?, ownerId?, dm? }`，由选中车道的 effect 与 `musepi-gui-active-session` 一并写入，选中 coder 会话时清除）。`apps/desktop/src/lib/boot-restore.ts` 在模块加载时 seed 该角色（`seedAgentRole`），`contributedDestinationId` 初始化器据此直接把首帧画在 `"bot"`，不再先闪「会话」：旧竞态下会先出现工作台侧栏，并且会话标题位把 bot 的脸+名字+「…」菜单当成会话标题渲染，直到扩展注册表返回、目的地同步才纠正。`driveBootRestore` 在 socket 打开的瞬间就并行发起 `bot.list`/`group.list`（不再等非空 `session.list`），用真正的 `sessionsLoadedRef` 标记（空的 meta 也算已加载），每 25ms 重新评估而不是 500ms tick；陈旧 id 会清掉两个持久化键并把乐观车道目的地退回 home。贡献目的地面板尚未解析（`activePanelId === null`）时向 header 传 `sidebarDocked={false}`，让 spacer 让开命令胶囊；`activeDestinationPanelId` 也不会在贡献目的地 id 下回退到 `"home"`。bot 列表状态对齐 DS Bot 的 `bot-status.js`：daemon `botActivity` 增加 `waitingFor: [{ botId, name, since }]`（来自 `bots/work.ts` 的 `waitingWorksOf`：自己交出去且仍 `running` 的委派），`apps/desktop/src/plugins/bot-lane/status.ts` 推导 working/waiting（本地化「等 {names} 交回」+ `minutesLabel` 的 `4m`/`1h 10m`）/ idle，行上带 `data-bot-status`、`data-bot-activity`、`.gui-bot-row-activity--waiting`，等待文案拆成可截断的标签 + 不截断的时长段；`EventService.broadcastBotsActivity` 与 `bots.activity` 在回合开始/结束及委派生命周期变化时推送，列表立即重读；分钟级新鲜度由 15 秒轮询/推送刷新。契约：`apps/desktop/test/w485-boot-restore.test.ts`、`bot-lane-plugin.test.tsx`（行状态与 `bots.activity` 刷新）、`packages/coding-agent/src/bots/work.test.ts`（`waitingWorksOf`）、`apps/desktop/scripts/gui-probe-scenarios/w485-bot-status.tsx`。

**左栏目的地首帧齐全：导航元数据与编译载荷解耦（W488）**：左栏不再等 `extensions.list` 扫完所有能力并编译 slot 载荷。`ExtensionService.nav()`（`extensions.nav`）只读模块发现与构建清单（复用 `loadAllExtensions` 的启停门控，不读插件清单、不挂载校验），返回 `destinations` + `slotKeys`；启停列表走 `Settings.init` 而不是 `ensureRegistry`，不等模型/agent 发现。`extensions.list {components:false}` 也带同一份仅清单来源的 `destinations` + `slotKeys`。`build-plugins.ts` 把 `destinations.register`/`registerDestination` 字面量提进 `manifest.json.destinations`。`packages/client-core/src/lib/slot-registry.ts` 新增 `prefetchExtensionRegistry(rpc)`（桌面 socket 打开即调用，不等 React 挂载），先 `extensions.nav` 再顺序 `extensions.list {delivery:"url"}`，导航元数据与编译后的 `data` 分开存，全量载荷与 `extensions.changed` 到达时对账；结构相同不触发通知，图标顺序不闪烁。`useExtensionDestinations` 优先用 nav 目的地；`useSlotClaimed` 用 `slotKeys` 门控内建 scheduled/board/capability 行与 artifacts/prboard 页面；停用/移除的插件在两个投影里都消失。`sidebarPanelPresent`（`apps/desktop/src/lib/sidebar-surface.ts`）只有在插件目的地的侧栏槽位贡献进入注册表后才把该目的地算作已停靠，避免顶栏 spacer 让 bot 车道标题首帧压住命令胶囊。全量列表不再每次重读插件清单，去掉约 5.5s 的 `manifests` 段；`manifest.json.surfaces` 标明无 UI 表面的插件不再被 slot/markdown 收集器挂载。契约：`extension-nav-metadata.test.ts`、`extensions-slot-registration.test.ts`、`slot-registry.test.tsx`、`w488-rail-nav.test.tsx`、`plugin-manifest.test.ts`、`sidebar-surface.test.ts`；启动探针：改前首帧 3 个图标、其余约 8s 后才齐；改后首帧 8 个全齐且顺序一致（nav 约 1.3s，全量约 2.5s，外壳首帧早于全量载荷）。

**二级面板折叠按钮的层级与布局（W493）**：同一枚 `SidebarToggleButton` 在停靠、预览与折叠三态始终停在面板槽同一个固定矩形上（top = 顶栏 + gutter + 26px 按钮与 30px 控件行高差的一半；尺寸/座位 token `--gui-sidebar-toggle-size: 26px`）。keeper 自成层叠上下文（`isolation: isolate`）：按钮用本地 `z-index: 2`（预览 pane 为 1，折叠/浮动的 `--peek` keeper 升到 `--z-dropdown` 1000），不再占用全局 `--z-overlay`；启动过场、对话框与菜单按正常绘制顺序盖住它，`[data-gui-modal-open]` 的隐藏规则继续给手写浮层兜底。8px `.gui-pane-drag` 留白也匹配 `[data-contributed-panel][data-promoted]` 包装内的贡献面板（旧直系选择器让 Bot 车道保留 36px `h-9` 行，面板头比按钮低 28px）；胶囊宽度选择器同样改命中包装。折叠时主列带 `data-side-folded="true"`（仅当按钮确实是折叠态展开入口，不含设置壳、窄屏抽屉与无二级面板的页面），`.gui-main[data-side-folded="true"] .gui-workspace-header` 为按钮预留前导列（42px）。契约：`sidebar-toggle-layer-layout.test.ts`、`shell-top-geometry.test.ts`、`sidebar-toggle-button.test.tsx`、探针 `w493-sidebar-toggle.tsx` 与改为真实包装的 `bot-lane-pane.tsx`。

**通知卡堆圆角/底边 + 设置页标题/关于并入通用/banner/更新通道（W456）**：实时 toast 卡堆与通知中心折叠卡堆不再用真卡裁剪后垫在头部后面（方形 `clip-path` 裁条把 pane 辉光/霜面印成圆角外的方形底块，并在底部形成一条割裂的卡片边）。跟随卡只作为 FLIP 几何保留（`visibility: hidden; clip-path: none`），层次改由两枚内嵌的圆角底部 token 托盘绘制（`ActionToast.tsx` 的 `gui-action-toast-stack-shelf`、`NotificationFeed.tsx` 的 `gui-notification-stack-shell`）：从头部底边起、按 16px 圆角内缩（第二层再缩 6px），分别露出 6/12px，填充走 token 且不带 backdrop-filter；移动端 `Toasts` 的折叠卡堆在头部上方镜像同一套托盘。设置方面：常驻 `GuiHeader` 不再承载当前分区名；`SettingsView` 在每个 tab 自己的内容区顶部绘制大标题 `h2.gui-settings-page-title`（18px/600，总览/通用/外观/模型与供应商…），移除 `.gui-settings-header-title` 与 title portal。`通用` tab 的 label/keywords/i18n 从「常规」改名（`settings.general2`/`settings.general`/插件 label 与 keywords；导航搜索词合并）。`关于` tab 退役：删除 `ui-settings-about` 插件目录、导航行、SectionId 与旧测试；唯一内容（发布说明、源码仓库、报告问题）并入通用页的「关于」分组，配置目录打开动作并入数据路径行，重复的更新检查/版本行各保留一份（检查更新增加上次检查时间）。通用页顶部新增 DS Bot 风格产品 banner：共享 π `.gui-brand-mark`、MusePi + 版本号、GitHub Star 按钮（`lib/repo-stars.ts` 真实请求 `stargazers_count`，带缓存与超时，失败返回 null，不显示假数字），点击打开仓库，下方一行中英感谢说明。通用页补上缺失的「更新通道」控件（共享 `GuiSelect`→`Segmented`，稳定版/测试版）：读取 `update.channel`，写入 `settings.set` 并派发 `settings-changed` 让 `update-channel.ts` 同步 Electron updater，失败回滚并 toast。设置左侧滑动高亮修复：`SettingsNav` 之前用内联 ref 回调每次渲染都调 `thumb.setRoot`，重置 `useSlidingThumb` 的首次放置标记，导致切 tab 时高亮直接跳变；现改为稳定的 `setScrollRoot` 回调（与一级左边栏/模型左栏一致）。一级左边栏：`artifacts`（`Layers`→`Layers2`）、`notifications`（`Bell`→`BellRing`）与插件注册的 `prboard` 目的地（`GitPullRequest`→`GitPullRequestArrow`，经 `MORPH_ICONS`）补齐与其它目的地一致的 idle→current MorphIcon 选中形变。契约/测试：`action-toast.test.ts`（卡堆托盘与隐藏跟随卡）、`settings-general-page.test.tsx`（banner/star 数/合并且去重/更新通道/失败回滚）、`settings-view-title.test.tsx`（内容区大标题、顶栏无标题）、`rail-morphicons-source.test.ts`、`rail-destinations.test.tsx`（prboard morph）、`notification-sheet-geometry.test.ts`（圆角无裁剪托盘）、更新 `pr-board-plugin.test.ts`/`ui-settings-general-plugin.test.tsx`、`packages/client-core/test/toasts.test.tsx`（移动端托盘），探针 `w456-toast-stack.tsx`、`w456-settings-pages.tsx`、`w456-rail-morphicons.tsx`、`notification-deck.tsx`、`notification-center.tsx`、`settings-nav-thumb.tsx`（断言滑行中 transform）、`instance-header.tsx`。

**流式 markdown 时机**(答「是不是结束后才渲染」——**不是**):
- `Markdown.tsx` `renderStreamingMarkdown`:流式时 head **随流增长**——每帧把「刚刚成立」的平衡 `\n\n` 块提升为 markdown(段落、列表、以及围栏一闭合即成的代码块),内容是边到边成形。围栏与行内标记扫描从上次偏移继续,只读新到达的字符;尾段里已经出现过的换行不再重判,因为该前缀上的平衡不会被后续 token 改写。**最后一个**平衡边界之后仍是 RAW TEXT(逐字单次入场动画——切点只能停在平衡边界上正因如此,未闭合围栏保持字面量同理)。`streaming:false` 时只把尾块重解析为真 markdown(复用 head 块,避免整条 `md.parse` 的「卡一下才都渲染」)。切点前移由尾段 DOM pass 处理(清空并重挂,已显示字符不会重播)。转录拓扑表(重试目标、引用标记、分支子节点)按 `structureRev` 取值,token 级内容替换不会重建这些表,历史行的 memo 得以跳过本次刷新。工具结果查找仍跟随 `entries`,因为结果正文可以在结构不变的内容替换上落地。
- 思考块按句过 `Markdown`(`tr-think-sentence--live` 入场)。
- 增量渲染:冻结除末尾两块外的全部为缓存 React 元素,尾块每 chunk 经 `IncrementalMarkdownParser` 重解析;已知偏差——跨冻结边界的 reference-style link/footnote 定义流式期字面显示,settle 全量解析自愈。

## 17. OTA 更新渠道 + 三合一按钮 run 级 working 语义（2026-08-22）

### OTA 更新渠道（GitHub release 资产重定向）

通道由安装产物决定（测试版构建始终留在测试版），并可通过 设置 → 交互 → Startup & Updates → Update Channel（`update.channel`）在运行时切换。

| 通道 | 版本号 | npm dist-tag | GitHub release 与桌面 feed |
|---|---|---|---|
| 稳定版 | `x.y.z` | `latest` | GitHub Latest、`latest*.yml`、`/releases/latest/download/update-manifest.json` |
| 测试版 | `x.y.z-beta.N` | `beta` | 可变 `channel-beta` prerelease、`beta*.yml`、`/releases/download/channel-beta/update-manifest.json` |

- CLI 与桌面工作流向所选通道的同一个 release 发布资产。测试版发布前会拒绝不高于当前通道清单的候选版本，上传后读回清单并核对版本。
- `updater.cjs`、`updates.check` 与 `musepi update` 统一按 `resolveReleaseChannel(version, requested)` 取通道：测试版构建恒为 beta——它的版本已经高于稳定线，跟稳定通道只会得到「无更新」；稳定版构建跟随 `update.channel`。桌面 updater 经 `updater-set-channel` IPC 拿到请求值（渲染进程在启动与每次设置提交后镜像 daemon 设置，主进程把它落到 `<userData>/update-channel.json`，供下次冷启动的静默检查使用）。两条通道都用显式 feed，切回来才是对称的：稳定通道重复打包期配置 `{provider:"github", owner:"MuseLinn", repo:"MusePi", channel:"latest"}`，测试通道用 generic `channel-beta`。TS 规则归 `packages/utils/src/version.ts`，打包后的 updater 在 `electron/update-logic.cjs` 里镜像同一规则。
- 清单解析顺序为 `MUSEPI_UPDATE_MANIFEST_URL` → 自定义 `package.json update.manifestUrl` → 通道默认值。清单包含 `{version,url,notes}`；`url` 是安装包直链，`version` 与 `package.json` 一致。
- feed 或清单缺失时返回无更新结果，不误报为网络故障。更新元数据使用 release 资产，不使用 `raw.githubusercontent.com`。

### 三合一发送/停止按钮：run 级 working（turn 级边界陷阱）

`SendOrStopButton`（`apps/desktop/src/components/composer/action-buttons.tsx`）idle 显示发送箭头，working 态变胶囊 + 点阵 bloom + 两标签（「工作中」/「停止」，hover 互换）。**关键陷阱**：

- **`turn_end` 是每工具批次发一次，不是 run 结束**（`agent-loop.ts` `pushTurnEnd` 每个 tool batch 一次；`types.ts`: "a turn is one assistant response + any tool calls/results"）。若用 `turn_end` 清 working，**轮间 provider 准备期按钮会闪回发送箭头**（用户报告 2026-08-22）。
- **正确定界**（`apps/desktop/src/lib/session-store.ts`）：`agent_start`/`turn_start`/user `message_start` → `#working = true`；`turn_end` **只清 `#streaming`**；`agent_end` 才清 `#working` + `#streaming`；daemon `{kind:"state", payload:{isStreaming}}` 帧做权威纠正（中止无 turn_end 时兜底）。
- **`#buildSnapshot` 的 OR 陷阱**：旧代码 `working: this.#working || snap.state.isStreaming`——view 的 turn 级 `isStreaming` 在无 turn_end 的中止路径会卡 `true`，把已复位的标志 OR 回去，stop 胶囊永不熄灭。**已改为 store 单一事实源** `working: this.#working`，构造时用 resume snapshot `state.isStreaming` 播种（中途加入正在工作的会话也正确显示）。
- **测试**：`apps/desktop/test/session-store.test.ts` 覆盖「run 级边界不闪回 + agent_end 才熄灭 + state 帧兜底」。改按钮/指示器语义先看该文件的 switch 与 `#buildSnapshot`。

### 更新提示 toast（bitfun DailyAppUpdateGate parity）

- 主进程 `main.cjs` 启动后 12s 静默检查，`checkForUpdates()` 得 `newer` 则 `webContents.send("update-available", result)`。
- 渲染端 `UpdateToast.tsx`（`apps/desktop/src/components/UpdateToast.tsx`）订阅 `onUpdateAvailable`（preload 暴露），右下角卡片：版本（v当前 → v最新）+ notes + 「下载更新」/「跳过此版本」。**notes 走 `updater-notes` IPC**（主进程拉 manifest，成功后缓存）——不再依赖 daemon RPC——daemon 未连上或 `startup.checkUpdate` 关闭时预览照常可用；notes 超 200 字符出「展开」toggle。
- **下载状态**（updater-state 推送）：`preparing` 由 `updater-download` 同步置位（不确定态进度条——覆盖点击 → 首字节之间 electron-updater 尚未发 `download-progress` 的空窗；重入保护让双击安全），`downloading` 显示百分比 + 已传/总量 MB + `bytesPerSecond`，`downloaded` 显示完成行 + 立即重启。被关掉的 toast 会在 `preparing`/`downloaded` 推送时**复活**——`autoInstallOnAppQuit=false` 下立即重启是唯一安装路径，必须始终可达（设置页的应用内「下载更新」按钮同样依赖该复活）。关闭播 180ms 退出动画（close-timer + `--closing` 类，prompt-dialog parity）；下载失败提供重试 + 「前往下载」。
- **「跳过此版本」按版本记忆**（`localStorage["musepi-update-skip-version"]`，bitfun 同款）——同一版本不再打扰；**更新说明与「新功能」弹窗是两条独立链路**：toast、更新弹窗与设置页「检查更新」读 `update-manifest.json`（`notes` 保留最新版本段兼容旧客户端，可选 `releases` 供 Electron 与 daemon `updates.check` 拼接 `(currentVersion, targetVersion]` 跨版本累计说明），并经 `localizeUpdateNotes` 配合 `detectChangelogSurface()` 按当前端过滤条目、重算 `本次发布：` 计数并在多版本时保留全部版本标题；启动「更新日志」弹窗读 `CHANGELOG.musepi.md`。两条链路靠构造保持同步：`gui-release.yml` 调用 `scripts/render-release-notes.ts`，由 `findReleaseSection` 取出该 tag 对应的 `## [x.y.z]` 段、`buildUpdateNotes` 写出 `dist/RELEASE_NOTES.ota.md`（版本标题、分类计数与分类条目）供 manifest 读作 `notes`、`buildUpdateRecentReleases` 写出 `dist/RELEASE_NOTES.ota-releases.json` 供 `releases` 使用，同一段同时渲染发布页正文——所以发版只写那一节即可。
- 桥接统一走 `apps/desktop/src/lib/electron.ts` 的 `ElectronAPI.checkUpdates/onUpdateAvailable/getUpdateNotes` + `UpdateCheckResult` 类型（不在组件里内联 window 断言）。
- **账户菜单常驻更新入口**（OpenMausBot profile menu 同款）：rail 账户菜单第一行镜像实时更新相位（检查更新/更新到 vX/下载中 %/重启并更新到 vX），更新包待重启时头像角另有强调色点——toast 可被关掉而失联，菜单行不会。任一行都打开手动卡：`UserAccountButton` 发 `musepi-open-update` 事件，`UpdateDialog` 手动模式在空闲时跑 `checkUpdates()` 并由同一批状态推送渲染可用/已下载/进度/已最新。空闲自动重启仍由主进程看门狗负责（`update.autoRestart` 默认开，阻塞原因在 `UpdateRestartProgress`）。
- **启动恢复上次会话**：`selectedId` 每次选中都写入 `localStorage["musepi-gui-active-session"]`；开机（status `open`、非 mini 窗口）待 `sessionMeta` 证实该 id 仍存在后经 `scheduler.restore` 重开，列表已无此会话则遗忘该 id。中断的运行重开在 journal 化的转录上——在途生成随旧进程消亡、绝不自动续跑，但上下文与输入草稿都保留。后台恢复（重连、断档重同步）只在原地替换 store，不切换界面：只有用户主动打开（经调度器的 `pick` 模式）才在 `finishOpen` 里切到聊天视图，所以人坐在设置或其他界面时，重同步不会把他拽回去（同目标切换仍会关掉覆盖其上的设置，门控因此放在调用方而非 `viewSwap` 内）。断档保护计时按 watermark 的进度重置而非按洞龄累计，长回放只要还在推进就不会中途升级为整表重载。
- **按平台回退与最终产物完整性**：更新清单的 `downloads` 以 `<平台>-<架构>` 为键；旧 `url` 仅保留作 macOS ARM64 兼容路径，其他目标缺失时回退版本发布页。发布任务合并 Windows feed 前，`gui-release-channel.ts` 对每个最终二次包装 exe 重算 SHA-512 与字节大小，并同步 x64 顶层默认值；资产缺失直接让发布失败，不再上传过期元数据。

### 发布产物与 CLI 关系（2026-08-23 实测确认）

**dmg 自包含 daemon，不依赖 `bun run setup` 污染系统**：`daemonCommand()`（`electron/daemon.cjs`）解析顺序——① PATH 上的 `musepi`（仅当用户单独装过）→ ② **打包版 `Resources/app.asar.unpacked/vendor/daemon/musepi`（120M 完整 CLI 二进制，workflow 的 "Build daemon binary + Stage 进 vendor + asarUnpack vendor/daemon/**" 保证必达）** → ③ dev 模式 `bun src/cli.ts serve`。

**发布链路要点**：
- `gui-release.yml` 只发布 **darwin-arm64**（砍掉 x64——x64 runner 打 arm64 dmg 缺 `sherpa-onnx-darwin-arm64` 架构变体，electron-builder 结构性失败）。
- **签名**：mac `identity "-"`（ad-hoc）+ hardenedRuntime + `build/entitlements.mac.plist`（照 openchamber：allow-jit/disable-library-validation 等，解决 Electron JIT + dlopen 原生模块）。ad-hoc 仅消除「完全无签名显已损坏」，**双击打开仍被 Gatekeeper 拦**——要「双击直开」需 Developer ID 签名 + `notarize: true`（需 APPLE_ID/APPLE_APP_SPECIFIC_PASSWORD/APPLE_TEAM_ID secrets；workflow `MACOS_SIGNING` 条件已预留）。
- **不像 VSCode**：app 自带 daemon 供 GUI 用，但**不注册 PATH**（`extraResources: []`、无 CLI symlink）。终端敲 `musepi` 默认没有；要终端 CLI 需 `bun run setup`/`bun link` 或 `bun install -g @musepi/pi-coding-agent`，…或给 electron-builder 加 `afterInstall` 符号链接钩子（需管理员权限，且与单独装的 CLI 可能冲突——用户决策项）。

## 18. 落地记录

2026-08-24 → 2026-08-26 落地的 electron-updater OTA、更新 UX 分层、扩展 P3/P4 接缝、
widget 数据代理、TUI `/trace` + `/tree`、`musepi ps`、遥测命名空间、win32 磨砂玻璃、
dsh-desktop 兼容链，契约仍写在各自所属小节；原始记录见
[ADR 2026-08-26](../adr/2026-08-26-landed-features.md)。

## 19. GUI 吸收轮

该轮的 git 图谱、会话信息分区、奖励弹窗、最大化层级与兼容壳玻璃的决策及其
踩过的坑，记录在 [ADR 2026-08-29](../adr/2026-08-29-gui-absorption-round.md)。它们
当前的契约留在各自所属的章节里——会话信息卡见 §4、跳转接缝见 §16、受管浏览器
见 §23。

## 20. Windows NSIS 快捷方式持久化(2026-08-30)

**症状**:OTA 更新后桌面快捷方式消失。**根因**(两层):

1. **electron-builder `KeepShortcuts` 保留机制**——首次安装向 `HKCU\Software\<APP_GUID>` 写入 `KeepShortcuts=true`(GUID = appId 的 UUID v5,`multiUser.nsh` 的 `INSTALL_REGISTRY_KEY`)。后续安装时 `installSection.nsh` 读它:带 `KeepShortcuts=true` 且 exe 存在 → 走**保留分支**(仅在新旧路径不同时改名;`oldLink == newLink` 时**不重建**)。用户/清理工具删掉的桌面快捷方式,任何后续更新都不会重建。
2. **`createDesktopShortcut:"always"` 对更新无效**:它只定义 `RECREATE_DESKTOP_SHORTCUT`(NsisTarget.js),该分支被 `${ifNot} ${isUpdated}` 门控——electron-updater 以 `--updated` 参数拉起安装器(NsisUpdater.js 参数 `["--updated","/S",...]`),所以更新永远跳过桌面重建,即便设了 "always"。

**修复**(open-design custom-NSIS parity):`apps/desktop/release/ensure-shortcuts.nsh` 定义 `customInstall` 宏——`installSection.nsh` 在文件安装完成后调用它(`!ifmacrodef customInstall`)。它**无条件** `CreateShortCut` 桌面 + 开始菜单快捷方式(绕过 `keepShortcuts`/`isUpdated` 门控)并通知壳。经 `apps/desktop/package.json` 的 `nsis.include` 接线。

**验证**(真实安装器,0.4.7):
- 全新安装 → 桌面(本机桌面被重定向到 `D:\Desktop`;用 `[Environment]::GetFolderPath('Desktop')` 查,不是 `%USERPROFILE%\Desktop`)+ 开始菜单快捷方式均创建。
- **OTA 路径**:删掉桌面快捷方式 → 带 `--updated` 重装(electron-updater parity)→ 桌面快捷方式重建——`KeepShortcuts=true` + `isUpdated=true` 下默认模板做不到,可归因于该宏。
- 注册表核对:测试期间确认 `HKCU\Software\fe444d0e-2326-5f07-be39-027b4a8e8598`(APP_GUID)的 `KeepShortcuts=true`。

## 21. 任务中心加固（2026-09-03）：cron 契约、时区语义、运行历史

任务中心页（`apps/desktop/src/components/ScheduledTasksPage.tsx` + `TaskCenterViews.tsx`）是 daemon cron 存储（`~/.musepi/crons.json` + `crons.runs.json`；调度器在 `coding-agent/src/daemon/server.ts`，合并/校验/下次运行在 `daemon/crons.ts`）的唯一 GUI 客户端。

### 两级壳层接线（2026-11-08）

`ScheduledTasksPanel` 与 `CapabilitySidePanel` 由 `app.tsx` 挂在 `.gui-side-keeper` 内、与 `SessionSidebar` 并列。三个面板始终挂载，keeper 上的 `data-panel` 经 `gui-side-panel.css` 选中生效的那一个（**绝不切 `display`**，否则折叠会丢），三者状态都不丢失。`computeSettingsShellState` 接收 `scheduledPanelActive` 与 `capabilityPanelActive`，任一目的地激活的整个期间（含 150ms 离场帧）保持 keeper 可见；设置仍隐藏 keeper 并挂出 `.gui-settings-nav-slot`。`SidebarToggleButton` 在折叠前后始终挂载于同一测量矩形；`GuiHeader.panelAvailable` 只保留头部 spacer 规则，侧栏拖拽把手把两个二级面板与首页会话列表同等对待。看板/PR 仍是单列表面。缩放握柄是 keeper 的子节点，以 `100% + gutter/2` 居中于卡片接缝，垂直盒跟随面板，并只在面板停靠时显示；它的 `role="separator"` 通过共享所有者样式退出窗口拖拽区。

页面与面板是两个独立 React 子树：`lib/scheduled-task-nav.ts` 把一份 `TaskNavSnapshot`（id/name/enabled/cwd/lastStatus 及 selectedId/view/busy）经 `useSyncExternalStore` 从 `ScheduledTasksPage` 送到面板，面板再用一条 `TaskNavAction` 通道（`select`/`new`）回传。所有 `cron.*` 变更与完整 `CronTask`、运行历史仍归页面所有；页面卸载时 `clearTaskNav()` 防止下次进入闪出旧行。`ScheduledTasksPage` 只渲染详情一列——页面内部的工作区列在空态会消失，也不是 rail 的面板槽。`test/scheduled-panel.test.tsx` 同时挂载两个子树，验证真实桥接链路。

`.gui-side-keeper` 上的 `data-panel` 是「哪个面板绘制」的唯一权威：取激活目的地自己的 `panelId`。`resolveSidebarPanel`（`lib/rail-peek.ts`）解析它：`app.tsx` 从激活目的地派生，内建或插件贡献都算；收起时只取悬停入口报告的面板 id。id 集合是开放的：插件目的地用自己的 id 寻址自己的面板（`bot`），未声明 `panelId` 的目的地让槽位保持空，类型就是普通字符串，不是宿主白名单。`AppRail` 只把 hover 挂在声明了 `panelId` 的按钮上，绝不挂在 `<nav>`；`SidebarToggleButton` 接收停靠面板的 `togglePanelId`，持有随目的地变化的紧凑 `MenuPopup`，提供 140ms 指针宽限与 Escape 还焦；插件目的地不弹小菜单——宿主没有对应快捷列表；按钮测量矩形只用于 `morphSurfaceClip` inset，不再决定面板位置。首页列出最近会话；任务与能力菜单镜像各自完整面板的快照与动作。选择任意小菜单行或主操作只关闭菜单、不展开面板；在 rail 打开的浮层内点击会提交该目的地并展开侧栏。`lib/scheduled-task-nav.ts`/`lib/capability-nav.ts` 保留最后一次未被订阅的动作，150ms 换页期间点的行在页面挂载后仍会打开对应任务/标签；实时派发不会留下残留动作。自带滚动的面板体（`files`）挂在羽化滚动容器之外：FilePane 的 `height:100%` 根节点放进带内边距的 `overflow-y-auto` 会在文件列表自己的滚动条旁再画一条。非首页面板自带槽位 class（`.gui-scheduled-slot`/`.gui-capability-slot`）供首页选择器排除；`gui-side-panel.css` 持有二级左栏规范、「默认隐藏」规则、`data-peek` 浮层几何与两条 clip-path 关键帧。`morphSurfaceClip` 收起时读取旧的可见矩形、展开时读取提交后的新矩形，捕获期间关闭面板自己的宽度 transition，并用面板级序号与共享引用计数保护清理。减少动效或不支持 View Transition 时直接提交状态。

`session/memory-mode.ts` 持有 persistent/incognito/temporary 策略。`SessionHeader.memoryMode` 通过普通 JSONL 头持久化；`createAgentSession` 在记忆启动前播种，daemon `session.create` 把同一值写入快照头。`SessionMemory` 对临时会话跳过后端启动，对隐身会话跳过文件后端刷新；SDK 提示词装配与逐轮召回对临时会话不返回记忆上下文。工具装配在隐身时排除写入工具、临时时排除全部记忆工具；运行时 save/clear/enqueue 与 Hindsight/Mnemopi 转录保留执行同一守卫。隐身退出不 consolidation 当前转录。`GoalService` 对两种非普通模式拒绝普通与引导目标创建。桌面 `MemoryModeOptions` 由侧栏 split 菜单和空态 chip 共用；`ChatView` 把下一次新建选择传给 HeroComposer，`createSession` 随首条消息提交。契约：`src/session/memory-mode.test.ts`、`test/sidebar-toggle-button.test.tsx`、`test/memory-mode-picker.test.tsx`。

面板本身是 `plugins/scheduled-panel/` 与 `plugins/capability-panel/` 贡献的 Cordis 槽位 `sidebar.panel.scheduled`/`sidebar.panel.capability`。`app.tsx` 用 `selectSidebarPanelComponent` 分别选中,注册表未就绪、插件停用或编译失败时挂载同一份内置组件。前缀声明在 `packages/collab-proto/src/extension-slots.ts`;`EXTENSION_HOST_MODULES` 把 `lib/scheduled-task-nav` 绑定为 `task-nav`、`lib/capability-nav` 绑定为 `capability-nav`,`lib/host-modules.ts` 发布两份宿主实例,编译版子树不会带着第二份 nav store。契约测试:`test/app-rail-peek.test.tsx`、`test/rail-peek.test.ts`、`test/scheduled-panel-plugin.test.tsx`、`test/capability-panel-plugin.test.tsx`。

- **网格 ⇄ 列表是一次共享元素转场，两种布局都跟着窗格变**：已安装技能的视图切换走同一文档的 View Transition；每张卡片与每一行都带稳定的 `skill-<name>`，切换时每个技能的表面从卡片矩形移动到行矩形，容器同时交叉淡化。卡片网格用 `repeat(auto-fill, minmax(min(100%, 220px), 1fr))`，每行个数由窗格宽度决定，不再固定五列；列表在 `.gui-cap-grid-wrap` 的容器查询下先隐藏低优先级 meta，再收窄名称列。曲线取鸿蒙 friction（`cubic-bezier(0.2, 0, 0.2, 1)`、320ms），出场与进场淡入错开 40ms。打开技能时，卡片与抽屉头部共用 `skill-panel-<name>`，卡片成为抽屉头部、面板内容淡入；关闭沿用抽屉原有滑出。市场卡片与插件详情弹窗共用 `marketplace-detail`（开关双向），看板卡片与聚焦卡片共用 `board-widget-<id>`（双向）。图片灯箱与生成式 UI 全屏预览用同一套 `oneTakeMotion()`（280ms friction）从缩略图/卡片飞入；生成式 UI 全屏现在点击面板外的空白区域也会返回，与图片预览一致。灯箱的遮挡层与同一次飞行同行：压暗层命名为 `<stage>-backdrop`，全部控件（操作组、标注工具、翻页、计数）收进一个 `<stage>-chrome` 层——VT 路径上压暗随整个 320ms 淡化、控件在后半段到达并在前 40% 退场（`image-lightbox.css` 的伪元素动画，WAAPI 开/关动画在 one-take token 上镜像同一错位）；VT 打开的挂载带 `--static` 类，快照捕获的因此是完成态像素，标记类移除时自己的入场也不会重播（DialogFrame 的纪律）。源缩略图从打开提交起隐藏（`data-image-origin-hidden`，visibility——槽位仍可量）直到落地：WAAPI/淡出路径由灯箱在退出落地时恢复，VT 路径由宿主在关闭转场的 `onFinished` 里恢复（没有飞行配对时的同步回退恢复），画廊步进时标记跟着当前显示的图片走（`lib/image-origin.ts`，同一时刻只存在一个标记）。关闭中的预览从第一个关闭帧起自身与子树都不接点击。用 `gui-probe-scenarios/image-lightbox-vt.tsx` 在飞行中途验证（匹配动画时刻读伪元素透明度、源图在 `finished` 前保持隐藏、双主题）。WAAPI 回退同样是均匀飞行：两轴共用一把尺，在两个端点的 fitted 内容框之间对齐（`imageFlightFrames`），clip 只在 cover/none 端点的内容溢出其盒子时出现——旧的逐轴拉伸已去掉——在开场飞行途中关闭会从当前视觉矩形掉头，而不是回舞台布局重播。每次落地都会在源图上挂一份 160ms 的 veil 副本（`veilImageOrigin`），页面盖在源图上的元素因此柔和显形。文件面板的缩放预览是第四个宿主（`filepane-image`，源图是面板内 `<img>` 的当前缩放矩形），它的灯箱从此与其它宿主一样飞行而不是淡出；同一 probe 文件里的 WAAPI 场景钉住均匀缩放、未拉伸的矩形宽高比和中途掉头。助手正文里的图片同样可点:Markdown 根节点的点击委托在宿主接了 `onImagePreview` 时(仅助手回复)把任意正文 `<img>`(Markdown 或 ui 块的)报告给宿主,从图片自身矩形打开同一个灯箱;其它场景保持不可点。

能力中心的三个目的地(技能/插件/插件市场)原本是 keyed `main` 的 capability 页面里 `WorkspacePageHeader.tabs` 的按钮。`CapabilitySidePanel` 现在持有它们:一个整宽主操作(添加能力 → 市场)、一行紧凑搜索、一个扁平「浏览」分组下三条整宽行(图标 + 标签 + 已安装/插件计数徽标)、一种强调色选中态、一行无匹配提示。页头只保留标题/描述（无返回按钮）,内容列只渲染一个 pane,技能的「发现/我安装的」二级分段仍留在内容列。`lib/capability-nav.ts` 把一份 `CapabilityNavSnapshot`(`tab`/`skillsCount`/`pluginsCount`)经 `useSyncExternalStore` 从页面送到面板,面板用 `select`/`add` 动作回传;页面卸载 `clearCapabilityNav()` 防止下次闪出旧计数。`test/capability-panel.test.tsx` 同时挂载两个子树,验证真实桥接链路。
- **一级目的地页头（W468）**：六个 keyed-`main` 目的地（任务中心、看板集合、问题与拉取请求、产物库、能力中心、通知收件箱）只把 `WorkspacePageHeader` 当标题/描述/元信息/动作/tab 用，不渲染前置返回按钮——离开目的地走侧栏，标题从统一页面内缩开始。`nav.onBack` 留在槽位 page 通道：通知收件箱在交给 agent 或打开会话的动作后仍调用它，看板画布页头保留返回看板集合的页内返回。契约：`test/destination-page-headers.test.tsx`、`test/workspace-page-header.test.tsx`、`test/notification-inbox.test.tsx`、`gui-probe-scenarios/w468-destination-headers.tsx`、`page-title-geometry.tsx`。
- **能力中心工具行共用一套控件语言**:`SkillMarketView`、`CapabilityCenter`(已安装)与 `UnifiedPluginsView` 统一使用 34px 搜索框、`GuiSelect` 触发器与操作配方(radius-lg、凹陷玻璃填充、hairline + 内 rim、强调色焦点;主操作为强调色玻璃)。共享的 `MarketplaceGrid` 搜索补上「图标 + input」包装,`.gui-capability-page` 只在能力中心内换肤 `mp-search-field`/`mp-btn`/`mp-segments`。每个工具行是**透明**吸顶条(`background: none`,无边框/圆角/阴影),用 `backdrop-filter: blur(18px) saturate(1.15)` 模糊身后的列表,并用 `--cap-body-pad` 向上探入滚动体上缘内边距。不透明条会读成贴在顶部的一块板;更早的描边玻璃卡又像第二层表面、还让列表行透过搜索框。现在工具行没有自己的底色,浮在列表上,列表滚过时在它背后模糊。只保留底部 `ScrollEdge` 带(带子必须在 `.gui-capability-scroll` 滚动体之外:Chromium 不会为滚动容器内部的 `backdrop-filter` 采样滚动内容)。列表行改为内缩的圆角悬停(`margin-inline: 4px` + `radius-lg`,去掉分隔线),高亮读作一枚 chip 而不是整行矩形。侧栏“插件”徽标由 `UnifiedPluginsView` 的 `manageablePluginCount()` 上报(官方 manage 层 + 插件包 + 未归属模块),全部为内置插件时不再显示 0。

`gui-side-panel.css`(最后加载)现在同时持有卡片几何与两段过渡。未激活面板**不再 `display:none`**:它收成 `width:0 !important`、淡到 opacity 0 并 inert,visibility 延迟到 220ms 折叠结束——display 变化无法过渡,正是折叠变生硬的原因。peek 模式下所有面板都保持同一卡片矩形并 `position:fixed`,只由 `data-peek-open` 驱动 140ms 淡入/位移;离开 rail 按钮即淡出,`closePeek` 再把 `peekPanel` 保留 140ms。`gui-chrome.css` 只保留 rail 自身几何。

「开始使用」是一个 Cordis 插件(`src/plugins/getting-started/`、`sidebar.panel.gettingStarted`),只贡献悬浮面板的内容席位——不注册 rail 目的地、没有内置回退,插件停用时胶囊随之消失。入口是宿主在 rail 底部渲染的竖胶囊(`components/GettingStartedCapsule.tsx`:环形进度、已试过计数、实时连续天数,宽 rail 下变为带标签的横 pill),点击经共享 `MenuPopup` 在胶囊上方浮开面板(portal + 翻转:锚在 rail 底边时向上展开,不替换第二级栏目的会话列表——做成目的地页正是为此被否掉;它也取代了侧栏底部小卡,窄卡既裁自己的菜单,也放不下说明与分组)。浮层内容(`components/GettingStartedPanel.tsx`,由插件 `panel.tsx` 转出)排版为:头部(环形进度、标题、已试过计数、⋯ 菜单同样用共享 `MenuPopup`)、下一步英雄区(「去试试」主按钮 + 安静的标为已完成)、分组步骤行(入门:连接模型/选择语言与外观/开始第一个会话/导入会话;更多功能:认识 Bot/定时任务/语音输入/看板小组件/盯 PR/能力中心),每行「动作标签 + 一句收益说明」,下一步行与英雄区同色,已完成行后退(弱化、删除线、无尾随箭头),以及「你的进度」区(进度条、最近完成日期、连续完成天数)。胶囊(细档)与面板(厚档)都使用共享液态玻璃材质,浮层壳让位(透明、无自有面)让面板的 warp 成为唯一材质面。面板不持有宿主回调:打开步骤发 `musepi-getting-started-open`(detail 为步骤 id),由 `app.tsx` 映射到真实入口(设置分区、导入对话框、任务中心/看板目的地、能力中心事件、新建会话),且只在打开确实发生后回 `musepi-getting-started-arrived`(能力中心不可用时只发提示 toast、不回到达)——面板只在收到确认后才标完成,绝不凭请求标记。`musepi-getting-started-changed`(及跨标签页 `storage`)刷新宿主镜像的胶囊摘要(环形计数、连续天数、待办小点);面板的 dismissed 标志置起时宿主不再挂胶囊并关掉浮层(设置 →「开始使用」发 `musepi-getting-started-show` 清除隐藏并打开浮层;旧卡片时期点过隐藏的用户迁移到同一标志)。状态为渲染端本地(`musepi-gui-getting-started-v1`:旧 `collapsed` 字段保留往返,`done`,到达/手动标记时记录的 `doneAt` 完成日期——连续天数只读这些真实记录的日期——以及 `providerSeeded`)。事实种子归宿主所有(面板模块里的 `applyGettingStartedSeeds` 是唯一纯规则,`app.tsx` 负责采集事实,胶囊在面板首次打开前即正确):`setup.status` 就绪判定与模型选择器共用同一个 `getAvailable()` 可用性谓词(含存储密钥、仅环境变量的密钥、免密钥本地模型、扩展供应商池),不再用手拼的凭据并集;模型已连时供应商行种子为已完成但不记日期(补记日期就是伪造连续天数)。所有种子都是「至少有过一次」的历史成就,只播一次(`probed` 记录已探,手动取消保留):已有真实消息的会话种子「开始第一个会话」,默认语音模型已缓存且未被禁用时种子语音输入,磁盘上有定时任务时种子定时任务步。到达标记只适用于访问型步骤(外观/导入/看板/盯 PR/Bot/能力中心,亦即参考客户端「试试」到达即算的语义),事实型步骤(连接模型/第一个会话/语音输入/定时任务)永不凭到达完成,只认种子。面板本身不探针,但会实时采纳宿主写入的种子状态(CHANGED 监听)。完成态表示「已到达或已标为完成」,不是已证明的配置状态,也不是服务端成就:真实事件计数与用量徽章需要 daemon 侧里程碑系统,不在本地伪造。契约测试:`test/getting-started-panel.test.tsx`、`test/getting-started-panel.test.ts`、`test/getting-started-plugin.test.tsx`、`test/getting-started-capsule.test.tsx`;视觉探针 `scripts/gui-probe-scenarios/getting-started-panel.tsx`。

`gui-glass.css` 是 `gui.css` 最后一张表;`tokens.css` 定义 `--glass-card-bg`、`--glass-float-bg`、`--glass-hairline(-strong)`、`--glass-rim-hi/lo`、`--glass-hover(-strong)`、`--glass-active`、`--gui-card-surface`、`--gui-card-surface-fade` 与两个阴影 token。2026-11-08 起填充/描边由**当前主题**的 `--bg-*`/`--fg` 用 `color-mix` 派生,不再写死 hue 60 的默认调色板填充,18 个配色预设与深浅两套共用一套阶梯;浅色只保留中性阴影、底部暗回声与强调色 active 强度的显式值。`--gui-card-surface-fade` 是卡片 96% 覆盖 `--bg` 的合成色（由表面派生；W435 起 transcript 边缘带不再画它——带子是透明模糊＋内容遮罩）。L1 覆盖 `.gui-float-card`/`.gui-page-card`/`.gui-pane-right--inner`/`.gui-right-rail`/`.gui-terminal-dock`/`.gui-side-keeper > .gui-pane-side`/`[data-contributed-panel] > .gui-pane-side`/`.gui-session-info`；聊天列刻意保持无框透明（不属于 L1）。L2 覆盖 `.gui-menu-popup`;L3 覆盖右键菜单、侧栏、主操作与引导行。旧 `.gui-context-item:hover`/`.gui-menu-item:hover` 用的是 `--color-surface-raised`(=卡片底色),由最后一张表覆盖。

强调色轴(`lib/theme.ts`)新增 `theme`:每个 `UiThemeId` 在 `tokens.css` 末尾的注册表提供 `--theme-hue`,`data-accent="theme"`(新装默认、`ACCENT_PRESETS[0]`)据此与方案的 `--theme-l/-c/-hover-l/-fg-l` 解析 `--accent`/`--accent-fg`/`--accent-muted`/`--accent-hover`/`--accent-bd`/`--brand-mark-gradient`;显式预设与 `custom`(inline `--accent*`)仍是覆盖。设置页/引导/顶栏切换都暴露新选项,色块绘制 `var(--theme-accent)`,不会被 `data-accent` 作用域的字面量自我影响。契约:`test/theme-palette.test.ts`。验证是运行时而非静态回声:真实 Electron CDP 在「午夜蓝+品牌黄」「午夜蓝+跟随主题」「默认深色」「默认浅色」下读取计算后的边框、rim、阴影、羽化色与 `--accent`。

`ChatView.tsx` 在 `.gui-chat-fade--top`/`--end` 内各渲染三个兄弟 `<span class="gui-chat-fade-layer--1/2/3">`。`gui-chat.css` 给每层 `backdrop-filter: blur(var(--gui-blur-progressive-N))`(2/6/14px,token 在 `tokens.css`);兄弟 backdrop-filter 在 Chromium 的绘制顺序里叠加,越靠头部/悬浮 composer 模糊强度越大。渐变遮罩挂在**带子整体**上而不是模糊图层:给 `backdrop-filter` 图层加 mask 会让 Chromium 跳过采样、只剩 tint,顶部带因此曾读成一块 28px 的不透明色块。W435 起带子完全不画 tint：早先 52–70% `--gui-card-surface-fade` 的色洗是旧卡片底色；聊天列无框、浮在共享工作区玻璃上之后（#W344），这层色洗读成一块更亮的面板补丁。行本身由滚动容器两端的有界 `mask-image` 羽化到透明（`.gui-chat-column .gui-transcript[data-top-scroll="true"]`/`[data-bottom-scroll="true"]`，顶部 36px/底部 20px）；不再有不透明回退，因为带子本身不画任何东西。`.gui-chat-head` 改为沉浸式浮层:绝对定位在列顶、无背景,行本身 `pointer-events: none`,只有控件(按钮、Chat|地图 切换、消息树面板)恢复 `auto`——下方消息仍可选中,控件浮在会话之上。会话内容用滚动内边距(`padding-top: 52px`)预留它的占位,滚动后自动让位,后续行从头部下方穿过;`.gui-surface-mode`/`.gui-chat-info-toggle` 保持 `--glass-hover` + `--glass-hairline` + `--glass-rim-hi` 材质。

`gui-glass.css` 把 `.gui-terminal-dock` 纳入 L1,`border: 1px solid` 简写给常驻挂载、inline `height: 0` 的坞重新加上了四边 1px。最后一张表里的 `.gui-terminal-dock:not(.gui-terminal-dock--open)` 规则(0,2,0,高于 L1)清零 `border-width`/`background`/`box-shadow`,收起态不绘制任何东西;`gui-chat.css` 保留同规则作第二道防线,展开态仍得到完整 L1 玻璃。契约:`test/progressive-blur-dock.test.ts`。

### cron.* RPC 契约

- `cron.list → { tasks, runs }` —— runs 为**全局最近 20 条**（磁盘窗口 100 条；按任务查历史用 `cron.runs`）。
- `cron.upsert { task } → { tasks, task }` —— 校验后走 `mergeCronTask(existing|undefined, task, now, defaultCwd)`（`daemon/crons.ts`）：新建任务用显式字段白名单，**必须在此携带 `model`/`thinkingLevel`**（曾有回归在新建时把两者静默丢掉）；编辑走 spread 合并。`nextRunAt` 重算（停用时清空）。collab peer host 镜像同一调用，默认 cwd 用 `sessionManager.getCwd()`。
- `cron.delete { id, cleanup? }` —— `cleanup:"delete"` 删除任务跑过的全部会话（journal + 行 + transcript 文件）并清空其运行记录。
- `cron.toggle { id, enabled }`/`cron.runNow { id }`（即发即忘；`runNow` 不在 peer 可变更白名单内——只读链路不能触发运行）。
- `cron.runs { id?, limit? } → { runs }`（新增）—— 按任务的运行历史，新→旧，默认 50/上限 100；只读，peer 可调用。
- `cron.nextRuns { schedule, count? } → { runs: epoch[] }`（新增）—— 编辑器 cron 预览改由 daemon 自己的解析器计算，客户端副本（`nextCronRuns`）已删除（单一事实源）。

### crons.changed 广播（新增）

每次 cron 变更与运行开始/结束后，daemon 在 events.subscribe 流上广播 `{ type: "crons.changed", at }`（与 extensions.changed 同 seq 机制；payload 只带时间戳——客户端重拉 `cron.list`）。消费方：`ScheduledTasksPage`（即时刷新）与 app 级运行完成通知。两者均**保留轮询兜底**（页面 30s/app 20s）；collab peer 收不到广播，维持纯轮询。

### 调度语义（crons.ts）

- `schedule.timezone`（IANA）端到端生效：墙上时间、闲时窗口、cron 表达式都按该时区求值（`zonedTimeToEpoch`，Intl 两步偏移，DST 安全；cron 按日历日展开、保留 Vixie dom/dow 语义、日回溯上限 4 年）。未设置/非法时回退本机时区——全部既有行为不变。非法时区串由 `validateCronSchedule` 拒绝。
- 运行状态：以 `agent_end` 的最后一条 assistant 消息判定——`stopReason "aborted"/"error"`（含 `errorMessage`）记 error，其余记 success。`finish` 拒绝覆盖已结算的 run（中止与 agent_end 竞态）。限制：只检查最后一条消息。
- `constrainToIdleWindow(at, window, from, tz?)` 闲时窗口按任务时区解释。

### 坑

- 编辑器时区下拉曾默认 `Asia/Shanghai`，而 daemon **完全忽略该字段**（next-run 全按本机时间算）——静默错位。草稿现在默认空选项「主机时区」，显式时区会显示在调度标签里。
- 看板视图的暂停/恢复曾调用不存在的 `cron.update` 并用 `.catch(() => {})` 吞掉拒绝——无信号的死 UI；daemon 只有 `cron.toggle`/`cron.upsert`。`rpc.request` 的方法名是不检查的字符串：接新调用方时务必 grep daemon 的 handler switch。
- 日历周起始是共享逻辑：页面日历（`TaskCalendarView`）与编辑器 `CalendarPicker` 都用 `apps/desktop/src/lib/appearance.ts` 的 `weekStartIndex()`/`orderedWeekdayKeys()`；星期文案来自 `scheduled sun..sat` 词表——禁止硬编码周日开头或 `["日","一",…]`。

## 22. 底部终端面板 + 浏览器地址栏打磨（2026-09-12）

- **终端 ANSI 调色板**：`TerminalPanel.tsx` 的 `xtermTheme()` 现在提供完整 16 色 ANSI 集，全部为**具体 hex** —— xterm 的 canvas 渲染器无法解析 `var()`/`oklch` 字符串，CSS 变量字符串会静默回落到 xterm 内置调色板（浅色主题下 `ls`/`git status` 对比度差）。取值由 `tokens.css` 的 oklch token 解析而来（oklch→sRGB 换算；见各槽位的 `note` 注释）。无 token 的槽位（blue、浅色的 `black`/`white`/`brightWhite`）选 WCAG 对比度合格值并在注释里注明来源。bright 系列复用基础值（对齐 openchamber `convertThemeToXterm`）。
- **终端回滚缓冲为 10,000**（openchamber 同值）；长构建输出必须能滚回去。`scrollback` 是 xterm 构造器状态——对已打开的终端**不生效**；主题色可以（`term.options.theme` + `refresh`）。
- **终端选区 → 对话输入框**：xterm `onSelectionChange` 状态驱动宿主上方的「附加到对话」小按钮；点击后通过**共享的** `musepi-gui-insert-text` window 事件（元素选择器/ContextPanel 同一通道）把选中文本送进输入框——不新建第二条插入通路。
- **浏览器地址栏键盘导航**：`onAddressKeyDown`（`ManagedBrowserPane.tsx`）用纯函数 `stepSuggestionIndex`（`src/lib/suggestion-nav.ts`）处理 ↑/↓；两个方向都**穿过 -1（"未选中"）回绕**，保证输入中的地址始终一键可达；Enter 打开高亮建议。高亮索引与鼠标 hover 共用同一个 `suggestionIndex` 状态（同时驱动 `aria-selected` 与 `.gui-browser-suggestion--active` 样式），键盘与指针永远不会不一致。建议列表变化时重置索引（`useLayoutEffect` 监听 `addressValue`/`suggestionsOpen`）。

## 23. 右面板拖宽 + 托管浏览器 `<webview>` 架构（2026-09-12）

- **工作区行拥有右列（2026-11-08）**:`ChatView` 渲染一个 flex 行(`chatRowRef`),子节点是 `.gui-scenes`、`panel.shell` 槽位与 `RightRail`;停靠的会话信息座仍在聊天场景内。两个场景都绝对铺满 `.gui-scenes`,因此欢迎 ⇄ 会话切换只替换场景,面板与 rail 不卸载。停靠阈值量的就是这一行的宽度:面板收起时是 `SESSION_INFO_DOCK_MIN_ROW_PX`,展开时是 `SESSION_INFO_DOCK_BESIDE_PANEL_MIN_ROW_PX`,与它们原先嵌在聊天场景内时的总宽一致。`ContextPanel` 新增可选 `cwd` 供无会话场景使用,`.gui-panel-empty-item:disabled` 承载不可用状态。
- **右面板拖宽**(`ContextPanel.tsx`,手柄 `.gui-pane-resize-x`)现走 `lib/use-pointer-drag.ts`(capture + 过 4px 阈值后 `preventDefault` + pointerId 过滤)。两条踩过的规则:(1) 释放回调**绝不能读 render 闭包里的 `width`**——它持有 pointerdown 那次 render 的值,于是旧的吸附用的是拖拽**起点**宽度,每次拖完都弹回;起止宽度改存 ref。(2) 手势期间必须加 `body.gui-resizing`——它是 `user-select: none`(gui-settings.css)与面板 220ms 宽度过渡逃逸(gui-chat.css)的唯一开关;不加则拖拽会选中沿途文本、且每一跟随帧都变成动画。吸附点(300/480/800)需 ≤24px 半径,否则其它宽度根本不可达。`app.tsx` `startResize` 的 `"right"` 分支是死码(只有侧栏在调),已删。
- **托管浏览器已是 DOM 里的 `<webview>`,不再是原生视图**(2026-09-12 迁移):`ManagedBrowserHost`(在 `app.tsx` 挂载一次)为每个标签持有一个 `<webview partition="persist:musepi-managed-browser">`,并用 fixed 定位浮在面板槽位 rect 上;`ManagedBrowserPane` 只渲染 chrome 并上报该 rect。原生视图强加的一切都消失了:没有 `set-layout` 投影、没有遮挡探测(`lib/overlay-block.ts` 已删除)、没有原生视图时代的让位规则——页面现在参与 DOM 层叠;但迁移当时设想「按普通 z-index/命中测试就够」的两处缺口必须显式补上(见后两条)。
- **三条实测约束决定了这里的形状,勿「顺手简化」掉**(Electron 43 隔离 harness):(1) **在 DOM 中移动元素会销毁 peer**(元素留在原地成为死壳),故所有 peer 挂在同一个稳定父节点下、永不 reparent/卸载——切标签只切 `opacity` + `pointer-events`。(2) **peer 处于 `display:none`/移出视口/零尺寸时 `capturePage()` 永不 settle**(`opacity:0` 与被遮挡仍可截),故隐藏只用 `opacity`:面板关闭时宿主仍按最后 rect 挂载,这正是 agent 无需展开面板也能对后台标签截图的原因。`electron/managed-browser.cjs` 另把截图限时 1.5s 并重试一次(冷启动 peer 可能错过首帧)。(3) **绝不要给元素设 `display`**:Electron 的 shadow 样式是 `:host { display: flex }`,而 peer 内部 iframe 的高度**只**来自这个 flex 上下文(`flex: 1 1 auto`,iframe 自身不声明高度)——内联 `display: block` 会废掉该 flex 布局,把 peer 压成**替换元素默认的 150px**,而元素盒子仍是满高:页面于是只铺满顶部、下方一片空白(用户:面板打开网页后高度不正常)。宽度不受影响(iframe 自己写了 `width: 100%`),高度会。实测(2026-09-12,真 GUI):槽位/元素 339×606 而 peer 视口 339×150;去掉覆盖后 339×606,此后 peer 能跟随面板最大化(1199×622)与收起/展开。
- **要画在网页之上的东西必须离开面板的层叠上下文**(2026-09-12):`.gui-chat-surface` 带 `z-index: 5`,于是整个应用表面——**包括面板自己的 chrome**(`.gui-browser-chrome` 的 `z-index: 500`)——都位于根级页面宿主(900)之下,面板内任何 z-index 都够不到页面。因此地址栏下拉与「更多操作」菜单改走 `useFloatingMenu`(仓内唯一的浮层实现):它的 portal 落在 `#root` 成为 `.gui-menu-popup`(z-index 4100,应用 z 阶梯顶端),这才是它们能盖住网页的原因。两条菜单的 CSS 只保留布局(shell 负责定位、进出场与关闭),与其它菜单同一契约。真 GUI 实测:菜单打开时 `elementsFromPoint()` 返回的是菜单自己的子元素,不会是 `WEBVIEW`。
- **右面板拖宽手柄要活下来需要三件事**(2026-09-12,同一层级问题):(1) 手柄必须留在面板内(`.gui-pane-right--inner` 是 `overflow: hidden`),而页面宿主按槽位 rect 定位——于是槽位留 **6px 内缩**(`.gui-browser-slot { margin: 6px }`),网页卡片不再压到手柄;(2) 手柄提到面板 chrome 之上(`z-index: 600` > chrome 的 500),整条边都能拖,而不只是 chrome 以下那段;(3) 拖拽需要**手势护盾**(`.gui-drag-shield`,手柄 pointerdown 即挂起,z-index 950):主渲染帧里的 pointer capture 在指针落到网页 peer(OOPIF)上之后**收不到**移动事件(实测:同一次手势,向左移动有事件、向右移进页面区域给主渲染进程 **0** 个 pointermove),因此由护盾承接 move/up。没有它,向右拖(收窄)连 4px 阈值都过不去。网页卡片自身的圆角来自**宿主**的裁剪(`.gui-managed-host` 的 `border-radius` + `overflow: hidden`,对齐槽位半径),因为 peer 画出来的是方块。
- **迁移后的所有权划分**:渲染端拥有标签元素、导航与选择;主进程拥有分区策略(权限 deny-all、`musepi-file://` 预览)、9230 上的 loopback CDP 桥与活动台账。协议:渲染端→主进程 `peer-ready`/`peer-gone`/`active-tab`/`visibility`;主进程→渲染端 `create-tab`/`select-tab`/`close-tab`(另有收窄后的 `state` 与同意门)。`managed-browser.cjs` 只在**校验 session 属于托管分区之后**才用 `webContents.fromId` 绑定 peer —— 这道校验就是安全边界(被攻陷的渲染端不得把手边的任意 peer 塞进桥)。
- **peer-ready 的判据是 `dom-ready`,不是 `did-attach`**:在 dom-ready 之前,webview 的所有方法(含 `getWebContentsId()`)都会抛「The WebView must be attached to the DOM and the dom-ready event emitted」(实测;失败形态是标签静默绑定不上,15s 后 `Target.createTarget` 超时)。`reportPeerReady` 幂等,宿主另在挂载时探测一次,覆盖「监听器注册前 peer 已 attach」的情况。
- **浮动状态卡**:分支触发器必须**切换**(`setBranchOpen(v => !v)`)——`useFloatingMenu` 刻意跳过落在锚点上的 mousedown,并假定调用方自己的 click 负责关闭,所以只开不关的处理函数会让菜单无法从打开它的按钮收起。工作区更改的文件列表改用共享 `Reveal`,不再用裸 `{cond && …}`。
- **测试基建坑(给 desktop-app 加组件测试前必读)**:本包用 happy-dom 做纯 DOM 探针;但**挂载 React** 的测试(`createRoot` + `act` + happy-dom)在**失败路径**会挂死 runner——Bun 1.3.14 不打印任何结果,进程 RSS 涨过 3GB 且永不退出(已复现两次;通过路径正常,约 1.6s)。desktop-app 的测试请限制在纯逻辑 + DOM 探针;浏览器面板改用隔离 Electron harness(配方:`/tmp/wvapp`,真 `managed-browser.cjs` + `MUSEPI_MANAGED_BROWSER_PORT` + 最小协议渲染端)或 §8 的 CDP 流程。
- **`src` 每个元素只给一次**(别绑到会被导航更新的 URL state):peer 报回导航后宿主会重渲染,活绑的 `src` 会重设元素、重载页面并**顶掉在途加载**——表现就是那条红色 `ERR_ABORTED (-3) loading '<url>'` 横幅(已在 harness 复现)。`entrySrc(tabId, url)` 固定创建时的 URL 并带回归测试;之后的导航只走 `loadURL`/主进程。主进程另把「被顶掉」的加载视作「正在加载」而非错误。
- **宿主的 rect 必须在「纯位移」时也复测**:ResizeObserver 只在槽位**尺寸**变化时触发,于是侧栏折叠、面板拖动、视图切换都会让宿主停在旧 rect(页面看起来变大/被裁,点击坐标整体错位)。现面板在 ResizeObserver、祖先 style/class 变更、`transitionend`、resize 与 scroll 之后的下一动画帧复测。`setPaneRect` 对相同 rect 直接返回。面板保持可见时的移动经 `subscribePaneGeometry` 发布,由 `ManagedBrowserHost` 把几何写到宿主节点上,因此标签栏不会重渲染,主进程也不会再收到重复的可见性 IPC。可见性变化时仍通知宿主订阅者。文档隐藏时跳过测量,回到可见后再测。折叠时清掉宿主 rect 与 overlay 几何存储。
- **隐藏的宿主必须不可命中**:外层设 `pointerEvents: "none"` 时,标签层若写 `"auto"` 会**在 `none` 父级内部重新开启命中测试**(CSS 语义),透明 peer 便继续吞掉本属于起始页的点击。标签层的条件是 `visible && active`。
- **视口预设缩放的是宿主要不是槽位盒子**(`lib/browser-viewport.ts` 的 `fitViewport`,openchamber parity):页面必须保留预设的**布局**宽度——只在槽位上写 `max-width` 会让 flex 把它收缩回面板宽度,于是「1440 预设 + 420 面板」跟没设预设一样(还被裁)。现由面板按内容区算出 `scale = min(1, 可用宽/预设宽)` 并随槽位 rect 一起上报,宿主按预设尺寸渲染 + `transform: scale(...)`。宿主放在 `z-index: 900`:高于最大化面板(850)、低于应用的弹层/菜单/提示(更高),所以最大化时页面不再被埋。
- **面板宽度是「窗口相对预算」,且组合器底栏先收缩再换行**:拖拽上限 = 「面板右缘 − 会话列左缘 − 会话列最小宽(320px)」(拖拽起点量取;两条边在该手势期间固定),窗口 resize 时连持久化宽度一起重新钳制(`lib/panel-width.ts`)。预算同样保护欢迎页卡片——量取对象是 `.gui-chat-column, .gui-welcome-card`,不用 transcript(空态根本没有它;此前打开的面板会把空态输入框挤没)。底栏里模型胶囊先收缩:模型名截断、思考等级文字保持(`flex: none`),所以 `.gui-composer-row` 的 `flex-wrap` 只作最后兜底;右组仍需 `min-width: 0`(chip 截断)与 `margin-left: auto`(换行后仍靠右)。
- **侧栏抽屉模式是计算出来的,不是窗口断点**:`lib/sidebar-drawer.ts` 预留左侧 rail、侧栏宽度、`MIN_CHAT_WIDTH`、右侧 rail、卡片间距,面板停靠时再加 `MIN_PANEL_WIDTH`;低于该总宽时侧栏变为覆盖式抽屉。该布尔值以 `data-narrow-sidebar` 发布在 `.gui-main` 上,CSS 按属性选择器匹配:`.gui-side-keeper` 的基础 `position: relative` 在最后加载的 `gui-side-panel.css` 里,旧 `@media` 规则会被它压过——抽屉被平移出视野却仍占着布局槽,结果就是会话列旁边多出一条空白。
- **agent 操作高亮走 CDP 通道**(2026-09-12,proma parity):桥转发的 `Input.dispatchMouseEvent` 按下事件会把落点元素通过 Blink 检查器覆盖层闪一下(`DOM.enable` + `DOM.getNodeForLocation` + `Overlay.highlightNode`,`AGENT_HIGHLIGHT_MS` = 900ms 后自动清除;下一次操作移动该框而不是叠加)。**`DOM` 域必须在桥自己的 debugger session 上开启**——渲染端在别处开启不会带过来,而且失败是静默的(`Overlay.*` 照常接受调用,唯一线索是 `agent highlight failed: DOM should be enabled first` 这条 warn)。页面里不注入任何东西,高亮失败也绝不影响 agent 的动作。
- **设备预设由主进程按面板上报的槽位施加**(2026-09-12):面板通过 `managed-browser:set-device` 上报 `{preset, viewport}`,主进程据此下发 `Emulation.setDeviceMetricsOverride` + `Emulation.setUserAgentOverride` + 触摸模拟(移动档)或清空覆盖(自适应档)。**模拟视口正是「手机档无论面板多宽都按 393 布局」的原因**,也是「桌面 1440 档真的按 1440 布局」的原因——没有它时页面仍按面板自身宽度布局,只有 UA 变了。实机逐档实测:手机 → `MOBILE-UA, mobile=true, layout=393`,桌面 → `layout=1440`,自适应 → 桌面 UA + 槽位尺寸。
- **折叠必须「上报」而不是从几何推断**(2026-09-12):`managedBrowserVisibility` 是主进程 `panelVisible` 的镜像,而 `panelVisible` 决定 agent 活动露出(`emitState({agentActivity:true})` → 渲染端切到浏览器视图并展开已折叠的面板)。折叠时面板仍保持挂载(`.gui-pane-right--inner--closed` 为 `width: 0`),于是「按 rect 推断可见性」可能一直是 `true`(实测:槽位元素停在 ~1px,永远不会是 0),露出因此永不触发——这正是「agent 在干活但我什么都看不到」。现由面板直接上报 `open` prop(`ContextPanel → BrowserPane → ManagedBrowserPane`)；`open=false` 时同时清空 pane rect 并停用几何 observer/轮询，避免非零旧矩形覆盖隐藏上报，重新展开时立即重新测量。端到端实测:折叠态 + 一次 agent 侧按下 → `agentActivity: true` 推送 → 面板展开。
- **`start()` 需可重入,且任一 IPC 通道重复注册会拖垮整座桥**(2026-09-12):`ManagedBrowserController.start()` 会重新注册 `managed-browser:*` 处理器,因此同进程内第二次调用(窗口重建)会抛 `Attempted to register a second handler for '<channel>'`;由于该拒绝发生在 `start()` 内部,`startServer()` 永不执行、桥从未绑定——面板所有调用回 `unknown tab`,而 `http://127.0.0.1:9230/json/version` 无响应、`/json/list` 无目标。已用 `ipcRegistered` 标志 + `if (this.server) return this.port` 兜住。同一失效形态也可由单纯的重复注册触达(一次多写的 `managed-browser:set-device` 就是如此),请保持每个通道只注册一次。
- **像素验证必须在「可见窗口」上做**(2026-09-12,harness 备注):Electron 窗口被遮挡时 Chromium 会停止合成,此后所有截取路线拿到的都是冻结帧——`capturePage()`、peer 自身 CDP 的 `Page.captureScreenshot`、win32 窗口截取与整屏截取结果互相矛盾或全黑,读起来就像「效果根本没画」。agent 侧视觉效果的验证请用渲染端状态(DOM class、`localStorage`、推送状态)或在窗口置于前台时进行;折叠判据用 `localStorage["musepi-gui-right"]`/轨道按钮的 `aria-label`,而不是截图。

## 24. advisor 卡片、设置页 fill 契约、面板最大化、会话地图、输入框草稿（2026-09-12）

- **advisor 提醒到达渲染端有两种形状,两种都必须渲染**(2026-09-12):持久化会话存的是 `{type:"custom_message", customType:"advisor", display:true, details:{notes:[…]}}`,但**实时投影**(`packages/sdk/src/materialized-view.ts` 的 `#upsertMessage`)过去会把 role 为 `custom` 的消息拍成普通 `message`,而 transcript 的 `case "message"` 把它送进 `default: return null` —— 于是重载后能看到、运行中看不到。现投影对 role `custom`/`hookMessage` 输出 `custom_message` 形状,渲染端两条路径共用同一个 `renderCustomMessage`(`Transcript.tsx` 的 `case "custom_message"` + 由 `readLiveCustomMessage` 收窄的实时 `case "message"` 分支)。`.tr-entry` 包装层改由 `EntryRow` 持有并在其之前返回 null,因此不画任何内容的条目(daemon trace `type:"custom"`、model/thinking-level 变更、`display:false`)不再留下空行。
- **内部滚动的设置页必须挂 `.gui-settings-content--fill`**(2026-09-12):不挂时页面容器保持 `overflow-y: auto`、`.gui-ext-body` 的网格行停在 `auto`,于是滚动归页面所有,该网格里的面板无界增长。扩展页(智能体 → 扩展)缺这个类,而插件/市场两个并排面板(同一网格单元的另一种占位者)压根没有布局规则:实测 5577px/2019px,溢出「槽位注册表」行约 4900px。现与模型设置页同一机制挂 fill,两个并排面板自行声明 `display:flex; flex-direction:column; min-height:0`。同一页另两处:空详情占位符的 `min-height: 300px` 会让它在矮面板上偏心(fill 下已去掉),行内徽标的 `flex-shrink: 0` 会把尾部开关挤出列表的 `overflow-x: hidden` 边缘(现改为可收缩 + 省略号)。
- **最大化量的是会话卡片,不是视口**(2026-09-12):`.gui-pane-right--maximized` 此前是视口相对浮层(`top: 48px; right: 0; height: calc(100vh - 48px)` 外加内联的 `min(1280px, calc(100vw - 80px))` 宽度),完全无视会话卡片的 `m-2` 内缩与 `rounded-2xl` 圆角,并盖住会话列与部分侧栏。现由 `useLayoutEffect` 把 `.gui-chat-surface` 的实测盒(`closest('.gui-chat-surface').getBoundingClientRect()`)写进 `--pane-max-left/-top/-width/-height`,并以 `ResizeObserver` 跟随该容器复测,窗口缩放、侧栏折叠、轨道拖拽都保持贴合;圆角与底色复用 `--radius-2xl` 与 `--color-surface`。**验证注意**:几何只有在入场动画结束后才可比 —— 动画进行中 `.gui-view-enter`/`.gui-scene-chat` 是 `transform`/`filter` 祖先(实测中途为 0.985 缩放 + `blur(10px)`),此时 `position: fixed` 后代以它们为定位基准;被遮挡/节流的窗口会冻结该动画并报出假偏差(我们量到 267px/70px,正是容器自身原点)。
- **会话地图收敛为单一轮级投影,消息级画布下线**(2026-09-24 收敛,取代 2026-09-12 的下述记录):会话页「地图」tab 只进 `TurnMapCanvas`(轮节点,`layoutTurnMap`)。第二套投影(`SessionTreeCanvas`,9985 张消息卡,经 Shift+点 tab 或顶栏按钮进入)已删除——同数据源的两套视图且 B→A 无回路,读起来就是死胡同;消息级分支结构仍可在 ContextPanel → TrajectoryView 的分支树模式查看(`lib/message-tree.ts` 为它保留)。推论:(1) `mapDetail` state 与 Shift+点击旁路移除,地图 tab 永远进轮级地图。(2) 轮卡两态:**折叠 = 单行紧凑卡**(`tm-node--compact`:Turn 徽章 + 摘要 + 事件计数 + 用时;布局高度 `TURN_NODE_COMPACT_H`),**展开 = 全卡 + 泳道事件行**;单击切换,顶栏有全部展开/全部折叠(`expand-up-down`/`contract-up-down` 图标),展开集合仅会话内内存态(不进 URL/localStorage)。(3) 泳道行对齐 TUI /trace 信息密度:工具行带净化后的单行参数摘要(`replaceTabs`,CSS 省略号——TUI 的 `truncateToWidth` 是终端宽度 API,DOM 渲染无此角色),assistant 行带 `↑in ↓out` 用量(≥10k 缩写为 `12.3k`)、请求耗时与 TTFT(共用 `durationText`)。(4) `layoutTurnMap` 加方向参数:`"v"`(默认;主线垂直、分支横向开列)与 `"h"`(主线水平、分支纵向开行——车道行带行底水位,展开卡把后续行推开而不重叠)。选择持久化在 localStorage `musepi.map.direction`(缺失/非法 → `"v"`),平移/缩放/迷你导航/搜索两方向均可用;迷你导航条两种方向下都是画布底缘的横条(纵向映射世界 Y、横向映射世界 X 到横条水平轴),不占左侧列,顶栏因此从卡片左缘起排、画布占满宽度。(5) 右键菜单语义:跳转 = 纯导航(滚动定位,不动 leaf);切换到此分支 = `session.branchAt` 移动 leaf(显式语义,`switchToNode`);重答/分叉保持原语义——三个树操作(切换/重答/分叉)现在都走 chat 路径的 `runTreeOp` 守卫:运行中先确认 → 停止 → `waitWorkingCleared` → 执行,与重试/撤回同一收敛路径保护。(史:2026-09-12 的链段折叠删除——`SessionTreeCanvas` 曾把超过 24 节点的链折成「链段折叠」胶囊;当时已端到端删除并连带移除 6 个 i18n key——「地图不折叠」规则的出处,现改写为轮卡两态语义。)
- **输入框草稿覆盖附件,且共用同一个重置守卫**(2026-09-12):文本草稿原本就是 per-session(`musepi-gui-draft:<sessionId>`),但附件只存在于 React state,于是切换会话时要么把旧会话的 chip 漏进新会话、要么在欢迎页往返后丢失。现 chip 与文本并列持久化(`musepi-gui-draft-attachments:<sessionId>`,`{dataUrl, mimeType, name}` 的 JSON,仅在非空时写入),恢复与跳过由**同一个** `sessionResetRef` 守卫,旧会话状态绝不可能被写入新会话的 key;chip 的 id 只是渲染身份 —— 写入时丢弃、读取时从模块级序列重新分配(每实例计数器会与后续粘贴撞 id)。
- **输入框编辑器收敛为一份共享 CodeMirror 6 primitive**(2026-11-19,openchamber 对齐):桌面与移动都不再用 textarea + 像素镜像层。`packages/client-core/src/components/composer/ComposerEditor.tsx` 只建一个视图,文档就是纯 `value` 字符串;契约在 `composer-editor-types.ts`(`ComposerEditorHandle`、`ComposerSelection`、`EditorMark`、`MentionPreview`),CodeMirror 扩展与选区映射在 `composer-editor-code.ts`,hover 卡片在 `composer-editor-pop.tsx`。桌面保留自己的 token 语义(`apps/desktop/src/components/composer/token-spans.ts`、`use-composer-marks.ts`),把 `marks` 交给共享编辑器;移动/web 传自己的 marks(当前为空),不依赖桌面包。桌面两个 Composer 的 paste/drop/change 收敛到共享 `useComposerIntake`,图片提及、混合剪贴板、长粘贴与清空附件只有一份实现。token mark 用 `Decoration.mark` 绘制;悬停/点击用 `posAtCoords` 解析;mark 自带淡色背景(CM mark 没有内层 span,不挂 `::before` 层)。key handler 用 `Prec.highest`,Enter 发送、历史箭头、菜单键与 Backspace 原子删除优先于 CodeMirror 默认键位。占位符是 React 覆盖层(`composer-placeholder.ts` 按情景选文案),不用 CM widget——widget 会包住光标并干扰探测空文档的 IME。`autosize` 只发布 min/max 高度,CodeMirror 在其中自行增长。实时 Markdown（`composer-markdown.ts` + `composer-markdown-field.ts`）用 mark/line 装饰绘制标题、强调、行内代码与围栏代码块，文档字符串仍是原始草稿。设置 → 通用 → 输入 写入 `musepi-gui-composer-markdown`（默认开）。`compositionstart`…`compositionend` 期间装饰字段只映射已有区间而不重建，组字结束后再重建。
- **撤回会恢复原文，乐观回显也带上分支父节点**(2026-11-19,Kimi undo 对齐):用户消息撤回仍是非破坏性的 `session.branchAt` 叶移动,但现在会回填输入框。桌面路径用 `pendingEdit` 传 `{text, images}`(`ChatView.jumpBackToMessage` 自己按 id 查条目,所以转录撤回、树内撤回与「编辑并重发」都能恢复图片);移动/web 路径发布 `musepi-gui-restore-prompt`,`client-core Composer` 通过 `restoreImageAttachment` 恢复文本与图片 chip。两者都不自动发送。另一半是显示:`optimisticEcho` 记录 `ChatView.sendAndCloseJump` 捕获的分支父节点(清空前的 `currentLeafKey`,否则最后一条条目),回显行因此有真实 `parentId`;`walkLeafPath` 从新尾部就能走完整,`filterVisibleEntries` 第一帧就把被撤掉的兄弟分支藏起来——无父回显会判成断链并重新显示所有分支。`effectiveLeaf` 同时依赖 `entries.length`,daemon 权威消息替换回显后叶节点会重新跟随真实尾部,而不是停留在失效的乐观 id。
- **粘贴图片默认生成 `@图片N` token**(2026-11-19,Kimi 桌面端对齐):附件摄入仍先把图片字节落成 chip,两个 Composer 再按批次为每张图片在光标处拼入序号 token(`composer/attachment-mention-paste.ts`,序号接着现场已有的图片数)。`useAttachments.addFiles`/`onPaste`/`onDrop` 返回本次新增的 chip,镜像因此跟随 chip 顺序;粘贴/拖入链都带 catch,解码失败不会变成未处理 rejection。移除 chip 时先按它当前的 `@图片N`/`@文件N` 标签清掉正文引用,再给剩下的 token 重新编号,不会留下失效引用;提及标签带图片/文件类型图标并占据自己的宽度,镜像时代那套 `padding + 负 margin` 已删除,相邻 token 之间保留真实间距。`@` 只是语法:编辑器把它替换成空,文档仍保留,所以标签读作「图标 图片1」,发送路径照旧展开 `@图片N`。行为由 `musepi-gui-paste-image-mention` 控制(设置 → 会话与记忆 → 粘贴图片时自动提及,默认开),在粘贴时读取,因此切换开关无需重挂。提及 token 在编辑器里按原子处理:Backspace/Delete 一次删除活跃的 `@图片N`/`@文件N` 及其尾随空格,判定走 `resolveMentionChip` —— 失效的 `@名字` 仍按普通文本逐字符删除。

## 25. 视图包装层的宽度预算 + swarm 进度与排队「立即发送」契约(2026-09-13)

- **视图包装层绝不可按内容撑宽**(`.gui-view-enter`,`gui-board.css`):它是 `.gui-shell` 的 flex item,`min-width: auto` 会把自动最小尺寸定成**内容的最小内容宽度**。扩展中心的 provider 标签行一宽,整页就被推到 2430px(1568 窗口实测):详情栏与半个标签行在窗口外、左侧导航右移(用户:扩展设置面板右偏移出界面)。给包装层 `min-width: 0` 后页面回到窗口宽,横向溢出交回给子元素自己的滚动容器(实测 2448 → 1568;塞入 6 个长标签时标签行在 915px 盒内以 1245px 横滑,整页不变)。新增任何整屏视图包装层都继承这条规则。扩展中心各面板自身的上下界是另一条契约(见 §24)。
- **所有 swarm 展示面共用同一条进度规则**:`agentProgressFraction`(`peer-client` 的 `tool-render/tools/task.tsx`)——终态成员为满,运行中按 `n/(n+2)` 随工具调用数增长(daemon 不流总量,因此不编造百分比),未开工为空。TUI 任务卡的 `computeProgress` 是同一条规则,任一侧改动都要同步。peer 侧运行态的填充**必须有背景色**(`tv-swarm-bar-fill` 默认 `--tv-accent`):没有背景时实时条画的是一块透明内容,观感就是「根本没有进度条」。桌面端状态行用同一个比例渲染在 `gui-status-bar` 轨道(54×4)里并复用该填充,`--tv-accent` 桥接到应用强调色。
- **TUI 任务 widget 与发起它的那次 `task` 调用绑定**:`tool_execution_*` 事件带 `toolCallId`,异号 `update`/`end` **必须忽略** —— `task-swarm` 这个 widget key 是全局的,否则另一次调用会覆盖在跑的这份成员表,面板在两个成员列表之间闪烁(`0/3` ⇄ `0/4`)。网格的 id 列取**最长成员 id 的可见宽度**并补齐,而不是 `String(count).length`:按数量算会把格子排得过窄,每行都超出终端宽度。
- **「立即发送」是跳队 —— 插到队首,绝不重排到队尾**(`session.queuedSend` → `AgentSession.sendQueuedMessage`):引导队列每个注入边界只取**队首**一条,而 RPC 此前把点击的消息取出后又追加到队尾 —— 它要等前面已排队的消息逐个投递完,面板上该行一直不消失(按钮读起来像没反应)。现取出的条目重新注入 steer 队列**队首**,下一个注入边界即发;面板点击后立刻按 daemon 权威快照重读,不等 3s 轮询。测试陷阱:由此触发的队列 drain 是 0 延迟 post-prompt 任务,fake timers **拦不住**它 —— 应 mock `agent.continue` 并在注入边界上断言投递顺序(steer-idle-drain 套件);continue 若 mock 成 no-op,队列不空、drain 会无限重新武装。

## 25a. 持久化消息队列、运行时版本与实例管理

- **队列通信契约**：`session.queued` 返回 `{count, paused, steering, followUp}`；每行是 `{id,text,imageCount}`，`count` 表示可展示的待处理工作，不一定等于用户消息行数。修改操作使用稳定行 ID，文本只作为滚动升级期间的回退。`client-core/src/lib/message-queue.ts` 同时归一化新对象和旧字符串数组响应，供桌面、compact／移动端及协作客户端共用。
- **持久化与恢复**：`AgentSession` 把最新完整队列写入活动会话分支的 `message_queue_state` custom entry，保留完整消息、附件、展示上下文、稳定 ID 和暂停状态；恢复过程不会重复写入。JSONL／历史快照从最新状态推导 `queuedMessageCount`，不计隐藏辅助消息。恢复暂停的空闲队列后会调度续跑；空对话也是合法入口，因为 `Agent.continue()` 会把首条排队消息作为开场消息投递。
- **客户端与访客行为**：桌面 `QueuePanel` 和 compact／移动端 `MessageQueueSheet` 在每次操作后重读权威快照，因此取回编辑后再发送会使用新的队列 ID。图片取回会创建新的待发送附件和 object URL。协作队列 RPC 固定操作宿主当前会话，忽略访客传入的会话 ID；只读访客的所有修改请求都会被拒绝。
- **版本投影**：`projectRuntimeVersions()` 是设置、新功能弹窗和实例界面的共同数据源。桌面壳与 daemon 版本分别保留；不一致只设置 `daemonRefreshNeeded`，`appUpdateAvailable` 仅来自应用更新检查。启动新功能内容必须匹配壳版本，避免旧 daemon 提供误导性的更新说明。
- **实例归属**：`InstanceManagerDialog` 统一负责本地／远程 daemon 选择（只管实例；项目文件在哪归「添加项目」，见 `settings.md`）。桌面入口是顶栏胶囊（`InstanceButton`，经 `GuiHeader` 的 `instanceControl` 槽位）：它按去 token 的端点匹配写明当前实例（`stripToken(buildWsUrl(host)) === stripToken(daemonUrl)`——实时 URL 可以带 `?token=`，已存行的 `url` 从不带），菜单打开时重新探测 `system.meta`（壳版本、更新徽标、daemon 延迟），探测已存主机的可达性，每台主机的行本身是真按钮、删除控件是它的兄弟节点（绝不嵌套在它要删的行里，靠悬停加 `:focus-visible` 显形），没有已存实例时给出空态提示而不是整段消失，并经远程访问同意门禁进入本对话框。胶囊坐在 `GuiHeader` 的固定前导簇里（汉堡、历史箭头、胶囊——卡片之上的共享 48px 带），簇 div 是 `--gui-float-controls-width` 的唯一发布者（右侧的项目胶囊曾共用这个 ref，后挂载者胜出、刻出的 spacer 宽度是错的）。历史（`lib/nav-history.ts`，在 `app.tsx` 里接线：当前场所从视图标志派生、用户导航经一个 effect 统一入栈、箭头落点用 apply-target ref 识别——没有任何调用点需要自己记两遍）只覆盖 rail 目的地与设置壳；切换会话绝不入栈。命令胶囊打开与汉堡菜单「搜索」同一个 ⌘K 面板，坐在固定前导簇里、实例胶囊之后（W438），把中段让给标签条；领簇 spacer 减去展开的侧栏宽度并下限为零，所以更宽的簇在任何侧栏状态下都不会压到标题。侧栏底栏只在没有 `GuiHeader` 的宿主里保留同一颗胶囊（`SessionSidebar.showFooter`）；设置壳占满聊天列期间，胶囊在设置页拖拽带前端再挂一份（`SettingsView.instanceControl`，铃铛的先例——隐藏的聊天列挂载量出来是 0×0、永远打不开），在设置里切换 daemon 不需要先退出设置。`InstanceButton` 不再携带添加实例或打开工作区的回调——添加归对话框里共享的 `ConnectionManager` 表单。`normalizeRemoteHostUrl()` 先规范化地址，再建立 WebSocket 并调用 `system.meta` 探测；失败或六秒超时不会保存主机。「断开」保留在该管理面内（未连接时不可点），不再作为侧栏的第二个入口。验证：`test/instance-button.test.tsx`（含 token 实时 URL 的命名、开菜单探测、切换／当前行／删除、管理／免责声明／重连／退出、顶栏顺序、簇内箭头与命令胶囊、对话框 token 匹配与断开门禁）、`test/nav-history.test.ts`（入栈／后退／前进／截断前向尾／上限）与 `scripts/gui-probe-scenarios/instance-header.tsx`（亮暗两主题下胶囊与菜单的几何；CDP 对 backdrop-filter portal 的元素截图是空白，所以菜单契约落在 DOM 几何与文本上，不落在截图上）。

## 26. 用户消息展开/收起的高度动效(2026-09-13)

- **clamp 预览是「落定态」,绝不是折叠切换过程中的实时形状**(peer-client `transcript-content.tsx` 的 `UserText`):长用户消息(设置 → 聊天 → 折叠较长的用户消息,`musepi-gui-chat-collapseuser`)此前点击时直接翻转 `-webkit-line-clamp: 2` ⇄ `display: block` —— 硬切、无动效,违反 §3 的高度 morph 标准。现改走共享的 `useCollapseHeight`(`lib/use-collapse.ts`,扩展出 `closedHeight`/`onSettled`),在预览高度与全文高度之间按 transcript 的 220ms spring 过渡(与 `tr-think`/`tr-advisor` 折叠体同一语言)。**时序契约**:`--clamped` 类在展开开始时摘除、收起落定后才套回(`onSettled`)—— morph 期间套着 clamp 会让内容中途突然截成 2 行;预览高度必须在 clamp 挂着时缓存(渲染副作用里快照 `clientHeight`),因为 hook 测量时 DOM 已经切到另一侧;收起落定**不可**写 `--h: auto` —— 此时 body 还没套回 clamp,会闪出一帧全文高度(clamp 的 CSS 规则自带 `height: auto`,无视 `--h` 里残留的 px)。

## 27. 状态面板:单卡分区 + 胶囊 morph(2026-09-13)

- **一张卡内的分区，而不是多张卡**：旧的三卡堆叠与折叠胶囊已移除；会话信息卡是右侧唯一的读出面，分区沿用可折叠标题与内部滚动。
- **分支切换归 Git 面板**：旧状态卡的分支弹层（`git.branches`/`git.checkout`）随卡片一起移除，分支操作留在 Git 面板。

## 28. 设置记忆:工作区记忆卡 + 预览下载(2026-09-13)

- **设置 → 记忆新增工作区记忆卡**(`settings-sections/memory.tsx` + daemon `memory.workspace`/`memory.workspaceRead`/`memory.workspaceReveal`):对齐 ZCode 记忆面板,数据源是**既有**的按 cwd 记忆根(`getMemoryRoot(agentDir, cwd)` → `~/.musepi/agent/memories/<encodeProjectPath(cwd)>`,即合并管道写入的那批目录)。仅标题 + 描述头 —— **无开关**:后端启停本就在下方 schema 选择器里,同一设置放两个控件是重复(用户指出)。其下是工作区记忆目录浏览器:工作区选择器(`getMemoriesDir()` 下的目录,标签显示**文件夹名** —— 解码有损的 `encodeProjectPath` slug 取末段,基名撞车时带上父段消歧,tooltip 给原始 slug)、N 条记忆计数、名称搜索、刷新,以及文件行(图标 + 名称 + 相对时间,复用 transcript 域相对时间 key):单击把文件读进面板内查看器(`memory.workspaceRead`:仅裸文件名、仅 `.md`、512KB 上限),悬停的文件夹按钮在系统文件管理器中显示(`memory.workspaceReveal`,daemon 宿主侧执行:`explorer /select`/`open -R`/`xdg-open` —— 远程 daemon 即在远程机器上打开,与其它 daemon 侧路径语义一致)。
- **图片灯箱新增下载按钮,操作组下移**(peer-client `image-lightbox`):下载 + 关闭渲染为一行(`.tr-img-lb-actions`,top 76px/right 16px —— 比原来的单个 X 更退一步,像 ZCode 预览头部一样避开窗口部件、成对呈现)。下载把 src 重新 fetch 成 blob(`data:` 与远程 URL 都可用),按 blob mime 命名为 `musepi-image-<时间戳>.<扩展名>`,fetch 失败时回退为新标签打开源地址而不是无响应。底部另有缩放条 `− · % · + · ×`(与控件组同一 chrome 层、同入场/退场时序):百分比是当前适配缩放,点击复位到 100%;单图预览同样显示,不再只在多图计数里露一行小字。
- **紧凑形态加固 + 两处空壳开关**(同轮,用户指出):状态 mini/pill 的差异条件不再被 `gitStale` 清空 —— 一轮轮询的滞后数字好过空白(链条 统计 → 文件数 → 分支 → "—" 总有产出),mini 的回退分支名从 faint 提到 muted(浅色卡上几乎不可见),`.gui-status-mini` 以 `space-between` 把展开按钮钉在右侧,行不再读作「标签-空白-按钮」。MCP 服务器的开关和 外观 → 信息状态条 的开关此前渲染为**空心胶囊** —— 两处 `gui-toggle` 按钮都缺 CSS 所定位的 `.gui-toggle-knob` 子元素(已补)。信息状态条开关此前也不实时生效:只写 localStorage,而 storage 事件同文档不触发 —— 现翻转时派发 `musepi-statusbar-info-changed`(`setStatusBarEnabled`,house 的 `musepi-dotmatrix-changed` 模式),`SessionStatusBar` 监听之;效果预览在开关开启时用真实 `gui-statusbar-info` 类渲染带示例分段的状态条。
- **会话侧栏:ZCode 列表对齐一轮**(`SessionSidebar.tsx`/`SessionList.tsx`/gui-misc.css,用户指出):① 运行中指示器改为 8 芒星标**旋转**(`.gui-tree-working-spin`,ZCode ✳ parity —— 原为呼吸圆点;欢迎页提醒行保留脉动点);② 「近期」重复区块从三个 tab 全部移除 —— 它把下方分组/文件夹里已有的会话在顶部再列一遍,白占列表头部空间;`isRecentlyActive` 助手与其测试一并删除;③ 分组 tab 底栏保持**日期分组** —— 曾试过按项目文件夹自动分组「空间」,已回退(用户:与项目 tab 设计重合);导入的会话改为在导入时自动归纳进**可编辑**自定义分组(见 §30)。
- **分组 tab 的全部展开/收起覆盖自定义分组**(`SessionSidebar.tsx`):tab 行按钮切换 `groupsAll`(null/true → 全部收起,false → 全部展开);自定义组是分组 tab 唯一的折叠块(「空间」已回退,见 §28③),展开/收起不再需要驱动文件夹块。
- **子会话子树并入同一个全部展开/收起,并带动画**(`SessionList.tsx` + `SessionSidebar.tsx`,用户反馈):父行 chevron 折叠原是每个 `SessionList` 实例各自的 `useState`(定时任务区/各项目块/未分组区各渲染一份列表),tab 行按钮对子会话完全不生效。状态提升为模块级存储(`useSyncExternalStore`;持久化键不变,仍是 `musepi-gui-session-collapse`),另维护「有子会话的父行」id 注册表;项目 tab 按钮调用 `setAllSubtreesCollapsed`,与 `collapseAllProjects` 同方向(有收起则全展开,全展开则全收起)。折叠改为两阶段行高补间,不再瞬时剪枝:`leaving` 保持子树挂载、每行 `<li>` 补间到 0px(240ms 后提交并剪除),`entering` 先提交再长高(0px → 自然高度)——与 `use-collapse.ts` 同一 240ms `cubic-bezier(0.22,1,0.36,1)` 阶梯(`useLayoutEffect`,展开行首帧不会闪全高;动画期间重复点击忽略)。`animFor` 用剪枝前树建的父链映射取最近带相位祖先,子树剪除前每行都能拿到相位。`useSyncExternalStore` 必须给第三个 `getServerSnapshot` 参数,否则 `renderToString` 测试直接崩。

## 28b. 浮动滚动条:按容器 keyed 的轨池 + 拆分热路径(2026-10-05 —— 已被 §28c 取代)

> 已取代:§28c 移除了浮动轨,把滚动条交回引擎。以下内容是覆盖层模型的记录,不是当前行为。

- **浮层按容器分配槽位,不再是全应用一条轨**(`ui-theme/rail.tsx`)。`window` capture 阶段的 `scroll` 能看到每个可滚动容器,槽位首次见到容器时绑定(`bind`),经统一的 `retire` 回收。两个各自独立滚动的窗格现在各有自己的轨 —— 扩展中心的列表列与详情列都能显示位置。`MAX_RAILS`(24)个槽位占满时回收**最冷**的一条,所以用户正在动的容器总能保住轨。
- **所有退出路径收敛到 `retire`** —— 已卸载、尺寸归零、两轴都不再溢出、或被池回收。`measure` 对每一种都返回 `false`,调用方随即回收。这修掉了「残轨」这一类缺陷:旧 `update()` 里 `overflowY`/`scrollHeight`/零矩形三处提前 `return` 会把上一次定位的轨留在屏幕上,而 `remeasure()` 对同样情况的处理与它们并不一致。
- **measure/position 拆分**(`measure` 冷路径,`position` 热路径)。`measure` 在第一次写之前就把各轴都读完 —— 矩形、`scrollHeight`/`clientHeight`、`scrollWidth`/`clientWidth`,以及解出的 `vScale`/`hScale`(每个滚动像素对应多少拇指像素),因此不会触发第二次布局。`position` 只读 `scrollTop`/`scrollLeft`,只写 `transform`。测量只由「盒尺寸真的可能变了」的路径触发:首次绑定、窗口尺寸变化、内容增删、指针移入、换皮肤(它们都置 `needsMeasure`,由 `measure` 清掉)。稳态滚动帧零布局读、零布局写。
- **滚动按帧合并**(`scheduleUpdate`)。帧内重新读池,而不是捕获某个 scroll 事件的目标,所以同一帧内滚动的两个容器都会被处理。旧的闭包捕获的是本帧**第一个**目标,其余全部丢弃。
- **程序化滚动的意图闸**。轨只为真实手势打开:`wheel`、`touchstart`、`touchmove`,或滚动按键(`SCROLL_KEYS`:方向键、PageUp/PageDown、Home/End、空格)落在 `INTENT_WINDOW_MS` 内。虚拟器占位写入、auto-follow、高度变形、焦点恢复不再闪出轨道。已经打开的轨不受此闸影响 —— 它只决定是否**打开**。
- **容器悬停唤醒,仅鼠标**(`pointerenter`/`pointerleave` 绑在容器上):悬停可滚动区域即显示其轨并重新测量,因为被抑制的轨可能持有过期几何。触摸与触控笔在接触时同样触发 `pointerenter`,故排除在外,否则每次点击都会闪一下轨。
- **单一移动 idle deadline**(`armIdle`),取代每个 scroll 事件的 `clearTimeout`+`setTimeout`:一次滚动突发只改写 `hideAt`,已装载的定时器重新检查并按剩余延时自我重装。闲时仍是拖拽把手 —— 轨淡为幽灵、拇指保持可抓 —— 但**槽位**在 `RELEASE_MS`(5s)后归还,池因此始终可用。
- **双轴比例拇指**。两种皮肤都按可见比例定拇指长度,下限 `MIN_THUMB`(24px)、上限为轨道;吃豆人字形走满轨,已吃豆串用 `scaleY(进度)` 使进度表达不产生布局。无溢出的轴拿到的是**零长**拇指而非满长 —— 满宽的条会读成「横向还有更多」。横向拇指(`.gfs-h`)与纵向一样是拖拽把手。
- **`stackZ` 不再按元素缓存**。祖先层级在运行时变化(提示条挂载、最大化面板升到 850、菜单打开),缓存的层级比产生它的状态活得更久,把轨画到了它本该跟随的遮罩之下。现在每次测量重走一遍。
- **观察器按槽位持有,随槽位一起释放**。`ResizeObserver` 同时观察容器与其直接子节点(转写多一个回合、虚拟器换行都不会让滚动容器本身改变尺寸),`MutationObserver` 观察直接子节点变动,两者都在 `retire` 里 `disconnect()` —— 于是被回收的槽位既不累积观察目标,也不钉住已脱离文档的子树。
- **常显偏好**(`ui-theme/skins.ts`:`readAlwaysShowScrollbar`/`saveAlwaysShowScrollbar` + `SCROLLBAR_ALWAYS_CHANGED_EVENT`,存储键模块内私有),在外观页与皮肤选择器并列一个开关。打开后轨出现即显示,并绕过 idle 闸。
- 契约测试:`test/ui-theme-rail.test.tsx`(16 例)覆盖轨池(两条同时在用、回收、观察器释放)、retract 收敛(不溢出、卸载、零尺寸)、热路径(零布局读;通过劫持 `style.setProperty` 断言只写 `transform`)、双轴比例拇指、意图闸、常显、闲时,以及不缓存的层级解析。
- **系统滚动条仍全局隐藏**（`gui-base.css`）—— 那是产品模型。轨池上限现在是 24 条的安全阀（远高于任何同时布局），并有悬停发现：可溢出容器可在**空槽**上直接绑定，未滚动过的窗格不会在用户猜到它能滚之前毫无提示；悬停绝不抢占用户正在滚动的轨。左侧图标栏重新标记 `data-gui-scrollbar="off"` 并裁剪自身溢出：导航列不会再长出轨，它向页面泄漏的 26px 也不会再把界面向上滚。
- **设置行标签规范下沉到 CSS;索引库开关补 knob;使用统计热力图流式自适应**(同轮,用户指出):① `.gui-settings-row > div:first-child { flex: 1 1 0%; min-width: 0 }`(gui-chat.css,嵌套规则)—— 行是 `flex-wrap: wrap`,裸标签 `<div>` 按描述的 max-content 计宽,长中文文案一溢出就把开关挤到下一行(浏览器与 Computer Use 各行);需要特例的行仍可用显式 flex 工具类覆盖。② 索引库两个开关与此前 MCP/信息状态条是同一个缺 `.gui-toggle-knob` 的问题(已补)。③ 使用统计热力图原为固定 11px 网格(~690px),宽面板大片留白 —— 现为居中的 `max-w-[920px]` 图,53 个周列分享剩余宽度(`flex-1`,上限 15px),单元格 `aspect-square w-full` 跟随列宽,月份/星期标签镜像列几何(星期行 `1fr` 拉伸),任意宽度下都对齐。

- **动效预算、视口漂移与主题 bundle（2026-11-10）**（`apps/desktop/src/plugins/ui-theme/`、`app.tsx`）：
  - 轨道现在同时尊重 `prefers-reduced-motion` 和应用的 `gui-motion-off` 类（`stillMotion()`）：橡皮糖胶囊不再挤压/回弹，吃豆人停止咀嚼，透明度淡入淡出也一并关闭。旧规则只给轨根设 `animation: none`，而根节点根本没有动画——真实动效来自 JS 与字形本身。
  - 轨道用 `position: fixed` 跟随视口坐标，但面板滑动、`HeightMorph`、最大化动画的是**祖先**：容器盒尺寸不变，`ResizeObserver`/`MutationObserver` 都不会触发，轨会停在动画前的坐标。现在 `transitionrun`/`transitionend`/`transitioncancel`/`animationend` 只重测动画元素之下的轨，文档级滚动则重测所有轨。
  - `rebind` 发现槽位 DOM 被替换（皮肤基座切换）以及卸载回收前会清空拖拽快照。持有指针捕获的拇指随子树一起被移除，`pointerup` 永远不会触发；陈旧的 `drag` 会让 `retire` 与 `armIdle` 永久跳过该轨。
  - 导入皮肤的颜色值若可能发起请求或执行（`url()`、`image-set()`、`expression()`）会被拒绝；安全颜色语法（`oklch`、`color-mix`、`var()`、十六进制）照常通过。
  - `ui-theme` Cordis bundle 拥有皮肤目录：`skins.ts`、`skins.css`（原生条上的拇指配方）与 `settings.tsx`（皮肤/导入分区）。它只注册 `settings.item.appearance.rail` 一个插槽，设置回到外观页（与 dsh 的 theme bundle 同构），不再只落在扩展中心——外观页插件以 `provides` 声明该插槽并在页内渲染，设置壳本身不再挂载任何页面自有行插槽；插件也可以注册 `settings.item.<extId>`、或两处都注册并用注入的 `slot` 分支渲染。滚动条始终是原生的（ADR 0008）；停用 bundle 只撤掉这张卡。
  - 横向键盘滚动（`ArrowLeft`/`ArrowRight`）现在计为用户意图，横向轨可以像纵向一样由键盘唤醒。键盘意图只作用于最近的可溢出祖先，并在输入控件内忽略，因此在输入框里按空格不会点亮无关窗格的轨（文档级按键仍计入）。
  - RTL 容器把滚动范围加到 `scrollLeft`（`hOrigin`）上，负向 RTL 偏移因此从右缘映射拇指，拖拽也按同一原点反解（openchamber parity）。
  - 橡皮糖/贪吃蛇胶囊与横向条保持可视厚度，但增加 3px 透明边框（`background-clip: padding-box`），抓取区从约 6.6px 扩到约 12.6px，可视边缘不移动。
  - 内置皮肤目录在 bundle 的 `skins.ts` 里，轨与选择器只有一个所有者。daemon 主题插件仍可经 `registerScrollbarSkin` → `extensions.list.scrollbarSkins` 贡献皮肤；渲染端按 contributed → imported → built-in、id 去重合并，`scrollbar-skins` 宿主模块让编译后的轨与设置卡共用一份列表。
  - 契约测试：`test/ui-theme-rail.test.tsx`（轨池、悬停发现、回收、热路径、双轴、RTL、意图、闲时、层级）、`test/ui-theme-skins.test.ts`（校验与优先级）、`test/ui-theme.test.tsx`（插槽 + 编译管线）。

## 28c. 原生滚动条 + 皮肤预设

- 决定：[ADR 0008](../adr/0008-native-scrollbars.md)。
- **滚动条回到原生**(`packages/client-core/src/styles/base.css`):尺寸、拖拽、悬停、键盘、减少动效与系统无障碍面都交给引擎。`gui-base.css` 不再全局隐藏系统滚动条;`FloatingScrollbar` 的轨池、探活、意图闸、闲时幽灵、拖拽反解与 `stackZ` 随 `ui-theme/rail.tsx`、`rail.css`、`test/ui-theme-rail.test.tsx` 一并删除。
- **两条渲染路径互斥**。非 `auto` 的 `scrollbar-width`/`scrollbar-color` 会让 Chromium/Safari 丢弃该元素上所有 `::-webkit-scrollbar*` 规则(含 hover 拇指),所以标准属性放在 `@supports not selector(::-webkit-scrollbar)` 里,伪元素规则留在外面。轨道保持透明,只有拇指带色。
- **调色板 → tint 间接层**(`base.css`):`--mp-scrollbar-bg-l1`/`-l2` 与 hover 对解析成一个在 `body, body *` 上重新声明的 tint —— 继承值携带的是在 `body` 已替换好的颜色,后代无法重绑。表面通过把 `--mp-scrollbar-tint`/`-hover` 重绑到 l2 对来选择海拔:设置对话框、连接器/设备/导入对话框、提醒列表、音乐队列、OBO 表单、操作提示、BTW 正文与扩展详情。
- **皮肤只是调色板 + 配方,不拥有行为**(`ui-theme/skins.ts`、`skins.css`):`classic` 是基础胶囊且为默认;`builtin-snake` 加头、眼与骨节;`builtin-gummy-rainbow` 是固定糖果渐变。内置配方按 `html[data-scrollbar-skin]` 选择;导入与贡献皮肤把 `--mp-scrollbar-skin-*` 内联写到 `<html>`,走经典胶囊。宽度夹在 6–16px,皮肤不能吃掉一整列内容。
- **吃豆人退役**。原生拇指无法承载进度驱动的已吃轨迹与动画字形,已持久化的 `builtin-pacman` 解析为 `classic`;回合导航条的 `pacman` 样式是另一个设置,不受影响。
- **应用皮肤不重绘滚动条**:`app.tsx` 启动副作用与外观卡把属性/调色板写到 `<html>`,并派发 `musepi-scrollbar-style-changed`;贡献皮肤变化经 `musepi-scrollbar-skins-changed` 重新应用。导航 rail 与 tab strip 用 `scrollbar-width: none` + `::-webkit-scrollbar { display: none }` 就地退出;`data-gui-scrollbar="off"` 已删除。
- 契约测试:`test/scrollbar-skins.test.ts` 钉住双路径分流、禁止全局隐藏、tint 间接层、每个内置配方以及内置/导入皮肤的 DOM 应用;`test/ui-theme-skins.test.ts` 保留校验与优先级;`test/ui-theme.test.tsx` 保留单一设置插槽与编译管线。

## 29. 会话排序:打开不得重排(2026-09-13)

- **`sessions.updated_at` 取最后条目时间,绝不取持久化墙钟**(daemon `view-store.ts` 的 `upsert`):侧栏一切排序(组内行序、日期分桶、文件夹先后)都吃 `updatedAt`,而它来自 view-store 的 `sessions.updated_at` —— 该列在**每次**快照持久化时都写 `Date.now()`。打开历史会话必持久化两次(activate 引导 + 闲置关闭 dispose 的无条件 upsert),于是**看一眼**旧会话就把它的时间戳刷成现在,会话直接跳到所在组/文件夹顶部(用户:从会话列表进入一个很早的会话会改变会话在列表的位置)。现改为 `max(entries[].timestamp, createdAt)` —— 真正的最后活动语义,与两个参照一致:openchamber 的 `time.updated` 是服务端最后**数据变更**(查看永不 bump);bitfun 的左栏排序注释明写 "does not use `lastActiveAt`, so rows do not jump to the top on click"(他们踩过同一个坑,`lastActiveAt` 只留给非排序面板)。物化快照缓存表保留墙钟新鲜度戳 —— 只有查询表变了。jsonl 合并路径(`listAllSessions` 的 mtime)本就是数据变更语义,不动。自愈:修复后首次持久化会把被污染的 `updated_at` 回落为该会话真实的最后消息时间。契约钉在 `view-store.test.ts`(打开型持久化不动 `updatedAt`;新消息才 bump;空会话回落 createdAt)。

## 30. 目标继续模式多选 + 导入自动归纳(2026-09-13)

- **声明了选项的数组设置渲染为多选芯片**(`SchemaSettings.tsx` + `settings-schema.ts`):`goal.continuationModes` 是 `type: "array"` —— TUI 对无 options 的数组直接隐藏(仅配置文件可见),GUI 则把所有数组渲染为逗号输入框,于是「目标继续模式」在 TUI 是列表、在客户端成了文本框。现 schema 键声明 `ui.options`(`interactive` 驱动 TUI 编辑器循环,`daemon` 驱动守护进程续跑控制器;两者都不勾选即关闭目标自动继续),GUI 的数组分支对声明了成员的数组渲染按压芯片(TUI `MultiSelectSubmenu` 同构:点击翻转成员资格,存储值不在声明集合内时保留兜底芯片)。无 options 的数组维持逗号输入(扩展路径等自由列表)。
- **导入的会话在导入时自动归纳进可编辑的自定义分组**(`ImportSessionsSetup.tsx` + daemon `import.session`):daemon 的 `import.session` 现返回新会话 id(`imported.getSessionId()`);复制循环结束后,对话框把导入的 id 折进 `musepi-gui-groups` —— 每个工作区一个自定义分组(以文件夹基名命名,同名合并进既有分组),经 `musepi-gui-groups-changed` 事件让侧栏实时重读(storage 事件同文档不触发)。分组是普通 CustomGroups —— 可像任何手动分组一样重命名/换色/拖拽;普通(非导入)会话永不自动分组,分组 tab 底栏保持日期分组 —— 不与项目 tab 设计重合(用户:引导导入的会话自动归纳,正常使用不自动分组,且是可编辑分组而非空间)。

- **输入框模型菜单获得 openchamber 的 收藏/最近 结构**(`ModelSelector.tsx`):收藏与最近使用渲染为**可折叠分区**(每区标题带 chevron 与计数;折叠为菜单内会话态),替代此前收藏静默置顶;「最近」是新的 provider/id 键最近使用存储(`musepi-gui-recent-models`,上限 5,每次真实选择时压入),与收藏共用 external-store 形态。菜单带 openchamber 的键盘契约 —— 搜索框打开即聚焦,↑↓ 在**可见**行间移动巡游高亮(折叠分区跳过,鼠标悬停同步),回车选择 —— 列表下方钉住底部提示 `↑↓ 导航 · ↵ 选择`;搜索框上方另有可选的 添加新提供商 动作行,打开设置供应商页(自 `app.openSettings` 经 ChatView/Composer/WelcomeComposer 接入;无入口的选择器省略该行)。供应商标志(`ModelBrandIcon`):已知供应商用 Lobe 品牌标(先精确 provider 映射,再按模型 id 家族模式兜底自定义/裸 SKU);真正无品牌的自定义供应商改用由名称派生的首字母方块(如 `my-provider` →「MP」),不再共用此前的通用图标,rail 与行内都能互相区分。

- **已完成轮次的折叠头改为 openchamber 活动 行,并配默认状态设置**(peer-client `round-collapse.ts`/`transcript-content.tsx`/`Transcript.tsx` + 聊天设置):折叠头读作 `活动 · 更改了 N 个文件 +A/−R · 探索了代码库 · 运行了 N 条命令 · <预览>` —— 是「做了什么」的活动摘要,不再是时长 + 裸计数。冻结时长仍在其原有位置(最终回复下的已工作行),头部与计时不再重复。新增 `exploreCount` 统计 read/grep/glob/ast-grep/fetch/web-search/inspect-image 调用,支撑「探索了代码库」段;无更改/探索/命令的轮次回退到裸工具数。**折叠资格是结构性的**(openchamber `projectTurnRecords` parity),不再依赖时长:每个闲置的「用户消息→最后 assistant 回复」轮次只要含工具/命令工作就折叠,包括最后一轮已完成轮次;仅最后用户消息之后的活跃流式尾部保持展开,旧会话即使没有 daemon `roundDurations` 也能正确折叠。默认折叠状态成为设置项(设置 → 聊天 → 活动默认展开,`musepi-gui-chat-roundfold`,openchamber activityDefaultState parity):每轮的开关集合存的是**相对默认的偏离**(默认折叠时存展开轮,默认展开时存折叠轮),翻转设置即时重读既有轮次、无需迁移,单轮手动开关始终优先。工具调用汇总分组(`buildToolRuns`)透明跳过纯载荷的 `custom` 日志条目:恢复的会话里,每对 toolCall 与其结果之间都夹着一条 durable-intent 的 `tool_execution_start` 标记(直播条目是事件合成的、不含它),把它当作边界会把每个汇总切成单个动作的碎片——只在历史会话里发作。轮次切分只有一个共享谓词(`transcriptTurnStartsAt`,在 row-kinds):缓存推导、渲染单元与折叠构建器全部咨询它,advisor 精炼规则包含在内——此前缓存路径对每条 advisor 笔记都切轮、构建器却把中途的并入宿主轮,parity 测试恰好抓住了这一分叉。运行中尾部裁剪(`planLiveActivityTrim`)只在完整工具单位之间切边界(折叠的运行计 1 个视觉行、展开计其条目行,最后一个单位整块保留),合成的运行摘要/思考组行随所属单位一同收起或展开,「+N 更多」在边界单位是运行时挂到摘要行上;Bot 车道折叠时保留每一条文本回复的可见(说的话是对话本身,不是过程),只有真正 processing 的工具行收起。

## 31. 自定义供应商按模型协议覆写 + retry_failure 卡片(2026-09-14)

- **自定义供应商编辑器支持按模型设置协议与工具能力**(`desktop-app/custom-provider.tsx` + daemon `server.ts` 的 `models.add`):每个模型行现已带「API 格式」选择器(`继承供应商协议`/`openai-completions`/`openai-responses`/`anthropic-messages`/`google-generative-ai`)与「支持工具」开关。`models.add` 会把每个模型的 `api` 与 `supportsTools` 回写进 `models.yml`(显式值写入该字段;`null` 删除覆写以恢复自动;`undefined` 则省略)。切勿因单个模型把一个供应商整体改为某协议——同一网关下的其他模型可能用不同协议。已在 Cresc.dev/`gpt-5.6-terra` 上验证:Chat Completions 一旦带工具 schema 就会截断成空 SSE,而 `/v1/responses` 带工具正常,因此该模型需要的是**按模型** `openai-responses` 覆写,而非整供应商覆写。
- **模型能力优先于会话工具注册表**(`agent.ts` 的 `syncContextBeforeModelCall`):当 `activeModel.supportsTools === false` 时,请求上下文发送 `tools: []` 而非会话的工具目录。这避免有损的 OpenAI 兼容网关收到它们会静默截断成空停止重试循环的工具 schema。该覆写仅用于显式标记不支持的工具模型;支持工具的模型(或未解析的模型)保留完整目录。
- **终端自动重试失败现在会渲染真实的 transcript 卡片**(`turn-recovery.ts` → `session-context.ts` → `sdk/materialized-view.ts` → `peer-client Transcript.tsx`):此前终端空停止重试被从历史中丢弃、GUI 无任何条目,只留下空白/分支壳,只有 TUI 打印了错误。现 `turn-recovery` 会追加一条持久 `custom_message`(`customType: "retry_failure"`,`display: true`,`details: { attempt, providerEmptyOutput, outputTokens }`),并从后续模型上下文排除;`materialized-view` 同时把 `auto_retry_end {success:false}` 投影为单条 `retry_failure` 条目(幂等——若已存在则跳过,因此重载 + 实时事件不会重复);`Transcript.tsx` 将其渲染为红色错误卡片(`transcript.css` 中的 `tr-retry-failure`/`tr-retry-failure-chip`/`tr-retry-failure-message`/`tr-retry-failure-attempt`),显示「模型错误」、最终错误文本与重试次数——既非通用自定义 chip,也非 `branch_summary`。

## 32. 审批记忆、统一归档、会话工作树(2026-09-15)

- **托盘「始终允许」现在真的会持久化策略**(`electron/main.cjs` + `src/tray-menu-main.tsx` + `electron/tray.cjs`):托盘**两套界面**(原生菜单 + 自绘毛玻璃菜单)点批准时都发了 `remember: true`,而 `main.cjs` 的 `respond-approval` 分支只读 `approved`/`id`/`sessionId`——该字段被静默丢弃,按钮行为与「允许一次」完全一致。托盘 socket 新增请求/应答助手(唯一 id 经 pending 表结算;`traySend` 那个固定 `"tray"` id 的即发即弃通道仍承担状态推送),该分支现改为经 `settings.get`/`settings.set` 读-改-写 `tools.approval[tool] = "allow"`。审批包装器在**每次调用时**实时读取该记录(`wrapper.ts` → `settings.get("tools.approval")`),因此同一工具下次调用直接跳过询问、无需重启;必须做合并是因为 `settings.set` 会整体替换该记录。两套界面都必须带上 `tool`——它就是策略键。
- **统一会话归档 + 迁移**(`peer-client/src/lib/session-archive.ts`):桌面端写 `musepi-gui-archived`(`{sessionId, archivedAt, cwd}` 数组),而 peer/mobile 壳写 `musepi-collab-archived`(纯 `string[]`),于是同一个 daemon 在两个客户端上呈现**两份互不相干**的归档,清除站点数据会把全部会话「取消归档」,且桌面端三个组件各自直接操作 localStorage、还用了两个不同事件名。现在:单一 key(`musepi-sessions-archived`)、单一事件(`musepi-sessions-archived-changed`,并把两个旧事件名重新派发,让未迁移的监听者继续刷新)、一次性**读取迁移**(并集两个旧 key 并归一化两种形状),以及唯一的 React 绑定 `useArchivedSessions`(侧栏、头部归档动作、任务中心清理、peer 工作区视图共用)。旧 key 有意**保留在磁盘上、只是不再写入**——老构建仍读它自己的那份;若每次读取都回并旧 key,会把用户在这里取消归档的条目复活。订阅通知合并进一个 microtask,因为一次写入会派发三个事件而订阅者三个都监听。
- **「移至新工作树」从禁用桩变成真动作**(`GuiHeader.tsx` + daemon `worktree.create` + `utils/session-worktree.ts`):会话 ⋯ 菜单里原本是一个永久 `disabled` 的条目(`title="worktree unavailable"`),没有任何代码路径能启用它——daemon 侧根本没有工作树 RPC,只有 `musepi worktree` CLI(且它是对代理托管工作树做 `list`/`clear`)。但这条链路的两半其实都在:`git.worktree.add/list/prune`(`utils/git.ts`,已扩出 `createBranch` + `startPoint` 以表达 `-b <名> <路径> <起点>`——带 `-b` 时新分支与起点是两个不同 ref)与 `SessionManager.moveSession`(`agent-session.ts`),后者早已可经 `/move` 斜杠命令从任意客户端触达(它是 `handle` 支持的,故 daemon 的 `session.slashCommand` 会执行完整的 cwd 换根:重载设置、重载插件、通知配置/标题变更)。`worktree.create { cwd, branch?, startPoint?, createBranch? }` 返回 `{ path, branch, repoRoot, reused }`;工作树落在 `getWorktreesDir()`(`worktree.base` 设置/`MUSEPI_WORKTREE_DIR`)下,**每个「分支 + 仓库哈希」一个目录**,因此两个项目可以同名分支。GUI 弹窗输入分支名 → 调 RPC → 执行 `/move <路径>` → toast 结果。复用判定基于**已注册**的工作树列表(磁盘上存在但未注册的同名目录会被报错,绝不删除),返回路径统一 `path.resolve`,使复用路径与新建路径完全一致。`git worktree add` 在 Windows 上要数秒——daemon 测试需显式 30 秒预算,而非 bun 默认的 5 秒。

## 33. 消息撤回/重试语义 + 最大化锚点修复（2026-09-15）

- **撤回（⤺，用户消息下方）现在定位到父节点**（`ChatView.tsx` `rewindFromUserMessage`）：此前 `session.branchAt` 传的是用户消息**自身**，该消息仍留在激活路径上。用户反馈的语义是「回退到撤回处的上一节点」——对用户消息即其父节点，消息本身也随之退出激活路径（区别于 onEdit：保留节点并回填文本；也区别于重试：保留节点并重新作答）。被弃用的尾段作为兄弟分支留在树上（地图/轨迹仍显示），不做截断。重试（重试＝对同一用户消息节点发起新一轮尝试）语义原本就正确，未改动。
- **最大化锚点改为会话列而非 surface**（`ChatView.tsx` `.gui-chat-column` + `ContextPanel.tsx` 测量副作用）：`.gui-chat-surface` 是整张圆角应用卡片，**内部还包含面板与 rail**，所以用它的矩形做最大化会把 rail 一并吞掉；而 `.gui-pane-maximize-backdrop` 原本是 `fixed` 全窗口（顶栏以下）的 48% 变暗层，把会话侧栏和 rail 一起压暗（即用户反馈的「除顶栏外一层阴影遮罩」/「左面板与顶栏色差」）。现在浮起的面板与遮罩都取测量到的会话列矩形（`--pane-max-*` 同时写到两个元素，遮罩加 ref），最大化只压暗聊天卡片，侧栏与 rail 保持可见可点。
- 仍待实跑复验：开多个 tab 后最大化（rail 可见可点、变暗只覆盖聊天卡片）；树中部用户消息上点撤回（其后消息从会话消失、地图/轨迹节点数不变、撤销跳回可恢复）。
- **最大化跟随「可见场景卡片」；mini 窗只保留聊天**（2026-11-08，欢迎页回归）：`panelMaximizeColumn` 此前只认 `.gui-chat-column`，欢迎页没有该节点就返回 null，面板于是继续沿用上一个会话的 `--pane-max-*`——实测面板 1144×895、顶部高出成品区 7px，而场景卡片是 1197×866（离 rail 空出 75px）。锚点现在按会话列 → `.gui-welcome-card` 回退，过滤零尺寸与 `.gui-scene--leaving` 的卡片；`ContextPanel` 在 `snap.sessionId` 切换场景时重测，并在锚点 `animationend` 后再测一次（场景入场动画会平移卡片）。`ChatView` 新增 `mini`：`?mini=1` 窗口只渲染 transcript + composer，不挂 `.gui-right-rail` 与 `panel.shell`——两者都是工作区 chrome。
- **2026-09-24 更新——撤回链路改为 daemon 推送驱动**：① 客户端不再自行解析父节点：`rewindFromUserMessage` 把用户消息**自身** id 传给 `session.branchAt`，daemon 的 user→parent 映射（`navigateTree` 把 leaf 落到 `parentId ?? null`）同时覆盖普通情形与撤回到根（首条用户消息 → `resetLeaf`，`editorText` 回填原文）。原先客户端对 null parentId 的拦截（RPC 未发出就 toast「分支切换失败」）已移除；返回 `leafId` 为 null 时客户端钉 `"root"` 哨兵（与 `role:timestamp` view key 无碰撞）。② `session.branchAt` 成功后现在会广播一条写进 journal 的 `session_leaf_moved` wire 事件（`packages/wire` 的 `AgentEvent` 成员；走 `publishWireEvent`，seq 即 journal seq，`session.catchup` 可重放）——此前该 RPC 静默移动 leaf，而 GUI store 只从事件流学习，永远渲染撤回前的快照。`GuiSessionStore` 经 `onLeafMoved` hook 处理：`session.resume` 重取快照 → `reloadFromSnapshot`（水位对齐快照 cursor、清 reorder/gap 状态、保留 store 身份使 jumpBack dock 存活）。③ 消息流激活路径过滤去掉「须已分叉」前提：改为显式 leaf pin + `leafWalk.complete`（拓扑不可信的断链仍整体禁用过滤），线性会话撤回后尾段立即消失，不必等分叉存在。④ `TurnHeader` 移除「第 N 轮」编号（窗口相对下标，长会话/翻页/分支下必然与导航条的 daemon 全量 `session.turns` 计数不一致）；轮次导航条是唯一权威计数。
- **树操作共用一个守卫（`runTreeOp`，2026-09-24）**：重试/撤回/switchToNode（分支切换）/ forkFromMessage 在 `ChatView.tsx` 里都走同一段「运行中确认 → 停止 → `waitWorkingCleared` → 执行」。收敛路径铁律（branchAt 必须等在途回合真正收敛后发出）现在同样覆盖分叉与节点切换——在途回合下分叉会截取到飞行中的快照。纯导航（`requestJump`）依旧不设守卫。会话地图右键菜单建立在其上：跳转是唯一无守卫项；切换到此分支/重答/分叉分别经 `switchToNode`/`runTreeOp`/`forkFromMessage` 继承守卫（§24）。

## 34. 输入与窗口陷阱：输入法合成态、任务栏缩略图、听写、回退横幅（2026-09-17）

- **输入框的合成状态标志必须能自愈**（`apps/desktop/src/components/Composer.tsx` 的 `composingRef`）：合成期间 `onKeyDown` 对任何按键都提前返回，该标志在 `compositionend` 释放——但合成被**中断**时这个事件根本不会触发（切窗、取消候选、Esc、渲染进程重载）。于是标志永久为真：之后再按 Enter 全都石沉大海，而鼠标点「发送」绕开键盘路径照常可用，只有重启能恢复（用户报的「挂后台一会儿 Enter 就失效」）。现在三层兜底：失焦/获得焦点即清零（失焦必然终止合成）、`compositionupdate` 负责续期、而一个既不是 `keyCode 229`（Chromium 对合成中按键的标记）又不在 `isComposing` 的按键判定标志过期并清零。Enter 不参与最后这条规则，因为 WebKit 会在 `compositionend` **之后**补发 keyCode 13 的确认 Enter。
- **未闭合项——中文输入开头吞字**：尚无复现，未定案。已排除：受控值滞后（无 `useDeferredValue`/防抖，`onChange` 里 `value={text}` 同步更新）、草稿回填（`use-draft-persistence.ts` 的还原只以 `sessionId` 为键）、全局按键监听（app.tsx 只处理 ⌘/Ctrl 组合）、按住空格讲话（不存在该功能）。要想钉死，需要提供：用的是哪款输入法（微软拼音/搜狗等）、是否只在**冷启动后的首次**合成出现、丢的是**拼音字母**（从未上屏）还是**已上屏的汉字**。
- **Windows 任务栏缩略图全白**（`electron/main.cjs` 的 BrowserWindow）：不设 `backgroundColor` 时 DWM 窗口初始表面是白色，Aero peek 画的就是这层初始表面而非页面内容；现设为 `#1e1c1a`，与应用的深色背景一致。（#6）
- **听写返回空 PCM——「要点两次」**（`lib/voice.ts` 的 `recordPcm`）：它一开始录音就 resolve，调用方拿到的只是最初几毫秒缓冲的内容（通常是空的），设置里的 `vadEndMs` 也从未生效。现在 VAD 静音、时长上限、手动停止三条路径统一汇入一个 `finish()`：组装完整 PCM、断开音频图、关闭麦克风后才 resolve；在 `getUserMedia` 尚未返回时就取消的场景由 `onaudioprocess` 内部关流，麦克风指示灯必定熄灭。（#9）
- **回退横幅属于会话状态**（`ChatView.tsx` 的 `jumpBack`/`jumpDockOpen`）：它的 undo 目标是**上一个会话**的叶子，切换会话后再撤销会把外来节点 id 发给 `session.branchAt`（"branch failed"）。现在会话切换与任何显式节点跳转（面包屑/树）都会清空它（其 undo 目标正是刚被跳走的叶子），并新增 ✕ 关闭：只收起横幅、**停留在当前回退位置**，兄弟分支仍可从面包屑与行内动作回到。（#12）
- **含糊的 issue 先分诊、不臆测**：不少条目开头只是一句话现象（#7 最初报「第一条消息就 429」，实为 Cloud Code Assist 网关把开场的 `<system-conventions>` XML 块判成滥用；上面那条中文吞字也是同一形态）。先记录假设、补齐能区分根因的事实，再动手——没复现就补补丁，正是把回归带进版本的常见方式。
- **文件编辑器要点**：预览体必须保持子块所依赖的 flex 列布局（`gui-chrome.css` 的 `.gui-filepane-preview-body` → `display:flex; flex-direction:column; flex:1; min-height:0`），否则自动撑高的 textarea 会把保存工具栏顶出面板；保存按钮还必须接 `FilePane.tsx` 里真实的 `saving` 状态，而不是常量 `false`。

## 35. 语音输入第二轮

daemon 语音前端统一持有流式断句、说话人闸门与定稿句文本；桌面全局听写在同一会话上增加内部与外部呈现。完整生命周期与验证记录见 [语音输入 ADR](../adr/2026-09-20-voice-input-round-two.md)。

## 36. 画板：点击 chip 编辑的是 A0，而不是 A1 的粘贴副本（2026-09-20）

- **画板的真实内容是笔画列表，所以「完成」现在同时交出一份 scene**（`components/SketchPad.tsx` + `lib/sketch-scene.ts`）：过去完成只导出 PNG，而点击 chip 又把那张 PNG 当底图挂回去——每一笔、每个图形和文字全部融成**一张位图**，再编辑只能在图上涂（「粘贴了图片而已」），任何一处旧细节都改不回来。现在 `SketchPad` 接收 `initialScene`，并以 `onDone(dataUrl, scene)` 交出场景；composer 把 scene 挂在 chip 上（`ComposerAttachment.sketchScene`），点击 chip 即恢复**笔画**——每个对象重新可选、可拖、可缩放、可擦除；再次「完成」是像素与 scene 一起换，来回编辑多少次都不退化。场景格式 `{ v: 1, w, h, strokes }`：`w`/`h` 是当初作画的板面尺寸，`sceneStrokesFor(scene, w, h)` 把笔画等比缩放进即将渲染的板面（尺寸变化 >1% 才视为真正的缩放；压力值原样透传，线宽随同一系数走）。序列化时量化（坐标 0.1px、压力 0.01）——这是让复杂画板不进 MB 级的关键。
- **恢复不进 op、也不置 `dirty`**：恢复出来的是画板的**开场内容**而非用户动作——Ctrl+Z 不能把它删掉，未改动的画板关闭也不能弹丢弃确认。笔画 id 从恢复集之后续号（`nextStrokeId`），因为两个节点共用 id 会让橡皮与选择工具命中错误对象。
- **有 `initialScene` 时抑制整图导入**（导入 effect 的条件是 `src && !initialScene`）：否则会把 chip 自己的 PNG（含导出时烤进去的主题底色）叠在活笔画之上。
- **scene 经 `strokesRef` 镜像读取，不读渲染闭包**（`finish`）：快照发生在 `closeTextEditor()` 之后约 80ms，刚提交的文字标签还没进到那一帧的 `strokes`——那样会出现「PNG 上有字、存下来的 scene 里没有字」。
- **场景持久化是刻意的尽力而为**：`attachmentDraftPayload` 仅当 `sketch && !sceneHasImage(scene)` 且整体载荷在 1.5MB 预算内时才带 scene；超预算或场景内含导入图片（会再带一份全尺寸 base64）时只丢 scene、保住 chip——否则一次配额错误会把整份草稿一起丢掉。无 scene 的 chip（恢复的草稿、改动前数据、lightbox 里来的普通图片）回落到旧的整图重开路径，不会退化成「打不开画板」。
- **`parseSketchScene` 是存量数据的闸门**：版本未知、步长不对（钢笔笔画被截成非 3 的倍数＝最后一点丢了压力值）、坐标非有限，都只丢**那一条**笔画，其余整板保留。NaN 一旦进入 Konva 会让节点整块空白，所以序列化也绝不写出非有限坐标。单测：`apps/desktop/test/sketch-scene.test.ts`（各步长往返、量化、垃圾拒绝、等比缩放、压力透传）。

## 37. 文字标签是一个盒子而非锚点：随文本自动增高，且与图形一样可缩放（2026-09-20）

- **文本笔画现在持有真实矩形——`[x, y, w, h]` 而不是 `[x, y]`**（`lib/sketch-geometry.ts` + `components/SketchPad.tsx`）：旧实现只存一个锚点，宽度每次渲染都由 `label.length * fontSize * 0.62` 重算，于是一整句话永远是单行、直接冲出画板、高度永不增长。现在 `textAutoBox(size, label, boxW)` 把文本交给 `wrapTextLines` 量一遍后返回适配的 `{ w, h }`，高度为 `行数 × textFontSize(size) × 1.25`。`textLineHeight` 是唯一的行高来源：Konva 节点以 `wrap="word"` + 同一个 `1.25` 渲染，所以「画出来的文本」与「量出来的盒子」不可能对不上。**宽度策略与度量来源在 §38 定稿**（`0.62` 估算与「回缩到最宽行」都已被取代——前者截断中文，后者会丢掉用户拖出的宽度）。
- **标签与其他对象共用角手柄**（`SketchPad.tsx`）：缩放手柄层过去用 `selected?.tool !== "text"` 把关，这就是文字唯独不能缩放的原因。现在 `strokeExtent` 给文本与图片相同的 `{x, y, w, h}` 分支，`scalePoints` 对其原点做仿射、对边长乘原始因子，`shiftPoints` 只移原点——文字因此走的是与图形**完全相同**的拖动/缩放/擦除代码路径，没有一处文字专属的缩放数学可供漂移。**注意这个闸门有两处**（渲染层与 `onPointerDown`），§38 记录了只删一处导致「手柄能画、拖不动」的教训。
- **编辑改为双击**（单击标签过去会直接打开插入符，让文字成了唯一拖不动的对象）：现在首次点击与任何对象一样是选中＋拖动，`onDblClick` 才在该标签自身的盒子上重建 `<textarea>`（`textEditor` 带 `w` 与 `pinned`，既有标签取 `points[2]` 并钉住、新建取 `TEXT_DEFAULT_W` 且自适应）。`closeTextEditor` 对插入与编辑两种情形都把量好的盒子写回 `points`。
- **编辑浮层真正会换行增高**（`styles/gui-composer.css`）：`.gui-sketch-text-input` 为 `min-width: 60px`/`max-width: min(420px, 90%)`/`max-height: 60vh`，配 `white-space: pre-wrap` + `overflow-wrap: break-word`（原为 `white-space: pre`、90px 下限、320px 上限）——浮层随输入字符增高，而不是让一行无限横向滚下去。
- **旧的两位数字标签原地迁移**（`lib/sketch-scene.ts`）：`expectedPointCount("text")` 改为 4，`parseStroke` 用 `legacyTextBox(x, y, label, size)` 升级存量 `[x, y]`——此处**必须先清空 `points` 再 push**：把 4 数盒子追加到已有的 2 数锚点会得到 6 数的 `[x, y, x, y, w, h]`，之后每一次 `strokeExtent` 都会读错角点。`strokeBox` 去掉了 `text` 参数：文本与图片一样返回自身矩形，不加 padding。单测：`test/sketch-geometry.test.ts`（`textAutoBox`/`wrapTextLines`/`textFontSize`/四数 `strokeExtent`/`scalePoints` ×2）与 `test/sketch-scene.test.ts`（四数往返、旧锚点迁移）。

## 38. 文本度量来自画布，而不是估算（2026-09-20）

- **`0.62` 的字宽估算把每一条中文标签都截断了**（`lib/sketch-geometry.ts`）：盒宽用 `字符数 × 字号 × 0.62`，那是拉丁文的平均值。汉字步进约 1.0em，宽了约 1.6 倍——六个 24px 汉字「估算」出 89px，实际占 ~144px。于是盒子被夹到 `TEXT_MIN_W`，Konva 把标签画成只露前三个字（用户反馈：「我输入了六个字了但文本框只显示三个」）。现在宽度取自**真实画布度量**：`measureTextWidth(text, fontSize)` 持有一个懒创建的后台 2d context 并调用 `measureText`——这正是 Konva 自己的 `Text._getTextWidth` 经由 `Shape.js` 那个唯一的 dummy context 所做的操作，所以盒子和实际绘制出的行从构造上就一致。`wrapTextLines`/`textAutoBox`/`caretWrapWidth` 接受可选的 `TextMeasure`，几何模块因此保持无画布、可单测（测试注入模拟真实中英比例的桩）；不传则回落到旧估算，供迁移路径使用。
- **文字要在「两处」按工具把关的地方都补上**——渲染层**和** `onPointerDown`：上一轮从手柄渲染条件里删掉了 `selected?.tool !== "text"`，却在缩放拖动分支里留下了同一个闸门，于是角手柄画出来了、拖了却毫无反应（命中后 `scaleRef` 没被赋值就返回了）。今后任何按工具的把关都必须从这两半同时移除，否则手柄只是装饰。
- **用户选定的宽度是指令，不是提示**——`textAutoBox` 把 `boxW` 同时当作**下限**与换行上限。只有某一行真的放不下（一个不可断的长词）才会超出它，因为那时截断会藏起字形。若回缩到最宽行，就会静默丢弃一次刻意的缩放：把盒子拖宽、重打两个字，宽度就没了。
- **`caretWrapWidth` 是三个表面唯一的宽度策略**（编辑浮层、虚线选中框、提交）：**钉住**的宽度（`textEditor.pinned`——重编辑既有标签，或拖过角手柄）原样保留；未钉住的（全新建的插入符）自适应到最长一行，**上限为 `TEXT_DEFAULT_W`**。没有这个上限，长句子会不断把自己的盒子撑宽而永不换行——那正是「盒子不跟文字走」这个 bug 换了张皮。一个表达式、三个调用点，所以插入符换行的位置就是标签将要换行的位置。
- **文字标签按字断行，而不是按词**（`wrapTextLines`）：中文没有空格，只按词切分会让整句中文永远停在一行。`segmentWords` 保留拉丁词完整、在中文字之间断开，并把连续空格挂到它**前面**的单元上（这样换行后的行不会以造成断行的空格开头）。超长的单词独占一行，与 Konva 的 `wrap="word"` 一致。
- **字体是一个共享常量，画布字体每次调用都要设**：`TEXT_FONT_STACK` 同时交给 Konva `Text` 节点的 `fontFamily` 与度量的 `ctx.font`，`.gui-sketch-text-input` 在 CSS 里用同一栈——浮层此前解析的是 `font: inherit`（composer 的字体，不是标签的），所以一提交就能看出文字重排。度量在无画布时（单测，或 `getContext` 缺失的桩 DOM）降级而非抛错：在那里抛错会让整个画板在提交时崩掉。
- **`measureTextWidth` 会在渲染中被调用，所以必须便宜**：context 只创建一次，且每次度量后恢复原先的 `ctx.font`——这是「一次按键」与「一次卡顿」的区别。

### 事件水位与断档重排（M1.4，2026-09-23）

seq 单一权威 = daemon journal：journal 打开时从文件尾部恢复 `#seq`（daemon 重启不回绕）；kind:`"event"` 信封的广播 seq 就是 journal 记录 seq（append 返回值）；snapshot 的 `cursor` 由 server 层盖章为 journal 尾部（live 路径用内存 tail，history 路径在构建视图**前**读文件尾——并发 append 只会把记录推到盖章值之上，客户端走一次自愈 catchup，绝不会被打洞）。`MaterializedView` 内部不消费 cursor，纯 server 层处理。

- **客户端水位闸**（desktop `GuiSessionStore`）：快照 `cursor` 为初始 watermark；`kind:"event"` 且 seq>0 的信封过闸——`seq ≤ watermark` 跳过（catchup 重叠/重放去重，不重放）；`seq == watermark+1` 应用并 **while 冲刷重排缓冲**（`#reorder` Map，严格按序）；`seq > watermark+1` 入缓冲并触发一次 `session.catchup {afterSeq: watermark}`（去重在途）。seq=0/非 event kind 不参与水位（approval/ask/progress/title/recap/pause 等非 journal 信封走独立计数空间，仅要求 wire 上是 number）。
- **回落**：`session.catchup` 对 `afterSeq` 早于 compaction checkpoint（`{resyncRequired, compactedThrough}`）、**晚于** journal 尾部（客户端水位来自分叉 journal，推空会让它永远跳过真事件），或记录不能从游标到尾部完整连续（中间缺号/短尾）都回 `resyncRequired`、不推送；客户端收到后或 10s 无进展（gap 定时器）→ 走 `openSession` 整快照重订阅。会话切换/重建（新 store）重置 watermark 与缓冲。
- **新 RPC** `session.catchup`：复用 journal 读 + EventBatcher 分页（CATCHUP_PAGE_SIZE=500），事件走正常 push 通道，响应轻量（`{ok}`/`{resyncRequired}`）；入参校验 afterSeq 非负整数。历史会话激活后同样可用。resume 增量与 `changes.ops` 也在暴露前做同一连续性校验。
- **测试契约**：journal 重启续 seq、torn 尾部恢复 tail、catchup 有序补推 + 折叠/超前/中间缺号/短尾回 resyncRequired、store 丢帧缓冲/按序冲刷/重叠不重放/resyncRequired 升级（`test/daemon/journal.test.ts`、`test/daemon/session-catchup-rpc.test.ts`、`desktop-app/test/session-store-gap.test.ts`）。
- **已知边界**：peer/web shell 未接水位闸（断档仍走整快照替换）；TUI 不消费 daemon 推送 seq 不受影响；`session.resume` 的 `cursor`+`catchupIfNeeded` 旧链保留但 GUI 不传 cursor（catchup RPC 取代之）。

## 41. 设置壳层:槽位替换退役聊天列覆盖层(2026-09-24)

- **设置壳层改为复用主布局**,不再覆盖聊天列(`.gui-settings-host` 退役):壳层激活期间,设置导航填入应用侧栏槽位、内容填聊天列。`app.tsx` 渲染 `<div id="gui-settings-nav-slot">` 作为侧栏槽位替身;`SettingsView` 在 layout effect 里按 id 发现它并把导航列(现为受控组件 `plugins/settings-shell/SettingsNav.tsx`)**portal** 进去——单一状态持有者、两个挂载点。导航列在槽位内 `w-full`,设置导航继承侧栏可调宽度的宽度语言。壳组件本身现为插件所拥有:`app.tsx` 经 `settings.shell` 槽位挂载并注入 `settingsShell` 通道(不再直接 import `SettingsView`),且不保留备用壳。
- **Keeper 而非卸载**:真实 `SessionSidebar`(`.gui-side-keeper`)与聊天列 header + surface(`.gui-chat-col-keeper`)在壳层激活期间保持挂载、仅 display:none——与 alt 页面已有的 `.gui-chat-keeper` 同一契约。关闭设置即恢复,而「恢复」不是「进入」:**任何 keeper 都不做模糊**。列 keeper 完全不带动画(`display` 变化会重启动画,写在基础类上就会每次往返都重播),alt 页面的 keeper(`.gui-chat-keeper--enter`、`.gui-workspace-keeper--enter`)用 160ms 透明度淡入(`gui-keeper-reveal`)。它们此前共用 `gui-view-blur-in`,等于每次返回都对整个聊天列做一次 `filter: blur(10px)`——为一层本来就在的表面做整片离屏栅格化,也是离开设置时最贵的一步。真正进入的视图(`.gui-view-enter`)保留模糊;这条分工由 `test/keeper-entrance-motion.test.ts` 守住。150ms 的 `leavingSettings` 窗口让壳层挂到 blur-out 播完(导航槽用 `.gui-slot-leave`;聊天包装层复用 `.gui-view-leave`——它的 `flex:1` 会把导航槽横向撑大,所以单独立类)。淡出的是设置表面,恢复的聊天列在它结束时直接出现。
- **决策表**:`src/lib/settings-shell.ts`(`computeSettingsShellState`)是 app.tsx 渲染所依据的唯一决策点;`test/settings-shell.test.tsx` 钉死 open/leaving/closed 三态表与导航的受控点击→`onSelect(id)` 链(用户报的「点击扩展不切换」就死活在这条链上)。
- **玻璃层只能有一层**:`.gui-settings-view` 与 `.gui-settings-nav-slot` 均为 `background: transparent`——`.gui-main` 已涂刷工作区唯一的 scrim 层(`.gui-sidebar` 是同一先例)。设置表面再刷一遍玻璃配方等于在 `.gui-main` 的 88% 之上又叠 88%,设置壳层看起来就比主界面深(设置/主界面色差,2026-09-24 修复)。导航与内容之间的视觉分隔由 `.gui-settings-surface`(圆角卡片)承担,不靠面板级背景。
- **坑——Windows 上做交互实测**:Electron 后台窗口的 timer 节流(窗口隐藏一段时间后 1 次/分钟)会让任何等待页面 `setTimeout` 链的 CDP 探针看起来像挂死。探针实例要带 `--disable-background-timer-throttling --disable-renderer-backgrounding --disable-backgrounding-occluded-windows` 启动(`apps/desktop/scripts/cdp-settings-probe.ts` 走原生 CDP WebSocket 发 Runtime.evaluate;完整 open→switch→close 证据见 2026-09-24 任务报告)。

## 42. web_search 工具卡:结构化失败、实时进度、显示名(2026-09-27)

- **`SearchRenderDetails` 新增两个 wire 字段**:`providerLabel`(provider 显示名——`response.provider` 原始 id 是 `mojeek` 这类配置语法,不是 UI 文案)与 `progress`(`{ current, failed }`,仅出现在链路中途的流式 update 上)。两者都由 `packages/coding-agent/src/web/search/index.ts` 的 `executeSearch()` 填写;GUI 渲染器(`client-core/src/tool-render/tools/web-search.tsx`)优先用 `providerLabel`,对旧 daemon 回落到 id。
- **失败渲染成卡片,不是文本转储**:daemon 的 `Error: …` 内容文本是给模型看的。GUI body 以 `details.error` 为门,渲染 `Note tone="err"`(本地化标题 + 详情),完全跳过 `ResultText`——旧的 `{errorMsg && !resultTextOf(result) && …}` 条件是死代码,因为失败结果的内容文本永远非空。host 暴露 `openSettings` 时,卡片附一个跳到提供商设置区的按钮。
- **链路中途进度走标准 tool-update 通道**:`executeSearch()` 每次尝试 provider 前发一个 update(`details.progress` + `Trying <label>…` 内容行)。TUI 渲染为带框的「Trying X」面板并列出已失败的 provider;GUI 把内容行显示在卡片实时流区域(`session-store` 的 `partialResult` → `ToolCard` 的 `partial`)。GUI 进度路径无需改动渲染器——只需 daemon 发事件。
- **`ToolRenderHost.openSettings?(section?)`** 是第四个 host 能力(继 openAgent/sendPrompt/saveImage 之后):ChatView 把它接到 app.tsx 的 `openSettings`(两处调用点都接),任何工具卡都能提供「去设置里修」跳转。没有设置界面的 host 不实现它,按钮自动隐藏。
- **有序数组设置在 GUI 可编辑**(`ui.ordered: true`,如 `providers.webSearchOrder`):`SchemaSettings` 把已选 chip 按存储顺序排在前面(位置 = 优先级)并附 ←/→ 移动按钮(`lib/ordered-options.ts`,与 TUI ordered-multiselect 对齐);无序数组保持原先的声明序 chip 开关。

## 43. 技能市场安装状态机(2026-09-27,roadmap M2-2.2)

- **`skills.marketplace.install` 升级为状态机驱动、非阻塞**:RPC 校验参数后立即返回 `{ ok, installId }`,进度与终态经全局广播事件 **`marketplace.install.state`** 推送(载荷 = `{ type, at, ...view }`,`view` 为 `{ installId, source, slug, repo?, name?, state, kind?, message?, scripts?, stagingDir?, startedAt, updatedAt }`)。理由:旧的阻塞式在 15s RPC 超时内装不完大包,失败也只有一条裸文案。**Breaking**:响应不再携带 `{ name, dir }`。
- **状态枚举**:`inspecting → downloading → verifying → (awaiting-approval) → installing → done`,任何进行态可到 `failed { kind: network | script-declined | invalid | conflict | unknown }` 与 `cancelled`。三条恢复契约:断网在下载阶段归类 `failed{kind:"network"}`(重试 = 从头安装,不做断点续传——zip 与浅克隆都是秒级小载荷);取消(见下)清理全部半成品 staging/目标路径;安装内容含可执行脚本(`.sh/.bat/.cmd/.ps1/.exe/…` 扩展名或 `package.json` install hooks)时暂停在 `awaiting-approval` 并附文件清单——`skills.marketplace.approve {installId, approve:true}` 继续,`approve:false` 落为 `failed{kind:"script-declined"}` 且不落盘(有意选 failed 而非 cancelled:用户明确否决了安装)。
- **新增 RPC**:`skills.marketplace.status` → `{ installs: view[] }`(进行中在前,终态记录新→旧,上限 20);`skills.marketplace.cancel {installId}` → `{ status: "cancelled" | "not-running" }`(受理 = 终态事件随后到,与 dsh `cancelInstall` 同语义);`skills.marketplace.approve {installId, approve}` → `{ ok }`(仅 `awaiting-approval` 态有效)。实现:`src/skills/marketplace-install-machine.ts`(daemon 侧每笔安装一个记录,staging 落 `mkdtemp("musepi-mkt-")`,abort 接进 `fetchBytes`/`shallowClone`);事件广播经 `MarketplaceServiceDeps.onInstallState` → `EventService.broadcast` 接线。
- **GUI 接线(`SkillMarketView`,最小实现)**:安装点击拿 `installId` 并锁卡片;视图级 `rpc.addEventListener` 按 installId 过滤 `marketplace.install.state` 推进状态行(`skill market install progress` 提示 + 取消按钮;`awaiting-approval` 时渲染批准/拒绝/取消)。终态收敛:`done` → 既有回读 + 提示,`cancelled` → 提示,`failed` → 语义文案(`kind:network` 与 `kind:script-declined` 各有专属字符串)+ 重试按钮。卡片角标在安装中变为可点取消。i18n key 落 client-core 的 `general` 域(zh + en)。
- **边界**:插件商店(`marketplace.install`,本地注册表走 `MarketplaceManager`)与裸 `skills.install`(添加技能对话框)是独立链路,本次不做收敛——状态机只覆盖远程技能市场路由。
- **预览抽屉与已安装详情同一外壳(2026-11-07)**:卡片点开的技能预览原本是居中弹窗(`gui-skill-market-dialog*`),与「我安装的」技能详情抽屉(`gui-cap-drawer*`)是两套观感;而且能力中心面板内有 `backdrop-filter` 祖先,会把 `position: fixed` 的包含块改成面板,弹层锚在面板而不是视口。现在预览直接复用 `gui-cap-drawer*`(右下 480px 抽屉、40px 字形 + 名称 + meta、动作行、tab 条、键值组),`portal` 到 `document.body`,`Escape`/焦点走共享 modal 栈;正文按来源分 tab(skills.sh → `SKILL.md` 走 `Markdown` 渲染,SkillHub → 文件清单 + 安全审计)。市场侧只剩三处自有样式:头部 40px 字形、文件清单 paper 卡片、来源主页链接。回归测试钉住外壳 class 与「描述只渲染一处」。

- **两个技能列表共用一套卡片几何(2026-11-07)**:已安装(`.gui-cap-card`)与市场(`.gui-skill-market-card`/`-fcard`)各写一份样式——已安装侧四行 10.5px 挤在一起、脚注贴着下边框,市场侧 3 行 11.5px 描述 + 240px 列宽。现在尺寸由同一条规则定义:`12px 14px 14px` 内边距、8px 行距、`--cap-card-min: 220px` 列宽、13px/600 标题、固定两行描述(`min-height: 34px`)、`margin-top: auto` 脚注。实测六张卡一律 238x126,脚注到下边框 15px,无溢出。已安装卡片删掉重复的「内置 · 随客户端分发 · 不可卸载」(详情抽屉的风险块已说明),脚注只留状态标签 + 淡色 `级别 · 来源 · 版本`;认证徽章从顶行移到脚注,并改用与「启用」同一种描边胶囊。安装角标不再是绝对定位的实心金块(它会压住长名字末尾几个字),改为顶行末位的 22px 幽灵按钮,与已安装卡片的 ⋮ 同构;两侧 hover 抬升统一为 1px。`tools.skillBundledNoUninstall` 文案从 zh + en 一并移除。
- **页头 tab 与正文共用 20px 栏线(2026-11-07)**:主 tab 条叠加了三层缩进(页头 18 + tab 槽 34 + 自身 20 = 72px),「技能/插件/插件市场」比下面的列表右移约 50px。`.gui-capability-page` 把页头覆盖为 `14px 20px 8px`,tab 槽 `padding-left: 0`,`.gui-capability-tabs` 自身不带 padding;子分段条与正文原本就是 20px。市场分段标题改用与已安装页「全部技能 · N」相同的 12.5px/600 排版。用 puppeteer 加载真实 tokens/base/gui 样式表,对已安装、市场、精选三组卡片做了几何与截图核对。

## 44. Agent 浏览器接管:托管浏览器成为桌面端默认(2026-09-27)

- **新 RPC `browser.managedBridge { url: string | null }` → `{ url }`**:桌面 GUI 上报它本地 CDP 桥**实际**绑定的端口(9230-9239 是重试区间,`browser.guiUrl` 的 9230 默认值经常不对);`url: null` 表示撤销。登记落在 `packages/coding-agent/src/tools/browser/managed-bridge.ts`,是**连接级运行时状态**——`DaemonServer.dropGlobalEventTarget`(unix socket 与 WS 两条传输共同的关闭钩子)会撤销该连接的登记,所以 GUI 一走就不会留下一条把 agent 指向死端口的陈旧登记。端点只接受回环 http(s)(`normalizeManagedBrowserUrl`,取 `origin`),远端 CDP 一律拒绝。
- **`browser.gui` 的判据是两半**(`managedBrowserEnabled(settings)`):显式配置过的设置恒优先——包括 `false`;只有**没配置过**时才回落到「本进程里有没有活着的桥」。把默认值写进 settings 的方案被否:① 会把「此刻开着桌面应用」这个瞬时事实固化;② 无法区分「从未配置」与「显式关过」(`Settings.isConfigured` 能)。它之上的优先级不变:`app.cdp_url`/`app.path` > relay > `browser.cdpUrl` > 托管浏览器 > 无头。
- **`settings.get` 回传实际生效值**:桥活着且没存过值时,`browser.gui` 回答 `true`,设置开关显示的是 agent 真正会用的通道,而不是在活通道上显示关闭。点关会写入显式 `false`,解析随即尊重它。
- **提示词按通道注入**:`browser.md` 新增 "Managed browser channel" 条目(页面在面板里可见、`computer` 看不到它们),`computer.md` 新增「内嵌页面在这里不可见」规则,两者都在 `{{#if managedBrowser}}` 之后——CLI/TUI 场景永远看不到这段应用内浏览器文案。`BrowserTool.description` 与 `ComputerTool.description` 经 `prompt.render` 传入该标志。
- **GUI 侧**:`lib/managed-browser-bridge.ts` 订阅托管浏览器宿主 store(主进程经 `wireHost` 推送 `port`),按 (rpc, port) 去重后推给 daemon——宿主状态每秒变好几次。在 `app.tsx` 与其它 rpc effect 并列接一次。`browser.managedBridge` 已加入 `REQUIRED_DAEMON_METHODS`,让「同版本号但代码陈旧」的 daemon(dev/工作区场景)重启,而不是静默缺了这条接管链路。
- **设置 → 浏览器**在运行状态下拆成两条通道:「托管浏览器桥」(实际绑定端口 + agent 标签页是否存在,直读渲染端宿主 store,与右栏面板同源)与「共享无头浏览器」(原 `browser.endpoint` 行);新增可编辑的 `browser.guiUrl`、`browser.cmux` 开关,以及按解析顺序列全每条通道的优先级说明。`browser.endpoint` 与 `browser.tabs` 是**只读**的:面板分别每 4 秒/3 秒轮询它们,而它们此前经 `ensureSharedBrowser` 作答——于是只要打开设置 → 浏览器,就会在桌面应用自己的受管浏览器旁边多起一个无头 Chromium。现在它们只描述 broker 已有的记录并探测其端点,绝不 `start`、也绝不 `stop`;失效或尚未就绪的记录直接读作「未运行」,由下一次轮询接上。旧的 `BrowserGuiHint` 引导 toast 已移除:桥活着时 `settings.get` 本就回传生效的 `browser.gui`,桌面默认不需要再提示;要显式关闭仍走设置开关。
## 45. 查找栏/撤销 toast/面板增量（2026-10-02，openchamber v2.1.0 parity）

设计侧：`design.md` §5x。三件低风险吸收，未触碰布局模型。本节末尾的工具链陷阱
耗时最多 —— 动下列任何文件前先读。

### 45.1 `session.search` 新增 `sessionId` 作用域

`ViewStore.search(query, limit = 50, sessionId?)` —— `packages/coding-agent/src/daemon/view-store.ts`；
`ViewStoreService.search(params: {query?, limit?, sessionId?})` 负责透传。

**为什么这个作用域是必需项而非优化项。** ⌘F 只搜一个会话，而 `session.search` 是带 `LIMIT`
的跨会话查询。没有作用域时，**别的会话**的命中会吃掉 limit，把当前会话的结果饿死 ——

**排序与分词（FTS5）。** 上面那个 `LIMIT` 作用在两路合并之后：一路是对双字组展开列
（`messages.expanded`，外部内容表 `messages_fts`）的 FTS5 `MATCH`，另一路是 `LIKE` 兜底，
接住前缀通配表达不了的中间子串（`gin` → `login`）。unicode61 会把一整段连续中文当成
单个 token，所以 `utils/fts-text.ts` 里的双字组展开才是「记忆后端」中「后端」可被搜到的
原因；`file-index` 用的是同一份。被索引的原文仍留在 `messages.content` 里，保证行本身
可读；daemon 的消息投影是唯一写入方 —— 升级时回填必须发生在触发器创建**之前**，因为
外部内容表上的 UPDATE 触发器会为索引里从未存在的行发一条 `delete`，把索引弄坏。
而串进来的命中比查不到更糟：那一行的 `timestamp` **就是** transcript 的跳转键，所以一个
外来命中会滚到错误的行，或者根本滚不到。未知 `sessionId` 必须返回 `[]`，绝不能退化成
无作用域搜索（断言见 `test/daemon/view-store.test.ts`）。

### 45.2 复用 `requestJump`；不要造第二条「把消息露出来」的路径

`ChatView.requestJump(timestamp)`（`ChatView.tsx`，约 2055 行）已经是「把这行放到屏幕上」
的唯一属主。它会翻历史分页直到目标条目出现、在目标早于压缩点时展开折叠，然后
`virtualizer.scrollToIndex(…, {align:"center"})` 并闪烁该行。TurnNavigator、消息树画布、
轨迹图全部走它。

**因此查找栏完全不持有任何滚动几何** —— `ChatFind.tsx` 是纯展示组件，把 timestamp 交回
调用方。若你后续加「复制消息链接」（§46 待办），也走这里；第二条路径必然在分页与压缩
两个 case 上漂移。

**TurnNavigator 悬浮/跳转交互**：每一轮是固定 pitch 的一个按钮标记，装在可滚动的 frame 里；
hover/focus 标记在非交互 tooltip 里预览该轮提示词（没有可交互列表面板，也没有边缘 carousel），
所以指针在轨内时轨道不会自己滑动。active 标记只在指针离开后居中，规则跟随阅读
（near-bottom → 最新轮，否则 `min(96px, 视口 20%)` 阅读线之上最后一轮）。轨道距边缘
`calc(4px + --mp-scrollbar-width)`，永不覆盖原生滚动条。

它声明在查找块**之后**，所以查找块通过 `requestJumpRef.current`（一个在 effect 里赋值的
ref）触达。保留这个间接层 —— 反过来做就得把 `requestJump` 移到 `loadOlder` 之上。

命中顺序：daemon 按时间倒序返回，所以 ↑ 朝当下走、↓ 回溯历史。查找栏只在**选中项的
timestamp** 变化时跳转，而不是随 query 变化，因此打字时不会每个按键都拽一次视口。
仅靠 debounce 不能给 RPC 排序 —— 单调 token（`findTokenRef`）负责丢弃已废弃 query 的
慢响应。

### 45.3 Action-toast store：为什么归档不需要确认对话框

`packages/client-core/src/lib/action-toast.ts` —— 纯模块状态 + 监听集（两个视图都用
`useSyncExternalStore`），对齐 `lib/update-ux.ts`。桌面 `lib/action-toast.ts` 只做
re-export，因此扩展宿主模块与既有 import 保持同一个实例。它**刻意不是**快照字段：
store 必须同步作答，而且桌面角落与 peer 条带读的是同一份列表。

`notification-history.ts` 存放 toast 栈旁的历史。`pushActionToast` 在更新可见栈之后记录每条 toast，所有调用方共用同一写入路径。同一来源、同一严重级别的实时卡片互相替换时，会丢掉上一条未读历史。`historyOnly` 只写铃铛记录、不放实时卡片。桌面 `notification-show` 接受 `tag` 和 `sessionId`：同一 tag 替换上一条系统横幅，点击后发送 `notification-activated`，渲染进程据此打开对应会话。条目为 `{ id, kind, title?, message, details?, source?, createdAt, read }`，最新在前，上限 100 条。列表以 `{ version: 1, entries }` 持久化到 `localStorage`，读取时逐行校验、写入失败静默忽略。桌面 `NotificationCenter` 在 `MenuPopup` 里渲染铃铛；选中一行即标为已读并打开 `NotificationDetailPanel`，底部入口打开 `NotificationInbox`。契约与测试见 `docs/gui/notifications.md` §7。

**归档是 localStorage 列表编辑**（`client-core/session-archive.ts`：`archiveSession` /
`unarchiveSession` 是纯列表变换），所以反向操作零成本 —— 无需 RPC 回滚，无需确认对话框。
这正是两个归档入口（侧栏行菜单，以及「归档并立即跳走」的头部动作）都无条件给撤销的全部
理由。

**同文案替换，绝不堆叠** —— 约束落在 store 里，因为连续归档三个会话不该立起一堵一样的
toast，而最新那条撤销是唯一仍可操作的。`dismissActionToast` 对未知 id 是静默 no-op
（不发通知）：toast 自身的定时器与点击处理都可能触发。

**角落同柱与应用通知路由。** 右下角 `.gui-toast-corner` 包装器由 app.tsx 同时承载 `<UpdateToast/>` 与 `<ActionToastStack/>`，让应用通知与 OTA 卡片共享一根锚定列。toast 支持 `kind`（`info` | `success` | `warning` | `error`，默认 `info`）、可选标题和独立换行的详情，图标与描边按 kind 微染，玻璃底色保持中性。应用级 `musepi-gui-toast` 事件路由进这条栈：detail 接受共享 toast 输入或纯字符串，缺省 `error` 以保留旧横幅语义；守护进程连接类错误仍走顶部横幅。

相同 `dedupeKey` 替换同一来源的旧内容，未提供时以正文为 key。store 最多保留三条通知，优先移除临时通知，再移除持续显示的错误。来源恢复后通过 `dismissActionToastSource(key)` 只关闭该来源的通知。错误持续显示并使用 assertive 播报；其他类型自动过期并使用 polite status 播报。

**会话事件与视图机制（2026-11-08）。** `GuiSessionStore` 把 `notice`、`auto_retry_*` 和 `auto_compaction_*` 经 `lib/session-notice.ts` 映射进同一个 store；重试与压缩复用同一个来源键，最新一步替换上一步。`ActionToastStack` 把被关闭的行继续挂载 `EXIT_MS = 180`，给最新活动行标 `gui-action-toast--front`，较旧的行裁成细条，直到悬停或聚焦展开整列。悬停或聚焦会暂停所有可见行，同来源替换的新行也继承该暂停。关闭钮带 CSS 倒计时环，由 `[data-paused]` 冻结；`cancelLabel`/`onCancel` 提供次要按钮。`client-core` 的 `Toasts` 为 peer/mobile 底部条带订阅同一个 store，因此过期、容量与暂停只有一份实现。
### 45.4 面板增量

`CommandPalette.tsx`：面板组新增 Reload UI；**粘贴 session id 精确命中**（`exactSession`
useMemo，声明在读取它的搜索 effect **之前** —— biome 的 `noInvalidUseBeforeDeclaration`
强制这个顺序）；query 在关闭时捕获、打开时回填。精确 id 查询完全跳过 RPC，并把 id 作为该行
的副标题显示，让这次命中读起来是刻意的，而不是像出了 bug。

### 45.5 工具链陷阱（此处耗时最多 —— 编辑前必读）

- **`edit` 工具会重写缩进，并可能悄悄把整个 tab 缩进文件压平成空格。** 实测：
  `ChatView.tsx` 在一次**单行** import 编辑后从 `tab=2554` 变成 `tab=0`；两个 `gui-*.css`
  同理。`GuiHeader.tsx` 还因崩溃时的半截写入彻底损坏（65504 字节 NUL —— 正好是 64KB 缓冲
  边界；已从 HEAD 恢复并重放改动）。**对 tab 缩进文件请用字节级精确替换**（读原始文本 →
  `.Replace(old, new)` → `WriteAllText` 配 UTF8 无 BOM 编码器），否则你会交付一个 6000 行的
  纯空白 diff。对大文件做 `edit` 后务必检查 `git diff --stat`。
- **biome 只检查相对 `main` 有改动的文件**（`biome.json` 的 `vcs.defaultBranch` +
  `useIgnoreFile`）。干净 HEAD 能通过，是因为「没有文件有改动」。你一旦动了某个遗留文件，
  它既有的缩进债立刻浮现，`check:ts` 随之失败 —— `app.tsx`、`ChatView.tsx`、
  `CommandPalette.tsx`、`GuiHeader.tsx`、`SessionSidebar.tsx` 全都有这笔债。解法是对该文件跑
  `biome check --write`，代价是整文件重排；diff 会很大但纯属机械改动（并发的 `6bb37eb6a`
  提交对 `TrajectoryView.tsx` 做过同样的事）。这是全仓债务，不是某次改动引入的。
- **biome 不管 CSS** —— `files.includes` 只有 `*.ts`/`*.tsx`。把 `.css` 路径传给
  `biome check --write` 会绕过该过滤并重排文件（tab → 2 空格，约 6000 行）。永远不要把 CSS
  喂给 biome。
- `gui-workspace.css` 不在 `gui-chat.css` 的层叠里；查找栏的规则与它依赖的 transcript 规则
  同放在 `gui-chat.css`。

### 45.6 验证

`bun run check:ts`（biome + i18n dup-key + client-UI i18n 门控 + tsgo）、`bun test
apps/desktop/test`（694）、`bun test packages/coding-agent/test/daemon`（328）。
新增契约测试：会话作用域搜索（跨会话泄漏）、action-toast 的替换/堆叠/id 隔离。
⌘F 需要实机手动过一遍 —— 该查找栏由只存在于桌面壳里的窗口级快捷键驱动。

## 46. 场景位移时的光束冻结（2026-10-09）

输入框的 border beam（旋转彩色描边，`vendor/border-beam`）是遮罩锥形渐变的逐帧重绘
——`@property` 角度动画 + `mask-composite`，不是合成器 transform。welcome↔session 场景
FLIP 位移（`ChatView.morphFrame`）期间，这份重绘叠加在位移自身的 transform+blur 动画里，
就是「空态输入框位移到会话态卡顿」的元凶。空态 placeholder 走马灯（WelcomeComposer 里
4s 一次的 `setInterval`）排查过、不是原因——4 秒一次 setState 不产生逐帧成本，且它随场景
一起卸载。

- **两侧都冻结，只冻结位移这一程**：`.gui-scene--leaving .gui-border-beam`（离场侧的
  composer，比如聚焦中的空态输入框）和 `.gui-scenes[data-scene-morph] .gui-border-beam`
  （覆盖**进场侧**的 beam——会话态 composer 的 beam 由 `working` 驱动，聊天场景挂载时就
  可能已在淡入）都对 wrapper、两个伪元素和 `[data-beam-bloom]` 钉
  `animation-play-state: paused !important`（对齐 beam vendor 的 `pausedAnimationsRule`）。
  beam 保持可见、定格在旋转中途——不能用 `display:none`，那会跳变。
- **窗口标记**：`morphFrame` 在 `.gui-scenes` 上设 `data-scene-morph`，`flight.finished`
  时清除；用模块级代际计数（`sceneMorphGeneration`）——快速来回切换会在旧 resolve 触发前
  开出新一程位移，过期的 resolve 不能清掉新标记。
- **beam 的显示窗口在源头同时收短**：WelcomeComposer 的两条提交路径（`sendText` 的普通
  路径与 design rail 路径）发送时即 `setBeamOn(false)`——此前提交后 textarea 仍持有焦点，
  beam 一直转到离场场景淡完为止。
- **pulse 系列不动**：它们的呼吸本就走限帧的 `pulseDriver` rAF，且 `ApprovalCard` 的
  beam 不在 `.gui-scenes` 里。

## 47. 会话态专注形态：布局阶段钉帧 + 单一高度驱动（2026-10-09）

会话态 composer 的专注模式形态（⌘⇧E，`ChatView` 的 `composerWrapRef` effect）有两个毛病：
高度动画掉帧，以及 composer 先整体上移再放大。

- **顺序错误（「整个输入框先上移然后才放大」）**：形态动画跑在被动 `useEffect` 里——
  画的之后才执行。展开时同一个 commit 里转录区 wrapper 被卸载
  （`focusMode ? "hidden" : flex-1`），浏览器先画出一整帧 commit 后的布局：剩下的 flex
  列更高，底部锚定的 composer 在 WAAPI 高度动画还没开始前就已经跳到了新的底边。现在改成
  `useLayoutEffect`，在首帧绘制前钉住起始高度并启动动画——composer 原地生长（与欢迎页
  form 形态已用的布局阶段纪律一致；`WelcomeComposer` 里 flash→回弹→再生长的注释就是同一
  个教训的出处）。
- **帧率**：同一时刻有两个高度驱动——wrap 类自带的 `transition: height 280ms`（
  `.gui-composer-wrap`）加上同一属性上的 WAAPI 动画，两条 280ms 曲线逐帧互抢。新增
  `.gui-composer-wrap--morphing` 标记类（只钉住动画窗口，由同一个版本化的 finish/定时器
  清理释放）对 wrap 及其 textarea/`.gui-composer-frame` 后代钉 `transition: none`
  （textarea 自动的 `height 160ms` 过渡否则会以第二次布局追着逐帧布局跑）。与
  gui-settings.css 的 `.gui-welcome-form.gui-morphing` 抑制同一套做法。
- 尺寸无变化的切换现在立即释放钉住的高度，不再钉帧并播放 0px 动画。

## 48. 专注形态位置补偿 + HeightMorph 中断恢复（2026-10-09）

§47 落地后实测的跟进：「先上移」的观感在布局阶段钉帧后依然存在，供应商折叠卡在半路冻住。

- **位置补偿，两个 composer 都改**：纯高度动画的第一帧画在 morph 窗口的布局位置上，而那
  就是稳态位置——composer 还是「跳」（跳变只是从转录区卸载挪进了 morph 自身）。两个 morph
  现在都先钉**目标**尺寸、量出落位后的布局 top，再把 `translateY(preTop − layoutTop) → none`
  与尺寸关键帧一起动画。首帧 = 真实的切换前 rect，末帧 = 稳态，上下两条边都沿曲线走（
  「按边距比例放大」的观感）。切换前的 top 在 render 阶段捕获（ChatView 的 `prevWrapTop`、
  WelcomeComposer 的 `prevSize.top`）——那时 DOM 还是上一个 commit 的布局。
- **转录区用 `visibility` 隐藏，不再 `display:none`**（`.gui-chat-body--focused-hidden`，
  `height: 0; flex: 0 0 auto`）：display 移除会把 body 从 flex 列里抽掉，composer 的落位
  在一帧内移动；留在布局流里以 0 高度存在，列几何保持稳定。聚焦期间 wrap 钉
  `margin-top: auto`（`.gui-composer-wrap--bottom-anchor`），落位 top = 列底 − 钉住高度。
- **composer morph 窗口内的 beam 冻结**：`.gui-composer-wrap--morphing` 与
  `.gui-welcome-form.gui-morphing` 都在 morph 窗口内暂停 composer 光束的动画——输入框聚焦
  时（beam 在转）切专注模式，逐帧锥形渐变重绘叠在 morph 的逐帧布局上就是卡顿。
- **HeightMorph 中断恢复**（`HeightMorph.tsx`）：快速来回点 显示全部 ⇄ 折叠 会在旧过渡
  未结束时启动新 morph；旧 run 留下的内联 `height + overflow: hidden` 钉帧还在，新 run 量
  `offsetHeight` 量到的是裁剪盒——网格「动画」到那个卡死的裁剪上，半路冻住。现在每次 run
  在测量前先清掉残留的内联钉帧，且清理函数在被打断时（React 重跑 effect 会先执行）恢复
  自然布局——被打断的 morph 不可能活过自己的 run。


## 49. 统一插件清单里的插件包归属（2026-10-10）

统一插件清单（`UnifiedPluginsView`）合并了两条描述同一插件的链路，两端口径相反：

- `plugins.packages` —— 每个已装包目录一条（`path` 由 `path.join` 拼出，Windows 下为反斜杠）；
- `extensions.list` —— 包目录下的扩展模块，各自带着自己的入口路径。

包是列表的唯一行；模块收进详情弹层的「包含的组件」，插件自己的设置组件挂载在弹层的
设置段。归属判定由 `isPathInside(child, parent)` 决定。

**契约**：`isPathInside` 比较 `path.relative(resolve(parent), resolve(child))` 并拒绝 `..`
与绝对路径结果 —— 直接回答「是否在目录内」，而不是假定两侧拼写出同一个分隔符；同时它
会拒绝只共享前缀的同级目录（`demo` 下的 `demo-extra`）。用例钉在
`apps/desktop/test/plugin-path-scope.test.ts`。

**设置界面**：`settings.item.<extId>` 卡片与精确槽位 `settings.extensions`（插件自带管理
面板如账号池注册处）的组件，都由 `ExtensionsCenter` 按扩展分组渲染，并带上
`settingsScope` 读写代理，使需要落盘设置的面板不会拿到空代理。

**第三方插件要求**（见 `docs/extensions-dev.md` §6）：声明 `musepi.extensions`、声明
`musepi.icon` 作为品牌标识，并把面板注册到 `settings.extensions`；**禁止
`import from "react"`**（daemon 会把 `React` 标识符改写为 `window.MusePiReact`）。

## 50. 流式渲染节奏 + store 窄订阅（2026-10-18）

**契约**：一轮实时对话不得按 daemon 帧数重绘整个外壳。

- **`GuiSessionStore` 以约 10 Hz 合批，不再逐动画帧刷新。** `apply()` 先入队；一批里的
  第一帧在下一个微任务刷新（首 token 延迟不变），随后开启 100 ms
  （`FLUSH_COALESCE_MS`）窗口累积其余事件。33 ms 实测过：比这个窗口多花约 6% CPU，
  视觉无差别。一次刷新 = 一次快照重建 + 一次 emit。
- **`#applyNow` 是纯变更。** 它返回「有没有可观察的变化」，自己不再重建、不再 emit；
  调用方每批只 commit 一次。只承载**其它会话** subagent 流量的帧返回 `false`，
  因此完全不产生渲染。`approval-request`/`recap` 仍同步生效——用户正卡在弹窗上，
  不能让他等合批窗口。
- **订阅方按切片选取。** `useStoreSelector`（apps/desktop/src/lib/use-store.ts）
  在新选取值相等时保留旧引用，于是「快照对象换了」本身不再触发重渲染。`GuiHeader`
  只订阅 `{working, streaming, approvals, cwd, titleCandidate}`——它此前每次对话流
  刷新都整块重渲染，而实际只读两个布尔。
- **轮询只发布真变化。** `session.contextUsage` 与 `session.list`（5 秒，原本
  已按 key 去重）在通知前比较；空闲会话此前每个 tick 都重渲染一次状态栏。上下文用量
  现在走会话投影 seam：daemon 每段会话折叠并采样一个 `contextUsage` 单元、推送整值，
  输入框圆环、Context 标签页、Agent 标签页与会话信息卡读同一份客户端 store，
  只有 view 真正变化时才推送。

**验证**：`apps/desktop/test/session-store-batching.test.ts`（每批一次 emit、
外来帧零次）、`test/use-store-selector.test.tsx`（无关字段不重渲染、选中字段重渲染）。

## 50a. 会话投影：host 计算的读模型

`SessionProjectionService` 统一持有投影注册、隔离与发布；goal、plan 和上下文用量各自注册单元，并在没有 journal 事件的写入后主动发布。完整归属与投递契约见 [会话投影 ADR](../adr/2026-11-27-session-projections.md)。

## 51. HTML 卡片答案回读（2026-10-18）

面用 `musepiSubmit(text, data)` 提交，宿主转成一条用户消息。**宿主接受后要把
「接受的是哪一条」告诉面**——否则卡片只能变灰，面没有任何办法渲染「你选了 A」。

- 线格式：向卡片自己的 frame 投递 `{type: "musepi-widget-answered", text, data}`。
  `data` 是面自己提交的结构化载荷，在可序列化且小于 8 KB 时原样回传。
- 面可见面：`window.musepiWidgetAnswer`（等同 `__MUSEPI_ANSWER__`，让在答案之后
  才启动的面在 load 时也能读到）、带 `detail` 的 `musepi-widget-answered` DOM 事件、
  以及 `<html>` 上的 `data-musepi-answered`（注入样式据此变灰）。
- 答案在 frame load 时重放：主题切换会重写 srcdoc，不重放的话面会回到「看起来还能答」。
- 仍然是非阻塞设计：用户点下去时智能体那一轮已经结束。需要在同一轮内据答案调整，
  仍是 `ask` 工具的职责。

## 52. session-less 插件 RPC 的 load-once 生命周期（2026-10-18）

**契约**：槽位面板的 RPC 必须每次都派发到**同一个已加载的扩展模块实例**——与实时
会话完全一致。

`ext.call` 过去每次调用都：(a) 拿扩展 id 去比对一次全量 `loadAllExtensions`
扫描（会执行**每一个已装扩展**的 factory）；(b) 重新 import 入口。装上插件后调
`auth_hub.pool.status` 实测单次 3.5s+；面板挂载时发 4 个 RPC，还没渲染第一行就
把 GUI 的 15 秒 RPC 预算烧光——观感就是「插件自己的数据永远加载不出来」。两处改动：

- **`ExtensionService.call` 走快路径**：直接 `invokeExtensionRpc` 装载入口，用
  settings 的禁用清单 + `existsSync` 把关，不再做全量清单扫描。要紧的那道守卫仍在：
  路径装不动、方法没注册，照样抛错。
- **load-once + 显式失效**（取代原来的 10s TTL）：`extensionLoadCache` 一直持有
  已加载实例，直到 `invalidateExtensionLoadCache()`。所有变更路径——装卸、启停、
  配置写入、HMR watcher——本来就都汇到 `invalidateExtensionsCache()` /
  `invalidateExtensionCaches()`，现在一并清它，所以改动立刻生效，而面板刷新不再
  重复付加载成本。

**验证**：`packages/coding-agent/test/extension-artifact-compiler.test.ts` 统计
factory 运行次数：连续两次派发必须只跑 1 次，失效后必须跑到 2 次（计数器挂在
`globalThis` 上，模块重新 import 掩盖不住重跑）。

## 53. RPC 等待耐心与「仍在处理」提示（2026-10-18）

**契约**：慢但健康的请求绝不显示成失败；长等待必须让人看出它在推进。

GUI 的单个请求上限原本是 15 秒。有两件事合理地超出它：`session.create`
会为新上下文实例化扩展集（daemon 恢复多个会话时要数秒），模型回合可能在
provider prep 里待一会。15 秒时两者都变成一个红色的「请求失败」横幅，而重试
一次立刻成功——调用方读到的是一个假失败。上限现在 45s，而且这么做是安全的，
因为**探活不是这个定时器的活**：keepalive 环（每 20s ping、45s 全静默后强关）
负责判断 socket 是否已死，而 socket 死掉时所有在途请求会一次性以
「connection closed」拒绝。

`session.create` 保留自己的 120s 上限——它是 GUI 发起的最慢的一件事。

**等待可见。** `withSlowHint`（apps/desktop/src/lib/rpc-slow-hint.ts）
设 2.5s 阈值，之后每秒 tick 一次并带回已用时间。它不改变请求结果，且请求一
落定就清掉 interval（不留漏跑的 ticker）。冷启动骨架把它渲染成
「正在加载会话… 已等待 N 秒」，用等宽数字，数字跳动不移布局。

**验证**：`apps/desktop/test/rpc-slow-hint.test.ts`——快请求不 tick；
慢请求 tick 且 elapsed 递增；失败仍以自身错误拒绝（提示是附加的，不是替代）；
请求结束后没有 ticker 存活；秒数助手按展示取整。


## 54. 滚动锚定补 scroller 盒观察、顶栏减法与实例迁移、侧边通道角色语义（2026-10-21）

**最新消息被 composer 遮挡的根因与修复**（`client-core` Transcript 跟随钉底 effect）：原 ResizeObserver 只 observe 内容盒（`.tr-root`）。视口尺寸变化——拖窗口、切布局、新开会话——只改滚动视口盒、不动内容盒，scrollTop 保持原位，底部几条消息滑进输入框底下；切走再切回之所以"又好了"，是重挂时的一次性重钉盖住了症状。修复：RO 同时 observe `scrollerRef`（视口盒）与内容后的 tail sibling，跟随期任何视口或尾部变化都重锚 live edge；上翻释放 `following` 后，tail 增长不得抢滚动。「回到底部」按钮经 `registerComposerInsetReader` 读取当前 composer inset 与浮动面板 clearance，并在这两项实测高度之外再保留 24px 安全间距，输入框、附件/引用卡和统计行改变高度时仍停在上方安全区；web 不注入 reader，保留 CSS 24px。EN 版滚动锚定条目已同步。

**Composer inset publisher 跟随聊天场景。** `ChatView` 在 `showChat` 变为 true 时启动 `ResizeObserver`，不再只在组件首次挂载时尝试。欢迎页进入会话后，wrap 的实测高度会发布给已注册及后续注册的 reader，不会永远停留在 CSS 默认值。

**空态提示保持静态**（`WelcomeComposer.tsx`）：placeholder 与会话输入框使用同一基础文案，补充提示只在挂载时选择一次，不再创建轮播 interval。`ComposerFrame` 复用 `SpotlightCard` 的指针光晕，共享组件直接更新光晕样式，指针移动不会重渲染输入区子树；frame 保持 `overflow: visible` 以容纳桌宠和浮层，光晕继承圆角并在减少动态效果时移除。

**快捷提示词与实时提醒只做一次尺寸变化**：提示词展开/收起时所有额外 chip 在一个提交里挂载（只保留逐个 CSS `animationDelay` 交错），外层用 `HeightMorph` 且 `fade={false}`，不再用旧的 90ms 分阶段 reveal 反复重设高度补间（中途重启即表现为抖动）；收起先让 chip 淡出 150ms，再一次性卸载并把高度补间到收起值。`RemindersPanel` 改为测量真实行高 + padding（ResizeObserver），不再用 `ROW_H` 常量估算，三行列表不会因 1–2px 误差出现滚动条；测得高度上限 200px，超过后才滚动。

**专注与看板合集几何**：带桌宠的专注输入框把桌宠放在顶边内侧 6px，并在整个文本栈上方预留 64px；空态 textarea 使用 `box-sizing: border-box`，水平 padding 不再挤压 placeholder 提前换行。看板首页采用 flex 纵列，快捷输入条通过 `margin-top: auto` 与 `position: sticky; bottom: 14px` 固定在底部，短内容与长滚动页面均成立；合集卡片与「新建看板」共用 300px 最小高度。

**合集预览使用显式渲染模式**：`BoardPage` 通过 widget 注册表传入 `preview`。`WidgetFit` 同时观察容器与内容，并取 `min(1, 容器宽/内容宽, 容器高/内容高)`，避免异步内容从任一轴溢出。预览单元格持有外圆角，其直接 widget 卡面减去 4px padding。汇率、股票、历史和音乐预览渲染种子数据，不启动 fetch、JSONP、interval 或音频 `requestAnimationFrame`；不传 `preview` 时保留真实看板的实时行为。

**composer 停靠栏胶囊几何**（`gui-workspace.css`）：`.gui-composer-dock` 从 `align-items: stretch` 改 `flex-start`——连接器胶囊按内容自适应宽、靠左，不再整行铺满（`.gui-slot-error` 单独 `align-self: stretch` 保全宽）；ChatView 悬浮 composer 包裹 `pb-3 → pb-1`，「性能与用量」胶囊与底部间距收紧。

**顶栏减法**：GuiHeader 移除 terminal/board/右侧面板三个按钮；terminal 开关迁至 RightRail 底部组（新增 `terminalOpen`/`onToggleTerminal` prop，激活态 `gui-right-rail-btn--active`）；实例菜单整块迁出为 `InstanceButton.tsx`（自包含：system.meta 轮询、GitHub latest release 角标、hosts `/healthz` 可达性探测、browserHost 诊断，props 仅连接事实 + 增删改回调；`useSyncExternalStore` 第三参 getServerSnapshot 必填——静态渲染测试走 renderToStaticMarkup 会炸），挂侧栏 footer 左侧。GuiHeader 保留 `terminalOpen/onToggleTerminal`（开发服务器/项目动作要先开 dock）。app.tsx 实例 props 从 GuiHeader 调用点迁到 SessionSidebar 调用点。

**侧边通道模型角色语义**（daemon `agent-session.ts #sideChannelModel` + 设置页选择器）：`sideChannelModel` 现在接受角色别名（`@tiny`、legacy `pi/tiny`、`*`）——经 `resolveModelRoleValue` 按角色分配实时解析，改角色模型即生效；纯 catalog id 仍走直查（旧配置兼容）；未知值回落会话模型。角色形状判定用新导出的 `isModelRoleAliasValue`（`model-resolver.ts`）。设置页选择器改为「跟随会话模型/跟随 TINY 角色/其余八个角色/具体模型」的顺序，存量具体模型仍可显示与选择。测试：`test/model-resolver.test.ts` 新增 `isModelRoleAliasValue` 5 例（@tiny 解析、legacy 前缀、* 别名、纯 id 否定、未配置自定义角色否定）。

## 55. 顶栏会话 preview 标签与按 ID 菜单（2026-10-25）

`lib/session-tabs.ts` 持有 preview 迁移 helper。`openPreviewTab` 在原索引替换旧 preview，不改变已固定的 id；没有 preview 时经既有上限逻辑追加。`pinPreviewTab` 与 `clearPreviewTab` 返回下一个 preview id；app 用独立键 `musepi-gui-session-preview-tab-id` 持久化，不与 ids/顺序键混存。关闭、关闭其他、删除同步更新两类持久化值；排序只改 ids/顺序。

`SessionTabsStrip` 为「⋯」和右键构造同一组 `ContextMenuItem[]`。菜单回调接收所在行 id，而非当前 store id。`GuiHeader` 将回调接到既有重命名、剪贴板、只读 `session.snapshot` 导出、mini chat、`worktree.create` + `/move`、归档与删除路径。导出和工作树因此能对非当前会话执行，无需订阅或激活；归档同样不改变当前选择。标签行携带 `cwd` 供工作树 RPC 使用。

最近会话 `MenuPopup` 由非 tab 标题和标签带外的紧凑按钮共享，因此 tab 模式保留新建与最近会话导航，且不改变标签标题盒。标签测试在 `afterAll` 恢复入口 locale，只移除自身 hosts。隔离 seed 在切换前记录 `preSeedLocale`，收尾恢复该精确值，最终文件分别验证英文与非英文入口。

**验证**：`SESSION_TAB_TEST_ENTRY_LOCALE=zh-CN bun test apps/desktop/test/session-tabs-strip-00-isolation-seed.test.ts apps/desktop/test/session-tabs.test.ts apps/desktop/test/session-tabs-strip.test.tsx apps/desktop/test/session-tabs-strip.test.tsx-after.test.ts apps/desktop/test/session-tabs-strip.test.tsx-after.test.ts-locale.test.ts apps/desktop/test/session-markdown.test.ts` 覆盖迁移、持久化、尺寸、固定手势、每个按 ID 动作、tab 模式导航与跨文件隔离；将入口改为 `en-US` 验证另一方向。`bun --cwd=apps/desktop run check` 覆盖 Biome 与类型。

## 56. 历史新鲜度与有限轮次索引分页

- **历史恢复会比较缓存与 SDK transcript 的新鲜度。** `session-host.snapshot` 不再因为 ViewStore 快照存在就直接返回。缓存最新条目早于 transcript 尾部时，恢复会跳过该快照和 journal，改为投影 transcript；时间相同则保留缓存投影。普通会话与独立写入的 advisor recorder 都走这一判定，缓存末尾的 user 消息不会遮住已经完成的 assistant 回复。
- **首屏 transcript 窗口保持有界。** `session.resume`、`session.snapshot`、`session.subscribe` 经 `tailSnapshot` 返回最新 200 条及 `tail.hasMore`/`tail.beforeId`；`session.history` 保留既有 `beforeId` 游标，按时间正序返回更早条目。游标失效会明确返回 `stale`，不会用重叠的最新页冒充向前分页。
- **`session.turns` 支持可选的轮次游标分页。** 传入 `limit` 时返回最新的有限轮次页；`beforeTurn` 使用本页最老轮次的 `entryId` 向前翻页且不重页。分页响应携带 `hasMore`、`remaining`、`nextBeforeTurn` 和 `stale`。不传这些参数时仍返回旧客户端需要的完整索引。
- **桌面分页按 store 隔离且单在途。** `GuiSessionStore.loadOlder` 共享同一个在途请求，在快照中公开 `historyLoading`，并用快照代际丢弃刷新或销毁后才完成的旧页面。传输失败和空页保留已加载条目、结束 loading，并通过既有 `historyBlocked` 提示失败，不会无限重复请求。`ChatView` 只在发起分页的 store 仍为当前 store 时恢复前置内容的滚动锚点；advisor 只读路径不挂载 `SessionErrorDock`，因此 advisor-only 记录不会触发普通会话的无应答复检。
- **首开纯读，尾窗加载为 LIMIT 式。** `session.resume` 从不激活：返回物化快照（尾窗），仅当会话已 live 时才登记附着。历史会话快照打开，激活推迟到首次发送/显式订阅/暂停操作（与 OpenCode 一致：打开是查询而非拉起）；`session.pauseStatus` 在会话未 live 时读持久化 sidecar 回答，`session.thinkingInfo`/`session.contextUsage` 从持久化快照状态/projection 回答。`host.snapshot(sessionId, { tailEntries })` 的持久化路径走 `ViewStore.loadTail`——对快照 blob 做字符串感知扫描，只解析保留的尾部，不再物化全量转录后切尾；journal/SDK 回退路径仍在物化后切尾。切走会话时旧 `GuiSessionStore` 进入有界保活池（4 个 inactive、5 分钟 idle；侧栏置顶与开着的标签页最后淘汰且豁免过期），parked store 继续经 side-session 泵接收事件，回切即时上屏并用 journal catchup 对账。侧栏悬停（150ms 停留）/按下经只读的 `session.snapshot` RPC 预取快照，点击后 30 秒内、同 socket 时直接消费（并对预取时窗补一次 catchup 回放）。
- **重载荷省略＋懒恢复。** 发出的快照与历史分页把超限 text/thinking 块（>16K 字符）、全部图片 data 与超限字符串内容替换为带 `omitted` 标记的空壳（`omitHeavyEntryPayloads`，写时复制，不改 live 对象）。转录行首次显示时经 `session.entryPayload` 恢复完整条目（live 视图 → 持久化尾部 → 全量快照三级查找）；`GuiSessionStore` 把恢复条目 overlay 到后续每个快照并按条目去重（失败释放 claim，下次挂载重试）。没有 `restoreEntryPayload` 的宿主（移动壳、导出）直接渲染空壳。
- **地图与轨迹共用同一个有界窗口。** 打开地图或轨迹不再主动补齐全量历史；`TurnMapCanvas` 的加载更早按钮通过与对话相同的 store 路径只请求下一页，定位旧消息时才按目标继续翻页。两个视图都在保留已加载条目的同时展示加载中与历史终止状态。`session.turns` 使用 `limit: 200`，已加载轮次按 `entryId` 合并，前插页面不会让导航条重复或乱序。

当前的 display-context 传输、FilePane 引用生产者、子会话折叠和角色/回退模型思考等级契约见 **`docs/gui/context-and-session.md`**。

## 57. 共享响应式外壳与 compact Composer 连续性（2026-11-01）

- **布局只有一个来源**：`packages/client-core/src/lib/responsive-shell.ts` 把视口几何映射为 `compact`、`medium` 和 `wide`，原生壳与远程浏览器共用。compact 为宽度 `<600px`，或高度 `<480px` 且宽度 `<1024px`；medium 为 `600–839px`；wide 从 `840px` 开始，不读取 UA。子代理栏在 `<840px` 时覆盖内容，只有 wide 才常驻；也只有 wide 会在首个子代理出现时自动展开，后台 Agent 活动不会遮挡 compact／medium 的 transcript。
- **compact Composer 不卸载编辑器**：收起态只显示附件、textarea 和语音／发送。聚焦、附件／模型 Sheet、待发送文件、语音活动或多行文本会展开完整控制区。textarea 不做条件卸载，因此文字、选区、原生 IME 状态和 morph 身份在布局变化后保持连续。模型与思考等级按钮在 compact 的 pointer-down 阶段阻止默认行为再打开 Sheet；否则 textarea 先失焦，`engaged` 收起控制区，被按按钮会在 click 前消失。
- **原生壳检测依据平台而非全局对象**：Capacitor 的浏览器桥也会定义 `window.Capacitor`。`isNativeShell()` 现在要求 `Capacitor.isNativePlatform()` 返回 true，远程桌面网页因此保留 Workspace 目录，不会误入原生草稿路径。安全存储复用同一个中央检测。
- **契约测试**：`packages/client-core/test/app-mobile-navigation.test.tsx` 先等待 rail effect，再断言 compact 下子代理出现不会打开覆盖层。`packages/client-core/test/composer-send.test.tsx` 模拟浏览器 pointer-down 导致的失焦默认行为，验证阻止默认行为后按钮能存活到 click 并打开模型 Sheet。`packages/client-core/test/capacitor.test.ts` 覆盖浏览器与原生平台桥。


## 11. KimiCode 对齐实现(2026-11-05)

- **项目注册表**:`daemon/services/workspace-registry.ts` 读写配置目录下的 `projects.json`,实体含 `id/root/name/kind/additionalDirs/createdAt/lastOpenedAt`,写入走临时文件 + rename 与进程内串行;隐式项目由已知会话 cwd 回填,并在没有会话再报告该 cwd 时清除,空行不会残留;删除写墓碑与移除时间防止复活,`session.list` 与 `session.tree` 两个列表投影都用 `sessionHiddenByWorkspace` 隐藏该根目录下的会话但保留按 id 恢复的能力;重新登记同一目录只移除墓碑,仅恢复移除之后新建的会话,与 KimiCode 的已删工作区口径一致。RPC 为 `workspace.list/create/update/delete/setPrimary` 与 `session.directories.list/add/remove`;`session.create` 新增可选 `additionalDirectories`,目录校验做绝对化、存在性、去重(返回结构化 `duplicate`)与 64 条上限。GUI 侧 `lib/workspace-projects.ts` 负责迁移旧的 `musepi-gui-projects`,注册表是唯一真相,localStorage 仅保留派生镜像与拖拽顺序。
- **项目弹窗与目录继承**:`components/ProjectDialog.tsx` 是唯一的项目变更入口。侧栏项目右键的“编辑项目…”与 `app.tsx` 的“添加项目”都打开它,创建和编辑共用同一套内容(名称、主目录、`DirectoryListEditor`);创建时先打开弹窗,主目录在弹窗内选择;原先手输路径的目录管理、独立的重命名入口、“打开文件夹”文案与“新建空白项目”流程(`fs.mkdir`)均已移除。侧栏项目工具条、欢迎页、顶部菜单与命令面板都走同一创建流程。编辑模式下暂存的主目录切换在保存时先走 `workspace.setPrimary` 再走 `workspace.update`,保留 daemon 的原子互换语义。`session.create` 在调用方未显式传目录时按 `cwd` 解析项目行并继承其 `additionalDirs`;项目目录缺失时跳过,避免移动过的目录阻塞创建,显式目录仍严格校验并叠加。会话行菜单新增“添加并记住到项目…”,一次写入当前会话与项目默认;远程镜像会话(`~/.musepi/remote/…`)不显示该动作,避免把挂载目录写成本地项目。悬停项目行会显示编辑/转为托管、更多、在该项目新建会话三个动作;“打开文件夹”改走 Electron 的 `shell.openPath` 桥(旧的 `revealPath` 在 preload 中并不存在,所以此前所有平台都点了没反应),文案跟随系统(资源管理器/Finder/文件管理器)。
- **多根改动面板**:`GitPanel` 接收 `sessionId`;`DiffPane` 读取 `session.directories.list` 并提供根选择器,status/diff/stage/commit 都以当前根为 `cwd`。`git-prefs.ts` 统一列表/树形与 ignored 的读写和变更事件,树形按完整目录路径递归;`git.status` 的 `numstat` 返回 `fileStats.staged`/`fileStats.working`,每个文件行显示自己的 `+n −m`(二进制文件跳过)。`git-status-cache.ts` 按根共享 TTL 与在途请求,面板与会话信息卡不会重复发 `git.status`,并在 stage/commit 后广播失效。`GitWatchService` 按连接引用计数监听仓库 `.git` 目录(HEAD/index/refs,与 VS Code 的 `DotGitWatcher` 同一范围,150ms 去抖)并推送 `git.statusChanged`;客户端只失效受影响根并刷新。会话信息卡另外在挂载、窗口聚焦/可见、一轮工作结束和本地 mutation 时刷新,不再定时轮询。`git-root.ts` 让目录行能一次性聚焦到可能稍后才挂载的面板。
- **关联目录就是项目上下文**:每个附加根都会贡献自己的 AGENTS.md(随会话提示词加载,重载时重新读取)、项目级技能(与主目录合并,同名以主目录为准)、`@` 补全条目和独立的 Git 读数;`<workspace-roots>` 提示块明确说明它们是项目目录而非只读参考资料,并说明其指令文件已注入。斜杠命令与提示词模板目前仍只扫描主目录。
- **会话目录状态**:`session-info-card.tsx` 用同一种可折叠行渲染主目录与所有附加来源——分支、文件数、± 统计，展开后是逐文件列表；只有主目录带“主目录”徽标。点击文件或“打开改动”会打开 git surface 并聚焦该根；非 Git、缺失都是状态而不是错误。`workspace.update/create` 还会把新增项目目录补进同根的活动会话并重建提示词，所以在另一个窗口添加文件夹后无需手动重载。卡片不再把标签/可打开表面折叠成“查看更多”（直接滚动），连接器面板改为可折叠，折叠时头部操作仍可用。
- **跨根 @ 与全局目录**:`lib/at-completion.ts` 合并主目录、会话目录和项目记住的目录,主目录之外的条目以绝对路径插入;设置页 Context 用 `DirectoryListEditor` 编辑全局默认目录,并排除同一键的 schema 行。
- **附加目录安全**:`workspace-registry.ts` 对附加目录做 realpath 校验,拒绝 home 与文件系统根(Windows 大小写不敏感);`session.create` 跳过历史遗留的不安全项目目录而不是阻塞创建。项目主目录缺失会在编辑弹窗标红,隐式项目转为托管后直接打开编辑弹窗。
- **会话行能力**:`SessionList` 在标题前渲染可选的本地 `musepi-gui-session-emoji` 字形,双击标题进入内联重命名(Enter/失焦保存、Esc 取消),`onRenameSession` 与右键菜单共用 `session.rename`;右键菜单还提供“设置 Emoji…”(本地映射、可清空)和“重新加载”,后者调用仅空闲可用的 `session.reload`(先激活已冷却的历史会话,再清两层缓存重读配置、重新发现并注入 AGENTS.md、重载已加载扩展、重读会话文件、重新发现技能、重跑 `session_start`、补入项目注册表新增目录)后重新打开会话;daemon 对 AGENTS.md、技能与目录快照做 diff,只在真实变化时追加一条隐藏 `<system-reminder>`。
- **会话信息卡**:一枚卡、两个座位,可见性是每会话独立偏好,而不是面板的附属结果。`session-info-card.tsx` 接收 `mode: "dock" | "float"`;`useSessionInfoCardVisibility`(由 `app.tsx` 持有)按会话存一个布尔值、默认展开,内部不对面板做任何反应。`ChatView.tsx` 以整个工作区行的宽度判断(不能测会话列宽,停靠会缩小它),把停靠座位渲染为聊天场景内会话列的兄弟节点:288px,内容自适应并带最大高度滚动。只要整行还放得下两者,座位就留在聊天列与面板/rail 列之间(面板展开用 `SESSION_INFO_DOCK_BESIDE_PANEL_MIN_ROW_PX`,收起用 `SESSION_INFO_DOCK_MIN_ROW_PX`);低于阈值时该列按与面板同一条弹簧折叠到 0 宽、由面板占满整行,卡片不换座位。浮卡座位绝对定位在会话列内,`z-index: 3`(状态卡为 4),从会话卡顶部行之下(44px)开始;它只服务于窄到无法停靠的行,且只在用户显式点开时出现,因为它会盖住自己所汇总的 transcript。`ChatView` 把输入框占位实测高度作为 `bottomInset` 传入,浮卡上限扣除它,因此停在输入框上方:输入框是盖在 transcript 上的 `position: absolute; bottom: 0`、不占布局空间,而浮卡是发布 `--chat-composer-inset` 的那个元素的**兄弟**节点,注册 reader 永远读不到它。两个座位都经 `useExitPresence` 挂载;停靠座外层常驻 flex 行并折叠到 0 宽(`.gui-session-info-seat`)。连接器(`useConnectors` + `ConnectorPanel`)与运行中插件(`useExtensionRegistry`)渲染在卡内;`StatusCards` 与 `Composer` 不再各自挂载连接器/插件入口,其他 `chat.session-info.<id>` 贡献各自成为一个分区。会话信息卡不是右侧面板标签,不注册 `panel.tab.session-info`。
- **会话资源读数**:`daemon/services/resources-service.ts`(`ResourcesService`)以 `system.resources` 返回一份 `ResourceSample`:进程 pid/rss/heapUsed/cpuPercent/uptimeMs 与整机 cpuPercent/memUsed/memTotal/cpuCount。服务惰性且无定时器——只保存上一次的墙钟与 CPU 计数,仅在墙钟差为正的采样上推进基线,因此两个 `cpuPercent` 都是相对上一次调用的切分(进程按单核计,可超过 100;整机按全部核心平均),首次调用或墙钟/计数回退时为 `null`,并保留旧基线。采样节奏由调用方决定,多个轮询者共享同一条基线。内置 `session-info-resources` 插件注册 `chat.session-info.resources`,挂载且窗口可见时每 2s 轮询一次(隐藏时跳过、回到前台补一次),画三行:进程 RSS + CPU%、整机 CPU%、内存已用/总量。每行的悬停说明承担一行放不下的部分——进程行给出 daemon 的 pid、JS 堆与运行时长,CPU 行给出核数——因此采样里的每个字段都有消费者。`null` 的 CPU% 显示 `—` 且条形留空而不是 0%,轮询失败保留上一份读数,还没有任何样本时整个分区不渲染。该分区没有宿主回退:停用插件后卡片就不再有资源分区。
- **会话管理插件**:`plugins/session-manager/index.ts` 注册 `settings.tab.sessions`,由 `SettingsView.tsx` 在插件编译成功时接管内置会话设置页(插件缺失或编译失败仍回退 `SessionsSection`)。该页是唯一的会话读取面:项目/状态/更新时间筛选即时生效;搜索命中会话自身文本,并从 2 个字符起检索跨会话消息内容(`session.search`,上限 200 条),因此消息命中的会话会带命中计数留在列表里。点击会话名就地展开消息(`history.messages`,最近 200 行),并通过 `SlotComponentProps.onOpenSession` 提供「打开会话」。prompt 列按页批量读一次 `session.lastPrompts`,不再逐行 `session.search` 扫每个转录尾部;状态列显示转录尾部结论(已完成/已中断/已中止/出错),不再把每个空闲会话都算作已完成。表格用 `table-fixed` + 百分比 `<colgroup>`:设置内容区上限 840px,带最小宽度的表格会裁掉操作列。项目名统一来自 `lib/project-label.ts`。原「数据与统计 → 历史会话」页已删除,消息浏览并入本页。
- **项目显示名**:`lib/project-label.ts` 是唯一规则——显示文件夹 basename,仅在两路径重名时加父级,完整路径只留在 `title`。设置页、归档行、定时任务、记忆/用量键视图与标题栏回退都走它;`workspaceKeyLabels` 负责把磁盘工作区键解码成同一规则,不再显示 `--D-Projects-...` 之类的原始标识。
- **运行中快照分叉**:`session.forkAt` 新增 `snapshot` 语义。源会话处于流式或存在活动工具调用时,复制边界收敛到本轮的最后一个 user 消息,未落盘的 assistant 内容被丢弃,源会话继续运行;同一源会话的并发快照分叉返回 `SESSION_FORK_IN_PROGRESS`,GUI 提示重试。非快照调用(branch 等)完全保留原语义。
- **软链目录**:`ListWorkspaceOptions` 新增 `followDirSymlinks` 与 `symlinkBoundary`。只有 canonical 目标仍在边界内、且不在祖先链上的目录软链才会展开,展开以目标 canonical 路径为扫描根并受剩余深度约束;`GlobMatch`/`WorkspaceEntry` 带 `isSymlink`/`linkTarget`,文件面板显示链接徽标。工作区外软链仍是叶子,`resolveInCwd` 的越界拒绝契约不变。
- **浏览器操作者归属**:`TabSession` 增加 `ownerAgentId/ownerAgentName/parentAgentId/parentAgentName/parentSessionId/activeAgentId/activeAgentName`。同名 tab 被另一个 agent 持有时拒绝复用;运行期发布当前操作者;释放只回收本 agent 的 tab,有父级时移交父级并保持存活,用户 connected/relay 页永不关闭。身份经 `agentCdpParams()` 统一进入 `ManagedBrowser.ensureAgentTab` 与回退的 `Target.createTarget`;主进程把 `agentId/agentName` 写入 create 推送、状态与 activity ledger,浮层显示「操作者:X」。
- **浮层关闭层**:`use-floating-menu` 暴露模块级“菜单是否打开”订阅;`ManagedBrowserHost` 在菜单打开时于页面宿主上渲染 `.gui-managed-host-dismiss`,点击派发 `musepi-ui-dismiss`。全局 tooltip 与 `RailTooltip` 监听该事件立即隐藏。
- **网页右键菜单**:`attachElement` 监听 webview `context-menu`,用纯函数 `browserPageContextDetail(tabId, params, rect)` 换算 clip/scale 后派发 `musepi-browser-page-context-menu`;面板据此渲染复制、粘贴、标注、检查元素、复制选中链接。
- **启动诊断 IPC**:主进程新增 `diagnostics-export` 与 `app-restart`。导出在 daemon 不可达时工作,收集日志尾部、系统信息、daemon 端口探测与渲染层错误环形缓冲,写到下载目录(不可写时临时目录)并返回绝对路径;重启走 `app.relaunch()` + `app.quit()`,复用 `before-quit` 的 daemon 拆除逻辑。主进程另保留 200 行内存日志环形缓冲,避免异步写入未落盘时导出为空。
- **插件市场 RPC**:`marketplace.updates/upgrade/sources.list/add/remove/refresh`,`marketplace.list` 条目新增 `installedVersion`/`updateAvailable`;安装接受 `expectedVersion`,目录版本漂移时在写盘前拒绝。
- **验证**:`bun run gen:tool-views` 需在改动工具渲染后重跑,导出页与聊天共用同一份生成物。
- **引用评论**:`SelectionToolbar` 的 `onQuote` 增加第 4 个 `comment` 参数;浮层内输入后由 `ChatView.appendQuote` 传入 `createChatQuoteContext`,引用卡继续用 `withDisplayContextComment` 编辑,发送时 `composeDisplayContextPrompt` 把评论拼进引用正文。文件/PDF/Office 选区的评论同样经 `FilePane.appendFileQuote` 写入 `createFileQuoteContext`。
- **HTML 本地预览**:`lib/file-workspace.ts` 的 `panelBrowserPreviewUrl()` 生成 `musepi-file://localhost/<path>`;主进程 `normalizeAddressBarUrl` 与协议处理器统一补/去 Windows 盘符前的斜杠,`pathToFileURL` 才不会拼成 `file:///D:/D:/...`。`will-navigate` 允许 `musepi-file:` 同方案导航,页面内相对链接可继续跳转;FilePane 的 HTML 预览头部按钮经 `musepi-open-url` 在受管浏览器中打开。
- **标注面板**:`annotation/overlay.ts` 在 shadow DOM 内渲染结构化卡片，分区数据直接取自 `AnnotationElementTarget`（tag/classes、selector/path/bounds/center、role/aria/disabled 等语义、data-*、pageUrl/viewport/DPR）；`AnnotationPayload.includeScreenshot` 缺省为 true，关闭时 `attach.ts` 不附截图且 prompt 标记 `Screenshot: not attached`，`runAnnotationSession` 也不会再捕获。网页右键「标注」通过 `elementAt` 预选指针下的元素，直接打开该卡；引用/标注卡为非模态，打开期间聊天与页面可继续滚动。未传 panel 文案的宿主自动回退旧紧凑输入条。
- **插件分区**:会话信息卡的插件分区是唯一的插件入口——分区头给出运行数/总数,展开后原地列出逐个插件的运行/禁用状态。原先另有一条打开浮层的状态条,与这里的注册表条目重复,已移除。插件状态是 profile 级全局状态,不做会话级启停。
- **AI 重命名**:`retitleSessionById` 成功后先用返回标题写 `session.tree` 的目标行与 `sessionMeta.title`，再后台 `refreshSessions` 对账；失败按 `empty/generation-failed/offline/timeout/unsupported` 映射为不同提示，进行中显示状态条并禁用菜单。
- **连接器安装 RPC**:`mcp.servers.list/add/remove` 读写用户级 `<agentDir>/mcp.json`，复用 `mcp/config-writer.ts` 的锁与原子写；list 只返回名字/传输/URL/命令与 auth 类型，绝不返回 headers。token 只落在用户本机配置，不进仓库。安装会就地 reconcile live manager：移除或变更的服务器断开、新服务器连接，该工作目录下所有 live 会话收到刷新后的 MCP 工具集，无需重启 daemon。
- **HTML 卡片标注与宽表**:`widgets/html.tsx` 复用 `annotationOverlayLabels()`，会话内 HTML 卡片与浏览器页面走同一套结构化标注 panel；表格加宽按内容 hash 写入 `musepi-gui-wide-tables`，重新挂载后恢复，超过 200 条裁剪。
- **MCP OAuth 服务**:`McpOAuthService` 提供 `mcp.oauth.start/status/cancel`，复用 `MCPOAuthFlow`（回调服务器/PKCE/DCR）、`analyzeAuthError`/`discoverOAuthEndpoints` 与 `mcpOAuthCredentialId`；成功后把 credential 写入 `modelRegistry.authStorage`，`reloadMcpConnectors()` 先 `authStorage.reload()` 再 reconcile，多个 workspace 的 manager 才能看到新 grant。只支持浏览器回调，不提供手工 code 输入；5 分钟未回调按错误结束。
- **MCP 授权卡片**:工具调用收到 MCP 的 `401` 挑战后停在 `MCPManager.reconnectServer`。按 workspace 共享的 manager 通过 auth handler 向 `McpOAuthService` 要一条流程，并只把 `mcp-auth-request`（服务器、flow、授权 URL）推给发起会话——session id 来自工具上下文，同 workspace 的其他标签页拿不到这个 URL。`mcp-auth-request-end` 携带 `success | error | cancelled`。`ChatView` 在输入框上方的 pending 槽位渲染 `McpAuthCard`，位置与审批、ask、密钥卡同属容器决定，卡片本身没有 placement 参数。点授权用系统浏览器打开 URL，grant 落在 daemon 回调上；成功后用新凭证重连并重试那次被暂停的调用，取消走 `mcp.oauth.cancel`，停止本轮会中止流程并清掉卡片。会话 snapshot 带 `pendingMcpAuth`，重连后卡片能恢复。
- **子代理对话改成推送，不再轮询**：子代理面板原先每 1.2 秒按字节游标读一次子会话的 JSONL（`agents.transcript`），因为只有 progress 与 lifecycle 两种帧会送到 GUI——执行器其实一直在 `TASK_SUBAGENT_EVENT_CHANNEL` 上发出每一帧 assistant 文本、思考块和工具卡，只是到了 daemon 就没有再往下走。现在这条通道以 `agent-event`（`{ agentId, event }`）转发，`SessionScopedEventBus` 会给它打上归属会话，所以一个会话的子代理帧不会漏进另一个会话的流；信封刻意带 `seq: 0`：这些帧不是父会话的 journal 记录，真给它一个 seq 会推进客户端水位，或者引发 catchup/resync 风暴（`global-event` 这个 kind 存在的同一个 P0-1 理由）。`apps/desktop/src/lib/agent-transcripts.ts` 为每个被观察的 agent 维护一个 `MaterializedView`——和主转录同一套投影，因此不需要第二份解析器——由两个不会重复的来源喂入：`fromSnapshot` 恢复历史并原样保留 id，实时帧则以同样的 `role:timestamp`/`toolResult:<id>` 键做 upsert。只有已挂载的视图会保留 agent id，所以一个会话即使 spawn 很多子代理，也不会堆积没人读的投影。剩下的历史读取是一次性播种（带次数上限的重试，刚 spawn 的子代理可能还没有文件），不是轮询。
- **子代理会话身份（`session.agents`/`agents.transcript`）**：子代理 transcript 有三个 id——文件名（`agents.*` RPC 寻址的 agent id）、`session` 头里的 id（`session.list` 行与 GUI 打开的会话 id）、`session_init.agent`（子代理定义名）。右栏名册改由父会话产物目录的磁盘行（`knownSessions` 的 subagent 行）派生，注册表只补实时 status/activity：一次性子代理跑完即 unregister，纯注册表口径会在用户回头看的时候刚好变空。行上带真实的子会话 id，主名是实例标签（`displayName`），agent 定义名放在 `agentName` 里当类型标签——定义名绝不作为标题，因为同一类型的多个 spawn 共用它。同时过滤 advisor 行以及被打开成主会话的 `Main-*` ref。`session_init` 携带整段 systemPrompt、`agent` 是最后一个字段（生产环境常 >100 KB），因此 agent 名走一次有界、按路径缓存的读取（`session/subagent-agent-name.ts`），而不是列表前缀；`agents.transcript` 在注册表没有 ref 时回退到 `<parentBase>/<agentId>.jsonl`（再按 header id 兜底），已结束子代理的转录因此仍可读。侧栏子会话行标注 agent 名，`agentCount` 按磁盘父子关系统计整份列表——`sessionId` 定向读取的父会话行仍报出子代理数而不是 0（顾问行不计入；`apps/desktop/test/session-list-scope.test.ts`）。

## 会话导入：身份、标题与工作区都取自源记录（2026-11-18）

导入选择器按工作区分组、逐行取名，两者都必须取自源代理自己的记录。会话目录的编码名（`--d--projects--`）是对路径的有损压缩，文件名也不是标题——用哪个都会让每一行看起来一样。

- **MusePi/OMP/Pi**（`sdk-compat-session-store.ts`）：第一条 `type:"session"` 行带 `cwd`；标题在定宽 `type:"title"` 槽里（`updateSessionTitle` 只重写该槽，所以会话头是一份陈旧快照）。只有在头里没有 cwd 时才用 slug，而且只作为显示名，绝不当作可打开的目录。MusePi 自己不在可导入来源内：它扫描的正是运行中应用已在列举的会话目录，复制出来只会和原会话并排。
- **Kimi Code**（`kimi-session-store.ts`）：一个会话是 `<sessions>/<workspace>/session_<id>/`，id 就是那个文件夹名（`main` 是 agent 目录，会重复）。`state.json` 带 `title`、`titleKind`、`isCustomTitle`、`cwd`。消息多嵌套一层（`message.message.{role,content}`），工具调用以 `toolCalls[].arguments` 的 JSON 出现，结果用 `toolCallId` 配对。同级的 `agents/agent-N` 是这一个会话的子代理而不是独立会话：它们的消息计入父会话，`subagent.spawned`（类型、描述、父级）提供标记，因此一个文件夹在列表里仍是一行。子代理的事件与主 agent 不同——是 `context.append_message` 加单层 `message`，而不是 `agent.message.appended`——所以子代理的 wire 需要自己的读取器。
- **Claude**（`claude-session-store.ts`）：标题是转写末尾的一条 `custom-title`/`ai-title` 记录，所以列表只读 32KB 尾部窗口而不是整篇转写；尾部缺失或被截断时该行只是没有标题。
- **CodeBuddy Code**（`codebuddy-session-store.ts`）、**WorkBuddy**（`workbuddy-session-store.ts`）与 **DeepSeek Harness**（`dsh-session-store.ts`）：各自读自己的会话存储。CodeBuddy 的一条用户消息里除了真正输入的文字，还有 CLI 写进去的斜杠命令回显与注入的运行时上下文，这些会被过滤掉；一个只有命令回显的会话是没有提问的，而不是一串编造出来的用户发言。DSH 的会话文件在写入过程中以半截压缩帧结尾，因此只读已写完的帧，截断的尾部不会让整篇失败。
- **Grok**（`grok-session-store.ts`）：`<home>/sessions/<cwd>/<session id>/` 下的 `summary.json`（id、cwd、`generated_title`、`session_kind`）与 `updates.jsonl` 并排。用户提示词是一串 `user_message_chunk`，必须合并成一条；`session_kind` 以 `subagent` 开头的属于它的父会话，不单独列出。
- **OpenCode**（`opencode-session-store.ts`）：2.x 把三张表都改了名（`session_v2`/`session_message`/`session_part`），所以每个库先解析一次 schema；Windows 候选路径补上 XDG 数据根。2.x 的 user 行把提示词放在 `text`，assistant 行放在 `content[{type:"reasoning"|"text"}]`，`idle`、`error` 这类流水行跳过。
- **Windows 扩展长度路径**：Codex 把线程的 cwd 记成 `\\?\D:\...` 写进 state 库，而同一会话的 rollout 文件里是干净路径，所以导出的每条路径都先剥掉该前缀再比较（`stripWindowsExtendedLengthPathPrefix`）。
- **参考根目录**：Codex 会话的有序参考根来自 `projects`/`project_roots` 两张表，落到会话的 `additionalDirectories`；登记成用户主目录或文件系统根的会被丢弃而不是带进来。为何不把源的信任标记搬过来，见 ADR 0003。
- **品牌图标样式**（`lib/brand-icon-style.ts`）：全局偏好 `musepi-gui-brand-icons`（默认 `mono`/可选 `color`），带变更事件与 React hook；外观开关、导入来源图标与模型品牌图标共用它。缺少彩色变体的品牌回退到单色，绝不留空图标。

- **来源清单**（`foreign-session-source-ids.ts` + `foreign-session-sources.ts`）：来源 id 放在一个常量列表里，运行期清单把每个 id 与它的显示名、store 工厂配在一起，选择器、CLI 与 daemon 都读这份清单，而不是各自留一个 switch。清单里少了某个 id、或者多了某个条目，类型检查会报错；来源没有标志，GUI 的类型检查也会报错。每个来源渲染自己的 `@lobehub/icons` 标志——OMP 与 Pi 共用 pi.dev 的 Pi 标志，WorkBuddy 用 6.16 新增的自有标志。所有来源统一用 Mono 变体，跟随主题色。图标库当前为 6.16。

## 启动剖析：量什么，数字怎么看（2026-11-16）

三个开关覆盖整条启动链，默认都不产生输出：

- `MUSEPI_STARTUP_PERF=1` —— Electron 主进程经 `markStartup` 输出 `[startup-performance] <阶段> +<ms>`（`app.ready`、`window.created`、`renderer.dom-ready`、`renderer.loaded`），渲染端通过 `startup-mark` IPC 转发自己的标记（`boot.start`、`daemon.probed`、`daemon.spawned`、`daemon.connected`、`version.gate`、`boot.done`）。daemon 的 `serve` 输出 `[serve] run.start|parsed|daemon.started`，计时从进程启动开始——第一个标记就是调用方平时看不到的模块加载成本。
- `MUSEPI_EXTENSIONS_PROFILE=1` —— `extensions.list` 打印 `extensions.list phases`：`marks`（各阶段耗时）、`collects`（各收集器并发行墙钟耗时）、编译器/加载器 `cache` 计数（编译、合流、命中、未命中、峰值）、`delivery`（`inline`/`url`）与 `light`（`components:false` 轻量轮询也会记录）；`extensions.nav` 打印 `modules`、`destinations`、`slotKeys`。
- `[daemon] bound on :<port> in <ms>` —— `daemon.cjs` 每次 spawn 都会打印。

开发树在 Windows 上的参考值（构建期构件落地之后）：daemon **约 4.2s 模块加载 + 约 0.6s 装配**（打包可执行文件不付逐文件源码解析的代价），`window.created` **1.0–1.3s**，首次 `extensions.list` **约 0.5s** 且编译数为 0，热机 `boot.done` **约 4.3s**。单次测量当噪声看：同一份构建在同一台机器上出现过 4s 与 34s，取决于残留 daemon 与文件缓存状态，连续三次一致才算结论。

### 扩展贡献加载与缓存

`extensions.list` 在两道共享闸门下并发运行七个贡献收集器（`EXTENSION_LOAD_CONCURRENCY = 6` 个模块图加载、`EXTENSION_BUILD_CONCURRENCY = 4` 个 `Bun.build` 编译）；在途合流保持 load-once 与编译去重。

编译产物与工作区加载期声明（`getExtensionArtifactCacheDir()`、`decl-*.json`）落盘缓存，按 entry 的 mtime/size、工作区源码戳（现覆盖 `apps/*`、`packages/*` 及嵌套 `packages/client/*` 包根，排除文档与测试）、Bun 版本、宿主模块契约与 `cwd` 校验。声明 widget、工作区外已安装、此前加载失败的 entry 仍走真实加载路径。构建清单同时记录 `markdownBlocks` 与无 UI 插件的显式空声明/表面行，预构建覆盖的条目跳过模块加载；`components:false` 在 import 编译器或任何收集器之前直接返回。

某个阶段看起来慢时，先查下面两种模式——它们都在这里吃到过秒级代价：对**陈旧发现文件**的等待（记录着端口却没人监听，应立即判负而不是重试），以及**上限过长**的能力探测（超时本身变成了启动的等待）。构件原点、兼容渲染端原点、daemon 端口都属于第一种。

## 工具卡 keyed 槽位与状态反馈

- **一个槽位**：`tool.call.toolview` 是 wire 工具名 → 渲染器的 keyed 槽位（dsh 同构），由 `client-core/src/tool-render/registry.ts` 持有。内建视图以 owner 0 占位；扩展的 `registerToolView` 经 `registerExternalToolRenderers` 批量占用同一组键，释放后按注册栈回到最新的存活注册或内建视图——乱序释放不会复活旧视图，也不存在第二条分派路径。`ToolView` 每次只查这张表，未知工具回落到 generic。
- **状态读数**：`ToolView` 头部尾端渲染 `.tv-meta`：运行中为「运行中 · 耗时」（`startedAt` 来自 `ActiveTool.startedAt`，1s 定时器只在运行时存在），失败为红色「失败」，`interrupted` 为「已中断」；成功不加文字，交给绿色状态点与结果体。`ToolCard` 把消息时间戳与 `startedAt` 下传，进展行与工具卡共用同一条时间来源。
- **进展行**：`notify_user` 不进入工具卡，渲染为 `.tr-progress-update`：箭头 + 标题 + 右对齐 `<time>`；运行中默认展开、完成后默认折叠，body 始终挂载（`--h` 高度动画），展开不会重挂 Markdown 或丢滚动位置。

### 工具卡视觉语言与资料库交付卡（W487）

- **通用卡面**：`tool-render.css` 用 `.tv-card` 规则统一承载新卡片语言：UI sans `--tv-font`（13px；`--tv-mono` 只留给 `tv-pre`、命令、路径与代码）、`--tv-card-bg`/`--tv-card-border`/`--tv-card-shadow`、`--radius-xl` 圆角、34px `.tv-head`、15px 图标、13px `.tv-name`/`.tv-sum`、胶囊 `.tv-meta` 与 `.tv-badge`。`.tv-body` 不再有 `border-top`：内容由 `left: 14px` 的 2px `::before` 竖线 rail 承接，`padding: 2px 12px 12px 27px`；`.tv-body--closed` 清零内边距并淡出 rail。运行中的 `.tr-stream` 从 `transcript.css` 移入 `.tv-card > .tr-stream`；卡片底色沿用 `.tr-body > .tv-card` raised 背景。
- **资料库卡**：`libraryRenderer` 以 `Card: Body` + `static: true` 注册；`ToolView` 对 static 卡在折叠壳之前直接返回，因此不渲染 `.tv-head`、`.tv-chev`、`.tv-body` 或 `aria-expanded`。`library` 仍在 `ARTIFACT_TOOLS`/`artifactRowSet`，折叠回合后保留该行（`round-collapse.test.ts` 覆盖）。卡片为 `.tv-card.tv-card--library`（16px）：可选预览（`details.preview`，限 `html`/`deck-html`/`markdown`、≤80 KiB）经 `AppDocumentView` 渲染在惰性、`aria-hidden`、16:10 框内；无有效节选时显示图标封面 `.tv-library-cover`，不伪造页面。下方是 15px 标题、版本/状态胶囊与主按钮 `.tv-library-open`；目录（`list`）、移除、错误与回退态都是完整卡，保留原有 `.tv-library-*` 类与 `musepi-open-library` 跳转。
- **预览数据**：`LibraryTool`（coding-agent）为 `save`/`update`/`pin`/`rename` 结果附带 `preview`：`LibraryService.read` 读 `pinnedRev ?? rev`，仅可视渲染器，截断、源码型或超 64 KiB 跳过；预览失败不影响工具。`app` 形状不变。
- **证据**：`library-tool-card.test.tsx`、`tool-view.test.tsx`、`round-collapse.test.ts` 与 `w487-tool-cards.tsx` 探针。

## Bot 右面板与设置页后续（W457）

- **液态玻璃卡堆托盘**：实时 toast 卡堆的两层托盘、通知中心折叠堆的两层托盘与移动端 `Toasts` 的托盘都加上共享 `gui-liquid-glass` 类（`ActionToast.tsx`、`NotificationFeed.tsx`、`Toasts.tsx`）。`gui-widgets.css`/`shell.css` 只保留内缩圆角底（移动端圆角顶）几何、`overflow: hidden`、经 `--glass-pane-shadow` 收紧的底部投影与无方形裁剪；共享运行时 warp + frost 提供底色、模糊与高光边带，并由托盘的圆角轮廓裁剪。`w456-toast-stack.tsx` 断言 warp/frost、模糊、边带、继承圆角、隐藏溢出与左右内缩（16/22，宽差 −32/−44），全宽或扁平托盘会失败。
- **banner 与空态**：通用页 banner 左侧换成共享 `BrandOrb` 带耳机小球 SVG（`@musepi/client-ui-brand/BrandOrb`，桌面 package 声明该 workspace 依赖），不再用 π 方块。`BotLaneLanding` 去掉装饰性、不可自定义的 bot 头像圆框，只保留真正可选的 bot 形象。
- **右面板布局与内联编辑**：`.bm-row-go` 固定 16px 盒子（无固有尺寸的 sprite 图标曾渲染成 306px，撑宽电脑行）。主页横向滚动条根因是全局 `button[title]:has(svg)` tooltip 伪元素从右上角设置齿轮伸出面板右缘；`.bm-head-gear[title]::after` 改为右缘对齐收在面板内（不用 `overflow-x: hidden` 掩盖）。hero 名称/标签编辑使用带隐藏 sizer 的绝对定位输入框，继承只读文本的字体、行高、居中与盒子；进入子页（`page.id !== "home"` 或电脑页打开）隐藏 hero 与详情/资料库 tabs，返回恢复。
- **设置控件与电脑入口**：`BotManagePages` 设置页改用 `gui-input`/`gui-textarea`、`GuiSelect`（代码模式）、`Segmented`（人格）、`Switch`（置顶/隐藏；唯一 Switch 原语移入 `ui-primitives`，`ui-settings-form` 导出保留为兼容 shim），W458 的多目录工作区选择器保持不变；peer sheet 增加 `.bm-sheet` 作用域的 token 映射，因为移动端不加载桌面 gui 样式。`BotComputerPane` 只保留浏览器与文件入口，数据仍可从全窗标签条到达。hero 形象编辑改为悬停/聚焦显示的铅笔按钮（`data-bot-look-edit`），点头像仍作为指针快捷方式。
- **提示、空态与瓷砖**：可见 bot 名称/活动上的冗余 `title` 已移除（列表 tile、tile 行、群聊行、hero、内联身份文本、agent-info 名称/会话标题、DM 胶囊名称、名称可见时的群聊胶囊）；纯图标按钮保留 tooltip。置顶 tile 在名字下渲染角色胶囊（`gui-agent-role-tag gui-bot-tile-role`，`data-bot-tile-role`），无角色时不渲染。契约：`w457-ui-followups.test.tsx`、`settings-general-page.test.tsx`、`action-toast.test.ts`、`toasts.test.tsx`、`notification-sheet-geometry.test.ts`；探针 `w457-ui-followups.tsx`、`w457-bot-look-hover.tsx`、`w456-toast-stack.tsx`、`w456-settings-pages.tsx`、`notification-deck.tsx`、`notification-center.tsx`。

## 记忆状态 banner、活动思考组与轨迹对话框（W466）

- **记忆状态 banner**：`plugins/memory/page.tsx` 把实时 `MemoryMaintenance` 移到记忆 tab 顶部（后端 schema 与工作区浏览器之上），渲染为 `gui-memory-banner` 头部卡片（`data-memory-banner`）：brain 图标块、后端名 + 运行/只读/插件胶囊、单行说明、紧凑 `.gui-memory-metric` 数字（摘要字节、项目/跨项目经验、工作/情景/三元组计数、召回/记忆库）与 `.gui-memory-banner-meta`（最近记忆/召回、作用域、数据库），以及完整维护工具条（主操作「立即整合」、查看说明/统计/诊断、危险清空）。旧的独立 `.gui-memory-status-grid` 表格与重复的后端页头已删除；loading/error/output 状态保留。窄列下 schema 行自动堆叠，选择控件不再把中文标签挤成竖排。契约：`memory-banner.test.tsx`；探针 `w466-memory-banner.tsx`（桌面 + 390px）。
- **思考组**：`Transcript.tsx` 按用户轮次收集各模型轮的 reasoning blocks（`transcript-content.tsx` 的 `ThinkingGroupData`/`ThinkingGroup`，锚定在首个含思考的 entry）。超过一条非空思考的轮次在活动头之后（或运行中平铺轮次的首个思考 entry 处）渲染一个默认收起的紧凑折叠行 `思考过程 ×N · 总耗时`；原消息里的 `thinking`/`redactedThinking` 部分由 `AssistantBody.suppressThinking` 隐藏。单条思考保持原 `ThinkingBlock` 生命周期。展开后在同一个有上限的滚动区列出全部思考（序号 + 耗时）；运行中在同款组头显示「思考中」。活动折叠头的失败计数改为带 `CircleAlert` + 文字 + 底色的危险胶囊，并保留「查看轨迹」入口。契约：`thinking-group.test.tsx`、`thinking-block.test.tsx`；探针 `w466-activity.tsx`（收起、展开、运行中；桌面 + 390px）。
- **轨迹对话框**：`TurnTracePanel.tsx` 改为正式对话框内容：头部（图标、可见「本轮轨迹」标题、进行中胶囊、由 `ChatView` 接线的关闭按钮）、6 格统计条（时长/花费/输入·输出/AI 步骤/工具调用/错误，错误格带图标与危险色）、以及一个可聚焦的有界内部滚动区（`tr-trace-scroll`，`role=region`，`tabIndex=0`）承载拆分条/图例、分组轮次/子步与脚注。`useScrollShadow` 驱动上下 mask 淡出（`data-top-scroll`/`data-bottom-scroll`）；行层级/对齐重排，失败行带危险底色 + 边条 + 文字/图标，运行中调用带「进行中」胶囊。`DialogFrame`/`.gui-dialog--turn-trace` 提供固定响应式外壳（桌面 720×min(82vh,760px)，手机全宽）。契约：`turn-trace-panel.test.tsx`；探针 `turn-trace-dialog.tsx`（短轨迹 + 长轨迹滚动中段；桌面 + 390px，明暗双主题）。

## 失败回合的错误详情（W483）

`TurnErrorBody` 始终渲染 `general.turnInterruptedMessage`/`general.turnFailedMessage`；共享 `Disclosure` 收着 `INTERRUPTED`/`ERROR` 与有界滚动区里的原文，并提供 `copyToClipboard` 反馈。契约：`error-notice.test.tsx`、探针 `w483-error-notice.tsx`。
## 资料库页与共享查看器（W473/W474/W476）

- **数据与页面**：`@musepi/library` 提供类型；`library-api.ts` 复用 client-core 辅助并补 `libraryList`。`LibraryPage` 保留 artifacts 槽位与右面板，左栏标签 `tools.library`；`library.list` 驱动本地过滤、counts 与 160ms 搜索；`app.tsx` 接 `musepi-open-library`/`musepi-open-app` 跳转与 `board:` 派发；样式在 `styles/gui-library.css`。
- **共享查看器**：`LibraryDetail`、`LibraryItemCard` 与 `app-install.ts` 负责读取、钉选版本、打开窗口/安装/桌面/重命名/更新/删除与保存为应用；正文经 `AppDocumentView` 渲染，W477 复用。

