---
layout: default
title: 移动端设计规范
status: living
summary: Capacitor 移动壳与共享客户端移动入口的信息架构、交互、视觉和原生集成契约。
scope:
  - apps/mobile
  - packages/client-core
lang: zh-CN
---

# MusePi 移动端设计规范（Mobile Companion）

> **状态（2026-08-31 核对）**：壳已构建（`apps/mobile` Capacitor Android + peer-client（现 `packages/client-core`）移动入口，CI mobile job 活跃；托盘/会话导入/usage/win32 玻璃均已在）。2026-08-31 完成移动端交互专项核对并修复 6 项缺陷（见 §12）：返回键层栈完整化（back-stack 统一调度）、SessionsSheet 常挂载退场动画、ask 多选 pending 语义、连接成功后才记录/写 hash、≤520px 面板折叠。
>
> 2026-08-24 定稿。范围：`apps/mobile`（Capacitor Android 壳）+ `packages/client-core` 的
> `mobile.html` / `mobile.tsx` / `mobile.css` 移动入口。桌面 web（`index.html`）与本规范无关。
> 参考：openchamber `apps/mobile`（HANDOFF.md + `apps/MobileApp.tsx`）、musepi GUI 设计语言
> （`docs/gui/design.md`）、高星移动端设计惯例（Linear / Obsidian / Arc / Material3 / iOS HIG）。
> 结构：产品定位 → 信息架构 → 屏幕规格 → 组件与交互 → 视觉与动效 → 原生集成 → 无障碍 → 性能 → 验收 → 路线图。

## 1. 产品定位与设计原则

MusePi 移动端是 **桌面 agent 的"随身遥控器"**，不是桌面客户端的缩小版。用户在手机上做的事：
看桌面 agent 正在做什么、被询问时快速回应、会话结束后收通知回来继续。双手被占用的场景（手机放
支架上、单手拇指操作）占比高，因此一切交互围绕 **拇指可达 + 内容可读** 设计。

设计原则（按优先级）：

1. **内容优先** — 手机屏幕的首要价值是"看见 agent 的工作现场"（transcript / workspace 状态）。
   所有 chrome（header 按钮、面板入口）必须可折叠、可隐藏，不抢占内容空间。
2. **拇指可达** — 主要操作（发送、停止、返回）放屏幕下半区；上半区只放只读信息与次要入口。
   触控目标 ≥ 44×44 CSS px（iOS HIG 44pt / Material3 48dp 的下限取 CSS px）。
3. **一次一跳** — 任何操作最多一次导航到达；不存在超过两层的页面栈（例外：设置类全屏面，见 §3）。
4. **断线韧性** — LAN 场景 Wi-Fi 切换/daemon 重启常见。连接层必须自动重连（已有 phase 状态机），
   UI 必须明确表达 `connecting / waiting / reconnecting / ended` 四种非 live 状态，且任一状态可一键恢复。
5. **原生质感** — 壳层（键盘、状态栏、安全区、返回键、通知）走 Capacitor 原生能力；内容层复用
   musepi web 设计 token（oklch 深紫表面 + 祖母绿 accent + 弹簧动效），不引入第二套视觉语言。
6. **节能** — 移动端是观察者，不是轮询器。所有订阅走 peer 协议帧（16ms 批量合并），后台不做
   定时轮询；通知由事件驱动，非前台时由原生通知呈现。

与桌面 GUI（`gui/design.md`）的关系：同一 token 体系（`tokens.css`）、同一 i18n 契约、同一弹簧动效
语言；差异只在 **布局适配**（单栏 vs 多栏）与 **原生集成面**（Capacitor 插件）。

## 2. 参考基准（设计来源）

### 2.1 openchamber 移动端（primary parity）

| 模式 | openchamber 做法 | musepi 对应/取舍 |
|---|---|---|
| 壳层 | Capacitor 包 web 构建；`mobile.html → index.html` 免运行时重定向 | ✅ 同款（`prepare-web-assets.mjs`） |
| 键盘 | `resize: "none"` + CSS inset 变量驱动（非原生 adjustResize 动画滞后） | ✅ 同款（`--mp-keyboard-inset`） |
| 状态栏 | overlay + safe-area inset + 主题色 | ✅ 同款（`setupImmersiveSystemBars`） |
| 首帧主题 | 阻塞脚本预置 `color-scheme` + 背景色，杜绝白闪 | ✅ 同款（`mobile.html` 内联脚本） |
| 会话切换 | 手机：底部 sheet；平板：常驻左侧栏；SIZE 类而非设备检测 | ✅ 底部 sheet（§11.1 `SessionsSheet`，header 标题触发）|
| 工作区抽屉 | 右缘滑动 → 抽屉（Changes/Files/Terminal/Notes/MCP 多 tab） | ⏳ 现状：header 面板按钮 → 全屏 panel；P3 抽屉化（§10）|
| 返回键 | 分层关闭：plan → surface → drawer → chat | ✅ 已实现（capacitor.ts setupAndroidBackHandler + app.tsx onBack 分层） |
| 推送 | APNs/FCM + relay + presence 抑制 | ⏳ 本架构无云端：本地通知（§6.4） |
| 深链 | `openchamber://` 意图词汇表（通知/小组件/Control Center 复用） | ✅ 原生 `musepi://` 深链（§11.3）+ 通知点击跳会话 |
| QR 配对 | mlkit 捆绑 barcode 模型离线扫描 | ⚠️ 改用手写实现：`getUserMedia` + `jsQR`（纯 JS 解码，`QrScanner.tsx`）。mlkit 需要 Google Play Services barcode 模块，在卓易通 / 鸿蒙兼容层与无 GMS 设备上不可用，故不采用 |
| 安全存储 | `@aparajita/capacitor-secure-storage` 存连接 token | ✅ 同款（`secure-store.ts`） |

### 2.2 高星项目移动端惯例（采纳项）

- **Linear mobile** — 底部 sheet 承担导航（会话/工作区），全屏面只保留"设置"类；我们的面板（board/
  scheduled/files）在手机上应保持全屏但可从 header 一键往返（现状已符合），P3 迁移到抽屉。
- **Obsidian mobile** — 安全区纪律：`env(safe-area-inset-*)` 必须兜底 + 旧 WebView 固定值降级
  （已实现 `setupSafeAreaFallback`）；内容滚动容器 `overscroll-behavior: contain` 防滚动链
  （已实现）；`-webkit-overflow-scrolling: touch` 惯性滚动（已实现）。
- **Arc / 手势优先** — 边缘滑动返回、下拉刷新属于"锦上添花"，必须有且仅有一种显式等价操作
  （back 按钮 / 重连按钮）。手势永远不承载唯一入口。
- **Material3 / iOS HIG** — 触控目标 44px、输入框 ≥16px 防 iOS 聚焦缩放、IME 合成期不误触发送
  （`shouldSubmitOnEnter` + composition guard 已实现）、系统返回键与 UI 层栈一致。

### 2.3 musepi 客户端设计语言（继承，不复制）

- token：`--bg / --bg-raised / --accent(emerald) / --ring(cyan)` 等 oklch 体系，`--spring*` 弹簧曲线；
- 交互：accent 仅存在于语义强调，表面中性暖暗色（openchamber/zcode 式）；hover 态在触屏上不承担
  功能（触屏无 hover，`tr-actions` 的 hover 显示需移动端常显或点按替代 —— §5.4）；
- i18n 契约：`TranslationKey = keyof typeof zhCN`，新增文案必须进 zh-CN 与 en-US（en 即 key 直通）。

## 3. 信息架构与导航模型

### 3.1 屏幕地图

```
Connect（远程工作区入口）               ← 未连接 / 断开电脑
  ├─ 品牌与主标题 / 外观与语言
  ├─ 已保存的电脑（点按直连 / 删除）
  └─ 连接另一台电脑
      ├─ 扫描桌面二维码（原生壳主按钮）
      ├─ 配对码 + 地址（次级折叠表单）
      └─ 远程访问链接（次级折叠表单）
      │
      ▼ connect
Draft（多会话手机的默认新会话草稿）     ← 不提前创建 host 会话
  ├─ 简洁问候与静态输入引导
  ├─ 三条建议（点按只填草稿，不直接发送）
  └─ Composer：输入 / 附件 / 发送
      │
      ▼ 首次发送：创建 → 选择 → 等待 live 快照 → prompt
Session（已有会话或已水合的新会话）
  ├─ Header：返回 / 标题（打开会话 Sheet）/ 核心动作
  ├─ Transcript：消息流 + 工具卡片 + 图片 + mermaid + 附件
  └─ Composer：输入 / 发送 / 停止 / queued 计数；ask 模式（select/editor）

SessionsSheet（标题触发）
  ├─ 会话列表（空列表也可打开）
  └─ 固定底部：新会话 / 管理电脑 / 设置

Settings（独立全屏页）
  ├─ 外观与语言 / 电脑管理 / 语音
  └─ 断开当前电脑

桌面 web 保留 Workspace 目录；不采用手机草稿导航。
覆盖层：AgentsRail · AgentDrawer · HostManager · PanelMenu · Toasts · Banners。
```

### 3.2 层叠模型（z-order + back 层栈，从底到顶）

```
0   sh-app（header + main + composer 常驻骨架）
1   sh-main 内：draft/workspace / 面板或设置 / transcript（互斥三态）
2   sh-rail + backdrop（agents 抽屉，<840px 绝对定位覆盖）
3   ag-drawer + backdrop（agent 详情，全屏宽 min(440px, 92vw)）
4   sh-ended / sh-banner（连接态横幅，常驻可感知）
5   sh-toasts（瞬时，4 条封顶）
```

**模态覆盖层**（覆盖于 transcript 之上，同一时刻最多一层叠加，但 drawer 可叠于 rail 上）。

**返回键（Android）层栈优先级**（由 `lib/back-stack.ts` 统一调度，`dispatchBack()` 从高到低尝试，第一个消费的停止）：

| 优先级 | 层 | 说明 |
|---|---|---|
| 100 | AgentDrawer | 最顶层，agent 详情 |
| 95 | QrScanner | 扫码全屏覆盖（ConnectScreen） |
| 90 | SessionsSheet | 会话切换底部 sheet |
| 85 | HostManager | 电脑管理底部玻璃 Sheet |
| 84 | PanelMenu（窄屏） | `<840px`（`layout !== "wide"`）折叠面板底部浮层 |
| 80 | AgentsRail | 子代理抽屉 |
| 60 | 面板或设置 | 全屏页面返回当前草稿或会话 |
| 40 | 会话返回 | 手机：会话 → 新草稿；桌面 web：会话 → 工作区目录 |

规则：
- 同一时刻最多一层"模态覆盖"（rail / drawer / 面板三选一互斥，但 drawer 可叠于 rail 上）；
- 返回键按优先级从高到低处理，一次按压只关闭最上层，绝不关闭两层；
- 手机上的“新会话”和“返回”只清空焦点，不调用 `session.create`；只有首次发送才创建会话。

### 3.3 自适应规则（SIZE 类，非设备检测）

共享 `responsive-shell.ts` 的 `ShellLayout` 是整体布局的唯一断点来源，原生壳与远程浏览器共用，不读取 UA：

| 布局 | 判定 | 行为 |
|---|---|---|
| compact | 宽度 `<600px`；或高度 `<480px` 且宽度 `<1024px` | 手机及短横屏：单列、覆盖式 rail、两段式 Composer |
| medium | 不满足 compact，且宽度 `600–839px` | 折叠屏展开／小平板：内容仍有充足宽度，rail 保持覆盖，避免压缩 transcript |
| wide | 不满足 compact，且宽度 `≥840px` | 平板／远程网页：agents rail 可常驻，完整 Composer 控制区 |

`--safe-top/--safe-bottom/--mp-keyboard-inset` 由 JS/插件注入（§6.1）。运行中折叠、展开或旋转会重新计算 SIZE 类。640／520／420px 仅保留局部排版精修，不再充当整体布局断点。桌面 web 的 Workspace 目录行为不随手机草稿导航改变。

#### 呈现面 vs 原生能力（`lib/surface.ts`）

「是不是手机」和「外面有没有原生壳」是两个问题，合并成一个布尔会同时错两个方向：手机浏览器被当成桌面（丢掉底部目的地、草稿流、会话 Sheet 的三个入口），而窄窗口的桌面浏览器被当成手机（丢掉工作区目录）。三者分工如下，改判定前先读这一节：

| 函数 | 回答的问题 | 使用方 |
|---|---|---|
| `isMobileSurface()` | 是否该用手机信息架构 | 呈现层：底部目的地、空态、草稿流、场景 morph、断线横幅归属、紧凑导航、会话 Sheet 底栏、Composer 提示 |
| `isMobileShell()` | 外面是否有原生外壳 | 原生能力：深链暂存与监听、本地通知、前台清角标、徽标 |
| `hasNativeKeyboard()` | 谁负责键盘 inset | 只有原生壳（`resize:'none'` + 上报 IME 高度）写 `--mp-keyboard-inset`；浏览器靠视觉视口收缩，两边都写会抬高一整个键盘 |

`isMobileSurface()` = 原生壳 **或**（主指针为 `coarse` 且视口 `<840px`）。触屏用 `(hover: none) and (pointer: coarse)` 媒体查询判定，仍不读 UA；带触控板的平板与触屏笔记本报 `fine`，因此留在多栏布局——那里的 rail 已经承载了全部目的地，再叠一条浮动底栏只会压住正文。

React 侧用 `useMobileSurface()` 取同一判定，折叠、旋转、改窗口、接上外接键盘都会重算并重新渲染。

相机扫码不在此列：`getUserMedia` 是 Web 能力，入口按 `canScanQr()`（安全上下文 + `navigator.mediaDevices.getUserMedia`）显隐，不按外壳显隐——手机浏览器能扫码，拒绝权限的壳仍显示入口并由扫码层报错指向配对码。

## 4. 屏幕规格

### 4.1 Connect（远程工作区入口）

