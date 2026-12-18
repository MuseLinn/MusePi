---
layout: default
title: 右栏契约
status: living
summary: rail、标签带与 git 面板——同一个工作区，同一个宽度，同一个活动表面，一套入口规则。
scope:
  - packages/client/ui-panel/src/client/ContextPanel.tsx
  - packages/client/ui-layout/src/client/RightRail.tsx
  - packages/client/ui-layout/src/client/surface-tabs.tsx
  - apps/desktop/src/plugins/panel-git
  - apps/desktop/src/plugins/panel-notes
  - apps/desktop/src/plugins/panel-artifacts
  - packages/client-core/src/lib/panel-tabs.ts
  - apps/desktop/src/styles
lang: zh-CN
---

# 右栏契约

[English](right-panel.md) | 中文

> 本文拥有右手边的工作区：启动各表面的 rail、承载它们的标签带、住在其中一个标签里的 git 面板，以及它们共享的宽度与 keep-alive 规则。弹窗与浮层行为见 `docs/gui/design.md`；组件目录见 `docs/gui/components.md`。
## rail

- **拖拽排序**:`@dnd-kit` 全套(PointerSensor distance 8 + TouchSensor delay 200/tolerance 6),在**完整 order** 上 arrayMove 后整表回写 localStorage(`writeSurfaceOrder`)。扩展槽 tab(`ext:`)不进 SortableContext。
- **⌘/Ctrl 长按揭示序号**:按住修饰键 500ms → rail 图标右上角显示 1..N(对应 ⌘1..8 跳转);松开、失焦、或真的按了数字键即消费并消除,下次按住才回来。app.tsx 的 ⌘1..8 处理器不变,这边只负责可视化。
- **角标**:live 计数(当前仅 git 变更文件数,99+ 封顶)优先于序号;序号只在修饰键长按时出现。a11y 标签把计数读进 `aria-label`(「git,3 个已更改文件」)。
- **富 tooltip**:registry 每项带可选 `description`(i18n key);hover 与键盘焦点共用 150ms 延迟,触屏静止长按 500ms 后打开、释放关闭。单个 portal 由 rail 层托管(`RailTooltip`),优先显示在图标左侧,但通过 flip/shift 保持在视口内,并在滚动、滚轮移动和缩放时跟随锚点。提示使用共享 tooltip 层，层级高于受管浏览器页面宿主。窗口失焦或锚点断开时立即关闭。Escape 不移动焦点即可关闭;拖拽中抑制。显隐只过渡透明度,减少动态效果时立即完成。普通提示与富提示共用 L2 玻璃材质，但不改变既有浮层层级。
- **导航 rail 不挂滚动条**:导航 rail 的滚动容器保留 `scrollbar-width: none` + `::-webkit-scrollbar { display: none }` 与 `overflow-x: clip`，折叠与边缘羽化自行处理溢出。原生滚动条不得覆盖图标或在这里生成横向拇指；右侧工具栏同样就地退出。皮肤宽度收在 6–16px，装饰后的条仍退到内容之后。
- **不做**:surface 显示/隐藏配置弹窗(openchamber 的 equalizer 入口)——右键隐藏 + overflow 恢复已覆盖,不做弹窗。
- **rail 右键隐藏**:rail 图标右键 →「隐藏表面」(`ContextMenu`;图标按钮仍是唯一的拖拽 activator)。隐藏 id 持久化,rail、⌘1..8 跳转、陈旧顺序回填三处过滤;已打开的面板不强制关闭。从「…」overflow 菜单「显示已隐藏的表面」分区逐个恢复(有隐藏项时 overflow 按钮常显)。
- **单一面板宽度**:右侧面板是一个工作区,所有标签共享 `musepi-gui-right-width`(200–1200 钳制);切换标签不再改变宽度。旧 `musepi-gui-right-widths` 中首个有效值迁移到共享键,拖拽结束也只写共享键。`ContextPanel` 是唯一宽度所有者。
- **选中会话自动揭示**:选中或新建会话时,展开其项目以及挡住它的父会话链(每个选中 id 只揭示一次)。无关的手动折叠项目与子树保持不变,导航不会退化成「全部展开」。
- **has-content 回退规则**:无显式判定的 has-content 退到"有打开 tab 即见"(`openSurfaces` 由 ChatView → RightRail → ctx);暂无内置翻转,翻转是一行产品决策。
- **rail 与面板属于壳层**:工作区行同时承载场景栈(欢迎或会话)、面板宿主与 rail,三者是兄弟节点,因此 rail 不随场景切换重建,欢迎页也保留它(openchamber 布局对齐);面板在欢迎页打开即显示零 tab 导航页。registry 描述符可声明 `requiresSession`:无会话时 rail 隐藏这些表面,空态页与「+」菜单把它们列为禁用项并给出 `general.sessionRequired` 提示。会话前的 tab 集以所选项目为键,创建会话后切换到会话键(工作区 tab 不迁移)。
- **两侧 rail 共用同一个窗口内距**:左 rail 是 `.gui-main` 的直接子项,它的卡片 gutter 就是窗口内距。右 rail 是 `.gui-chat-surface` 里的最后一张卡,而该 surface 已经承担同一个窗口 gutter,所以右 rail 只保留起始侧 gutter(rail 与卡之间那道缝),去掉末尾那道——它自带的末尾 gutter 在窗口右缘上叠了第二个 8px,使右侧内距是左侧的两倍。上下两侧仍与其它卡片一样是两道 gutter:surface 底部没有竖向 gutter,顶部的则被折掉。由 `test/rail-window-inset.test.ts` 断言。