目标：**3 秒内到达最近会话**。层级：品牌与任务导向的大标题 → 已保存电脑（一键）→ 扫描桌面二维码（新连接主按钮）→ 配对码／远程访问链接（次级折叠表单）。

- 页面：手机使用开放布局，不用一整块技术表单卡包住所有内容；保留低对比度点阵与 accent 洗光，装饰不得干扰文字；
- 头部：品牌 lockup + 主题/accent/语言切换（与桌面一致，`--order` 语义化排序）；
- 已保存电脑：列表显示电脑名称、地址、电脑图标和进入箭头；元数据与凭证分离，原生壳的新房间凭证只写 OS 安全存储，浏览器使用 localStorage；删除即 `✕`，无需确认（可随时重连恢复）；**仅成功连接（welcome 帧到达后）才记录**，失败/超时不记录；
- 新连接：原生扫码使用 accent 主按钮（`getUserMedia` + jsQR 纯 JS 解码，无插件）；配对码与链接使用次级折叠表单，`useCollapseHeight` 保持挂载可动画（`aria-expanded` 表达触发器状态，`aria-hidden + inert` 表达折叠态）；
- 配对流程：6 位码 + 电脑地址 → `pair.resolve`（6s 超时，友好错误文案）→ 记住地址（secure）。地址会先剥掉协议与路径、缺端口补 8301（`normalizePairHost`），粘贴 `http://192.168.1.7/` 也能用；桌面分享面板在码旁直接给出这台电脑的地址，码生成失败在面板内报错而不是发一个无法解析的码；
- 跳过态：`sh-connect-card--empty` 空态 + "connect to a computer" 返回引导；`SKIP_KEY` 持久化；
- 错误：`localError ?? error` 单行展示，`key={shown}` 触发重渲染动画。

验收：断网时打开配对码 → 6s 内出"cannot reach the computer — same Wi-Fi?"；QR 权限拒绝 →
"scan failed — use the pair code instead"；跳过态重启后仍跳过。

### 4.2 新会话草稿与桌面工作区

- 多会话手机连接后默认显示新会话草稿，不显示工作区卡片主页；问候与输入提示保持静态，建议最多三条且只填入输入框；可输入时使用手机短提示，不显示“等待会话”或被裁切的长提示；
- 顶栏标题打开 SessionsSheet。列表为空时仍显示固定的“新会话 / 管理电脑 / 设置”底部动作；会话行使用不透明表面，滑动露出的重命名和删除按钮不得透过行背景与文字重叠；列表上方提供会话搜索（按标题或 cwd，大小写不敏感，Escape 先清空搜索再关闭），打开时当前会话行自动滚入可视区；
- 从列表点选已有会话后进入 transcript；新会话按钮、header 返回和系统返回均只清除焦点并回到草稿，同时清除旧会话的消息、流式状态、工具、进度、UI 请求和审批，旧 transcript 不得留在草稿下；
- 首次发送必须依次完成 `session.create`、选择新会话、等待该会话的 `live` 快照，再发送 prompt，防止首条消息落入主机先前会话；创建后或水合期间收到的普通 workspace 目录刷新只更新目录，不得清除焦点或审批，重连才回到草稿；
- 创建或水合失败时不发送 prompt，保留文字与图片草稿并显示错误；发送期间禁止重复提交，只有成功后才清空草稿；
- 设置是独立页面，不显示会话 Sheet 的标题下拉；电脑管理保留完整电脑名称，并使用设置语义文案。触摸点按后不得因随后的焦点事件重新弹出滞留 tooltip，长按提示保持不变；
- 桌面 web 保留 Workspace：项目分组侧栏、会话卡片网格、点卡片聚焦、返回目录，行为不因手机草稿改变。

### 4.3 Session（会话）

#### Header（移动端收敛）

桌面 header 的元素在 `<840px`（即 `ShellLayout !== "wide"`）的取舍矩阵：

| 元素 | compact（<600px 或短横屏） | medium（600–839px） | 理由 |
|---|---|---|---|
| 返回（面板/设置/会话） | ✅ 常显 | ✅ | 导航必需 |
| 标题 + cwd | 标题 ✅ / cwd ❌ | 标题 ✅ / cwd ❌ | cwd 冗余（`.sh-cwd` 在 <840px 隐藏） |
| read-only / model / thinking chips | read-only ✅ / 其余 ❌ | 同左 | 只读有专门提示 |
| context gauge | ❌ | ❌ | 顶栏只保留核心动作 |
| avatars | ❌ | ❌ | 参与者列表在设置页/会话 Sheet 里 |
| 连接状态 dot | ✅ | ✅ | 常驻存活指示（§6.2 心跳）；banner 只在连接中/断线时出现 |
| 面板按钮 | 折叠为 1 个"面板"菜单 | 同左 | 保留功能入口并控制溢出 |
| 设置 | 面板菜单最后一项 | 同左 | **单会话主机（`sessions === null`）没有会话 Sheet，这是唯一入口** |
| 新会话 | ✅ | ✅ | 高频核心动作，只清空焦点 |
| theme / accent / language | 设置页 | 设置页 | 顶栏不放装饰性控件 |
| 电脑管理 / 退出 | 设置页 | 设置页 | 避免顶栏拥挤 |

触控目标：`sh-btn-icon` ≤640px 时 `min-width/min-height: 44px`（§5.3）。

#### Transcript（移动端）

- 消息行：≤640px 转纵向 flex（`.tr-row` 现有规则），gutter 上移为行首小字；
- 用户消息图片走共享叠卡（craft-agents 式）；assistant 消息无图片块（wire 类型限制）；
- **hover-only 操作（`.tr-actions`）在触屏上不可达** → 移动端常显（opacity 1）或长按菜单；
  TTS 播放按钮（`.tr-action--speaking`）恒显，不受影响；
- 滚动：`.sh-transcript` 为滚动容器，`overscroll-behavior: contain` + 惯性滚动（已实现）；
- 时间戳锚定工作计时器（`use-working-now`）以 `message.timestamp` 为准，切会话不重置（已有约束）。

#### Composer（移动端）

- **compact 两段式**：收起态只保留「＋／textarea／语音或发送」；聚焦、附件或模型 Sheet、待发送文件、语音活动、多行文本会展开完整模型、思考等级与编辑控制。medium／wide 始终显示完整控制区；局部 ≤640px 规则只负责隐藏文字标签并保留 44px 图标热区；- **标签随消息侧（2026-11-15）**：≤640px 行是纵向 flex，角色名必须在自己的消息上方同侧——HOST 在右、AGENT 在左；不能沿用桌面端 28px 右侧窄栏的镜像规则（此前 HOST 落在左侧气泡之上、AGENT 落在右侧正文之上）；
- **消息工具栏只做幽灵图标（2026-11-15）**：触屏上四个动作保留 40px 热区，但去掉描边与填充胶囊；时间戳与图标同排，用户消息右对齐、助手消息左对齐；
- **顶栏去胶囊化（2026-11-15）**：标题 17px/600，右侧 44px 纯图标目标、19px 字形；子代理计数落在按钮内部的角标（带底色环），不再悬在胶囊外；- **一对一不需要角色标签（2026-11-16）**：只有两个具名参与者时，`电脑端/助手` 标签让位给气泡方向；空 gutter 同时撤掉它那一列（助手正文不再缩进 40px）。转发来的 collab 提问仍保留发送者徽标——那是「谁问的」，不是角色。
- **平板带 600–839（2026-11-16）**：不再直接套桌面布局——正文与输入区收在 760px 阅读列内，文件页恢复「树 180–240px + 预览」两栏，toast 抬到底栏之上。
- **置顶提问条只属于桌面（2026-11-15）**：带 Tab 栏的触屏壳不再渲染悬浮的“你在问什么”引用——它压在首行正文上，渐变带还会把那一行裁成半截；原消息仍在 transcript 里，没有信息损失；
- **计划任务用开关而不是圆点（2026-11-15）**：`● / ○` 读起来像状态点，删除叉常年红色喧宾夺主；现在是 44px 开关 + 静默垃圾桶（确认态才转红），Run history 用可旋转三角的展开行；
- **品牌逐字显形不得依赖定时器（2026-11-15）**：ArkWeb 在 Ability 启动窗口会节流 JS 定时器，`BlurText` 的逐字 interval 停住会让整段品牌名停在 opacity 0；显形改由 CSS animation-delay 驱动，触屏壳直接常显；


- **紧凑行的宽度优先级（2026-11-15）**：≤599px 时模型名必须先完整显示——把上下文环收进面板、思考等级只留大脑图标（`aria-label` 仍写明 "Thinking level: …"），模型名不再截成 "Claude H..."。模型名是每次发送前都要读的信息，等级可以点开再看；
- **编辑器连续性**：textarea 始终挂载，展开／收起和 Sheet 开关不得卸载它。compact 的模型与思考按钮在 pointer-down 阻止失焦默认行为，避免按钮在 click 前随控制区收起而消失；
- 键盘：`--mp-keyboard-inset` 垫底（§6.1），输入框 16px 防 iOS 聚焦缩放（已实现）；
- IME：Enter 提交必须经过 composition guard（已实现），中文输入法候选确认不触发发送；
- ask 模式：`select` 选项大按钮（≥44px）、`editor` 预填输入框 —— 是移动端"被询问时快速回应"
  的核心路径，选项按钮必须全宽可点；
- **ask 多选（checkbox）**：host 端是逐项 toggle 循环（每次 `ui-response` 切换一个选项，host 以
  新 reqId 重发带更新 `checkedIndices` 的请求，直到点 "Next →" 提交）。移动端点选项后 ask 卡
  **保持挂载**（`uiRequestPending` 期间选项禁用防双击），显示多选提示；host 重发同 title 请求
  时无缝替换选中态。单选（radio）点选项立即提交；
- queued 计数：`×N` 徽标（标签在 ≤640px 隐藏，数字保留）。

### 4.4 面板与独立设置

面板和设置均为移动端全屏页面，header 返回按钮回到进入前的草稿或会话；与 rail 互斥，页面内滚动与键盘处理同 transcript 契约。设置集中提供外观、语言、电脑管理、语音和断开连接，不挤占顶栏。P3 再把工作区功能迁入抽屉（§10）。

手机宽度下的两条硬约束（2026-11-15）：

- **面板菜单必须让出底栏**：≤599px 的底部浮层以 `--sh-tabbar-space` 抬高并压过底栏（z 70），否则最后一行（单会话主机唯一的 Settings 入口）会被悬浮 Tab 栏盖住且点不到；
- **文件页一次只显示一栏**：≤839px 时移除 `220px + 1fr` 双栏，列表占满宽度；打开文件后预览替换列表，并在头部用返回箭头回到列表。桌面/平板的主机视图仍保留双栏。目录用可旋转的 chevron、文件用类型图标，行内重命名/删除动作静默到 hover／键盘焦点，避免每行变成 2×2 的按钮格子。

### 4.5 覆盖层

- **HostManager**：≤520px 使用底部玻璃 Sheet，最大高度 `min(76dvh, 680px)`，列表内部滚动；宽屏继续使用液态玻璃对话框；
- **PanelMenu**：≤520px 使用底部玻璃浮层，保留四个面板入口与显式关闭；共享既有 back-stack 优先级；
- **AgentsRail**：compact／medium 为右侧绝对定位抽屉（280px / 85vw）+ backdrop；wide 才可常驻。子代理首次出现只在 wide 自动展开，其他布局必须由用户显式打开；
- **AgentDrawer**：`min(440px, 92vw)` 右滑入（`ag-drawer-in` 150ms）；含 agent 名/生命周期/进度；
- **Banners**：connecting/waiting/reconnecting 横幅 + ended 全屏卡片（Rejoin / New link）；
- **Toasts**：右上堆叠，info 4s / warning 8s / error 常驻可关，4 条封顶。

## 5. 组件与交互规范

### 5.1 手势清单

| 手势 | 行为 | 等价显式操作 | 状态 |
|---|---|---|---|
| 点按 | 全部分发 | — | ✅ |
| 返回（系统键） | 分层关闭（§3.2） | header 返回按钮 | 本次补 |
| 边缘滑动（左/右） | 会话/工作区抽屉 | header 按钮 | P3 |
| 下拉刷新 | 重连/重新拉快照 | Rejoin 按钮 | ✅（transcript 顶部下拉，桌面/鼠标不启用） |
| 长按 | （预留）复制/操作菜单 | 行内按钮 | P3 |

原则：手势从不承载唯一入口（Arc 惯例）。

### 5.2 按压反馈（press）

手机只有手指输入，hover 是 no-op，所以**按压是唯一能证明「这一下被接收了」的反馈**。

| 项 | 值 | 说明 |
|---|---|---|
| 缩放 | `scale(0.97)` | 松手回弹，**不越过 1.0**（越过会读成“弹了一下”，不是“按下去”） |
| 时长 | 200ms | 按下即到位，用 `cubic-bezier(0.22, 1, 0.36, 1)`；松手同一条曲线回弹 |
| 触觉 | 8ms | 与按压同帧触发，不叠加在点击后的动作触觉上 |
| 动效关闭 | 无变换 | `gui-motion-off` 或 `prefers-reduced-motion` 时 `transform: none` |
| 只动合成属性 | transform / background / opacity | 不碰 padding、margin、width——按压不得触发重排 |

**唯一实现**：`Pressable`（`components/shell/Pressable.tsx`）。新控件一律用它；`shell.css`
里逐条硬写 `:active { transform: scale(…) }` 是缺陷——历史上有 6 种缩放值（0.92/0.94/0.96/
0.97/0.98/0.99）散落在 34 条规则里，同一手势在不同控件上力度不同。

例外：`gui-seg-item` 这类分段控件的每一格不是独立目标（手指点的是整条 48px 轨道），按压
反馈画在轨道上，不画在格子上。

- **触点光源**：移动端在启动时挂载 `initPointerLightAutoBind()`（`lib/pointer-light-bus.ts`），`pointerdown` 即从手指坐标点亮命中的玻璃卡片与呼吸岛，`pointerup`/`pointercancel` 后 220ms 柔和消退；`Pressable` 同步写入 `--press-x`/`--press-y` 局部坐标供按压态微光消费，减少动效与 `.gui-motion-off` 下关闭。

### 5.3 触觉反馈（haptics）

统一通过 `hapticSemantic(kind)`（`lib/haptics.ts`）路由语义触觉：优先调用鸿蒙预设波形 `harmonyNative.haptic(kind)`，其次 Android Capacitor `MuseHaptics.trigger({ kind })`，最后降级到按语义区分的 `navigator.vibrate()` 脉冲/模式：

| 动作 | 语义类型 |
|---|---|
| 按压反馈（`Pressable`） | `tap` |
| 越过手势阈值（下拉刷新、拖拽关闭等） | `tick` |
| 切换选项 / 选中项 | `select` |
| 开关切换 | `toggle` |
| 确认操作 | `confirm` |
| 操作成功 / 连接成功 | `success` |
| 警告提示 | `warning` |
| 错误 / 失败 | `error` |
| 重触 / 物理撞击 | `impact` |

- **阈值触觉规则**：连续手势跨越提交或关闭阈值时统一使用 `createThresholdHaptic`（`lib/haptic-moments.ts`），默认滞回 `hysteresis = 8px`。仅在向上越过 `threshold` 那一帧触发一次 `tick`，回落至 `threshold - hysteresis` 以下才重新武装，手势开始/结束/取消时调用 `reset()`，防止手指停在阈值附近反复震动。
- **高危审批长按蓄力环**：`isHighRiskApproval()`（`lib/approval-risk.ts`）依据服务端 `review` 元数据（`high` / `critical` / `decision: "reject"`）判定高风险审批。`ApprovalCard` 与 `MobileAgentIsland` 共用 `HoldConfirmButton`（`components/shell/HoldConfirmButton.tsx`）：低中风险单击即确认；高危审批需按住 650ms 填满 SVG 蓄力环并经 `0.25 / 0.5 / 0.75` 分档 `tick` 触觉后触发 `confirm`，中途松手取消不执行；键盘/辅助技术（`detail === 0`）仍可直接激活。
- `prefers-reduced-motion` 或非原生壳 → 全部跳过。WebView 无权限 API，包 try/catch 静默。

### 5.4 触控目标与间距

- 移动端正文默认 15px，设置提供 13／15／17px 三档；输入框保持 16px，`caret-color` 跟随 accent；
- 图标按钮、选项按钮及触屏公式／Mermaid／表格操作均以 44px 为最小触控尺寸；紧凑视觉样式不缩小实际热区；
- 行距：消息行 ≥ 8px 垂直间距（已有），群组按钮间 ≥ 4px 缝隙防误触。

### 5.5 触屏无 hover 的处理

- `.tr-actions`（消息操作行）在 `(hover: none)` 设备上 `opacity: 1` 常显；
- 所有"hover 提示"信息必须同时有 `title` 属性（长按可读）；
- 卡片 hover 上浮（translateY）在触屏为 no-op，不承担功能。

## 6. 原生集成（Capacitor）

### 6.1 键盘（Keyboard）

- 配置：`resize: "none"` + `resizeOnFullScreen: true` + `autoBackdropColor: "dom"`（capacitor.config.ts）；
- 事件：`keyboardWillShow/Hide` 与 `keyboardDidShow/Hide` → `setKeyboardInset()`（两个壳共用的唯一写入点：Capacitor 在
  mobile.tsx，ArkTS 在 `__harmonyKeyboard`）；它写 `--mp-keyboard-inset` 并切 `sh-ime-open`。Android `Insets.insetsChanged` 携带的 `ime` 高度作为同一写入点的补充，覆盖 Will 事件高度滞后或旋转时漏发的情况；
- `sh-ime-open`：键盘占住底部时 tab bar 在 IME 后面，不能再为它留 `--sh-tabbar-space`，否则
  composer 与键盘之间出现一条死区；该状态类把 `.sh-app`/`.sh-connect`/`.sh-composer` 的底距
  收敛到键盘 inset 本身（safe-bottom 随之失效，那部分屏幕已被键盘占据）；
- 兜底：无插件壳（浏览器/旧 WebView）→ `visualViewport` 差值（>60px 才生效，`setupVisualViewportKeyboardFallback`）；
- 消费方：`.sh-composer` padding-bottom、`.sh-connect` padding（IME 顶起输入框 + connect 内
  `scrollIntoView({ block: "center" })` 提升聚焦输入）；
- 桌面 web 不加载 mobile.tsx，`--mp-keyboard-inset` 恒 0。

### 6.2 状态栏、安全区与启动反馈

- `StatusBar.setOverlaysWebView({ overlay: true })` + 透明背景；`setupImmersiveSystemBars` 在启动时设置图标样式，并监听 `data-theme` 变化同步浅色／深色状态栏；
- `--safe-top/--safe-bottom`：`env(safe-area-inset-*)` 原生支持时由 CSS 承担；旧 WebView 使用 JS 固定安全区降级，再由原生插件返回的真实系统栏高度覆盖；
- 消费方：header `padding-top`、composer/connect `padding-bottom`；
- `mobile.html` 与主入口允许用户页面缩放；移动入口加载共享 `fonts.css`，使用与桌面一致的打包字体。`BootSplash` 在实时应用上方显示启动覆盖层，不阻塞连接和初始状态加载；Android 原生资源同时提供 `values-night` 启动主题；
- 本轮状态栏、软键盘与原生启动行为尚未在真实 Android 设备复验，沿用旧模拟器记录不代表这些新改动已通过设备验收。

### 6.3 返回键分层导航与预测性返回（Android back）

- 壳：`@capacitor/app` 的 `backButton` 事件在原生壳内拦截（`mobile.tsx`）；
- 分发：`lib/back-stack.ts` 层栈注册表。每个模态覆盖层
  （AgentDrawer / SessionsSheet / HostManager / 窄屏面板菜单 / AgentsRail / 面板或设置 /
  会话返回）用 `useBackLayer(priority, active, handler, onProgress?)` 注册自己的关闭与可选进度 handler；
  `setupAndroidBackHandler` 调 `dispatchBack()` 从最高优先级到最低逐个尝试，第一个
  消费的停止——**一次 back 只关一层**，不再广播 CustomEvent；
- **预测性返回进度**：`MainActivity` 在 `onStart()` 中一次性注册 `OnBackPressedCallback`（位于 Capacitor 回调之上），将 `handleOnBackStarted` / `Progressed` / `Cancelled` 通过 `window.__musepiBackProgress(phase, progress, edge)` 推送给 Web 层；`dispatchBackProgress()` 仅派发给当前栈顶层（不向下穿透）。`SessionsSheet`（90）与全屏面板/设置（60）经 `usePredictiveBack(ref)` 写入 `--pb-progress`、`--pb-edge` 与 `data-predictive-back="active"` 预览位移动画，取消时按 `spatialRelease` 弹簧回弹；`prefers-reduced-motion` 与 `.gui-motion-off` 下禁用变换。提交时先推送 `commit` 以清除预览位移，再禁用自身回调并转发给 Capacitor 的 `onBackPressed()`，进度回调不可用时自动退化为普通返回；
- 桌面 web 不加载该监听，浏览器历史不受影响；
- 边界：无任何层打开时 `dispatchBack()` 返回 false，走 history.back() / 系统退出。

### 6.4 本地通知（无云端架构的推送等价）

- 触发：会话后台（`document.hidden`）+ 新 assistant 消息落定（timestamp 去重）；
- 内容：标题"musepi session update" + 正文 `msgText` 截 140 字符；`smallIcon: ic_stat_musepi`；
- 权限：**Android 13+ 必须先 requestPermissions，否则 schedule 静默丢弃** —— 首次连接成功即请求
  （原生壳内），拒绝后不再打扰；浏览器/桌面静默跳过；
- 前台抑制：`!document.hidden` 直接 return（转写本身即通知）；等价 openchamber presence 抑制的本地实现；
- **Android 实况活动与锁屏审批（`LiveActivityPlugin` / `LiveActivityActionReceiver`）**：运行中的回合经 `shell-bridge.ts` 的 `mirrorLiveActivity(snap)` 推送至静默常驻通道 `musepi-live-activity`；Android 16（API 36+）声明 `POST_PROMOTED_NOTIFICATIONS` 并调用 `setRequestPromotedOngoing(true)` 与 `setShortCriticalText`（最多 12 字符）请求提升为 Live Updates。待审批态切换至高优先级通道 `musepi-session` 并附带「允许 / 拒绝」广播动作，用户点击后立即撤下通知并经冷/热队列（`musepi:approval-action` + `consumePendingAction()`）回传页面，页面仅在当前 `approvalRequest.requestId` 匹配时执行 `respondApproval`；
- 边界：`@capacitor/local-notifications` 懒加载（`import()`），非原生 bundle 不含插件代码。

### 6.5 QR 配对

- `getUserMedia` + `jsQR`（纯 JS 解码）——**不用 `@capacitor-mlkit/barcode-scanning`**：该插件依赖 Google Play
  Services 的 barcode 模块，在卓易通 / 鸿蒙兼容层与无 GMS 设备上不可用（早期文档曾写 mlkit，与实现不符，2026-09-12 修正）；
- `CAMERA` 权限 manifest 声明（`uses-permission` + 可选 `uses-feature`）；
- 结果先经 `linkFromScannedCode` 归一化：`ws(s)://` / `https://` 链接直接 connect，`musepi://connect?link=…` 解包后再连；其余（Wi‑Fi、商品码）就地提示「不是 MusePi 配对码」，不关闭扫码层也不发起连接。

### 6.6 深链

- 浏览器：hash 深链（`window.location.hash = link`，加载时自动连接，已有）；
- 原生：✅ —— `musepi://` scheme + 冷启动 intent stash（openchamber `deepLinks.ts` 模式），
  用于通知点击跳回对应会话。

### 6.7 鸿蒙壳（ArkTS，《apps/harmony》）

- **渲染模式**：固定 `RenderMode.SYNC_RENDER`。异步面（surface，独立送显）在本机 API 26 镜像上
  首屏不送显、切原生 Tabs 后还会再丢一次；同步渲染随系统画布送显，代价是不走 DSS 合成。
  同步渲染下 Web 保留 `expandSafeArea`，页面自己铺满系统条（`--safe-*` 由桥接回写），
  窗口背景色因此不必去凑页面配色——异步面 + 该属性会整页不显示，所以两者不能并存。
- **半模态**：`SheetOptions.systemMaterial`（API 26+）给原生沉浸光感，`ImmersiveStyle.THICK` +
  `backgroundColor: Color.Transparent`；低版本回落实色背板。ArkUI 的键盘避让对
  `SheetSize.FIT_CONTENT` 面板无效（平移只抬聚焦输入框、压缩会裁掉内容），所以表单输入框用
  `enterKeyType` + `onSubmit` 在软键盘「完成」上直接提交，不要求用户先收键盘再点按钮。
- **会话切换器（原生）**：标题按钮在有会话时直接调 `openSessionsSheet(payload)`，ArkTS 用系统
  `bindSheet`（`SheetSize.MEDIUM` + 沉浸光感）+ `Search` + `List` 渲染；行内文案（标题、短路径、
  消息数、相对时间）由页面算好，原生只回传一个意图 `pick|new|hosts|settings|closed`，
  会话列表变化时页面用 `setSessions` 刷新行。滚动、搜索、行高、点击反馈和材质因此全部是系统实现，
  而数据与导航仍归页面——原生不复制会话状态，也不做 i18n。
- **窗口形态与断点（2026-11-16）**：判定只看窗口，不看设备名——`apps/harmony/.../common/window-model.ets`
  是一张纯函数表，`onAreaChange` 的 vp 宽高进，`layout`/`railWidth` 出。横向断点按官方
  `xs<320 / sm<600 / md<840 / lg<1440 / xl≥1440`，纵向断点按高宽比 `flat<0.8 / square<1.2 / tall≥1.2`；
  `flat`（手机横屏、平板横屏、悬停半折）一律走侧栏，`sm`+`tall`（直板竖屏、小折叠合拢）走底部悬浮 Tabs，
  `md` 以上走侧栏。侧栏宽度随断点走：`flat` 72vp、`md` 84vp、`lg/xl` 96vp。所以折叠开合、旋转、
  分屏拖拽、桌面窗口缩放是同一条路径，没有设备列表，也没有「折叠态专用」分支。
  - 首帧：`EntryAbility` 用 `getWindowProperties()` 把 vp 宽高写进 AppStorage，页面在
    `aboutToAppear` 先播种再布局——否则展开态会先画一帧底部栏再跳成侧栏。
  - 页面让位：壳推 `window.__harmonyChrome("rail", <rail+左挖孔>, <底栏几何>)`；页面在
    `html[data-harmony-chrome="rail"]` 下把底栏预留清零、改吃左侧内边距（`--harmony-rail`），
    底栏布局则把预留写成底栏自己的几何（手势区内边 + 上下 8vp + 56vp 栏高），不再写死 96。
    `--sh-tabbar-space` 因此只有一个来源，输入区与悬浮栏不会各自漂移。
  - 安全区：`AvoidArea` 四边都取（`TYPE_SYSTEM` / `TYPE_NAVIGATION_INDICATOR` / `TYPE_CUTOUT` 各取最大值），
    `getSystemBars()` 返回 `top/bottom/left/right`，页面 `--safe-left/--safe-right` 终于拿到原生值——
    横屏挖孔与折叠侧边不再被 0 覆盖。根节点与 Web 组件都 `expandSafeArea` 四边。
  - 阅读列：`html[data-harmony-window="md"]` 收 760px，`lg/xl` 收 880px 并居中（缩进布局）；
    之前的 600–839 平板带只在媒体查询里，宽屏窗口拿不到。