## 标签带

> 背景：tab-primary 模型（`lib/panel-tabs.ts`，openchamber ContextPanel parity——一条标签带容纳所有表面的视图，rail 只是 launcher）自 2026-09-15 已在架构层落地，但交互层一直缺位：rail 点击开出的是无 target 的占位标签（身份恒 `surface::`），每个表面永远只有一个 rail 开的标签，标签带退化成 rail 的一对一镜像。M1.12 补的就是交互层，模型层不动。**中心浮面多表面容器已评估并否决**（2026-09-29，小袁总）：产品维持 codex 式布局——主会话独占中心浮面，终端/代码/看板/预览等附加表面全部由右侧面板标签承载。

### 布局契约（不变）

面板内容在左，44px `RightRail` 贴客户端工作区右缘（`ChatView.tsx` ~2507，与面板互为兄弟节点）。结构零改动，本章只加交互、删一个视觉态。

### rail 语义——纯 launcher

- **取消常态高亮**。rail 不再随活动标签保持点亮（仅悬停高亮）。"当前哪个标签在活动"只由标签带表达。理由（小袁总，原型评审）：点亮的 rail 图标读起来像实例标签，而它不是。
- 单击 = open-or-focus：该表面已有标签则聚焦最近一个；否则开其占位标签。活动表面的 rail 项在面板已开时再点 = 收起面板（沿用现有 RightRail 语义，Chrome 侧边栏式），不变。
- **中键或 ⌘/Ctrl+点击 = 新实例**（永不聚焦）：新开一个该表面标签并立即选 target（文件→目录选择、笔记→新建、浏览器→地址输入、其他→表面默认）。修饰键分支不得触发收起面板。
- 键盘 `Mod+1..N` 维持现有 jump 语义（focus-or-open）；本批次不加新实例快捷键。

### 标签带契约

- 身份仍是 `surface::target`（`panelTabId`，`lib/panel-tabs.ts:64`）：target 为实例地址（文件路径 / note id），浏览器则使用受管标签 id。`surface::`（空 target）仍是支持占位表面的占位标签——无打开标签时 rail 点开占位，首个真实打开替换占位。浏览器标签始终解析到受管标签 id，不再打开占位。
- 标签带头部「**+**」开新实例菜单，按表面分组：每项带表面图标 + 新实例动作与其 target 选择器（文件→目录、笔记→新建、浏览器→新建空白受管标签）。位置：标签带第一个子节点，常驻不被挤出（标签在其下横向滚动）。
- 默认每表面预算维持 `PANEL_TABS_MAX_PER_SURFACE = 12`（openchamber parity）：逐出消耗该表面最旧的非活动标签。「+」遇预算打满时聚焦最旧标签并 toast 提示，不静默逐出。浏览器投影不设该上限，因为关闭投影也会关闭对应受管 peer；纯展示预算不得静默销毁浏览器会话。
- 溢出横向滚动，沿用现有左右羽化（`--gui-fade-x`，gui-chat.css horizontal 段）；标签带永不折行。