- **折叠形态（2026-11-16）**：`display.isFoldable()` + `getFoldStatus()` + `on('foldStatusChange')`
  发布 `foldForm`（`unknown|folded|expanded|half|dual`）。它不用来决定 chrome（宽度已经覆盖开合），
  只做宽度描述不了的判断：半折悬停态宽度与展开态几乎相同，但半模态必须落在下半屏——`bindSheet` 在
  API 14+ 带 `enableHoverMode` + `hoverModeArea: BOTTOM_SCREEN`，不再横跨折痕。双轴组合值（11/13/21/22/23，
  三折叠与折叠电脑）统一按 `dual` 处理，回到宽度断点。
- **宽屏半模态**：`md` 以上不再弹通栏底部面板——`SheetType.CENTER` + 宽度上限（连接表单 560vp、
  会话切换器 640vp），`md` 以下保持底部 sheet。平板上一张 1280vp 宽的底部表单读起来就是「被拉长的手机表单」。
- **无障碍**：侧栏与原生会话行都补 `accessibilityText`；选中态用 `accessibilityDescription` 播报
  （手绘页签没有系统 selected 语义，颜色不是状态），文案来自资源（`a11y_selected`，中英各一份）。
- **API 版本门**：API 26 的 `barFloatingStyle` 只存在于 `if (apiLevel >= 26)` 分支里，API 12 设备不会执行到；
  5 条 `Circle().fill()`（同为 API 26）换成填色方点，低于 26 不再有崩溃点。低版本的底部栏用 padding 抬离手势区。
- **原生化边界（同样适用于 Android/网页）**：系统 chrome（底部页签、半模态、列表、搜索、权限、
  通知、状态栏）用原生；内容流（transcript、composer、Markdown、工具卡）留在 Web。
  跨端共享的是所有权这条线——**页面拥有数据与导航，原生只拥有呈现与手势**；桥接只传渲染所需
  的已本地化字符串和回传意图，不传快照、不让原生持有业务状态。
- **调试**：debug 构建开 `setWebDebuggingAccess`，`hdc fport` 后按 CDP 读 DOM/console；
  release 不开。
- **返回手势限制**：鸿蒙 `onBackPress()` 仅在提交时刻同步触发，不提供侧滑过程进度回调，因此预测性返回预览仅在 Android 壳生效；鸿蒙继续通过镜像层栈深度执行同步分层返回。
- **实况窗四态映射**：`setLiveView(active, title, detail, phase?)` 经纯函数 `resolveLiveViewPhaseVisual(phase, stopped)` 将 `thinking`（中性灰、静音）、`tool`（暖金、静音）、`approval`（告警红、非静音、深链 `musepi://sessions?focus=approval` 并触发 `warning` 触觉）与 `done`（翡翠绿、静音、从运行态落定时触发 `success` 触觉）映射至 `ProgressLayout` / `TextCapsule`；实际系统展示仍受 AGC 场景权限与用户实况窗开关门控。
- **跨桥一镜到底与单层模糊**：点选原生会话行时，壳经 `formatMorphRectJson` 将被点中行扣除 `paneShift()` 后的几何矩形随 `window.__musepiSessionAction('pick', id, rectJson)` 回传，页面经 `parseMorphRectJson` 与 `seedMorphRect` 写入共享 `scene-morph` 缓存，由顶栏 `useMorphTarget` 完成标题飞行；原生半模态（`sessionSheetOpen` / `sheetVisible` / `modelSheetOpen`）打开期间，壳推 `window.__musepiNativeModal(true)` 令底层 WebView 暂停 `backdrop-filter`（`html[data-native-modal-open="true"]`），保持同一叠放路径只有一层实时模糊。

## 7. 无障碍

| 项 | 标准 | 现状 |
|---|---|---|
| 触控目标 | ≥44px，紧凑视觉不缩小实际热区 | ✅ |
| 对比度 | 文本 ≥ 4.5:1；默认语义色提高弱文字对比度，移植主题需逐一实测 | 默认 token 已调整，未全量实测 |
| 焦点可见 | `--ring` cyan 焦点环（键盘导航） | ✅ |
| 语义 | `role="alert/status/alertdialog/menu"`、`aria-label`、`aria-hidden + inert` 折叠区 | ✅ |
| 动效 | `prefers-reduced-motion` 全量覆盖（sh-fade-in / drawer / reveal） | ✅ |
| 触屏无 hover | 操作行常显（§5.4） | ✅ |
| IME | composition guard 防误提交 | ✅ |
| 缩放 | 页面允许用户缩放；输入 16px 只用于避免聚焦时自动放大，不禁止页面缩放 | ✅ |
| 读屏 | 消息文本即内容（无 canvas 化 transcript） | ✅ |

## 8. 性能预算

| 指标 | 预算 | 实现手段 |
|---|---|---|
| 冷启动首帧（原生） | < 1.2s（中端 Android） | 无外部资源依赖；bundled 静态资源；阻塞脚本只做主题预置 |
| 首屏交互（connect） | < 1s | 无网络依赖，纯本地状态 |
| 连接后 transcript 首帧 | < 300ms（快照 10k 消息） | 快照分块 + 进度超时（30s）；行渲染 memo |
| 流式帧 | ≤ 16ms 批量（BATCH_WINDOW_MS） | peer 协议帧合并；message 平面隔离（TranscriptPane 独占订阅） |
| 后台（通知） | 零轮询 | 事件驱动；`document.hidden` 前台抑制 |
| 包体 | 原生插件全部懒加载（notifications / status-bar / keyboard；扫码为纯 JS 无插件） | `import()` 动态导入，桌面 bundle 不含 |
| 内存 | transcript 封顶（MAX_NOTICES=50 等） | 已有 caps |

## 9. 验收标准（回归清单）

**构建**
- [ ] `bun run check:types`（peer-client）零错误；`bun run build` 产出 `mobile.html` 入口
- [ ] `bunx cap sync` 后 Android 工程 `assembleDebug` 通过；APK 内 `index.html` = mobile 入口

**连接**
- [ ] 手机浏览器打开 `mobile.html`：配对码路径可用；QR 按钮不显示（非原生壳）
- [ ] 原生壳：QR 扫描 → 连接成功（振动 12ms）；配对码 6s 超时错误；粘贴链接提交
- [ ] 最近连接：连接一次 → 列表出现；删除即消失；重启应用仍在（secure-store）

**会话**
- [ ] 多会话手机默认进入新草稿；桌面 web 仍进入工作区目录
- [ ] 会话 Sheet 空列表也可达新会话、电脑管理和独立设置；设置返回原草稿或会话
- [ ] 已有会话可进入并返回新草稿，返回本身不创建会话
- [ ] 首次发送先创建并水合目标会话再发 prompt；失败保留文字和图片，连点不重复提交
- [ ] transcript 流式渲染；中文输入法 Enter 确认合成、不误发消息
- [ ] 停止按钮中断 turn；queued 计数显示
- [ ] 面板往返、rail 展开/收起、agent 详情 drawer 关闭路径全部可达（含系统返回键）
- [ ] 断网 → reconnecting 横幅 → 恢复网络 → live（自动重连）；ended → Rejoin 生效

**原生**
- [ ] Android 13+ 首次连接弹通知权限；拒绝后无崩溃、无重复请求；授权后后台消息触发本地通知
- [ ] 系统返回键：drawer → rail → 面板或设置 → 新草稿逐层关闭，最后退出
- [ ] 键盘弹出时 composer 上移不遮挡；输入 16px 无聚焦缩放；状态栏图标随主题变色
- [ ] 窄屏 header 无溢出（390px 基准）；44px 触控目标热区

## 10. 路线图

### P0（现状基线，本规范固化）
connect / workspace / session / 面板 / rail / drawer / toasts / banners 全链路 + 键盘/状态栏/
安全区/QR/本地通知 + 断线状态机。

### P1（本次打磨）
通知权限请求（§6.4）、系统返回键分层导航（§6.3）、44px 触控目标 + 窄屏 header 收敛（§4.3）、
触觉反馈（§5.2）、hover-only 操作触屏常显（§5.4）、README 补设计文档入口。

### P2（2026-08-25 全部落地）
- 底部 sheet 会话切换 ✅（`SessionsSheet`，iOS 26 / 鸿蒙 6.1 悬浮毛玻璃圆角卡片，
  header 标题触发，见 §11.1）；
- `musepi://` 原生深链 + 通知点击跳会话 ✅（intent filter + `appUrlOpen`/`getLaunchUrl`
  双通道 + 冷启动 stash；通知 `extra.link` 经 `localNotificationActionPerformed` 路由，见 §11.3）；
- 应用图标角标（未读会话数）✅（`@capawesome/capacitor-badge` ShortcutBadger，小米/华为/OPPO
  启动器支持；前台恢复自动清零；`Capacitor.Plugins.Badge` 直取，规避 bundle 动态 import 解析）；
- 平板/折叠屏布局 ✅（共享 compact／medium／wide 断点；≥840px 的 wide 才允许 rail 常驻，见 §3.3、§11.4）；
- PWA 清单 ✅（`mobile.webmanifest` + mobile.html manifest link，可安装 standalone）。

### P3（后续）
- 工作区抽屉多 tab（Changes/Files/…，右缘滑动 + header 入口双通道）；
- 边缘滑动返回手势；
- PWA service worker（离线缓存 connect 壳 + 前台推送抑制）。
## 11. 模拟器验证记录（2026-08-24，API 35 / Pixel 6 AVD / WHPX）

全链路真机验证（独立 collab host 桩 + local-relay，E2E 密封帧）通过项：connect 屏三种方式、
会话视图（header/transcript/composer）、≤520px header 折叠（`:has()` 生效）、44×44 触控目标、
返回键分层（面板/rail 逐层关闭，无层退出）、通知权限请求（首次连接自动触发）、后台推送 →
本地通知呈现。

模拟器调试发现并修复的真机专属 bug（桌面浏览器无法暴露）：

1. **`window.Capacitor.plugins`（小写）在真机 WebView 上恒为 undefined** —— 真实注册表是
   `window.Capacitor.Plugins`（大写），且只含 JS 模块已 import 的插件。`setupAndroidBackHandler`
   因此从未注册（返回键直接退应用）。修复：改 `await import("@capacitor/app")`（与 StatusBar/
   LocalNotifications 同模式），peer-client 与 mobile 各补 `@capacitor/app` 依赖。
2. **同类隐患**：`setupCapacitorKeyboardInset` 原用 `window.Capacitor?.plugins?.Keyboard`，真机上
   键盘事件从不触发，`--mp-keyboard-inset` 只靠 visualViewport 兜底（精度差）。已改模块 import
   （`@capacitor/keyboard`）。

验证遗留（未修，记录在案）：

- `SecureStorage.then() is not implemented on android` —— `@aparajita/capacitor-secure-storage`
  的调用形状与插件 API 不匹配，Android 上 secure 存储静默失败；localStorage 镜像兜底可用。
- 通知调度降级 inexact alarm（无 SCHEDULE_EXACT_ALARM）——对"会话更新"通知无影响。
- 触觉反馈 `navigator.vibrate` 在模拟器无震动硬件，真机可测。

验证工具（保留，供回归）：

- `packages/client-core/scripts/collab-host-stub.ts`（peer-client）—— 固定 key 的 collab host 桩（E2E 密封），8s 后
  推送后台通知触发消息；配合 `packages/client-core/scripts/local-relay.ts` 使用。
- 驱动方式：`adb forward tcp:9222 localabstract:webview_devtools_remote_<pid>` → CDP 直接操作
  WebView DOM（uiautomator 无法读 WebView 内容）。

### 11.1 P2 底部 sheet（SessionsSheet，2026-08-24）

iOS 26 / 鸿蒙 6.1 悬浮毛玻璃圆角卡片。多会话工作区（本次 stub 扩展为 2 个 session）时，header 标题
变为触发按钮；点开浮动底部卡片：`blur(24px) saturate(150%)`（`--blur-3xl`）毛玻璃 + 24px 大圆角 +
顶部高光细边 + grabber 指示条 + 弹性上滑入场。实机验证通过：列表（2 items，状态 dot + cwd +
相对时间 + 消息数）、当前会话 accent 高亮 + check、点选聚焦（"Joining session…"）、点遮罩关闭、
拖拽向下 >120px 关闭。`prefers-reduced-motion` 跳过动效。

真机调试备忘：Capacitor Android 的 `androidScheme: "https"` 下，WebView 会按 mixed-content 拦截
`ws://`（LAN 明文）——但本项目实际验证 ws 可达，说明 `allowMixedContent: true` 生效；真正拦住的
是跨域 fetch（CORS，非 ws）。ws 握手在本机经 `10.0.2.2` 可达，**前提是 relay 绑定 IPv4**
（`Bun.serve` 默认可能在 Windows 绑 IPv6-only `[::]`，模拟器 IPv4 不可达——local-relay.ts 加
`hostname: "0.0.0.0"` 修复）。另修 `ROOM_PATH_RE`：collab 链接路径是 `/r/<roomId>.<key>`，原正则
`[A-Za-z0-9_-]{10,64}` 不含 `.` 导致 room key 含点时 upgrade 404/1006——扩为
`(?:[.][A-Za-z0-9_-]+)?$`，`match[1]` 仍为 roomId（E2E 密钥不参与 relay 路由）。
### 11.2 SecureStorage 修复（2026-08-25）

`@aparajita/capacitor-secure-storage` v8 导出的 `SecureStorage` 是 Capacitor 插件 Proxy：其 get
trap 拦截**所有**属性访问（含 `then`）并路由到桥接层。原 `secure-store.ts` 的 `nativeStore()` 直接
返回该 Proxy，调用方 `await nativeStore()` → `Promise.resolve(proxy)` 读取 `proxy.then` →
`createPluginMethodWrapper("then")` → 抛 `"SecureStorage.then() is not implemented on android"`
（每次启动 logcat 报错，secure 层静默回退 localStorage 镜像）。修复：`nativeStore()` 把三个
`internal*` 方法绑定进普通对象返回，调用方永远不会 await 到 Proxy 本体。真机验证：Keystore
写/读/重启持久化/删除全链路通过（`internalSetItem` → `internalGetItem` 返回原值，force-stop 后仍在）。

### 11.3 深链 + 通知点击跳转 + 角标（2026-08-25）

- `musepi://connect?link=<url-encoded collab link>` intent filter（AndroidManifest）→
  `@capacitor/app` `appUrlOpen`（热启动）+ `getLaunchUrl`（冷启动，启动画面延迟 React 挂载时事件
  已先到）→ 模块级 stash + `DEEP_LINK_EVENT`。冷启动实测：`am start -a VIEW -d musepi://...`
  直接进 Session/工作区（跳过 connect 屏），stub 收到 peer hello。
- 通知 `extra.link` 经 `localNotificationActionPerformed` → 同一 DEEP_LINK_EVENT 路由（冷启动
  通知点击跳回对应会话）。
- 角标：`@capawesome/capacitor-badge`（ShortcutBadger），后台通知时 `incrementBadge()`，
  `visibilitychange` 前台恢复 `clearBadge()`。**注意**：`await import("@capawesome/...")` 在 bundle
  运行时解析失败（bundler 未建 chunk 映射），必须走 `window.Capacitor.Plugins.Badge`（大写 Plugins，
  与既有 `setupAndroidBackHandler` 教训一致）。Pixel launcher 不支持 badge（ShortcutBadger
  `supported=false`），API 本身验证通过（set 3 → get 3 → clear 0）；小米/华为/OPPO 启动器可用。

### 11.4 平板布局 + PWA（2026-08-25，2026-11-01 更新断点）

- 当前契约：`<840px` 的 compact／medium 使用覆盖式 agents rail；`≥840px` 的 wide 从覆盖层变为常驻列（`position: static; width: 300px`，backdrop 隐藏），形成内容 + rail 两栏布局。短横屏按 §3.3 归入 compact。只有 wide 会在首个子代理出现时自动展开 rail。
- PWA：`public/mobile.webmanifest`（MusePi 品牌，standalone，4 尺寸图标）+ mobile.html
  `<link rel="manifest">`——安卓 Chrome 可"添加到主屏幕"。
### 11.5 引导界面重做 + 真机专属 bug 修复（2026-08-25）

用户真机反馈：扫码不可用、收起态按钮不自适应宽度、语言切换不即时、"像打开网页"。

根因与修复（模拟器 API 35 CDP 实测验收）：

1. **扫码不可用 = 缺 CAMERA 权限**：AndroidManifest 此前只有 INTERNET。补
   `<uses-permission android:name="android.permission.CAMERA" />` + scanQr 内先
   `BarcodeScanner.requestPermissions()`（拒绝则显示友好错误）。实测点击扫码 →
   系统 GrantPermissionsActivity 弹出。注意 mlkit 依赖 Google Play Services，无 GMS
   的国产 ROM（华为等）后续需加 JS 解码兜底。
2. **收起态按钮半宽竖排 = 容器布局 bug**：accordion 容器 div 复用 `.sh-connect-method`
   （flex ROW），收起时 height:0 的 collapse 体仍占 flex 位，把头部按钮挤成半宽；且容器
   与按钮双层卡面。修复：`.sh-connect-card div.sh-connect-method` 容器仅布局
   （column、透明、padding 0），头部按钮（收起）或整个容器（展开）单面承载卡面。
3. **语言切换不即时 = ConnectScreen 未订阅 locale**：t() 非响应式读取 store，切语言只
   重渲染 LanguageToggle 自身。补 `useLocale()`。实测点 toggle 后副标题
   "Connect to a computer…" 立即变 "连接同一网络的电脑"，localStorage 写入 zh-CN。
4. **质感重做（桌面语言 + 原生材质）**：背景加第三层 accent 洗光 + MusePi dot-matrix
   纹理（`radial-gradient` 22px 网格）；卡片 blur 18→28px saturate 160%、圆角 14→20px、
   24px→400px 宽、双层阴影 + 顶部高光；brand mark 16→22px；method 磁贴图标 34→40px
   squircle、圆角 10→14px、`:active` scale(0.98) 按压反馈、hover 抬升阴影、scan 磁贴
   渐变 accent 面 + 辉光；新增 accordion chevron（"›" 收起→旋转 90° 展开）；pair-row
   自适应宽度（96px 码位 + host 弹性吸收 + 按钮整行换行）；提交按钮 44px 主按钮 +
   accent 辉光；错误提示升级为玻璃警示条。实测几何：闭合态三磁贴全宽 339px、图标左置
   水平布局；展开态表单 319px 全宽在 ring 内。
### 11.6 沉浸式修复 + 减法扫码重写（2026-08-25）

用户反馈卓易通无沉浸、扫码不可用、引导界面动效不自然。

**沉浸式（三阶段修复，CDP 逐级验证）**：
1. 主题声明透明栏 + `setDecorFitsSystemWindows(false)`（onCreate + onWindowFocusChanged 双时机）→ WebView 全屏 915dp ✅
2. 消费全部窗口 insets（`WindowInsetsCompat.CONSUMED`）→ 内容真正铺到 bar 下 ✅
3. Insets 原生插件（`InsetsPlugin`，`Capacitor.nativePromise` 桥调用）读取真实 `statusBars.top(49dp)` / `navigationBars.bottom(24dp)` → 注入 `--safe-top`/`--safe-bottom` CSS 变量 → 连接卡 padding-top 正确避开状态栏时钟 ✅

**扫码（弃 mlkit，改用纯 JS + getUserMedia）**：
- 根因：`@capacitor-mlkit/barcode-scanning` 需 Google Play Services Barcode 模块，卓易通/无 GMS 设备无法使用
- 替换为 `jsQR`（纯 JS QR 解码器）+ `navigator.mediaDevices.getUserMedia`（Capacitor WebView 已验证可用，480p back camera）
- 全屏动画取景框：4 个 glowing 角标（accent 色 + 辉光）、扫描线匀速上下 sweep（2.4s cycle）、暗色遮罩外场、手电筒切换、成功率振动反馈
- 无 GMS 依赖，任何设备均可工作

**引导动效**：方法磁贴按压反馈（`:active` scale(0.98)）、hover 抬升阴影、chevron 展开旋转（200ms spring）、入场错峰动画（70ms stagger）、折叠体高度过渡（240ms spring）

### 11.7 HarmonyOS WebView 壳（2026-08-25）

用户诉"卓易通没沉浸"，本质是抵触兼容层。方案：`apps/harmony/` 用 ArkTS `Web` 组件加载现有 peer-client 移动 bundle，一等地壳（非兼容层），沉浸/相机/权限全部原生。

**桥接设计**：`capacitor.ts` 扩为单一桥路由器——`isMobileShell()` 同时识别 Capacitor 与 `window.harmonyNative`（ArkTS javaScriptProxy）。同一 dist 双壳通用，`mobile.tsx` 零改动（仅 insets 提取为共享 `getSystemBarInsets()`）。JavaProxy 方法同步返回 JSON 字符串。

**HarmonyNative 桥表面**：`getSystemBars()`（avoid area → vp，vp==CSS px）、`getBadge`/`setBadgeCount`/`clearBadge`（notificationManager）、`consumeDeepLink()`（冷启动深链）。JS 侧回调：`window.__harmonyKeyboard(h)`（onKeyboardHeightChange 推送）、`window.__harmonyDeepLink(uri)`（onNewWant 推送）。

**深链**：`module.json5` ability skills → uris 注册 `musepi://connect?link=`；EntryAbility onCreate 存冷启动 URI、onNewWant 推热启动。

**构建**：peer-client `bun run build`（产出 index.html=桌面 / mobile.html=移动壳）→ `node apps/harmony/scripts/copy-web-assets.js` 把 **mobile.html** 重命名为 rawfile/index.html（桌面入口弃用）→ DevEco Studio 打开 apps/harmony 运行。rawfile gitignored。

**取舍**：凭证回退 localStorage（未接 `@ohos.security.asset`，P3）；通知/语音/原生图标均为 P3。若用户要真原生体验，connect+会话列表 ArkTS 重写是后续独立工程。

### 11.8 GUI 视觉吸收（2026-08-25，持续）

按"协议兼容 + 零依赖"原则把 gui 客户端组件吸收进移动壳（peer-client 的 shell 组件），每批模拟器 CDP 实测。

**批 1（716b5bf3e4）— 品牌动效**：
- DotMatrixMark（canvas 点阵品牌底纹）作为 connect 卡背景（masked 渐隐）；注意 canvas 必须 CSS 容器约束，否则 ResizeObserver↔bitmap attribute 反馈环撑爆像素
- ShinyText 副标题扫光、BlurText 品牌逐字入场、SpotlightCard 聚光卡（触控适配 pointer 事件）
- collab-host-stub 补 workspace-select 分支 + sessionId 字段名，支撑全链路 E2E 验证

**批 2（e5f71bbb60）— 空态推荐 chips**：
- SuggestionChips（openchamber DraftPresetChips parity）：8 默认 + 7 展开，i18n keyed（chip */suggest * 双语言已存在）
- 集成点 = Composer 空态（live && !readOnly && entries==0）：点击填入草稿 + 聚焦（gui parity，用户改后发送），+ 展开 staggered blur-in / 收起 fade-out
- 协议零改动——chips 只是 draft 填充，发送仍走 prompt 帧
- 协议约束检查：peer 无 set-model/附件帧 → AttachMenu / ThinkingSelector / SlashRow(daemon commands.list) 不吸收，避免半成品

> **更新（2026-11-08）**：peer 已具备附件通道——`attachment.put`（≤8 MiB 单帧）与 `attachment.begin/chunk/commit`（3 MiB 分片）都在既有 RPC 表里，移动端用 `packages/client-core/src/lib/attachment-upload.ts` 上传后把 `[Attachment] blob://<hash> (name)` prepend 到提示词。移动端**不能**用 `attachment.putFile`：路径在手机上，daemon 在另一台机器上。上面「不吸收 AttachMenu」的结论只对当时的协议成立，现在附件面板可用，`set-model` 仍未开放。

**E2E 验证**：连接 → 选空会话（Board cleanup）→ 9 chips（8+more）→ 点击 "探索代码库" 填入 "带我了解这个代码库的结构和关键模块" + 聚焦 + 发送可用 → 展开 16 chips 全部渲染。

### 11.9 空态问候 + 真实 daemon 验证 + Harmony 壳落地（2026-08-25）

**批 3（a160d75025）— 空态问候层**：
- WelcomeHint（gui WelcomeComposer 吸收）：七时段问候（凌晨/清晨/早上/中午/下午/晚上/深夜）+ 旋转 tips（6s 轮换、blur-in 刷新）；桌面专属 tip（{mod}N）从移动列表剔除
- Transcript 新增可选 `emptySlot` prop 替代裸 "no activity yet"；TranscriptPane 仅在 `isMobileShell()` 时注入（桌面 collab web 不受影响）
- 实测：空会话显示 "夜深了，注意休息"（03:xx 时段正确）+ tip + 9 chips 共存；8s 推送到达后空态正确让位于消息

**真实 daemon E2E（协议桩之上的最终验证）**：
- 隔离 daemon（MUSEPI_DAEMON_DIR + PI_CONFIG_DIR 独立目录，`musepi serve --port 8310`）→ RPC `session.create` + `collab.start`（workspace 模式）→ LAN relay 7654
- 模拟器粘贴真实链接 → workspace 目录（真实 journal：项目分组/cwd/会话数）→ 会话卡 → composer live → 真实 prompt → **真实 LLM 回复**（deepseek 思考块+回答）全链路 ✅
- 协议栈端到端（E2E 加密、workspace-select、快照水合、prompt/steer、entry 推送）在真实 host 语义下确认

**HarmonyOS 壳（2352d2ea0c）**：
- `apps/harmony/` DevEco 工程（API 12 / 5.0.0）：EntryAbility（musepi:// 深链冷/暖启动）+ Index.ets（Web 组件 + `harmonyNative` javaScriptProxy）
- 桥面与 JS 侧 capacitor.ts 的类型/路由完全对齐（getSystemBars via getWindowAvoidArea px→vp、badge、consumeDeepLink、__harmonyKeyboard/__harmonyDeepLink 推送）
- `@StorageLink + @Watch` 标准模式做暖启动深链推送；module.json5 注册 INTERNET/CAMERA + musepi:// skill（phone+tablet）
- `apps/harmony/scripts/copy-web-assets.js`：peer-client dist → rawfile（mobile.html 提升为 index.html）；rawfile gitignored
- 构建路径：`client-core` build → `copy-web-assets` → `apps/harmony/scripts/build-hap.mjs`（官方 `devecocli` headless 出包）。
  **编译通过**（CLT 26.0.0.865 / SDK API 26 / hvigor 6.26.9，ArkTS 零 error 零 warn）；
  **签名通过**（`devecocli signature generate --type debug` → `entry-default-signed.hap`，
  签名材料在 `~/.ohos/config/`，签名配置是机器绑定的所以没有入库）。
  **真机未验证**：无 USB 设备；模拟器要求固件开启虚拟化，本机
  `VirtualizationFirmwareEnabled = False`，未下载镜像。接上开了调试的鸿蒙手机即可
  `devecocli run`，随后用 `devecocli ui` 读取界面状态验收返回键三段行为。
  工程结构同步升到 `modelVersion: 6.0.0`（根/entry 的 `oh-package.json5` + `hvigor-config.json5`），
  补了缺失的 `entry/hvigorfile.ts`，`nodeOptions.maxOldSpaceSize: 8192` 解决打包 OOM；
  `compatibleSdkVersion` 保持 `5.0.0(12)`。命令行工具链调用需清掉代理变量，否则
  `devecocli` 报 `Invalid proxy authorization`。

### 11.10 旋转/断点过渡动效（2026-08-25，模拟器双向实测）

横竖屏切换跨越宽度断点（840/600/520）时布局原为硬切。新增**断点几何过渡**：