### 标签交互

- **右键菜单**：浏览器标签提供随状态变化的动作列表——在右侧新建、刷新、复制、重命名、复制网址、外部打开、静音/取消静音、关闭、关闭其他、关闭右侧。空白页禁用页面动作；外部打开额外要求 HTTP(S)；最右侧标签禁用关闭右侧。复制浏览器标签按源 URL 新建受管标签而不是复制面板身份，用户重命名在本次运行内覆盖后续页面标题。其他表面保留复制、关闭、关闭其他与关闭全部。菜单动效与材质走 §5u（L2 float 配方 + `--spring-liquid`）。
- **面板状态按会话隔离**：右侧面板标签布局以聊天会话为存储键，受管浏览器标签带 owner 会话。切换会话恢复该会话自己的分栏、标签顺序和浏览器标签；其他会话的标签与 webview 保持挂载但不可见，因此 A 会话的网页不会出现在 B 会话。Agent 揭示只在活动目标属于当前会话时生效。
- **标签拖拽护盾**：拖动面板标签时挂载与面板宽度拖拽相同的固定手势护盾，层级高于页面宿主。指针越过浏览器 peer 时 dnd-kit 仍持续收到 move，因此浏览器标签也能正常同列排序并拖到右半区分栏。
- **两种布局共用一个头部行**：单栏与每个分栏都经同一个头部行（`PanelHead`）渲染标签带，行高、内边距、分隔线与底部留白由该行持有；标签盒是其中唯一可收缩的部分，加号与窗口按钮保持自身宽度。标签带不再重复声明这套几何，因此开关分栏不会再改变标签行的高度。新列从分隔线处滑入，拖拽时右半区的分栏目标淡入，被拖动的标签呈现抬升；`gui-motion-off` 与 `prefers-reduced-motion` 会同时关闭这三处动效。
- **标签选中态走液态玻璃**：活动标签穿 on-pane 材质（共享中性色再叠一档底色 + 材质自己的 1px 边——上下亮带、左右暗线、底部暗渲），从不描边，也不再挂第二层 `gui-liquid-glass`：卡片已是栈中唯一的玻璃面，标签级磨砂只会去弯一层已糊的填充。强调色以同一份额混进底色与亮带（色相 pane 的规则）；未选中标签保持扁平，悬停只加一档底色。知识分段标签与产物类型 chip 共用同一配方。契约：`right-panel-heads.tsx` 探针场景 `pane-tab-glass`（活动标签的计算后内嵌边缘 + 全圆角）。
- **每个表面只有一个滚动器**：项目知识与产物和文件/轨迹一样渲染在 `FadeScroll` 之外——各自持有正文的滚动（知识内容列；产物会话列表封顶、产物库列表占满剩余高度），不再嵌套第二个滚动盒，其内边距溢出也就不会在内容完整时画出幻影滚动条。内容列在 `overflow-y: auto` 之外显式声明 `overflow-x: clip`（溢出契约）；扩展区块停靠在面板下方，不随正文滚动。
- **插件拥有的表面**：项目知识、产物、Git、后台任务、回合评审与轨迹是内置插件（`panel.tab.notes`、`panel.tab.artifacts`、`panel.tab.git`、`panel.tab.jobs`、`panel.tab.review`、`panel.tab.trajectory`；产物同时拥有 keyed `main` 的产物库整页），不再是宿主组件。宿主经 `knowledge` 通道传 agent 的 show 请求与待办交接、经 `artifacts` 通道传宿主派生的本会话文件与打开文件/浏览/打开产物库动作、经 `jobs` 通道传面板可见性（面板打开时才轮询）、经 `review` 通道传会话 entries、回合定位请求与打开文件回调（路由进文件表面）、经 `trajectory` 通道传 entries 窗口、更早历史分页与分支导航回调；Git 走标准 rpc/cwd/session props。停用任一插件，其 rail 与新建菜单入口随之消失（Git 的变更计数徽标随入口一同消失）；已打开的标签显示「插件未启用」空态，宿主不保留备用表面。agents 面的后台任务折叠段直接复用插件包里的同一个 JobsPane 组件。
- **落点判定**：`lib/panel-tab-dnd.ts` 为每个指针位置给出唯一判定，避免 `closestCenter` 在标签与整列区域之间来回跳。命中最小的包含盒优先，所以标签胜过包含它的整列；在拖动标签自己所在列的空隙松手时，重排到该列最近的其他标签；右半分栏目标不会回退成标签，因为它表示“新建一列”；在标签带外侧松手仍可落在 48px 内最近的标签上。跨列判定仍以列区域为准。
- **分栏分隔线**：两列之间是一条 7px 命中带、中间一条 1px 细线（VS Code sash / dsh divider 语义）。拖动按指针位置换算列 0 占轨道的比例，每列至少保留 160px；面板窄到放不下两列最小值时，下限退化为各占一半（另有 15% 的结构下限）。双击回到均分，聚焦后 ←/→ 每次 2%、按住 Shift 为 10%。比例随该会话的面板布局持久化，旧布局缺少该字段时按均分处理。拖动期间挂载与面板宽度拖拽相同的全屏手势护盾，指针越过浏览器 peer 也不会中断。
- 拖拽排序沿用现有 dnd-kit 实现；drop 只重排，不改变表面归属。
- 每个标签的关闭钮（×）：悬停显现，沿用现有样式；关闭活动标签激活其右邻（既有行为）。关闭浏览器投影也会关闭对应受管 peer，宿主侧发起的关闭则移除投影。