- **机制**：纯 CSS `transition`（320ms `cubic-bezier(0.22,1,0.36,1)` 项目 spring 曲线）作用于
  `padding / gap / max-width / min-width / min-height / font-size`，注册在基础规则上，
  断点跨越时属性变化自动平滑过渡——**零 JS**（旋转 → 媒体查询重评估 → 属性变化 → 过渡）。
  覆盖：`.sh-header(-left/-right)`、`.sh-composer(-inner/-input)`、`.sh-btn(-icon)`、
  `.sh-connect-card/method/submit`、`.sh-workspace`、`.sh-ws-sidebar/card`、`.sh-transcript/content`。
- **保留特例**：`.sh-composer` 的键盘 inset 走原 220ms spring（padding-bottom 不被通用曲线覆盖）；
  `.sh-ws-card` 合并 hover 交互过渡（border-color/transform/box-shadow 120ms + 几何 320ms）。
- **不可过渡、保持硬切**：`flex-direction`（workspace 侧栏 column↔row）、`display:none`
  （chips/avatars/gauge 等隐藏控件）——布局正确性优先，硬切表现为即时重排而非闪烁。
- **prefers-reduced-motion**：两个 reduced-motion 块之一清零全部旋转过渡（transition: none）。
- **实测证据**（模拟器 CDP，connect 卡 max-width）：
  - 竖→横：`100% → calc(0.0246882% + 479.882px)`（106ms 中间态）→ 480px 封顶 ✅
  - 横→竖：`calc(0% + 480px)`（76ms 中间态）→ `100%` ✅
  - 双向平滑 morph，非硬切；transitionProperty 含 padding/gap/max-width/min-width/min-height/font-size ✅
- **鸿蒙侧**：ArkWeb 同 Chromium 内核共享同一套 CSS——壳无需额外代码；ArkUI 窗口旋转动画为系统级，
  Web 内容过渡由 CSS 承担（双层动效，无冲突）。

### 11.11 PWA 离线壳 + 连接文案人性化（2026-08-25，Electron 验证）

**PWA service worker（§10 P3 项完成）**：
- `public/sw.js`：静态资源 cache-first（hash 文件名不可变）、HTML 壳 network-first + 离线回退缓存；
  预缓存 index/mobile.html、双 manifest、favicons；版本化缓存键 `musepi-collab-v1`、
  skipWaiting + clients.claim、activate 清理旧缓存
- index.html + mobile.html 内联注册（bun 构建保留内联脚本）；build 脚本显式
  `cp public/sw.js dist/sw.js`（bun build 把 public/ 复制成子目录而非根级——坑）
- **Electron 验证**：缓存 `musepi-collab-v1` 创建 ✓；同一进程内杀服务器后 reload
  从缓存加载 shell + React 完整渲染（connect 卡）✓；跨进程持久化在 Electron 默认
  session 不生效（其 session 行为，真实浏览器/WebView 正常持久化）
- 离线提示条 `.sh-connect-offline`（navigator.onLine + online/offline 事件），
  明确"已显示缓存内容，连接需要网络"

**连接文案人性化（回答"二维码能不能直接扫码用"式困惑）**：
- 扫码磁贴："扫桌面分享面板的二维码 — 本 App 或任意手机浏览器都能用"
  （原"用相机扫描桌面分享的二维码"未说明浏览器也可用）
- 配对码磁贴："6 位配对码 + 电脑地址 — 都在桌面分享面板上"（原未说明地址来源）
- 配对表单底部 hint："看不到电脑地址？改用公网隧道分享，直接扫码链接"
  （隧道模式免地址——等价于"只输授权码"的体验）

### 11.12 实例切换器 + agent 自主共享（2026-08-25，Electron E2E 验证）

**实例切换器（openchamber DesktopHostSwitcher parity）**：顶栏实例按钮从"单本地 daemon 信息菜单"
升级为多 host 切换器。
- 数据：`RemoteHost { id, label, url, token? }`，localStorage `musepi-gui-hosts` 持久化；
  `buildWsUrl` 把 token 拼进 WS URL（`?token=`，浏览器 WebSocket 不能设 header）
- 菜单：本地行 + 已保存远程行（状态点/current 徽标/hover 删除）+ 添加表单
  （label/url/token）；点击行切换 → `musepi-gui-url` 持久化 + 重 boot
- 安全边界：Electron 版本门（daemon 版本不匹配自动重启）与本地 probe/spawn 回退
  只对 loopback 且不带 token 的 URL 生效——带 token 的远程实例绝不自动重启

**daemon 远程访问**：`musepi serve --remote-token <token>`（≥16 字符）→ WS 绑 0.0.0.0 +
全连接 bearer 鉴权（Authorization: Bearer 或 `?token=`，常量时间比较，401 拒绝）；
未设置 → 保持 loopback-only 零认证（原行为）。E2E：无 token 401 / 带 token ping 通 /
远程 daemon 完整渲染 GUI 会话树；切换器"添加→持久化→切换→连接成功"全链验证。

**agent collab 工具（用户"让 musepi 自己开配对"需求落地）**：
- `collab` 工具：action=start/stop/status；mode=lan（默认）/tunnel/workspace
- 动态 approval：LAN → write tier（write 模式自动过）；tunnel → exec + override
  （强制确认："公网隧道 — 任何人拿到链接都能加入"）；stop → write；status → read
- daemon 注入（session.create/resume 的 agent 会话都有）：tools/context.ts 声明合并
  AgentToolContext.collab；DaemonServer 经 setCollabToolProvider 接线；handle 直接
  复用 collab.* RPC（dummy conn——collab case 不写连接）
- 无 daemon 环境（TUI/CLI）：工具报"Remote sharing is unavailable"，提示用 /collab
- 返回：LAN → link + 6 位配对码；tunnel → 公网链接 + ⚠️ 停止共享提示
- `collab.start` RPC 新增 mode "tunnel"（cloudflared/ngrok 公网 URL）；GUI CollabDialog
  加 Public tunnel 分段选项 + 公网警告 hint

**可吸收项待办（dsh-mobile-remote 30+ API 范本）**：移动端完整会话管理/审批桥/通知悬浮球
（见 §11.9 吸收清单），远程 daemon 连接打通后 RPC `session.*`/`jobs.*`/`subagent.*` 已可用。

## 12. 交互缺陷修复（2026-08-31）

2026-08-31 对移动端交互设计进行专项核对，发现并修复 6 项实现与设计文档不一致的缺陷。全部在 `packages/client-core/src/` 内完成，不动 wire 协议/daemon/原生壳；每项附带契约测试。

### 12.1 A1 — 返回键层栈完整化（back-stack）

**缺陷**：`musepi:back` 是 window CustomEvent，`Session` 组件集中监听但只处理 drawer/rail/panel/workspace 四层，SessionsSheet/QrScanner/HostManager 三个模态覆盖层未进层栈，导致"一次 back 关两层"或"扫码时按返回直接退应用"。

**修复**：新建 `lib/back-stack.ts` 模块级层栈注册表。每个模态组件用 `useBackLayer(priority, active, handler)` hook 注册自己的关闭 handler。`setupAndroidBackHandler` 改调 `dispatchBack()` 从最高优先级到最低逐个尝试，第一个返回 true 的消费并停止，确保一次 back 关一层。优先级（从最上层到最下层）：AgentDrawer(100) > QrScanner(95) > SessionsSheet(90) > HostManager(85) > PanelMenu(84) > AgentsRail(80) > Panel(60) > Workspace(40)。删除原 `BACK_EVENT` CustomEvent 机制。

**契约测试**：`test/back-stack.test.ts`（6 个用例：优先级排序、消费后注销、同优先顺序、跨层消费、整体重置）。

### 12.2 A2 — SessionsSheet 常挂载退场动画

**缺陷**：`if (!open) return null` 条件挂载，关闭时瞬间消失无退场动画。

**修复**：改用 visible/closing 状态机。`stage: "hidden" | "open" | "closing"`：open → "open"（入场动画）；onClose → "closing"（退场动画，280ms fallback 定时器兜底 onAnimationEnd）；关闭后 → "hidden"（卸载 DOM）。新增 `.ss-backdrop.ss-closing` 退场 CSS（`ss-backdrop-out` 180ms + `ss-card-out` 280ms，forwards 保持终点态）。`prefers-reduced-motion` 跳过动画。

**契约测试**：`test/sessions-sheet.test.tsx`（3 个用例：open 渲染、closing 未出现、hidden 卸载）。

### 12.3 A3 — ask checkbox 多选语义（Design A）

**缺陷**：移动端 Composer 渲染 checkbox 勾选框（暗示可多选），但点击任一选项立即 `sendUiResponse` 提交并关闭 ask UI，wire 单值承载无法完成多选。实际 host 端多选是逐项 toggle 循环（每次 `ui-response` 切换一个选项，host 以新 reqId 重发带更新 `checkedIndices` 的请求，直到点 "Nex→"），不要求 wire 变更。

**修复**：`client.ts` `sendUiResponse` 中 checkbox 模式不立即 `#showNextUiRequest()`，而是保持 `#uiRequestPending = true`（ask UI 常驻不闪）。host 重发同 title 请求时替换并清除 pending。`ui-request-end` 彻底清空。`PeerSnapshot` 新增 `uiRequestPending` 字段。Composer 在 pending 时禁用选项按钮防重复点击，渲染多选提示文案。

**契约测试**：`test/ask-multi.test.tsx`（5 个用例：pending 保持、host 重发替换、end 清空、hint 渲染+锁定、不同 title 入队）。

### 12.4 A4 — 连接记录时机

**缺陷**：`ConnectScreen.connect()` 在 `onConnect` 前调用 `rememberHost`，失败连接（bad link、pair 超时、QR 坏链接）仍进入最近列表，用户需手动删除。

**修复**：`PeerClient` 新增 `onWelcome` 回调，仅在首个 welcome 帧（首次连接成功）触发。`App.connect` 在 `onWelcome` 里调用 `rememberHost(link, name)`。ConnectScreen 移除提前 `rememberHost`。`#welcomed` 已 true 时重连 welcome 不重复触发。

**契约测试**：`test/welcome-hook.test.ts`（4 个用例：首次 welcome 触发、重连不触发、无 welcome 不触发、坏链接构造抛异常）。

### 12.5 A5 — hash 写入时机

**缺陷**：`App.connect` 同步设置 `window.location.hash = link`，失败连接也污染 URL，刷新自动重连坏链接且 E2E key 留在历史中。

**修复**：`window.location.hash = link` 移到 `onWelcome` 回调中（与 A4 同处）。失败连接不写 hash，`leave()` 原有 `history.replaceState` 清 hash 逻辑未变。

**契约测试**：同 `test/welcome-hook.test.ts`（A4 测试覆盖）。

### 12.6 B1 — ≤520px 窄屏 header 溢出

**缺陷**：≤520px 时 header-right 有 4 个面板按钮（44px×4）+ theme/server/rail/leave 共约 382px + 左侧标题约 124px = 506px > 390px 基准屏，必然水平溢出。

**修复**：HeaderBar 在 ≤520px 时把 4 个面板按钮折叠成 1 个"面板"菜单按钮（LayoutDashboard 图标），点击弹出 popover 列出 4 项（复用 HostManager popover 视觉）。Back 层注册优先级 84。CSS 补 `.sh-header-nav` 定位上下文、`.sh-panel-menu-item` 按钮样式。

**契约测试**：`test/header-bar-narrow.test.tsx`（2 个用例：宽屏 4 按钮、窄屏折叠菜单 + 原按钮消失）。

### 关键文件变更清单

| 文件 | 变更 |
|---|---|
| `src/lib/back-stack.ts` | 新建：层栈注册表 + useBackLayer hook |
| `src/lib/capacitor.ts` | setupAndroidBackHandler 改调 dispatchBack，删除 BACK_EVENT |
| `src/lib/client.ts` | add onWelcome, uiRequestPending, checkbox pending 逻辑 |
| `src/lib/host-client.ts` | snapshot 补 uiRequestPending |
| `src/app.tsx` | Session 四层迁移到 useBackLayer；connect 改 onWelcome 写 hash+记录 |
| `src/components/shell/Composer.tsx` | checkbox pending 禁用 + helpText |
| `src/components/shell/SessionsSheet.tsx` | 常挂载 + visible/closing 状态机 + back 层注册 |
| `src/components/shell/HostManager.tsx` | useBackLayer 注册 |
| `src/components/shell/ConnectScreen.tsx` | useBackLayer scanner + 移除提前 rememberHost |
| `src/components/shell/HeaderBar.tsx` | ≤520px 面板折叠 + useBackLayer panelMenu |
| `src/components/shell/shell.css` | 退场动画 keyframes + reduced-motion 豁免 + panel-menu 样式 |
| `test/back-stack.test.ts` | 新建 |
| `test/sessions-sheet.test.tsx` | 新建 |
| `test/ask-multi.test.tsx` | 新建 |
| `test/welcome-hook.test.ts` | 新建 |
| `test/header-bar-narrow.test.tsx` | 新建 |

## 12.1 移动端 MCP App 与实时终端

- 会话里带 `ui://` 资源的 MCP 工具在手机上挂载交互式 `McpAppFrame`，通过 collab / daemon 的 `mcp.apps.readResource` 拉取 HTML，并用 `mcp.apps.callTool` / `updateModelContext` 回写。加载失败给出重试，不再只显示 URI 预览条。
- 工作区终端在 `terminal.attach` 之后消费宿主推送的 `terminal-event`（`terminal-output` / `terminal-exit` / `terminal-state`），合并触发 `terminal.read`。attach 已回放尾部，因此不把事件 payload 直接追加进缓冲区。旧宿主不推送事件时，仍以较慢的安全轮询刷新。
- Live Updates 通知点击走 `musepi://session/<id>`，打开当前焦点会话。系统分享同时接受 `ACTION_SEND` 与图库常用的 `ACTION_SEND_MULTIPLE`。
- 手机壳通过 collab 拉取宿主插件时请求 `extensions.list` 的 `delivery: "url"`。内联全部编译模块会超过中继 16 MiB 帧上限，宿主套接字被关闭，手机会停在重连。页面源站提供不了 `/extensions/artifacts/*`，回环产物地址也到不了手机，因此模块和样式再经 `extensions.artifact` 按页读取。单条 RPC 结果若仍超过 8 MiB，宿主返回错误并保持连接。