### 受管浏览器投影与控件

- 受管浏览器宿主仍是运行时与重启持久化权威。每个受管标签恰好对应一个右侧面板标签，`target` 与 `dedupeKey` 都使用受管 id；浏览器面板不再渲染内部标签条。新增/打开、激活、关闭、复制、分栏位置与 Agent 揭示都经该 id 双向协调，稳定 webview 宿主不会重挂。恢复面板时过滤持久化的 `browser` 与旧 `settings.browser` 项，由宿主恢复后重建有效投影。
- 每个内置面板标签显示注册表图标。浏览器标签使用页面 favicon，失败时回退到浏览器图标，这些视觉均为装饰。受管 id 处于忙碌或有已派发 Agent 操作时，对应标签即使在后台也显示 Agent badge，并提供可读的运行状态文本。
- 浏览器菜单根据活动受管标签派生可用性。无标签或位于 `about:blank` 时，页内查找、打印、缩放、设备工具栏显隐、页面保持焦点、截图、复制网址与硬刷新均禁用；在系统浏览器打开额外限定 HTTP(S)。下载、历史、清除浏览数据与浏览器设置保持全局可用。打印、截图、下载目录与清数据失败会显示反馈。
- **受管与外部扩展**：受管工具栏的扩展弹层只列出 `persist:musepi-managed-browser` 中实际加载的扩展，并提供真实空态。安装解压扩展必须显式选择目录并再次确认权限；移除只卸载，不删除源目录。持久化记录仅含 id/名称/版本/路径/权限，重启时重新加载，启动失败保持可见。设置 → 外部浏览器集成分别管理 Relay 状态/操作与共享 Chromium 扩展清单，这些外部内容不会出现在受管弹层。完整网址显示共用浏览器偏好 store。面板不超过 480px 时，标注、开发者工具和新建标签移入更多操作，避免重复的工具按钮把地址栏压到不可用。
- **外部 Profile 数据**：设置 → 浏览器通过共享 `Segmented` 分为常规、外部浏览器集成、数据三视图。导入只把默认 Chrome Profile 的 Cookie 和 LocalStorage 复制到共享自动化 Chromium，不包含密码、右栏 Electron 分区、Profile 选择或持续同步。
- **结构化 Agent 浏览器结果**：`status`、`read`、`screenshot` 使用与 Agent 收到的结构化结果相同的专用卡片。状态区分受控与可见标签并展示导航事实；文本展示范围、段数、截断、续读和捕获时间；截图在实际图片旁展示尺寸、字节数、路径和捕获时间。原始 JSON 收入折叠区，既有 `run` 时间线继续负责交互过程。
- **整轮来源**：每轮只用一张去重来源卡，区分读过的页面与经过的页面。结构化 `read` 和旧 `observe` 计为已读，`open`/`goto` 计为经过；重复 URL 保持首次顺序并累计打开次数，截图、点击和 `status` 不会虚构经过页面。
- **快照操作**：元素与视觉快照包含 id、捕获时间、有界分页和 60 秒标签级有效期。ref 操作与坐标操作展示独立快照卡和成功/失败回执，过期 ref 不会触发盲点。提示词要求导航或重渲染后重新快照。
- **原图裁剪、路径与设备配置**：视觉裁剪读取原始截图，展示来源快照、区域和捕获时间，不生成新的可点击快照。连续路径拖拽复用普通操作回执。设备目录/配置卡片区分 CSS 视口、移动端/触摸身份与显示比例；Agent 在设备变更后重新观察页面。
- **历史与下载留存**：历史与下载卡片读取返回给 Agent 的同一份 Profile 记录，最新优先且不依赖当前打开的标签。历史展示标题、URL 和访问时间；下载展示文件名、状态、字节进度和可选保存路径。保存路径只是证据，不代表文件仍存在。
- **导航与可观察等待**：导航卡在 navigate、搜索、历史移动、刷新、停止或加载状态等待后展示实际操作和当前 URL/标题。条件等待展示匹配/超时与 lastObserved，让失败等待可检查，而不是只有泛化错误。
- **对话框与标签控制**：待处理和已处理的 JavaScript 对话框使用紧凑卡片展示类型、消息、prompt 文本、结果，以及由 Agent、用户还是自动策略应答。`activate` 只选择控制目标而不显示页面，`switch` 同时显示真实目标，`release` 释放 Agent 控制但不关闭页面，并明确显示页面保持打开。
- 设备栏是一条 36px 的紧凑控件行，全部使用带当前值文本的 `GuiSelect`：尺寸预设、可选的模拟宽高、页面背景（常驻色点 + 当前值，不再依赖悬停显示选中）与显示比例。预设覆盖响应式、当前 iPhone/Pixel/Galaxy 手机、折叠屏、iPad 与 1280/1440/1920 桌面；旧 phone/tablet/desktop 键保持可选以兼容持久化。宽高旁提供滑块浮层，除文本输入外可实时拖动调节。背景是单选菜单，不是三个悬停色块。隐藏即整个设备栏不渲染，页面模拟同时回落到自适应/自动；浏览器菜单是唯一显隐入口。窄面板依次让出显示比例、背景与尺寸，绝不折成两行。
- 通用 tooltip 在每次悬停/聚焦交互时读取最新 `title`，仅在未出现外部新标题时恢复旧值。最大化控件的 React 所有者同步维护最大化/还原的图标、tooltip 与可访问名称，命令式 FLIP 控制器不再写入过期文案。

### 动效

全部新增走 §5s 阶梯：标签打开 = 从发起处（rail 图标 / + / 菜单项）共享元素生长 + `--spring-liquid`；focus-or-open 闪烁 = 700ms accent-muted 渐隐（原型 `flash` 关键帧先例）；新实例菜单 = §5u 进出场。不新增 token、曲线或 scrim。

### 验收

- 同表面多实例端到端可用：两个不同目录的文件标签、两个不同 URL 的浏览器标签、复制的笔记标签——各有独立 `surface::target` 身份与内容。
- 任意状态下 rail 零常态高亮、仅悬停高亮；单击/中键/⌘点击语义符合上文。
- 「+」菜单可达且可键盘操作（↑↓ Enter Esc，焦点回标签带，`use-floating-menu` 四态契约，M2-2.6 AttachMenu 先例）。
- 右键菜单复制/关闭其他/关闭全部可用；预算逐出以 toast  surfaced，不静默。
- desktop-app biome + tsgo 全绿；i18n key 落 rail/panel 域文件，en 侧 `as const satisfies Record<ZhKey, string>` 配对；契约测试覆盖 id 生成与 open-with-target 路径（禁静态 echo）。

### 实现锚点

- `lib/panel-tabs.ts` / `lib/use-panel-tabs.ts`——模型；`open(descriptor)` 已接受 `target`/`dedupeKey`。预期模型零改动。
- `ChatView.tsx:796-808`——`setActiveView` 是今天丢 target 的唯一收口；新实例流把 target 穿过去（或直接带 descriptor 调 `panelTabs.open`，`setActiveView` 只留 focus 路径）。
- `components/RightRail.tsx`——删常态高亮；加 `onAuxClick` 中键与 meta/ctrl 修饰分支调新实例流。
- `components/surface-tabs.tsx`（SurfaceTabStrip）——「+」按钮、右键菜单、复制/关闭其他动作。
- 新实例 target 选择器复用 M2-2.6 plus-menu 的 picker 模式（目录选择 / 笔记新建 / 地址输入）——不另造浮层机制。