## 13. 主机管理、恢复与远程审批

- `lib/hosts.ts` 统一保存主机元数据与候选路径。公开元数据不含完整房间链接；原生壳把新凭证写入 Android Keystore／iOS Keychain，不新增 localStorage 明文镜像。旧最近连接仅在凭证写入成功后迁移。
- 多线路自动切换：share 链接在密钥之后以 `~<base64url(备用 origin 列表)>` 携带同一房间的备用地址（局域网地址、tailnet 名、隧道 URL，含主地址上限 8 条；无备用时链接与旧格式逐字节一致）。`CollabSocket` 按「上次成功者优先、其余按序」逐个试握手（单候选 6s 超时），赢家记为首选；`rememberHost` 把实际连通线路排到候选首位持久化。LAN share 生成时把全部网卡地址（明文/TLS 两套）与 tailnet Serve 地址分别下发给 link/webLink 两种形态。已保存电脑与主机管理显示线路条数（副标题统一走 `hostSubtitle`）；横幅不显示拨号地址（OpenCode/OpenMausBot/ds-bot/dsh-mobile 均然），重连先静默 1.5s 宽限期（`Banners`，OpenCode `showsRecovery` 同款），过期才出通用文案横幅。
- 连接页和会话顶栏 HostManager 共用同一份主机列表。支持添加、切换、重命名、删除；删除当前主机或添加主机会退出当前会话并回到连接页。列表仅展示地址，不展示 E2E key 或写入令牌。
- 配对表单按 comma「Add device」单页向导的结构排版（标题/正文/字段/主按钮/脚注）：字段纵向堆叠加标签，不再在窄屏上一行挤三个控件。近场发现：daemon 在配对端点就绪期间以 UDP 广播信标（端口 47653，载荷仅名称+配对端口，无秘密）宣告自己；Android 壳的 LanDiscovery 插件在配对表单打开时持多播锁监听并回传「附近的电脑」，点选即填充配对主机。能力探测在网页层完成——浏览器/PWA 没有监听能力，界面不渲染发现区、不做假扫描；页面本身来自局域网地址时仍自动预填配对主机，已保存的局域网电脑仍以快捷芯片一键填充。鸿蒙原生监听待补（协议已就绪，差 ArkTS UDP 监听器与真机验证）。
- 连接页（主页）窄屏版式：卡片顶端锚定并满高（内容在上、「暂时跳过」钉底、超高时卡内滚动），不再多边居中留死带；英雄标题收敛为 26px semibold，方法与已保存行间距收紧到首屏可容纳「已保存 + 扫码 + 两种添加方式」。宽屏仍居中卡片。
- 双端层级一致性：已保存电脑在连接页第一顺位（先于新建连接方式），网页端与鸿蒙原生连接页同序；卡片圆角向网页 token 对齐（卡片 16、主按钮 12）。鸿蒙原生页面的视觉一致性以静态核对为准，真机复验待设备环境。
- 启动优先级：显式 hash → 原生冷启动深链 → `/__daemon.json` 本地 HostClient → 最近保存的 Peer 主机。连接代数与取消标记防止慢探测覆盖用户的新连接。
- CollabSocket 自己负责 live／reconnecting 状态的重连。应用层只在 Peer 已 ended，或允许自动恢复的空状态下响应回前台／online；HostClient 不重复建连。用户主动退出后，自动恢复保持关闭，直到下一次显式连接。
- 可写 Peer 通过 `approval-request`／`approval-response` 处理工具审批。daemon ApprovalBridge 是唯一结算方；主机完成后所有设备同步清除请求。只读 Peer 不接收审批，welcome、会话结束、工作区目录与取消聚焦都会清理过期请求。
- 可写 Peer 通过 `ask-request`／`ask-request-end` 接收焦点会话上未回答的询问，对话卡用 `ask-response` 交回 `session.askAnswer` 同形的答案。协作协议版本因此升到 4：旧 Peer 会丢掉这些帧，询问会一直挂起。只读 Peer 不接收询问。
- 手机入口加载 `styles/mobile-ask-card.css`，给询问卡标题、选项和提交按钮排版。选项行和关闭控件不低于 44px。头图标在缺少桌面工具类时仍保持固定尺寸，避免图标撑满停靠区、挡住作答。询问停靠区排在输入框上方；输入框已经为悬浮 Tab 栏留出底部空间，停靠区若排在输入框之后，提交按钮会落到 Tab 栏下面。
- 桌面分享对话框使用 `RemoteAccessDialog` 与 `remote-access.start/status/stop/pair.generate`。旧 `collab.*` RPC、`/collab` 深链和协议包保持兼容，不建立第二套分享状态。

## 14. 2026-11-08 界面与生命周期专项核对

参照 `references/bitfun`（`src/apps/mobile/design-system`、`remote-session-lifecycle.md`、
`src/mobile-web`）与 `references/comma`（`clients/apps/android/docs/DESIGN.md`
§6 动效、`design-foundation.md` 弹簧用法）逐屏核对，修复 11 项。

### 14.1 可达性与信息架构

- **单会话主机没有设置入口**：`sessions === null` 时不渲染 SessionsSheet（设置/电脑管理/退出都在它
  的 footer 里），而 `<840px` 又隐藏 theme/accent/language/hosts/leave —— 设置页、断开连接、
  管理电脑三个入口同时消失。修复：`settings` 加入 `PANEL_BUTTONS`（面板菜单最后一项，
  wide 档同排图标按钮）。`HeaderBar.tsx`。
- **水合期冒充空会话**：`selectWorkspaceSession` 立刻清空 entries 且 `phase=waiting`，
  `WelcomeHint` 与建议 chips 把"正在载入历史"渲染成"全新会话"。修复：`hydrating`
  （`entries` 空 + 无 stream + 非 live）显示骨架屏并抑制空态问候与 chips；
  chips 的 `empty` 现在要求 live 或新会话草稿。`TranscriptSkeleton.tsx`（新增）、`app.tsx`、
  `Composer.tsx`、`shell.css`。

### 14.2 键盘与安全区

- **浏览器/PWA 双重键盘补偿**：`.sh-app` 高度已跟随 `visualViewport.height`，视觉视口
  fallback 又写了一次 `--mp-keyboard-inset`，composer 被抬高整整一个键盘高度（双指缩放同理）。
  修复：fallback 移除，浏览器路径由容器高度负责、原生壳由 inset 负责，一屏一套机制。
  `mobile.tsx`。
- **Sheet 搜索框被 IME 遮挡**：`.ss-backdrop` 无键盘 inset，`resize:none` 下布局不收缩，
  会话搜索与添加电脑表单被键盘盖住。修复：`.ss-backdrop` 加 `padding-bottom: var(--mp-keyboard-inset)`。
- **Banner / Toast 压在系统栏下**：`.sh-banner` 固定 `top:8px`、`.sh-toasts` 固定 `bottom:12px`，
  沉浸式壳里分别压在状态栏和手势条下。修复：补 `--safe-top` / `--safe-bottom` + 键盘 inset。

### 14.3 触控与动效

- **会话行滑动删除在触屏失效**：`.ss-item` 缺 `touch-action: pan-y`，纵向列表抢走手势。
  修复：`touch-action: pan-y` + `transform` 过渡。
- **拖拽/滑动松手是硬切**：sheet 拖拽与行滑动只看位移、不看速度，松手瞬移。按 comma §6.1
  改为速度优先（`lib/drag-settle.ts`：松手速度先决定结果，再决定 settle 时长；
  `isFlick` ≈650px/s；进度不夹 0–1），`requestAnimationFrame` 弹簧积分是后续上限。
- **扫码重复连接**：成功闪屏 380ms 内每帧都重新解码并各自 `setTimeout(onResult)`，
  一次扫码可建多个 PeerClient。修复：`accepted` 闩锁 + 后台释放摄像头、回前台重取。
- **haptics 全部静默**：合并后 manifest 缺 `VIBRATE`，WebView 的 `navigator.vibrate`
  被平台丢弃，§5.2 反馈表空转。修复：manifest 加 `VIBRATE`。
- **冷启动品牌动效**：`BootSplash` 固定 1.66s 且不尊重 `prefers-reduced-motion`。
  修复：reduced-motion 直接跳过（与 design-system 契约一致）。

### 14.4 连接生命周期

- **半开连接无感知**：collab 线没有心跳，Wi-Fi 切蜂窝 / NAT 超时 / Doze 冻结不会触发
  `close`，UI 一直显示 live；`rpc` 也没有超时（`_opts` 从未实现），发送按钮可永久卡在
  "sending"。修复：`lib/connection-health.ts` 15s 探测 + 5s 超时 + 一次 1.2s 重试，
  两次失败走 `rejoin` 重建（重新 hello/welcome + 全量快照），回前台立即探测；
  host 侧新增 `ping` RPC（任何回包——含错误——都证明双向通路）；`rpc` 实现
  `opts.timeoutMs`；草稿首条消息的 `session.create` 与附件分片上传加 20s/120s 上限。
  `collab/host.ts`、`lib/client.ts`、`lib/attachment-upload.ts`、`app.tsx`。
- **切会话带着草稿走、被杀即丢**：Composer 的 text/attachments 是纯组件状态且无 key。
  修复：草稿按 `连接::会话` 存 localStorage（`lib/drafts.ts`），切换时落盘并在发起会话
  切换后按发送前的 key 清理；附件 chip 随会话切换丢弃（预览 URL 与 blob 引用属于旧会话）。
- **通知误报**：`lastNotifiedRef` 初值 0，后台任何状态帧（progress/agents）都会把旧的
  assistant 消息重推。修复：订阅时以当前最后一条 assistant 时间为基线。
- **返回键吞 IME**：`backButton` 无条件走层栈，草稿页直接 `exitApp`。修复：
  `--mp-keyboard-inset > 0` 时先 blur 并消费该次返回（`dismissKeyboardIfOpen`）。

### 14.5 物理密度文字缩放

- 15px 在 460ppi 手机与 415ppi 平板上物理尺寸不同。按 design-system `text_scale`：
  `xdpi / density / 153.3`，夹在 [0.85, 1.18]，**只乘文字**（`--mp-text-scale` 进
  `--ui-font-size`，几何不动）。数值来自新增的 `Insets.getDisplayMetrics`
  （`InsetsPlugin.java`），无桥接的壳保持 1。`lib/text-scale.ts`（新增）。

### 14.6 未做（记录在案）

- HarmonyOS 返回键：已补齐实现（`Index.onBackPress()` 先收键盘、再走页面层栈、
  最后交回系统；页面经 `harmonyNative.setBackDepth` 同步层栈深度，因为 `onBackPress`
  必须同步作答而 `runJavaScript` 是异步的）。**已编译通过**（CLT 26.0.0.865 + SDK API 26，
  ArkTS 零 error 零 warn，产出 `entry-default-unsigned.hap`）；补这一轮时还修掉了原先
  从未暴露的编译错误：`web_webview` 不存在（应为 `webview`）、`window.getWindowAvoidArea`
  是实例方法不是静态方法、`onKeyboardHeightChange` 是 window 事件不是 `Web` 属性、
  `notificationManager.setNotificationBadgeNumber` 不存在（应为 `setBadgeNumber`）、
  缺 `entry/hvigorfile.ts`、hvigor 5→6 的 `modelVersion`；**签名也已通过**（见下）。
- 签名已通（`entry-default-signed.hap`，材料在 `~/.ohos/config/`，配置机器绑定不入库）。
- 真机/模拟器验收仍未做：无 USB 设备；模拟器要固件虚拟化，本机
  `VirtualizationFirmwareEnabled = False`。接上开了调试的鸿蒙手机即可 `devecocli run`，
  再用 `devecocli ui` 读界面状态验收「先收键盘 → 关 sheet → 退应用」三段。
  弹簧 settle 与扫码去重的手感也一并到那时复核。
- `rpc` 默认超时仍为"无"（长任务如 `stt.transcribe` 需要）；只有移动端热点路径显式传入。
- rAF 动画在页面隐藏时由平台自动暂停，`DotMatrixMark` 另有 IntersectionObserver 离屏门控，
  本轮未再加显式暂停。

## 15. 会话树、可访问性与动效基线（2026-11-18）

### 15.1 移动端会话树

转录上方新增一条根→叶面包屑（`components/transcript/tree-outline-nav.tsx`，拓扑派生在
`tree-outline.ts`）。点击任一段调用 `session.branchAt` 把叶子移过去，旧尾部保留为兄弟
分支；当前叶已有子节点时提示「再发送会创建新分支」；撤回后给一行可撤销提示。

撤回语义此前有缺陷：`branchAt` 返回的 `editorText` 被直接重发，等于当场提交新分支，
撤销因此没有意义。现在只移动叶子，不重发。

### 15.2 可访问性

- 会话行滑动动作（重命名/删除/删除确认）与改名输入补 `:focus-visible`，复用 `--ring`。
  环用 `outline-offset: -2px`：两者都在 `overflow: hidden` 的滑动容器里，外扩会被裁掉。
- 行状态从 `aria-hidden` 纯圆点改为可读出的「运行中 / 已暂停」（`role="img"` + 名称），
  空闲行不播报；当前会话带 `aria-current`。
- 触控目标补漏：后台任务按钮（22px）、文件树箭头（16px）、扫码关闭（40px）、
  收起态侧栏（实宽 34px 会裁掉 48px 的切换钮，故取 66px = 48 + 内边距 + 边框）。

### 15.3 减少动态效果

系统开启「减少动态效果」时，23 个常驻无限动画停帧（两份样式表共 21 处新增
`prefers-reduced-motion` 块）。`.gui-motion-off` 仍只在桌面写入，移动端不依赖它。

`.gui-shiny-text` 不能只写 `animation: none`：关键帧停在负 `background-position` 会只剩
近乎透明的渐变边缘，文字不可读，因此同时退回普通文字填充。

守卫：`test/reduced-motion-coverage.test.ts` 静态解析两份 CSS，要求每个
`animation-iteration-count: infinite` 选择器都被一条**更靠后**的 reduce 规则覆盖
（只存在不够——媒体查询不改优先级，放前面会被后续基础规则压掉）。

### 15.4 令牌体检结论

`docs/review/2026-11-17-mobile-ui-token-audit.md`：颜色已高度令牌化（裸值 4.8%/8.4%），
间距几乎未做（91.5%/98.8%），阴影与动效时长居中。`--space-*` 已定义但两份文件只用了
59 次/4 次。间距阶梯与真实用量错位（6px、10px 不在 4 的倍数阶梯上），需要产品先决定
是补半步令牌还是归并，本次不动。

### 15.5 未验证

- 全部移动端改动只做到编译与静态断言级：无真机、无浏览器。`pointer: coarse` 的实际
  命中盒、`prefers-reduced-motion` 在 ArkWeb 上是否生效、读屏播报顺序均未实测。
- 鸿蒙从零编译 33/33 通过、Android `assembleDebug` 通过，均不代表运行时可验收。

### 15.6 真机验收（2026-11-18，HUAWEI Pura X Max / HarmonyOS 7.0.0 / API 26）

首次在真机上跑通安装 → 启动 → 连接 → 输入。

**通过的项**

- `devecocli signature generate --type debug` → `entry-default-signed.hap` → 安装 → `devecocli run`：`Smoke: PASS`。
- 原生 ArkUI 悬浮 Tabs（API 26 `barFloatingStyle`）：点「设置」正确打开设置页，栏体保持悬浮。
- 键盘适配：输入框随键盘上移，未被遮挡（`.sh-composer` 的 inset 链路在真机上成立）。
- 端到端消息链路：手机 → LAN 中继 → daemon 收到 prompt；daemon 的错误也正确回传显示在手机上。
- 证书弹窗点「继续访问」后页面可正常渲染。

**发现的问题**

1. **手机端会话区空白。** `app.tsx` 的 `inWorkspace` 要求 `!mobile`，手机上恒为假，因此永远不进会话列表；同时没有自动聚焦任何会话，`focusedSessionId === null` 走进草稿分支。daemon 里确实有 live 会话，界面却两者都不显示。
2. **折叠屏断点失效。** 真机 `innerWidth = 940`，超过 `PHONE_MAX_WIDTH = 840`，`isTouchSurface()` 为 false。壳内仍进移动布局是因为 `isMobileShell()` 认出了 `harmonyNative`；**同一份页面用浏览器打开就退回桌面布局**。这是「手机浏览器拿到手机 IA」这条契约在宽屏设备上的缺口。
3. **共享链接是自签名证书。** 系统浏览器每次都弹「证书不可信」，必须手动点「继续访问」。中继证书 `CN=musepi-collab lan` 自签，手机不信任。
4. **手机连不上中继（环境侧）。** `192.168.31.16` 与 `172.21.32.1` 在手机上均不通；Windows 防火墙三个配置文件全开且没有 7654/7655 入站规则。首次连接成功过一次，之后不再通。加放行规则需要管理员权限，未执行。

**未验证**

- 返回键三段行为（先收键盘 → 关 sheet → 退应用）：`hdc` 模拟的左边缘滑动被系统识别成「最近任务」，未触发应用返回；设置页在布局树里也没有可见返回按钮。
- 会话列表滑动、会话树面包屑：受问题 1 阻塞，会话区为空无法进入会话。

### 15.8 品牌标识与客户端对齐（2026-11-18）

鸿蒙壳的连接页此前把 `app_icon` 放大到 **72px** 居中当主视觉，而客户端的连接页
**没有**这个大球——客户端的身份只出现在顶栏的 lockup（28px 球 +「MusePi」文字，
`shell.css:1979` `.sh-lockup`）。点阵字 `DotMatrixMark` 在客户端已于
`shell.css:5031` 全面废弃（`display: none`，注释写明「the lockup carries the
identity」），只剩启动画面在用。

所以鸿蒙壳自成一派：它既没有客户端的顶栏 lockup 形态，又多了一个客户端根本不
存在的大球。修正：连接页中央去掉 72px 大球，只留标题与副标题，与客户端一致；
顶栏保持 26px 小球 + 文字的 lockup。

### 15.9 图标资源：鸿蒙与客户端对齐（2026-11-18）

把三套图标渲染出来并排对比后，发现**鸿蒙的图标资源从未与客户端同步过**：

| 资源 | 造型 |
| --- | --- |
| `apps/desktop/build/icon.png`（客户端应用图标） | 金色 IP 球体 + 耳机 + 两只眼 + 微笑，深色点阵卡片 |
| `packages/client-core/public/favicon.svg`（web favicon） | 同一套 |
| `apps/mobile/.../ic_launcher.png`（Android 启动器） | 同一套 |
| `apps/harmony/.../app_icon.svg`（鸿蒙） | **另一套**：小球居中、脸在中间偏下、没有耳机 |

之前只把鸿蒙那套的 `oklch()` 换成 sRGB，等于把一套旧图标的颜色修对了——方向错了。

修正：鸿蒙的 `app_icon.svg` 改为客户端主文件 `apps/desktop/build/icon.svg`（品牌 S5，
IP 球体 + 耳机 + 表情），其中 21 处 `oklch()` 全部换算为等价 sRGB（ArkUI 的 SVG
光栅器不解析该函数）。entry 与 AppScope 两份都换。

**鸿蒙的 `media` 目录只接受 SVG**：换成 PNG 后应用直接白屏，设备日志报
`DeliverResource, PluginMgr resType 1002 no lib register`。PNG 需走 `rawfile`。

界面内的小图标（26px 行首、连接页、启动器图标、启动窗口图标）全部指向同一个
`app_icon`，不再有「小尺寸版」这种变体。

**托盘图标也换成同一套造型**。原先是「球体挖空头带」的旧剪影，没有眼睛也没有微笑，
与标准图标不是一个语言。现改为品牌球体的单色版：
- 实心帧（未读/忙碌）：填实的球，脸部**镂空**——托盘运行时会把所有 RGB 重写成任务栏
  颜色，细节必须活在 alpha 通道里，用第二颜色画的脸会被抹掉；
- 空心帧（空闲）：线稿球。

形状差异保留（Windows 靠形状区分状态，因为 `Shell_NotifyIcon` 不支持部分透明）。
两个 SVG 源（`build/icon-tray-solid.svg` / `icon-tray-hollow.svg`）同步更新，
`scripts/render-brand-assets.mjs` → `regen-brand-icons.py` → base64 这条链
下次重新生成时不会退回旧造型。

### 15.7 真机发现并修复的三处缺陷（2026-11-18）

**1. 界面材质的滑块点了不生效**

真机复现：把滑块从「极薄」点到最左，滑块值确实变成 `0.000000`，但两处文案
（详情页标题与列表页摘要）仍显示「极薄」。

原因：`Slider` 的 `value` 绑 `materialStep()`，它读 `@State material`；而
`onChange` 只在 `pick()` 的回调里赋值 `material`，那个回调又包在 `animateTo` 内，
状态从未被同步写入——于是控件自己弹回原位，偏好却已经在底下变了。

另外点击轨道只触发 `SliderChangeMode.Click`（不伴随 `End`），所以两个提交模式都
要判断。修复：先同步 `this.material`，再 `commit()` 写存储。

**2. 启动图标是黑色的**

`app_icon.svg` 的径向渐变用了三处 `oklch()`。ArkUI 的 SVG 光栅器不解析
`oklch()`，渐变整体失效，图标退化成一块黑圆盘——这正是「颜色没渲染出来、看起来
像另一个旧图标」的成因。等价 sRGB：`#F7D69F` / `#B1873D` / `#4B2F00`
（entry 与 AppScope 两份都要改，启动器读的是 AppScope 那份）。

**3. 折叠屏展开后浏览器里退回桌面布局**

真机实测：`hover: none` 为真、`pointer: coarse` 为**假**（折叠屏的主指针是触控板），
`innerWidth` 940。原判据 `(hover: none) and (pointer: coarse)` 因此在真机上失效，
而 `PHONE_MAX_WIDTH = 840` 又把展开态排除在外。

修复：触屏信号改用 `hover: none`（这才是「无法悬停」的真实含义），宽度上限放宽
到 1100 以覆盖折叠屏展开态。宽度上限仍然保留——否则带触控屏的笔记本会把窄窗口
也拖进手机布局，而拖窄桌面窗口必须保留工作区目录。

**4. 材质名称与实际材质整体错位一档**（真机发现）

存储值就是 shell 的 `uiMaterial.ImmersiveStyle` 索引（`Index.currentMaterial`）：
`0`=REGULAR 精美、`1`=THICK 均衡、`2`=THIN 轻柔、`3`=ULTRA_THIN 极薄。但
`materialValue()` 把 `1` 当作精美、`0` 当作均衡，`materialStep()` 同样偏移一位——
于是滑块停在「精美」的位置、名字却写「均衡」，滑块两端标签也反了（左「极薄」
右「精美」）。真机上把滑块拖到最左会显示「极薄」，而底栏其实是最厚的材质。

修复：三处映射统一到同一条阶梯（0 精美 / 1 均衡 / 2 轻柔 / 3 极薄），两端标签方向
随之改正。

**5. ArkUI 的 `@Builder` 参数按值传递，列表摘要不跟随状态**

`navRow(..., this.materialValue(), ...)` 在父级构建时就把名称算成字符串传入，Builder
参数再被固定下来；于是滑块动了、详情页文案跟着变了，列表摘要却停在旧值——切走再
切回也不变（真机确认）。

修复：新增 `materialNavRow`，在 Builder 体内直接读 `this.material`，让 ArkUI 建立
状态依赖并重绘。其余行传的是常量，不受影响。

**模拟器复验（MusePiFold，HarmonyOS 7.0.0 / API 26）**

真机最后因再次锁屏未复验的两项，在折叠屏模拟器上补齐：

- 材质滑块：点最右 → 滑块 `3.000000`，详情页文案「极薄」，**左侧列表摘要同步变为
  「极薄」**（`materialNavRow` 生效），两端标签左「精美」右「极薄」，方向正确。
- 启动图标：截图确认为金色球面脸，不是黑圆盘。
- 原生会话列表：用 `harmonyNative.openSessionsSheet` 注入两条会话，ArkUI 的
  `List` + `Search` + 分组标题（「正在运行」）渲染正常，当前会话带勾选，状态点区分
  运行中/空闲。

**断点信号在两个平台上恰好相反**

| 平台 | `hover: none` | `pointer: coarse` | 宽度 |
| --- | --- | --- | --- |
| 真机 Pura X Max | **真** | 假 | 940 |
| 模拟器 MusePiFold | 假 | **真** | 708 |

用 `pointer: coarse` 会在真机上失效（折叠屏的主指针是触控板）；用 `hover: none` 会在
模拟器上不误判。**`hover: none` 是唯一两边都正确的信号**，已写进
`test/surface.test.ts`（两条用例分别钉住真机与模拟器的信号组合）。

**「会话区空白」不是缺陷**

真机浏览器里看到的空白，实际是「连上了但页面走了桌面布局」：桌面形态下
`emptySlot` 为 `undefined`，转录区什么都不渲染。手机形态永远有 `emptySlot`
（草稿态是欢迎提示，水合中是骨架屏），所以不会出现空白。断点修复消除了这个前提，
并新增契约测试 `app-mobile-navigation.test.tsx`「never leaves the transcript area
blank on a phone surface」钉住它。

**仍未复验**：真机上的返回键三段行为（先收键盘 → 关 sheet → 退应用）——`hdc` 模拟的
左边缘滑动被系统识别成「最近任务」，而设置页在布局树里没有可见返回按钮，只能靠系统
手势。

**会话区空白这一条仍未定位**：之前观察到的空白发生在**系统浏览器**里（shell 未装
在浏览器中），而壳内的草稿态实测是正常的（有欢迎提示与输入框）。壳内是否也有空白
需要解锁后在壳内复验，不能据浏览器现象下结论。

### 语音呼吸球上滑取消与折叠半开审批停靠

- **语音呼吸球与上滑取消**（`lib/voice-cancel-gesture.ts`、`components/shell/Composer.tsx`、`shell.css`）：录音条指示器使用呼吸光球（`.sh-voice-orb`，`border-radius: var(--radius-full)`、`contain: layout style paint`，仅合成层 `transform`/`opacity` 动画）。触屏按住录音条（非按钮区域）向上拖动 `≥ 56px` 时进入取消预备态（`data-cancel-armed="true"`，色板切至 `--err`），复用 `createThresholdHaptic`（滞回 `8px`）只在跨越阈值时触发一次 `tick` 触觉；松手即取消，退回 `48px` 以内则解除武装不取消。显式 `✕` 取消与完成按钮始终保留，手势不作为唯一入口。减弱动态效果（`prefers-reduced-motion: reduce`）与 `:root.gui-motion-off` 下停用全部呼吸动画与过渡。
- **折叠屏半开审批停靠与姿态过渡**（`styles/fold-posture.css`）：`[data-harmony-fold="half"]` 模式下，待审批卡片 `.sh-approval` 停靠于下半操作区（`bottom: 12px; top: auto; max-height: 36vh`），书本模式（`[data-harmony-crease="vertical"]`）停靠于右侧操作区（`right: 12px; width: min(380px, calc(42% - 24px))`），不跨折痕。`[data-harmony-fold]` 下的 `.sh-main`、`.sh-composer`、`.sh-transcript` 仅对显式几何属性（`max-width`、`padding-bottom`、`border-radius`、`transform`、`opacity`）使用 `var(--motion-spatial-default)` 过渡，并在减弱动态效果与 `:root.gui-motion-off` 下完全禁用。