### Android 模拟器标签

内置 `android-emulator` 插件复用现有标签模型，不新增第二套面板或顶栏标签。它由会话提供：未使用时不出现在 rail、空状态或新建菜单中，Agent 成功截图后打开对应设备标签。内容区以实时设备画面为主，设备/AVD 选择和调试操作使用带标签的原生控件。画面随可用宽度缩放，但坐标仍映射到设备像素。主指针点按与拖拽直接操作设备，Pointer Capture 保证拖出画面后手势不丢失；只有画面禁止原生触摸滚动和选择。返回/主页/最近任务、文本、APK/Activity、UI 树、logcat 和截图操作均保留键盘焦点，错误通过 alert 区域呈现。单行文本输入仅支持可打印 ASCII。


## git 面板

右栏 git 面板补齐与完整 git 客户端的差距，全部落在现有子页签壳内：

- **储藏页签**（`StashPane`，第三个 `GitPaneTab`）：说明输入框 + `git.stashPush`（含未跟踪；干净工作区返回 `{ok, empty}` 而非报错）、`git.stashList` 列表（`%gd%x1f%gs%x1f%cr%x1f%H` 格式——ref、主题、相对时间、hash）、每行「恢复并移除」（`git.stashPop`，冲突时 git 保留储藏、stderr 透出）和「删除」（**两步确认**：× → 对勾）。储藏行复用 `gui-changes-row`，与改动页视觉一致。
- **更改差异**：现有文件树展开为只读 `MonacoDiffEditor`，不替换文件树、暂存操作或面板页签。编辑器沿用 `musepi-gui-chat-difflayout`：内联和并排是固定模式，动态模式在宽度低于 720px 时转为内联。长段未修改区域折叠；工具栏显示当前差异位置，并提供上一处／下一处导航。二进制、过大或无法读取的内容保留原有补丁视图。差异里的选区可带 `路径:行号` 锚点引用到输入框（行注释通道）。改动列表是扁平的（无嵌套卡片边框）、带一行共享搜索按路径过滤、元信息收成一行（分支+基线；领先/落后数只存在于同步计数上），暂存/取消按钮是行按钮的真实兄弟按钮（键盘可达）。
- **本回合评审表面**（`review`，dsh changes-review 对等项）：一回合改动的文件挂在文件选择器后面，可在回合间导航。守护进程宿主在每次变更工具启动前同步记录该文件的回合起始前像、回合结束时读后像（`session.turnChanges` / `session.turnChangeDiff` RPC；上限每回合 64 个文件、单文件 1MB、每会话保留最近 20 回合，二进制/超限只标记不做文本对比），因此对比是精确的，整文件写入也在内。整树补充捕获（回合两端各取一次 `git stash create` 提交加有界未跟踪文件内容）还能覆盖工具未触达的改动（shell 重定向、外部编辑），快照按会话持久化（≤8MB JSONL sidecar），daemon 重启后仍在。整树捕获先发现仓库根（`rev-parse --show-toplevel`）并在根上执行，路径经规范化（符号链接/大小写不会把同一文件拆成两条），回合目录之上、仓库之内的文件以 `../` 形式显示。发现机制是事件驱动的：录制完成后 daemon 发布一条带录制器回合序号的 journal 持久化 `turn_changes_recorded` wire 事件，面板收到后重新拉取（旧 daemon 无此事件时回落到回合结束的文件变更启发式）。仓库内回合的双侧文本写为 git 对象存储（去重；sidecar 只存 sha 引用，`session.turnChangeDiff` 按需读回），非仓库回合仍内联存文本。工具后像由 agent_end 回调内的同步读取冻结（整树末次捕获也在此排队），快速续跑回合的改动不会被记到上一回合头上。没有快照时（旧守护进程、已淘汰）回落到条目派生的各操作自带补丁；两者都没有的整文件写入再回落到与工作区的对比，并由编辑器自己的已暂存/未暂存工具栏标注。从回合文件卡点击某行打开（无评审宿主时仍直接打开文件），也可从 rail 进。
- **同步行**（`GitSyncControls`，挂在子页签栏上，三个 git 页签都够得到）：获取/拉取/推送图标钮 + 上游 `↑n ↓m` 计数（每次操作后重读 `git.status`；错误截断显示在按钮旁）。拉取**永远走变基**（`git pull --rebase --no-autostash`）——不产生合并提交，脏树大声报错而不是静默 autostash。
- **daemon RPC**（模块级 `runGit(cwd, args, timeoutMs)` 助手，与 `runGh` 同构）：`git.fetch`（`fetch --all`）、`git.pull`、`git.stashList`、`git.stashPush`、`git.stashPop`、`git.stashDrop`；`github.prs` 新增透传 `state` 参数（`open|closed|merged|all`）。`legacy-routes.ts` 白名单顺带补了之前漏掉的 `git.push` / `git.identity`（漂移修复——列表落后于处理器）。
- **看板状态过滤**：`PrPane` 按选中状态拉取（`PR_STATE_SEGMENTS` 在打开/已关闭/全部之外加了 已合并/`merged`）——gh 原生支持 `merged`，无需客户端过滤。详情里的标签/审查者变成可移除芯片（`gui-chip-x` 上的 × → `github.prEdit removeLabels/removeReviewers`，仅限打开的 PR）。
- **设置 Git 页账号卡**：`github.authStatus` 返回 `source: "oauth" | "gh-cli"`、`updatedAt`，并对被拒绝的已存 token 做 401/403 降级（`authenticated:false`、`invalid:true` + 重新连接提示）；卡片区分设备授权 / gh CLI 两种来源并显示连接日期；账号行可经 `github.accountSetActive` 切换该主机活跃账号；移除活跃账号会提升同主机最近使用的剩余账号；顶部操作改为明确的「断开全部」（`github.authLogout` 清除所有主机上的 daemon 账号，并同时刷新认证状态与账号列表）。已连接账号行可一键生成 noreply 提交身份（`<userId>+<login>@users.noreply.github.com`，无 id 时回落 `<login>@users.noreply.github.com`）。**仓库身份绑定**区列出 repo→account 绑定（`github.repoBindingList`），用仓库地址/本地路径 + 同主机账号下拉新增（`github.repoBindingSet`）、清除（`github.repoBindingClear`），并显示绑定账号、是否覆盖主机当前账号、该账号的 noreply 身份以及主机当前账号回退；绑定仓库默认以该账号 noreply 提交（显式身份与仓库本地配置仍优先）。

本轮明确的非目标：hunk 级暂存/丢弃（需要字节级补丁校验）、历史里的合并/变基/cherry-pick、分支删除/重命名、OS keyring/DPAPI 令牌存储与更窄的设备流 scope、GitLab/Linear 供应商。

