---
layout: default
title: GUI 设计与交互契约
status: living
summary: 桌面端与共享客户端 UI 的视觉、交互、动效和液态玻璃规范。
scope:
  - apps/desktop
  - packages/client-core
lang: zh-CN
---

# MusePi GUI 设计规范

[English](design.md) | 中文

> 本文规定 `apps/desktop` / `packages/client-core` 的视觉、布局、动效与交互标准：界面长什么样、如何组织、如何运动。只用现在时陈述现行行为；决策与被否决的方案在 `docs/adr/`，用户可见的变化在 `CHANGELOG.musepi.md`。
>
> 本文不拥有：实现契约与验证流程（`docs/gui/implementation.md`）、组件与 token 目录（`docs/gui/components.md`，含玻璃 pane 契约）、弹窗（`docs/gui/dialogs.md`）、看板与内联卡片几何（`docs/gui/widgets.md`）、桌宠（`docs/gui/companion.md`）、设置（`docs/gui/settings.md`）、i18n（`docs/i18n.md`）与移动端（`docs/mobile-design.md`）。本文与代码不一致时以代码为准，并回头修正本文。

## 术语表：树与轨迹

| 术语 | 指代 | 组件/承载 | 备注 |
|---|---|---|---|
| **会话列表** | 左侧栏按分组/项目/日期/定时任务聚合的**会话**（可多选、置顶、标记状态） | `SessionTree.tsx`（文件名沿旧称，职责是列表） | 不叫「会话树」；文档与注释用「会话列表」 |
| **会话/消息树** | **会话内条目树**：entry 的 id/parentId 层级、fork 分支、叶导航（TUI `/tree` 语义） | TUI `tree-selector.ts` + 会话级 `session-manager.ts`；GUI 侧 `lib/message-tree.ts`（`buildMessageTree`） | 与「会话列表」是两层数据：列表管选哪个会话，消息树管会话里怎么分支 |
| **轨迹** | 当前会话的**事件时间线**：turn 分组 + Overview 时间轴 + 检视 + 跳转 | 右侧 ContextPanel「轨迹」tab（`TrajectoryView` + `TimelineOverview`） | 时间投影轴；与消息树同源但投影维度不同 |
| **/trace（规划）** | TUI 中消息树 × 轨迹的融合视图 | 复用 tree-selector 数据源的新命令 | `/tree` 保持纯结构投影 |

**命名铁律**：代码、文档与 UI 文案中，「会话树」只指消息树（`/tree` 语义）；会话语义的树一律叫「会话列表」；时间轴一律叫「轨迹」。

## 布局

### 1.1 原则

- **主要任务优先**：先明确用户的主要任务与主导操作，再加文案或装饰。用布局、留白、对齐、字体和分组建立结构，不用徽章、分割线、嵌套卡片或解释性文字补救构图。
- **文案必须有其作用**：避免不必要的次要标签与描述。不要每张卡片重复区块标题，不要用徽章和句子复述同一状态，也不要把本可由 tooltip、详情页承载的引导长期摆在页面上。
- **克制不隐藏必要信息**：输入用途、不熟悉的操作、有后果的设置、错误与可访问名称必须清楚。渐进披露用于高级选项、诊断与次要元信息，不能用来隐藏主导操作或安全决策所需的信息。
- **精致度是验收条件**：在代表性宽度下检查完整界面，覆盖长文本、本地化内容，以及空态、加载、错误、禁用与键盘焦点。测试通过不能抵消重复标题、意外换行、对齐冲突、嵌套卡面或拥挤控件。

### 1.2 Shell 几何

- **三栏 shell**：左会话侧栏（会话/分组/项目）+ 中聊天列（transcript + 圆角 composer）+ 右 ContextPanel（始终可见）。`gui-shell` 是 flex row；每个全宽 pane（设置与页面目的地）必须 `flex: 1; min-width: 0`，否则会塌到内容宽。
- **应用 rail**：常驻目的地列（`.gui-rail`，`components/AppRail.tsx`）位于面板槽之前，面板收到零宽也不会让用户无路可走。它是**卡片**，与 `.gui-pane-side` 共用 L1 配方与几何（同圆角、同表面、上下边对齐）——透明竖条贴着圆角面板曾读作「空了一块」，而不是第一层。两种宽度：52px 图标条（`--gui-rail-w`，也是 header spacer 减去的值）与 208px 宽轨（`--gui-rail-w-wide`），由品牌头开合。宽轨行显示文字，折叠行不渲染文字，所以改宽度不会重排文本。按钮有可访问名；`aria-current="page"` 标记面板正在显示的目的地；未读点是装饰。目的地为 首页 / 任务中心 / 看板 / 问题与拉取请求 / 产物 / 能力中心（插件门控）/ 设置。新建与搜索留在面板：它们是动作。每个目的地拥有自己的左列：首页是会话列表，设置是设置导航，看板与问题折叠会话侧栏，任务中心/能力中心换成各自的二级面板。`computeSettingsShellState` 是唯一决策点。
- **顶栏整行、实例胶囊与 rail 底部**：所有列共享的 48px 带是一条完整的顶栏，形制与 KiroCrew 一致：左侧是窗口锚定的固定簇（`GuiHeader` 的 `.gui-header-menu`，浮在卡片起线之上的带里——汉堡、历史前进/后退箭头、当前实例胶囊，紧接着一颗「运行命令」胶囊打开 ⌘K 面板），会话标签/标题走聊天列的流，右侧簇收尾。会话家具（标题、最近会话 switcher、标签条、标题菜单）只在「会话」目的地绘制（W438）：bot 车道只渲染 bot 身份/标签，不带工作台 switcher；看板、任务中心、能力中心、PR 看板、产物、通知与插件页面把中段留空，因为它们自己的工作区标题在页面卡内。胶囊（`InstanceButton`，经 `GuiHeader` 的 `instanceControl` 槽位）写明每根会话运行在哪台 daemon 上，并拥有主机切换与实例管理入口；它的菜单把切换任务留在首屏：「这台电脑」是一行身份/连接摘要，诊断明细（端点、延迟、版本、浏览器桥）收在「连接详情」折叠区里，「远程实例」列出已存主机并在其下直接给出「添加远程实例」与「设置」，次级操作（免责声明、重新连接）以发丝线分隔，「进程操作」（重启 daemon、退出应用）作为独立带标题的分组收尾；菜单为 92% 不透明度的 L2 表面并限制高度、内部滚动。其余顶栏控件（汉堡、历史箭头、实例胶囊）共用一套 28px / 8px 圆角的轻量材质与 hover 填充，命令胶囊保留全圆角玻璃轮廓。领簇 spacer 在每个侧栏状态下都把簇量出的宽度从聊天列里刻出来——减去展开的侧栏槽位（`--gui-side-w-visible`，折叠或无面板目的地时为 0）并下限为零——簇 div 是 `--gui-float-controls-width` 的唯一发布者。历史箭头只走目的地加设置壳（`lib/nav-history.ts`）；切换会话是内容不是场所，绝不入栈。设置壳占满聊天列时聊天顶栏随 keeper 隐藏，同一颗胶囊在设置页拖拽带前端再挂一份（`SettingsView.instanceControl`，沿用通知铃铛的先例）——隐藏的那份量出来是 0×0、永远不会打开。rail 底部组只留账户入口（快捷键与远程访问在它的菜单里）与连接手机动作；rail 品牌头仍是卡片顶部的 rail 宽度开关。`InstanceButton` 的 `compact` 变体保留给把控件坐在 rail 里的宿主（36×36、`--radius-md`，窄轨隐藏文字）；`SessionSidebar.showFooter` 在两级 shell 中关闭侧栏底栏的那颗实例胶囊，一个壳里同一时刻只渲染一个可见的实例座位。契约：`test/instance-button.test.tsx`、`test/nav-history.test.ts` 与 `scripts/gui-probe-scenarios/instance-header.tsx`。
- **二级面板**：`gui-side-panel.css` 是首页、任务中心、能力中心共用的唯一表面语言——8px 拖拽留白带、一个整宽主操作、一行紧凑搜索/过滤、扁平命名分组（不套卡片、不加行分隔线）、整宽 hover 行且选中只用一种强调色、一行空态提示。面板不重复目的地标题，也不重复内容区的插画空态。每个 pane 自带槽位 class；折叠靠裁切，不重排。折叠会隐藏停靠面板并让出它的列（悬停左栏轨道会以全宽浮层预览——与参考的会话列表折叠行为一致）；同一枚折叠/展开按钮在停靠、预览与折叠三态都停在槽位前缘的同一个固定矩形上，只切换静态的 panel-left 字形。按钮位于槽位自己的层（keeper 自成层叠上下文），从不进入全局浮层阶梯，所以启动过场、对话框与菜单按正常绘制顺序盖住它。每个面板头——会话、任务中心、能力中心以及 Bot 车道等贡献面板——都在前缘预留这枚 26px 按钮列并共享同一 8px 顶部留白，让按钮中心落在首个控件行上；面板折叠时页面页头也预留这条前导空位，工作区标题从按钮之后开始而不是压在下面。贡献面板与内置面板一样通过槽位 props 收到 `collapsed`/`width`。
- **文件打开规则（只有一条）**：任何地方单击——树行、Markdown 链接、聊天路径——都打开可替换的预览标签；双击或编辑把它固定；只有右键菜单的「在新标签页打开」才强制开第二个实例。首个预览接管浏览占位标签（panel-tabs 既有契约）；文件标签内的树绝不每点一次就新开一个固定标签。
- **卡片几何**：所有目的地的浮起卡片（会话、欢迎页、右面板、终端坞、看板、任务、问题、能力中心）共用一套几何。`.gui-chat-surface` 承担 8px 窗口 gutter，里面卡片再承担同样 gutter，所以卡片距列左/右/下三边都是 16px；顶边把 surface 的不可见 gutter 折进卡片，卡片从顶栏下方一个 8px gutter 开始。圆角 `--radius-2xl`（16px）、阴影 `--gui-card-shadow`、表面 `--color-surface`。`.gui-float-card` 覆盖会话/欢迎/右面板，`.gui-page-card` 覆盖页面目的地。Tailwind `m-2`、`rounded-2xl` 与旧单卡阴影在此禁用。
- **等高卡片**：侧栏面板与 `.gui-chat-column` / `.gui-page-card` 是同一张卡片：从 48px rail/顶栏带下方开始，镜像内容列 gutter，半径、阴影、表面一致。卡片线上方是窗口拖动面。`data-panel` 只决定哪个已挂载 pane 生效，绝不切 `display`，否则宽度折叠会丢。
- **窗口拖动**：`-webkit-app-region` 在整个桌面渲染进程只有一个归属文件（`gui-window-drag.css`）。组件用 `data-gui-window-drag="band"` 或 `"off"` 表达意图；Chromium 把该属性当作继承属性，未声明区域的带是死带，交互子树必须显式 `off`。带只画空 chrome；同一元素既是 `band` 又是 `off` 属于矛盾，类型检查直接拒绝（同一属性两个字面量是 TS17001）。portal 浮层在自身根节点排除。原生覆盖式标题栏画在页面之上，每个窗口预留自己的覆盖层避让（macOS 红绿灯、win32/linux 标题按钮）。归属文件之外有三张样式表声明该属性，守卫要求恰好是那三处。契约：`test/window-drag-contract.test.ts`。
- **顶栏共存与 hover peek**：`--gui-rail-w` 是 52px 折叠宽度变量；无面板目的地隐藏按钮但保留占位。同一个按钮位于「会话」与新建旁且矩形不变；任务/能力头部预留 26px + 6px，折叠只留一个 8px rail/聊天卡 gutter。悬停只开目的地小菜单（最多 6 项加创建），不开完整面板；宽限 140ms，Escape 还焦。有面板的 rail 行保留独立预览（`top:56px`、`left:calc(--gui-rail-w + 8px)`、`z-index:42`），空行不显示。`lib/rail-peek.ts` 只负责 rail 预览闸门。浮层本身用**停靠卡在 keeper 坐标里的那一个盒子**（`position: absolute`、`left: var(--gui-card-gutter)`、header+gutter 顶、两个 gutter 底、自带 `z-index` 层），绝不按视口算：`position: fixed` 加 rail 宽度变量会让预览偏左 30px、偏高 20px，于是「悬停看到的位置」和「点开落到的位置」不是同一个，表现就是面板先出现在偏左一点再突变到正确位置。由 `gui-probe-scenarios/left-column-transition.tsx`（`peek-vs-docked-x`、`peek-wide-rail`）与 `test/rail-peek.test.ts` 断言。
- **会话记忆模式**：新建 split 菜单提供普通、新建分组、隐身、临时与导入。空态输入框上方，工作区、模式、分支、记忆与连接器 chip 共用一行左对齐、可换行的 `gui-liquid-glass` 布局且保留草稿；输入框保留共享玻璃边缘与折射，但填充透明且不显示静止辉光。`persistent` 读写长期记忆；`incognito` 只读不学习；`temporary` 不召回也不学习。非普通模式禁用目标循环但保留聊天记录。选择随会话头持久化；新建重置为 `persistent`。
- **侧栏动效**：rail 宽度按 320ms `--spring` 过渡；面板内容保持展开宽度，文本不会重新折行。面板折叠与面板展开（目的地点击的 reveal）共用同一个 clip 形变（见下）；rail 宽度切换是普通状态变更，由 rail 自身的 CSS 宽度过渡动起来——那条路径上没有元素带 view-transition-name 可供形变。面板本身故意没有宽度过渡：目的地切换即时换位（仅透明度/可见性缓动），非活跃面板跳过子树布局（content-visibility: hidden），因为宽度动画会让聊天列每帧重新布局。两条宽度缝的拖动都写瞬态 DOM 宽度（左侧写 `--gui-side-w` 属性、右侧写面板的内联宽），经共享 pointer-drag 原语合并为每帧一次，松手时才提交一次 React 状态与持久化；逐事件提交状态会重渲染整个外壳/面板，正是接缝落后于指针的原因。面板折叠使用 `morphSurfaceClip`：命名面板从 `inset(0)` 裁回常驻按钮的测量矩形，展开时反向，锚点圆角与按钮一致，并通过 `surfaceOnly` 排除根快照。命名 group 固定在被测矩形上，并声明 `transform: none !important` 与 `animation: none !important`：浏览器自带的 group 动画会把 group 平移到折叠原点，只有 `!important` 声明能压过它，从而让 `clip-path` 成为唯一动起来的属性（`gui-side-panel.css`，由 `gui-probe-scenarios/left-column-transition.tsx` 在过渡中途断言）。快速连点以最后状态为准，旧转场不能清理正在生效的新转场。hover peek 按 140ms 过渡 `opacity` 与 `translateX(-8px)`；`data-peek-open` 与 `data-panel` 分离，pane 在退出期间保持挂载。减少动效或不支持 View Transition 时直接切换。形变按职责分工、同一家族：`morphSurface*` 助手与动效偏好读取位于 `@musepi/client-motion`（客户端最低层，经 client-core 历史路径 `lib/view-transition` / `lib/motion-tokens` 转发），`scene-morph.ts` 在其之上做场景级飞行；不要再手写第四种 FLIP，也不要在功能包里自己实现 `startViewTransition`。`view-transition-name` 只在它所属手势的转场类下存在（形变的 `extraClass`：输入框的 `gui-vt-focus`、岛头像的 `gui-vt-agent-island`、bot 脸与分区的 `gui-vt-bot-pin`），绝不只靠通用的 `gui-view-transition` 窗口——那个类在每次形变时都挂在 `<html>` 上，挂在它上面的名字会被所有形变捕获：命名元素进入顶层、交叉淡化或浮在遮罩之上，在不属于它的手势里读成闪烁（由 `gui-probe-scenarios/vt-name-scoping.tsx` 断言）。常驻名字（`bot-face-*`）在不属于自己手势的任何窗口里都被压掉。
- **头部通知**：每条 action toast 同时写入一条纯文本内存历史，最新在前，上限 100 条；不保存 action 回调，历史只跟随当前应用会话。铃铛位于头部右侧动作组，可访问名称包含未读数；零未读不显示徽标，超过 99 显示 `99+`。打开共享 `MenuPopup` 即全部标为已读，列表显示相对时间，并提供空状态与「全部清除」。
- **窄屏 shell**：窗口放不下侧栏 + 会话最小宽 + 已停靠面板时，侧栏改为覆盖式抽屉；阈值由这些宽度计算（`lib/sidebar-drawer.ts`），不是固定断点。关闭时隐藏且 inert，打开时不压缩聊天列。

### 1.3 表面约定

- **设置**：设置壳复用主布局。设置导航填侧栏槽，内容填聊天列，顶部是 48px 拖动带。真实侧栏与聊天在下面保持挂载，关闭设置即恢复工作区，不重挂。内容列以 `--gui-settings-content-max`（840–1080px）居中。
- **工作区页头**：一级目的地（任务中心、看板集合、问题与拉取请求、产物库、能力中心、通知收件箱）统一用 `WorkspacePageHeader`：`h1`、可选描述/元信息/动作、可选 tab 行；目的地切换由侧栏负责，所以目的地页头不带返回控件。只有返回本页上级的下钻视图（看板画布返回看板集合）保留前置返回。页面不重写标题几何，也不在尾部再加返回。
- **空态**：欢迎页是 HeroComposer（品牌、问候、提示 + 输入）；输入即建会话。设置 → 通用可替换问候语；空白输入恢复时间问候。品牌、工作区、模式、建议插槽都有内置回退，插件接管一个插槽时替换而不是复制该控件。欢迎页与会话 composer 共用指针跟随光晕，纯装饰，减少动效时消失。
- **消息流**：用户消息右对齐圆角气泡；助手消息整宽无气泡。桌面 transcript 传空角色 gutter，让行占满宽度；侧边会话与带发送者徽章的行仍保留 gutter。bot 聊天每行在正文流底部都有常驻时间位——用户气泡右对齐，agent 与房间气泡左对齐，气泡与平铺布局一致——未被消费的用户提示在同一位置显示 accent 色的「未读」，回复落地后换成 24 小时制 HH:MM。
- **Composer 与文档面**：`conversation.input.left` 芯片与连接器共用输入框上方的状态行，队列芯片同一前对齐。可视 Markdown 用紧凑横向边距 + 36px 工具栏。受管浏览器用真实 URL 判断可见性，等 renderer 就绪再建 peer，关闭以 target detach 完成。HTML 预览相对资源按当前文件解析，但不削弱 sandbox。
- **特性表面**：连接管理、插件市场、插件/扩展控制中心、问题/PR、任务日历、会话地图与轨迹的现行契约分别在 `docs/gui/implementation.md`、`docs/gui/settings.md` 与各自组件测试中；本文只固定它们必须遵守的共享布局、材质与交互规则。
- **资料库（Library）**：左侧一级目的地是应用、看板、工作台产物、文件与技能的统一目录。页面在共享页卡内分三栏：216px 分类栏（顶部 `SearchField`，分组分类 + 服务端数量）、340px 卡片列表、共享查看器；≤1080px 时分类栏折叠为整行搜索 + 自动换行分类芯片，≤760px 时列表堆在查看器上方。分类是在一次 `library.list({ cwd, query })` 结果上的本地过滤：防抖搜索收窄列表，数量始终来自服务端。卡片用胶囊表达状态（应用版本、已安装/桌面、记忆文件、清单无效、技能批准态），可见名称不再重复写进 `title`。`LibraryDetail`（`ui-agents`）持有查看器：应用版本菜单可跟随最新或固定旧版（`library.app.setPinnedRev` 后重读），桌面桥存在时提供安装/卸载、桌面与窗口打开动作，更多菜单含重命名/更新/删除；工作台产物预览入口并可保存或更新为同源应用；文件预览文本、Markdown、图片、音频与视频；看板显示概要并可打开看板目的地；技能显示批准状态。左侧标签为「资料库 / Library」，右面板 `panel.tab.artifacts` 仍叫「产物 / Artifacts」。

## 设计 token 与主题

- **三个正交轴**：DOM 始终携带已解析值——`data-theme`（明/暗）、`data-accent`（强调色预设）、`data-ui-theme`（独立 UI 预设）。DOM 层没有「system」值。初始化在模块导入时同步完成（首绘之前——不做首次读取才初始化，与 dsh 的 boot 脚本＋服务构造同一时机）；感知层按 dsh 方式守卫：`matchMedia` 缺失（非浏览器运行、异形 WebView）即无系统信号——`system` 解析为浅色、减动效读作无偏好、不订阅变化——绝不在导入时抛错。契约:`test/theme-init.test.ts`。
- **深色文字对比度**：每个深色预设按自身表面亮度推导文字亮度，而不是共用一个下限；正文、次要、弱文字在四种表面上都满足 WCAG AA（≥ 4.5:1），包括浮层。浅色主题不变。契约：`test/theme-contrast.test.ts`。
- **密度**：`--gui-density` 是无单位系数（`1`、`0.85`），CSS 用 `calc(32px * var(--gui-density, 1))`。触控控件最小命中 44px。
- **几何与层级**：间距、控件尺寸与 `--z-dropdown` … `--z-tooltip` 阶梯在 `tokens.css`。语义文字别名解析到前景层级。组件局部层叠与装饰色在不逃出容器时可留在本地。`scripts/check-css-tokens.ts` 检查语义颜色引用已定义。
- **圆角**：六级阶梯 `xs 2 / sm 4 / md 6 / lg 8 / xl 12 / 2xl 16`，另有 `--radius-full` 服务胶囊与圆形。同心规则：子半径 = 父半径 − 父内边距（16−4→12−4→8−2→6）。授权 CSS 禁止字面量 px 半径；`scripts/check-radius-tokens.ts` 在 `check:tools` 中运行。卡片与面板用 `lg`，弹窗与浮层用 `xl`，全屏 sheet 用 `2xl`。卡片保持 `1px solid var(--border)` 与表面填充。
- **字体**：UI 默认衬线 + 内置 Maple Mono NF CN 等宽；可变 Inter/JetBrains Mono 来自 `@fontsource-variable/*`。代码块字号跟随 `--gui-code-size`。
- **玻璃**：`gui-vibrancy` + `--gui-glass-overlay` 透明度；关闭透明时 overlay 100% 覆盖所有半透明规则。浮层 pane 使用唯一 `gui-liquid-glass` 材质（tint、亮带、暗线、外发丝、18px 抬升），契约在 `docs/gui/components.md` §玻璃 pane。L1/L2/L3 卡片阶梯与弹窗材质也在 `docs/gui/components.md`；换强调色不改玻璃阶梯。
- **主题自带强调色**：每个 `UiThemeId` 提供 `--theme-hue`；`data-accent="theme"` 据此与当前明暗的亮度/前景色解析整族 `--accent`。品牌、单色、海洋、翡翠、自定义 hex 仍是显式覆盖。卡片填充、hairline、rim、hover 与会话羽化带都由当前主题的 `--bg-*` / `--fg` 派生，不写死 hue。契约：`test/theme-palette.test.ts`。
- **渐进模糊＋内容羽化**：transcript 上下带是透明的——单层 backdrop（`--gui-blur-progressive-3`）由带子自身的 5 段缓动 mask 平滑淡出，不画任何底色；行本身由滚动容器两端的有界 mask 渐隐到透明。内容溶进共享工作区玻璃，而不是一块卡片色的色板。契约：`test/progressive-blur-dock.test.ts`。

## 动效

| 场景 | 组件 | 机制 |
|---|---|---|
| 条件块（显隐跟随另一个选项） | `<Reveal open>`（`components/Reveal.tsx`） | 240ms `cubic-bezier(0.22,1,0.36,1)` 折叠高度 + 160ms 淡入；关闭态 `aria-hidden` + `inert`，节点常驻（销毁用 `HeightMorph`） |
| 已挂载但高度变化（切 tab、列表增长） | `<HeightMorph morphKey>`（`components/HeightMorph.tsx`） | 记录旧高 → 提交新内容 → 过渡高度 → 落到 `auto`；同样的 160ms 淡入按 key 重来；morph 期间用 `overflow: hidden` 裁剪，否则新内容立即填满、只看到盒子边缘移动；高度不变时跳过 pin，避免滚动条消失 |
| 静态披露（details 折叠：错误详情、运行历史、技术细节块） | `<Disclosure>`（`client-ui-primitives`） | 摘要按钮（`aria-expanded`）+ `<Reveal>`；wrapper 带 `data-open` 供 chevron CSS。原生 `<details>` 开关是突变的，应用内折叠禁用——仅剩两类合法用途：details 当菜单（picker，自带点外/Escape 语义）与静态导出 HTML（无运行时可动效） |

- **HeightMorph 铁律**：子节点直接渲染进带 ref 的外层，不包中间 div——调用方传自己的布局 class，包一层会让 grid 只剩一个子节点。morph 由共享 JS 弹簧（`client-core/lib/spring-motion`）驱动，不用 CSS transition：贝塞尔只是时间的函数，无法同时表达过冲与落定。过冲随高度差缩小，以像素封顶（2–12px）。弹簧收敛即释放 pin，不等硬上限。飞行途中内容到达或变高/变矮时，弹簧双向重定目标（重新锚定保持当前高度），框永远不会停在过期高度上再于释放瞬间跳变。
- **禁止**用 `grid-template-rows: 0fr↔1fr` 折叠（单向动画，见 `useCollapse`）；分区切换是定高容器且页面保活——访问过的分区保持挂载（隐藏 + inert），切换只是瞬间显隐，不淡入、不重挂。**凭据表单这类关闭须销毁的内容改用 `HeightMorph`（key 收敛 `null`）。**- **时长**：高度/morph 240ms `cubic-bezier(0.22,1,0.36,1)`；淡入 160ms ease；KITT 1.7s 同曲线；控件状态 120–140ms `ease`。应用点：条件项、模型 tab、网格、分区切换。

### 统一动效方案（Motion scheme）

7 个弹簧 token（`spatial*` / `effects*`）、`bun run gen:motion-tokens`、`check-motion-tokens` 校验与 `--spring-snappy` 别名归属 [`packages/client/motion/README.zh-CN.md`](../../packages/client/motion/README.zh-CN.md)。

### 头像岛实时活动与 DM 胶囊动效

- **同一常驻表面，弹簧驱动宽度**：头像岛宽度随状态文案、通知以及药丸 ↔ DM/群聊胶囊切换，经 `useMorphWidth` 由共享 JS 弹簧（`client-core/lib/spring-motion`）驱动，并在飞行途中保留实时宽度与速度以平滑重定目标；它不再覆盖岛体自身的 CSS transition。在 View Transition 手势（`gui-vt-bot-marker`）期间，目标胶囊保持自然几何，避免快照被钉在旧药丸宽度上。
- **状态舱与 pod 折叠**：`IslandDeck` 经 `HeightMorph` 折叠并传 `fade={false}`（容器不再闪淡）；折叠中的行或收起的 pod 面板保留脱离文档流的退出快照（`.gui-island-deck-exit`、`.gui-island-pod-panel-exit`），随盒子裁剪一起淡出；`HeightMorph` 通过 `onSettled` 回报落定，`ChatView` 据此把实时舱高连续写入 `--gui-island-deck-h`。通知以 `gui-island-notice-in`（`--ease-appear-snappy`）入场；DM 胶囊分段与底部返回胶囊行各自过渡，不改变静置几何。减少动效与 `.gui-motion-off` 会关闭以上全部动效。

### 气泡入场（已发消息，2026-11-24）

发出的消息就地落下：执行过渡的是转录里出现的那个气泡本身，屏幕上没有任何东西在飞。

- **一次短入场。** 在转录首次绘制之后出现的用户行带着 `data-enter`，只播一次：240ms，上浮 6px 并从 0 淡入到 1，曲线 `cubic-bezier(0.22, 0.61, 0.36, 1)`。结束时就是行的常态，落定后不保留任何变换。
- **只认新行。** 转录把行 key 与上一次渲染做差集；滚回虚拟窗口的历史行本来就有 key，不会被重新标记，切换会话只重新建立基线、不会让历史重播。
- **身份仍然重要。** `entryViewKey` 让用户行按 `requestIdentity`（`msg:<clientId>:<clientRequestId>`）做 key——与 daemon 写在持久化消息上的字符串一致；因此乐观行与 ack 后的权威条目是同一个 DOM 节点，ack 到达时入场不会重播。
- **关闭开关。** `prefers-reduced-motion: reduce` 与 `.gui-motion-off` 直接去掉动画，气泡正常出现。

### 视觉验证改动

`bun apps/desktop/scripts/gui-probe.ts <场景.tsx>` 用真实组件装配真实样式表渲染，返回截图与结构化测量；场景自己声明期望的测量，所以一次运行回答的是「这还对吗」而不只是「这是张图」。改组件或任何 `gui-*.css` 时都用它——盒子和计算属性解释布局，图片只能展示布局。流程、场景写法与已内置的坑见 `.agents/skills/musepi-gui-visual-probe/SKILL.md`。

### 全表面视图切换与关闭开关

`.gui-view-enter` / `.gui-view-leave` / `.gui-slot-leave` 与 keeper 的 `--enter` 修饰符是应用里唯一一次全表面过渡：进场 300ms、退场 150ms，两者都在动 `filter: blur()`。模糊半径每帧变化都会让整个表面重新光栅化，所以这是 GUI 里最贵的一支动画——在此之前它也是唯一没有关闭开关的一支，于是没人分得清是动画卡住还是布局卡住。

- **两个开关都生效。** `.gui-motion-off` 与 `prefers-reduced-motion: reduce` 给进场类设 `animation: none`，切换变成瞬时。
- **退场的表面同时落到 `opacity: 0`。** 退场关键帧收在 opacity 0 且 `fill: forwards`；只去掉动画，离场表面会在 JS 保留它挂载的那 150ms 里完整可见，所以关闭态必须自己写出终值。
- **keeper 永不模糊。** 靠切换 `display` 隐藏自己的元素，每次显出都会重启动画，所以把入场动画放在 keeper 基类上就会每往返一次重播一遍。keeper 的状态靠保留 DOM 维持，而非重播入场：设置栏 keeper 不动任何动画，备选页 keeper 用 160ms 透明度淡入（`gui-keeper-reveal`）显形。它们此前共用 `gui-view-blur-in`，即每次关掉设置都要把整列离屏光栅化一次。真正的视图进场保留模糊。
- **由** `apps/desktop/test/keeper-entrance-motion.test.ts` **守住**。

## 状态过渡

状态文案是固定槽，不是出现又消失的块。`StatusText`（`packages/client-core/src/components/shell/StatusText.tsx`，共享样式在 `shell.css`）是唯一实现：旧串与新串共用一个 grid 单元，按 `--gui-motion-fade-out` / `--gui-motion-fade-in`（160ms）交叉淡入淡出，配 `--gui-motion-slide-y`（6px）。`gui-motion-off` 与 `prefers-reduced-motion` 直接切换，不留离场层。外层拥有 `role="status"` + `aria-live="polite"`，离场串 `aria-hidden`，`text: null` 清空。不重挂、不跳高、不闪烁。

- **每个状态一个计时器，绝不累计**：进入新状态重启窗口，早先状态的时间不计入新状态。预算写在状态旁。可以有与阶段无关的兜底，但必须远长于任何单阶段预算。
- **三级、一条升级路径**：`normal` → `slow` → `stalled`。`slow` 只说明仍在进行，不判定失败、不猜原因、不显示恢复控件。只有 `stalled` 可以提示 daemon 卡住并提供「导出诊断 / 重启」。正常等待绝不读成错误。
- **文案描述当前状态，不描述用户的耐心**：状态行说正在跑什么，异常行说停在哪里。累计时钟不能把进行中的操作写成诊断。

**启动页**（`StartupSplash.tsx` / `useBootStatus`）是参考应用，也是 MusePi 自己的启动谱线：chunky 粒子光球在 `ready` 时交接给静态品牌球，BlurText 字标下方是**弦**——一根细线上五个小音符，按真实启动顺序对应各阶段（`probe` → `spawn` → `connect` → `gate` → `compose`），一颗金珠停在当前阶段，轨迹只画到珠子实际到达的位置。进度按阶段定位，不是百分比也不是定时填充：一次启动内重试只会让珠子向前移动。阶段进行中珠子以有限次呼吸脉冲表示仍在工作，`stalled` 时静止。`probe` / `spawn` / `gate` / `connect` / `compose` 各有预算（`BOOT_TIMINGS.budgets`：8s / 20s / 15s / 8s / 12s）；阈值在每次阶段切换时重置；某阶段超过 `budget + 15s`，或启动超过 60s，升级为 `stalled`。阶段与提示仍是固定宽度居中列里的两个 `StatusText` 槽。`prefers-reduced-motion` 与 `gui-motion-off` 下阶段仍可读（珠子停在音符上、轨迹保留），但没有滑动、呼吸、浮动或模糊；隐藏的原生 `<progress>` 保持不确定态供辅助技术读取。首屏真正就绪前启动页不会离开：就绪门（见实现文档「启动页与 UI 就绪门」）等待导航元数据、已确定的目的地，以及已挂载并完成绘制的面板与对话表面。

## 错误界面

一次失败、一个归属面——转录错误面遵循的同一条规则，落到组件树失败上只有一个边界原语（client-core 的 `components/common/error-boundary.tsx`，样式在其旁），三个作用域；再出现第二份边界实现就是缺陷。

- **整页（page）**：根崩溃脸（`CrashScreen`）——品牌、发生了什么、错误自身的信息、重新加载按钮、宿主的 shell 动作（桌面端传 `BootRecoveryActions`：导出诊断 / 重启应用，走 shell IPC），以及可折叠可复制的详情（信息 + 堆栈 + 组件栈，经 `Reveal` 动效、与应用内所有折叠同一规范）。整页脸刻意自给自足：不走 daemon RPC、不查插件注册表，因为两者可能正是崩溃源头。
- **区域（region）**：一个外壳面（会话列，以会话 id 为 key，切换会话自动重武装；页面目的地经 `ChatSurfaceShell`；设置）——脸是 `InlineError` 的区域变体带原地重试，周边的窗口 chrome 照常工作。某个会话的渲染崩溃不再把整窗拖到根页。
- **条目（inline）**：一个槽位或 widget 条目——每个 `SlotComponentMount` 按条目包裹（`SlotEntryGuard`），`WidgetErrorBoundary` 是同一原语固定到此作用域的预置。chain 席位静默回退到 owner 内容；其余席位显示行内错误脸。占住 `error.fallback` 槽的插件可自绘这张脸（以 `matched` 收到 `{error, scope, slotKey, extensionId, label, reset}`）；根整页脸绝不路由到那里，脸自身再崩则落回内置 `InlineError`。编译/加载失败渲染同一张行内脸（保留 `gui-slot-error` 类名）。

每次捕获先经 `reportGuiError` 上报再渲染错误脸：控制台 + 有界的渲染端诊断环（`musepi-gui-error-log`，与 `main.tsx` 未捕获错误监听器写、启动页导出的同一个环），这样边界捕获的崩溃事后也能诊断。不是渲染崩溃的数据失败保留既有界面（`TurnErrorBody`、`SessionErrorBanner`、行内 `gui-error` 文案）；失败回合自身的正文用一句自然的话说明发生了什么，稳定代码、原始错误文本与复制按钮收在共享 Disclosure 里——不变成警报框，也不会因为原文为空就整块空白。本节只管组件树失败。

## 转录尾行

回合在跑、还没有回复时，站在「回复将要落下」那个位置的这一行是 `TailPresence`（`packages/client-core/src/components/transcript/TailPresence.tsx`，样式在 `transcript.css`）：agent 的头像、它此刻在做什么、以及本回合已用的时间。它取代了那个槽位里只有计时的旧行，同一个锚点现在还会说明在做什么。它是唯一实现；再出现第二份这样的行就是缺陷。

- **字形永不动。** 扫光是一个软边遮罩窗口朝一侧扫，窗口里的亮色副本反向补同样多，所以屏幕上只有光在走。只让亮色副本自己动就是走马灯——这正是本设计要避免的失败形态。位移只占周期的前 35%，用 `steps(12, jump-none)` 步进，其余时间静止：跑几分钟的回合不能每帧重绘整页。`background-clip: text` 配动画 `background-position` 同样能让字形不动，但会每帧重绘字形，所以这里不用。
- **永远单行、省略号截断。** 这是状态提醒而不是正文：`nowrap` + `ellipsis`，绝不换行。完整文案在行的 `title` 与展开卡里；live region 承载未截断的规范句，所以截断不会让读屏丢失语义。
- **轮换不重复播报。** 同义句每 4–6 秒换一次，按会话种子错开，同屏两行不会齐步换句。可见文案是 `aria-hidden`；只有一个 live region 承载规范句，并以阶段为 key，所以只有「工作内容变了」才会播报。
- **沉默只陈述，不诊断。** 超过 30 秒没有新输出就加「暂无新输出」，超过 90 秒还会说多少分钟。没有「卡住」、没有重试、没有恢复控件——§3a 的规则原样适用。
- **轨迹分三层读。** `TurnTracePanel`（`packages/client-core/src/components/transcript/TurnTracePanel.tsx`）回答「时间花在哪」，但不画绝对时间轴：先给一个回合总时长，再给一条**按回合跨度**画的分配条（工具 / 模型 / 其余，其余就是排队与等人），然后是回合内的**请求轮**——一次模型请求加上它触发的工具，轮与轮之间一条细线。步骤的条表示**量级，并按本回合最长步骤缩放**：同一个回合里 23ms 和五分钟可以并排，绝对轴会把每一根条都压成看不见的细丝。模型名只在第一次与切换时出现，其余轮显示「请求」——中途换模型是信息，重复同一个 id 是噪音。数据从转录派生（`turn-trace.ts`，纯函数），客户端已持有整轮，所以没有 RPC、没有第二份存储；桌面端只提供弹窗外壳，标题由面板自己给，因为 `DialogFrame` 只带无障碍标签。没有记录的步骤只计数并标注，绝不画成零宽。

- **折叠关闭的回合仍然报出失败与工具耗时。** 活动头会数出失败的调用，并累加工具结果自身的 `durationMs`（「工具耗时 42.0s」，不足一秒不显示）——「这轮用了 90 秒」说不清时间花在哪。两者都只读真正记录了数据的行：早于工具耗时落盘的 journal 不贡献任何值，绝不当作 0 把总数稀释。失败的调用同时从折叠的隐藏区间里豁免——失败是这轮走向的原因，不是过程的一部分——所以不必展开也能看到哪一步断了。

- **身份与详情由宿主注入。** `tailAvatar` 与 `tailDetail` 来自调用方：client-core 不得去取桌面端的 `AgentAvatar`；移动端与子代理面板两个都不传，退化为文案加计时。`approvals` 与 `paused` 同样由宿主提供，因为转录本身不接收它们；不传时那两个阶段就是不可达的。

## 组件与浮层模式

> 设置行与设置控件由 [`docs/gui/settings.md`](settings.md) 拥有；输入卡自身的周边由 [`docs/gui/composer.md`](composer.md) 拥有。本节拥有服务于两者的浮层：弹窗如何定位、入场，以及被允许怎么表现。

- **右键菜单(统一标准组件)**:所有悬浮右键菜单(会话/分组/项目块/列表项)一律用 `ContextMenu` 组件(`.gui-context-menu`,磨砂玻璃:bg-overlay + blur(24px) saturate(180%) + 分层阴影 + 130ms gui-menu-in/out,portal 到 root)——**不另造菜单样式**;条目 = 图标 + label + 可选 hint/divider/danger/disabled/color 圆点(分组颜色选择器用 `color` 属性 + `gui-dot`)。操作入口归属:会话=固定操作;分组=重命名/颜色/删除;项目块=打开文件夹(文案跟随系统:资源管理器/Finder/文件管理器)、复制路径、工作目录、移除项目(移除入口在右键菜单,不单独放行内删除按钮)。悬停项目行时显示三个紧凑动作——编辑(隐式项目为“转为托管”)、更多、在该项目新建会话——覆盖在计数上,长项目名的截断宽度不因悬停变化。**行内编辑**(如分组重命名)用专用紧凑类(`.gui-group-edit`:13px/500、line-height 20px、padding 1px 4px、透明底 + accent 55% focus 细边)——全局 `.gui-input`(8px padding + 边框 ≈ 38px 高)会让行内编辑态膨胀突变,禁止用于行内重命名。
- **悬停显示的行内操作(单一契约)**:项目行、会话标签、建议行显示尾部操作都遵循同一规则。指针悬停显示;控件获得 `:focus-visible`(键盘)时也显示;菜单打开时用 `data-open` 显式保持。**禁止 `:focus-within`**——鼠标点击后焦点留在行内,指针移开操作条仍常驻。控件在透明时保持 Tab 顺序(`opacity` + `pointer-events`,不用 `visibility`/`display`),键盘仍可到达,聚焦即显示。兄弟读数——项目计数、标签状态点、label 右侧留白——必须使用完全相同的状态集合;操作条显示时不得与仍然可见的读数重叠。现有三个消费者(`.gui-project-actions`、`.gui-session-tab-controls`、`.gui-suggest-row-actions`);第四个必须复用该契约或抽出原语,不得再造变体。
- **搜索框全产品统一(2026-11-20)**:所有列表过滤框都是共享 `SearchField`(`packages/client-core/src/components/common/`)——设置侧栏、连接器、技能(发现/已安装)、插件、市场、会话列表、索引库、伙伴市场、模型供应商、导入、文件目录、PR 面板与移动端会话面板。表面全部来自 `tokens.css` 的 `--control-*` 令牌(`--control-height-field` 34px、`--control-fill`、`--control-fill-hover`、`--control-hairline`、`--control-rim`、`--control-focus-border`、`--control-focus-ring`),组件不再各自手写填充 mix、hairline、内 rim 或焦点环。`size="compact"` 是侧栏/菜单的 28px 行,`size="touch"` 是移动端 44px 触控目标(16px 字号、胶囊);三档表面完全一致。宿主只保留布局类(`flex-1`、外边距)与尾部操作(清空按钮、转圈)。裸 `gui-input` 不再被当作搜索框使用。
- **能力中心控件(2026-11-09)**:技能(发现/已安装)、插件、插件市场共用一套工具行配方。搜索框、`GuiSelect` 触发器与操作按钮统一 34px 高、`radius-lg`,凹陷玻璃填充(`color-mix(text 4%)`)+ hairline + 内 rim + 强调色焦点环;每个面板只保留一个强调色玻璃主操作,不再在玻璃控件旁放实心色块。搜索框统一为「图标 + input」包装(插件市场网格也补上),焦点环使用主题强调色(`--color-accent`),不再使用通用的 `--ring`。工具行不是卡片:只保留共享 `.gui-liquid-glass` 的折射层(位移滤镜提供边缘折射,也是吸顶行下方列表唯一会被真实采样的模糊),卡片皮肤一概不要——无填充、无 hairline、无圆角、无阴影、无镜面 rim——然后吸顶。其下的列表使用三层 progressive blur 边缘带——内容滚到工具行下方后显示顶部带,未到底时显示底部带,滚到底后隐藏以免淡化分页——复用 `--gui-blur-progressive-*` 与 `--gui-card-surface-fade`。不要做成横跨整卡、换了颜色的矩形横带。共享的 `MarketplaceGrid` 只在 `.gui-capability-page` 内换肤,其他宿主保留自己的 token 配方。
- **复选框只有一个共享控件**:产品界面的复选框统一用 `Checkbox`（`@musepi/client-ui-primitives`，`.gui-checkbox`）——accent 圆角方块配 accent-ink 勾、`indeterminate` 宣告 `aria-checked="mixed"`、命中区 ≥32px（粗指针 ≥44px），禁用态无悬停也无点击反馈。给原生 checkbox 加 `accent-color` 不再算产品控件。契约：`packages/client/ui-primitives/test/checkbox.test.tsx`。
- **动态高度:一次状态变更只跑一次补间(2026-11-09)**:内容保持挂载的展开/收起用 `HeightMorph`(纯显隐用 `Reveal`);**禁止用分阶段 reveal 反复驱动同一个 height**。每 90ms 重设一次运行中的高度过渡会让它中途重启、停住再启动,观感就是抖动。子项仍可用 CSS `animationDelay` 做交错入场(只动 transform/opacity/filter),容器高度只补间到最终目标。子项自带进出场动画时传 `fade={false}`,避免容器的 160ms 淡入把仍可见的子项闪一下。列表高度跟随内容时必须**测量真实行高 + padding**,不要用行数常量估算:1–2px 的估算误差就会让本可完整显示的列表出现滚动条。测得的实际高度作为上限(如 200px),超过后才滚动。
- **浮层菜单必须两阶段进入**(2026-08-06 关键修正):`ContextMenu` 与 `Pop` 挂载时先以 **opacity 0 无动画类**上屏,下一帧(rAF 双跳)再加 `--entered`/`--pending` 类启动 `gui-menu-in`——`useFloatingMenu` 早已如此。原因:**挂载即动画(带 transform scale 的 gui-menu-in)会让 Chromium 在真实屏幕合成器上跳过 backdrop 采样,菜单渲染成普通半透明(背后内容直接透出,无磨砂)**;CDP 截图(offscreen 合成)仍显示模糊,极易误导验证(曾误判为"transparent 窗口 blur 全失效"并错误地用 95% scrim 覆盖全部浮层——已回退,切勿再犯)。实现:`.gui-context-menu{opacity:0}` + `.gui-context-menu--entered{opacity:1;animation:gui-menu-in}`;Pop 复用 `.gui-menu-popup--pending/--entered`,**Pop 调用方类(openin/instance/header-title/overlay/creds/view/add-project/proj)不得自带 animation**(已移除,由 --entered 统一提供)。验证必须用真实屏幕截图(screencapture -l),CDP 截图不算数。
- **验证码是复制目标,不是要照抄的文本(2026-11-20)**:GitHub 授权码、连接器设备码与 CLI 授权码统一走一个 `DeviceCode` 控件——出现即写入剪贴板,点击可再次复制(等浏览器标签打开时剪贴板可能已被覆盖),并短暂显示“已复制”。剪贴板工具优先 Electron IPC,其次 `navigator.clipboard`,最后回退旧的 DOM 复制。
- **设备码登录一次成型(2026-11-20)**:点击「连接」立即打开弹窗,不等 daemon;首帧就已具备验证码将要占用的行(状态行、打开页面按钮、等待文案),验证码返回后只替换文字,不会在转场动画几何时把面板撑大。同时堵上两个转场漏洞:在转场中**直接挂载**的 `DialogFrame` 此前不做入场抑制(只有“已挂载后再 open”那条分支做了),于是它会在浏览器转场期间走完 `pending → entered`,并在标记类移除的瞬间把 `--entered` 的入场重播一次——也就是实测的“新弹窗出现后再闪一下”;转场中交出画面的弹窗现在关闭时立即卸载,不再在新弹窗下面跑自己的 180ms 退场。
- **命令面板:排好序、按会话命名、用形变(2026-11-20)**:⌘K 的结果不再按 daemon 到达顺序去重,而是打分排序——标题命中(精确 > 前缀 > 靠前子串)高于仅正文命中;正文命中按匹配消息条数加权;daemon 的内容搜索看不到的标题在本地合并,所以以查询词命名的会话不必等某条消息恰好包含它。查询非空时命令行也一起过滤,与查询毫无关系的建议不会再压在唯一命中的会话上面。标签与分节改称“会话 / Sessions”(项目会话沿用任务中心的“任务”是错的)。tab 切换用 `HeightMorph`(高度形变规范)改变正文高度,而不是用 key 重挂。命令列表分为 建议 / 面板 / 更多操作,覆盖专注模式、快捷键、导入会话与新功能,宿主没给回调时该项隐藏。侧栏会话搜索改为常驻挂载 + `Reveal` 折叠(关闭态 `aria-hidden` + `inert`),开关有出入场动效而不是突然出现。
- **全浮层两阶段统一(2026-08-11)**:新增共享 hook **`useTwoPhaseEnter(active)`**(`lib/use-two-phase-enter.ts`,返回 `--entered` 后缀)——Board 放大(`gui-board-focus`)/小组件任务(`gui-task-modal`)/引导遮罩(`gui-onboarding-backdrop`)/⌘K 命令面板(`gui-palette`)/选区工具条(`gui-select-pop`)此前是**条件挂载 + 挂载帧直接播 `gui-fade-in`**,属 §6.5 风险类(纯 opacity 的轻度变体,未实测失效但违反契约),现全部接入。配套:命令面板改**常驻挂载**(app.tsx 不再条件渲染,`visible`/`closing` 内部状态,退出播 `gui-menu-out` 130ms + backdrop 渐隐);选区工具条补齐入场/退场(`gui-select-pop-in/out`,keyframes 必须烤入内联 `translateX(-50%)`——transform 动画覆盖静态 transform);base 规则统一 `opacity:0` + `--entered{opacity:1;animation:…}`,使 `gui-motion-off` 自然退化为瞬现(无需逐类列 motion-off)。**类名组合陷阱(2026-08-11,5/5 初版全踩)**:基类是 fixed/居中/blur 的唯一来源,必须**保留基类 + 追加完整 BEM 修饰 token**——`gui-foo${entered ? " gui-foo--entered" : ""}`。两种错误拼接:①`gui-foo${entered}` → 只有 `gui-foo--entered`,基类丢失 → 浮层落进文档流(引导卡实测 x=280 y=0,跟在侧栏后);②`gui-foo --entered`(空格直拼后缀)→ 孤立 `--entered` 类不匹配任何选择器 → 永远 opacity:0 不可见。CDP 量 `getBoundingClientRect` 验证:backdrop `position:fixed inset:0 opacity:1` + 卡片 centerDelta [0,0]。
- **首次启动引导居中悬浮(2026-08-11)**:ZCode 两栏卡居中悬浮——`min(1000px, calc(100vw-160px)) × min(620px, calc(100vh-160px))`(每侧 ≥80px 磨砂边,20px 圆角 + 24px 阴影)。**绝不是全屏贴边**:用户实测反馈近全屏(40px 边)右/上贴到软件边缘、整体过大;引导层必须让四周磨砂羽化遮罩明显可见,才有"悬浮在软件顶层"的观感。card `flex column` + grid `flex:1` 撑满高度,左栏内容底部对齐(圆点 `margin-top:auto`),右栏渐变面板内垂直居中示意动画。**各步骤的示意窗口统一 280×190**(此前 236×168 / 244×155 / 244×120 三档,切换步骤右栏会跳变;chat/settings 用 `justify-content:center` 在固定盒内垂直居中内容)。主线为语言与外观、模型、多会话、语音输入、完成五步；第三页提供真实的多会话标签页开关，右侧预览随开关联动。语音输入页仅在用户请求时检查麦克风权限，列出真实 STT 状态返回的全部模型；首次启动在中文界面推荐 SenseVoice，其他语言推荐 Balanced，手动重开保留当前配置。选择与下载分离，只有显式点击下载才获取所选模型；页面显示真实进度并支持失败重试，权限、设备或模型异常均不阻塞下一步。完成页默认展开功能速览，覆盖斜杠命令、上下文引用和语音输入操作。
- **浮层卡面单层归属(2026-08-15,ColorPicker 双画教训)**:`useFloatingMenu` 的 `className` 落在 portal 外层——**菜单类**(proj/todo/queue/creds…)传 className、外层当卡面,内容必须是**无卡面的平铺元素**;**面板类**(quota/context/color-picker)组件根自带卡面 class,调用方**不得再传 className**。同一卡面 class 同时出现在两层 = 背景嵌套双画圆角磨砂容器(内容后面多一层圆角玻璃)。判定:DOM 里卡面 class 只出现一次。
- **点阵品牌背景**(`DotMatrixMark.tsx`,HeroComposer 背后,kimi 参考增强版 2026-08-06):文本栅格化为全矩形点阵——背景点淡(fg 8%)+ 文字点亮(fg)+ ~2% 彩色 accent 点(5 色板)**HSL 色相缓慢流动**(sin 偏移 ±0.12,每点独立相位)+ **羽化边缘**(文字 bbox 外 42px smoothstep 衰减,半径/透明度随距离渐隐,无硬矩形边界)+ **点击涟漪**(pointerdown 生成波前,0.55px/ms 外扩、26px 带宽内径向脉冲推点 + 放大,900px 后消散)+ 呼吸 + 鼠标 halo(吸引放大/active 变色)。**i18n 字体适配**:CJK/JP/KR 自动换字体栈(PingFang/Hiragino/Noto…)。**字形参数(2026-08-06 调优)**:`gridGap 7` + `dotRadius 2.0` + `600` 字重 + 140px 短文本阶梯(>6 字 115、>10 字 85;CJK >4 字 120、>8 字 90)——实测每字符 ≈ **11 列**(比 kimi 参考 140@8 的 ~9.6 列密 ~15%);字重 700 时 M 斜线栅格化成实心块(读作笨重方块),600 保留像素阶梯,经典点阵 M;`fontSize` prop 可覆盖(设置预览传 96)。mark 定位 `top: 17%` 让文字底缘(≈235px)保持在品牌行顶(≈242px)之上。IntersectionObserver 离屏暂停。
- **自定义与预览**(设置 → 常规):`musepi-gui-dotmatrix` 开关 + `musepi-gui-dotmatrix-text` 自定义文字(默认 MusePi,≤24 字符,欢迎页与预览实时联动,事件 `musepi-dotmatrix-changed`);预览 = 同组件小字号实例(`fontSize={96}`)在 `.gui-dotmatrix-preview`(744×170 圆角卡)内,**必须给预览 canvas 设 CSS 尺寸**(`width/height: 100%`)——组件只设像素缓冲不设 CSS 尺寸,无样式时 canvas 按缓冲尺寸显示(300×150×dpr),文字被 2× 放大且贴左上被容器裁剪(欢迎页 canvas 有 `.gui-welcome-mark` inset:0 所以没这问题)。


- **伙伴（桌宠）**：形象身份、尺寸、装饰、两条状态轴、两个窗口、气泡与快捷胶囊由 [`docs/gui/companion.md`](companion.md) 拥有。本文只保留它作为挂靠小球落在输入卡上的那个座位（见 §4 语音与输入卡条目）。桌面胶囊样式（`musepi-gui-pet-capsule-style`：经典 / 纯胶囊 / Muse 胶囊——只显示形象的安静胶囊，或形象加当前 Bot 名称）属于同一契约；设置页名为「迷你界面和伙伴」。

## 文案与音效

- **i18n**:文案 key 即英文回退,zh 翻译按域拆在 `peer-client/src/i18n/zh-CN/<domain>.ts`(en 侧 `en-US/` 编译级 parity,详见 §i18n 契约与 `docs/i18n.md`);`t()` 调用点渲染(模块级 const 不随语言切换)。数字/时间格式化显式传 locale,禁依赖浏览器默认。
- **音效(2026-08-07 活动化改造)**:cuelume(Web Audio 合成,14 个 recipe);统一经 `apps/desktop/src/lib/sfx.ts`:
  - **活动分类配置**(opencode per-category sounds parity):10 个活动(`SFX_EVENTS`)——发送消息/首次消息/消息完成(agent_end,stopReason 非 aborted/error 才响)/审批请求/审批通过/审批拒绝/切换会话/停止回合/工具结果/错误;每类可换音色(`soundFor`/`setSoundFor`,持久化 `musepi-gui-sfx:<event>`,无效值回退 `DEFAULT_SFX`)。
  - **调用点用 `sfxFor(event)`**(app/Composer/HeroComposer/ApprovalCard/session-store),不再直接 `sfx(name)`(保留给一次性/预览);总开关 `musepi-gui-sound` gating 全部。
  - **消息完成挂 agent_end 而非 turn_end**(2026-08-07 修正):turn_end 每轮模型调用都触发(多工具任务连响),且中止时与 stop 音叠加——agent_end 每 run 一次。
  - **设置 UI**:通知与音效 tab = 每活动一行(名称 + 触发说明 + 默认音色)+ 音色下拉 + ▶ 预览 + 14 色 palette 网格(`ALL_SOUNDS`/`WIRED_SOUNDS`/`previewSound`);新触发点接入后同步 WIRED_SOUNDS 与中文用途文案。
  - **验证坑**:cuelume 有 `navigator.userActivation` 浏览器策略 gate——CDP 合成输入不产生真实激活,音效播放无法自动化验证(配置读取/持久化可测,播放需真实点击)。

## 动画与库选型

- **原则:CSS 优先 + 自研 hook**。现有动效体系全部手写 CSS/JS(Reveal/HeightMorph/useCollapse、BorderBeam、DotMatrixMark、ThinkingOrbs、KITT 扫光、两阶段浮层、宠伴帧动画)——桌面 GUI 的动效需求是"精致克制的 UI 反馈",CSS transition/keyframes 足够且零运行时开销、天然尊重 `prefers-reduced-motion`(`gui-motion-off` 偏好)。
- **已用第三方**:`cuelume`(音效)、`lucide-react`/`lucide`(图标)、`morphicons`(Composer 发送/停止图标 morph)、`beautiful-mermaid`(peer-client Mermaid 渲染)、`@xterm/xterm`(终端)、`EmbedPDF`(PDF)。**motion(原 Framer Motion)曾依赖但零引用——已移除**(2026-08-07)。
- **GSAP 评估(不引入)**:GSAP 3(现完全免费,含全部插件)是命令式时间轴/ScrollTrigger/SplitText/MotionPath 的行业标准——但其强项场景(营销页滚动、文字逐字特效、复杂多步编排)不在桌面 GUI 核心路径;引入需建立新动画规范(时间轴/插值)且与现有 CSS 动效双轨并存。**保留为候选**:若后续做欢迎页品牌文字逐字动画(SplitText 类)、复杂转场编排,再评估。
- **图标切换 = morphicons,禁自绘交叉(2026-08-14 教训)**:任何"图标 A → 图标 B"的过渡(主题/强调色全屏遮罩、按钮态切换、状态卡)一律用 **`morphicons`**(`morphicons/react` 的 `MorphIcon`,或纯 DOM 场景 `morphicons/element` 的 `<morph-icon>` + `set()`/`morphTo(target, "snappy")`)——**Procrustes 最优旋转 + 极坐标插值 + spring 物理的形状变形**。**禁止**用两个 SVG 叠放 + opacity/rotate 交叉淡入淡出伪装 morph(2026-08-14 主题遮罩曾误用,用户明确要求 morphicons 效果;Composer/Transcript/引导步骤已全部是 morphicons,遮罩必须同款)。
- **store 变更通知必须在 swap 回调内 emit(2026-08-14 教训)**:`setThemePreference`/`setAccentPreference` 经 `withColorTransition` 延时(340ms)执行切换——**`emit()`/`emitAccent()` 必须放在 `withColorTransition(fn)` 的 `fn` 内部**(preference/accent 已更新后),不能放在调用之后:在外部同步 emit 会广播**旧值**,`useSyncExternalStore` 订阅者(设置页 segmented/色板按钮)读到旧 preference——按钮状态**滞后一次点击**(点了浅色、主题已切、按钮还在"跟随系统";下次点击显示的是上一次的选择)。
- **React Bits 评估(源码参考,不装包)**:140+ 开源动画组件(MIT 系,github.com/DavidHDev/react-bits)。与现有"参考仓库抄模式"工作流一致——候选组件(按需复制):`BlurText`/`ShinyText`(欢迎页品牌文字)、`CountUp`(数字滚动:状态栏 token/统计)、`SpotlightCard`(设置卡 hover 光效)、`Aurora`/`Particles`(欢迎页背景备选,现有 DotMatrixMark 优先)。BorderBeam 我们已有自研版(参考 opencode),reactbits 同款可对照参数。

## 参考资源

| 资源 | 对照用途 | 备注 |
|---|---|---|
| opencode(`../opencode` dev) | 会话树/header/服务器实例/设置 v2 形态 | 音效三分类(agent/permissions/errors)是活动音效配置的蓝本 |
| openchamber(`../openchamber` v1.18.1) | 三栏 shell/设置布局/通知模板/远程实例(SSH+端口转发) | 设置页形态主参考;消息局部选择悬浮/保存为图片/基于回答新会话(2026-08-07 已落地局部选择+保存图片,fork 模态未做) |
| bitfun(`../bitfun` main) | 伙伴(Petdex/帧动画/mood)/SSH 远程工作区/审批 | 桌宠视觉与交互主参考 |
| clawd-on-desk(`/tmp/clawd-on-desk`,rullerzhou-afk,AGPL) | 桌宠浮窗布局/权限气泡/状态指示 | **内容驱动窗口设计参考**(2026-08-11 分析):固定宽度 + 高度自适应(窗口宽度不变→无锚定裁剪);气泡堆布局优先级 下方→侧边(空间多侧,右优先)→角落;入场从桌宠侧滑入(translateX 60→0 弹簧)。当前气泡窗口先测量完整布局再上报尺寸，入场动画不会驱动窗口尺寸反馈循环 |
| kimi-code(`../kimi-code`) | 图标卡中卡 80.5%/点阵品牌背景/供应商网格 | Dock 视觉对齐基准 |
| ZCode | 连接向导 4 步(SSH/Docker) | ConnectDialog 步骤骨架 |
| `../ui-references/aicss/` | AI 界面 CSS 配方(thinking/code-block/comparison-table…) | 消息流细节对照 |
| `../ui-references/cuelume/` `border-beam/` `thinking-orbs/` | 音效/光束/思维球参考 | 自研组件的灵感源 |
| reactbits.dev(2026-08-07 起) | 动画组件源码参考 | 已落地:CountUp/BlurText/ShinyText/SpotlightCard(全部零依赖变体);候选:字体粒子背景(需 WebGL,未采用) |

## 设计缺口与跟进

2026-08-07 在此处登记的三个缺口现由 `docs/review/0.5.0-roadmap.md` §7 第 8–10 项跟踪。没有排期的清单是工作队列而非规范：条目只有在承载设计决策之后才应回到这里。

## 设计资产扩展点

内置设计资产以 **token + 覆盖机制** 组织,第三方/主题/动效包通过覆盖 token 扩展,不 fork 组件。

### 动效参数全表(gui.css `:root`)

| Token | 默认 | 用途 | 覆盖方式 |
|---|---|---|---|
| `--spring` / `--spring-snappy` / `--spring-bouncy` | spring(300,30)/(400,34)/(320,16) linear() | 全部 UI morph 缓动 | 注入 CSS 覆盖 `:root` 变量 |
| `--gui-motion-menu-in/out` | 130ms | 浮层菜单进出 | 同上 |
| `--gui-motion-chip` | 180ms | 芯片/小元素 | 同上 |
| `--gui-motion-fade-in/out` | 160ms | 淡入淡出 | 同上 |
| `--gui-motion-height` / `-max` | 240ms / 480ms | 高度形变(HeightMorph delta/6 封顶) | 同上 |
| `--gui-motion-blur` | 280ms | blur 类动效(BlurText) | 同上 |
| `--gui-motion-roll` | 240ms | 滚动/翻页类 | 同上 |
| `--gui-motion-slide-y` / `-lg` | 6px / 10px | 位移距离 | 同上 |
| `--gui-motion-blur-amt` / `-lg` | 8px / 24px | 模糊量 | 同上 |
| `--gui-ease-out` | cubic-bezier(0.22,1,0.36,1) | 高度/形变缓动别名 | 同上 |

**覆盖机制**:keyframes 与 transition 一律读 token(`var(--gui-motion-*)`);动效包/主题注入样式表(加载在后 wins)覆盖变量即可整体换肤,无需改 keyframes。`gui-motion-off`(prefers-reduced-motion)全局禁用。

### 组件参数化(不 fork 即可定制)

- `BlurText`(`stepMs`/className)、`ShinyText`(`speed`/`spread`/`shineColor`)、`CountUp`(`duration`/`format`)、`SlidingNumber`(`padStart`/`decimals`)、`TextMorph`(`stepMs`/`durationMs`)、`GuiSelect`(options/className)、`SpotlightCard`(`spotlightColor`)
- 玻璃层:`--gui-glass-alpha`(透明度滑杆)+ `--gui-glass-overlay` 派生;`.gui-main`/悬浮卡 blur 读平台类(`[data-platform="win32"]` 关底层 blur,见性能节)

### 新动效组件的接入契约

1. 时值/位移/模糊 **必须读 token**,禁止裸值(裸值 = 无法被主题/动效包覆盖)。
2. 进场动画走两阶段(`useTwoPhaseEnter` 或 `opacity:0` + 下一帧 `--entered`),防 Chromium 跳过 backdrop 采样。
3. 尊重 `gui-motion-off`(禁用态直显,不播动画)。
4. 复用 `gui-menu-in/out` / `gui-fade-in/out` keyframes 或同参数自建(命名 `gui-<name>-in/out`)。
## 拖拽排序与 rail 交互

> 弹窗与浮层的行为——尺寸、滚动、焦点、键盘、叠层、动效与材质——见 [`docs/gui/dialogs.md`](dialogs.md)。本节保留拖拽排序配方，因为共享列表在弹窗之外也用它。

### 拖拽排序规范(2026-09-14 定稿,openchamber 对照)

openchamber 全线拖拽(14 处:模型收藏/供应商、右栏面板排序、会话标签页、起始提示词 chips、排队消息 chips、会话文件夹/项目排序、TodosSection、移动端项目/会话)统一用 `@dnd-kit`。需要排序的拖拽我们对齐同库:

- **依赖**:`@dnd-kit/core@6` + `@dnd-kit/sortable@10` + `@dnd-kit/utilities@3`(`@dnd-kit/modifiers@9` 按需),装在 `apps/desktop`。
- **传感器约定**:可见排序用 `PointerSensor` + `activationConstraint: { distance: 8 }`(移动 ≥8px 才启动拖拽,避免误触点击);整行 header 拖拽用 `MouseSensor` distance 8;需键盘排序时加 `KeyboardSensor` + `sortableKeyboardCoordinates`。
- **结构**:`DndContext`(sensors + `closestCenter` + `onDragEnd`)包 `SortableContext`(`verticalListSortingStrategy` / `rectSortingStrategy`);行用 `useSortable` + `CSS.Transform.toString(transform)`;拖拽手柄是独立 `<button>`(带 `attributes`/`listeners`),不是整行可拖——行内有按钮/输入框时整行拖会劫持点击。**例外**:纯图标按钮(右栏 rail icon)自身不含嵌套控件,可直接当 activator,8px 阈值已保证点击不被劫持。
- **完成态**:onDragEnd 里 `arrayMove` 后**整表回写**存储(localStorage 或 RPC),不允许只改本地可视顺序与后端不一致。
- **禁用条件**:条目 ≤1 时整块 `draggable={false}`/不渲染手柄;搜索过滤态下按 id 在**完整数组**上重排(不能在过滤子集上 splice,否则丢隐藏项)。

## 更早的落地特性

2026-08-24 → 2026-08-26 落地的右栏 rail 分组、看板/widget 画布、composer 与状态行设置、
win32 磨砂玻璃、OTA 更新 UI、双语文档约定、画板对齐、截图编辑器、菜单行悬停配方，
契约仍写在各自所属小节；原始记录见 [ADR 2026-08-26](../adr/2026-08-26-landed-features.md)。

## 悬浮状态卡、浮层与 Git 表格

- **浮动状态卡**(会话右上角,ZCode 悬浮卡对齐):紧凑磨砂启动卡(Git / 智能体 / 待办),248px 宽,`gui-menu-in` 入场;可折叠为细药丸(持久化 `musepi-gui-status-cards`);全部为空时整栈消失——不为空闲会话装饰。点击穿透打开对应 surface;除分支切换器外不复刻 surface 内部 UI。
- **奖励票券弹窗**(活动版 what's-new 形态):星空 + 3D 倾斜漂浮票券,变换分层(tilt / float / entrance 各在独立元素——每个 `transform` 只有一个动画源);数额 CountUp 滚动;`gui-motion-off`/`prefers-reduced-motion` 下全部静止。领取反馈耦合完成音效。
- **右侧面板最大化**是模态:遮罩(z-840,自 48px 头栏之下起,点击还原)垫在 z-850 面板之后——浮动 fixed 层(浮层滚动条、tooltip)必须低于遮罩层,否则会被读成面板内容。
- **Git 图谱表格**(提交历史子标签):车道求解 SVG 图轨 + 徽章(HEAD=home/强调色,本地分支=branch,远端=cloud/弱化,tag=琥珀) + 日期/作者/哈希列;点击哈希复制,1.2s 反馈。会话级 i18n key 在 settings 域(`subject/date/author/commit column`、`load more`)。

## 会话与项目悬浮卡

- **会话悬浮卡**:行上悬浮 ~350ms 在行右侧浮出卡片——标题(2 行截断)、模式 chip、fork 来源、任务工作空间(cwd basename,title 全路径)、最后活跃 + 创建时间。架构:行经**模块级 bus**(`SessionHoverCard.tsx` 的 `reportSessionHover`/`clearSessionHover`)上报——不给 memo 化的 `SessionRow` 加任何 props;卡片(每侧栏一实例)从 `sessionMeta` 现查 cwd/modeId 并 **portal 到 document.body**(侧栏的玻璃/transform 祖先会劫持 fixed 定位)。卡片取代行原生 `title` 气泡;滚动(capture)/点击行/离行即收,跨行移动有 120ms 宽限。**表面、字号阶梯、行盒与入场属于共用的悬停卡配方**(`gui-chrome.css` 的 `.gui-hover-card`,部件与两张卡的合理差异记录在 `docs/gui/components.md` → 悬停卡)——本卡只贡献自己的宽度、两行标题截断与元信息行(模式 chip · 更新于)。第三张悬停卡消费这份配方,而不是再抄六条声明。
- **需要你**:卡片新增「需要你」区块(288 → 360px):欠东西的行带警示点,悬停后多出概要/需要你/快捷回复,审批就地决定。记录见[会话意图摘要](../adr/2026-11-29-session-intent-summaries.md)与[需要你区块](../adr/2026-11-29-session-hover-card-needs-you.md)。
- **分叉标记是判据,不是「有父就是分叉」(2026-11-22)**:只有**用户从另一会话分叉出来**的会话才带分支图标,悬浮卡里也才出现「分叉自 …」一行。规则只有一处:`SessionHoverCard.tsx` 的 `isUserFork(entry)`(= 有 `parentId` **且** 既不是 `subagent` 也不是 `advisor`),`SessionList.tsx` 每行算一次,行图标与悬浮卡都读同一个布尔值,不会出现第二份规则各自漂移。会话级的 `parentId` 其实承载三种关系:用户分叉(`session.forkAt` 写 `header.parentSession`)、任务子代理 transcript、顾问 transcript。后两者的父链接来自它们所落的产物目录路径,是归属/溯源而不是分叉,而且两者本来就各有身份标记(`gui-tree-agent` 名字 chip / 顾问 chip)。给它们挂分叉标记等于声称一层用户从未建立的关系。**层级归属不受影响**:`session.tree` 与 `SessionList` 仍按原始 `parentId` 挂子树,顾问与子代理行照旧在父会话下面,只有标记与文案受判据约束。四种形态在 `test/session-fork-badge.test.tsx` 里逐一钉住(真分叉 / 顾问 / 子代理 / 顶层)。
- **项目行悬浮卡——一个项目名下有几个目录,得能看全(2026-11-22)**:项目支持多根目录(`WorkspaceProject.root` + `additionalDirs`,上限 `MAX_WORKSPACE_DIRECTORIES`),但项目行只能写一个名字,于是「这个项目铺在这几个文件夹上」在界面上根本看不见。悬停项目块浮出 240px 卡(`.gui-project-hover-card`,`ProjectHoverCard.tsx`):主目录 + 每个附加目录各一行,主目录带 chip,行内是文件夹名(全路径在行 title),每行一个打开动作,复用侧栏已有的 `openPathInFileManager` 路径;卡头给目录数与该项目的会话数(与行右侧计数同口径)。**表面、行盒与入场属于共用的悬停卡配方**——见 `docs/gui/components.md` → 悬停卡;本卡贡献 240px 宽度、单行标题、可滚动的目录列表与 `--above` 入场方向。**它开在侧栏旁边、与悬停行对齐(2026-11-22)**——kimicode / dsh / ds-bot 的侧栏 popover 就是这个站位,也是用户在看到第一版盖住侧栏之后提出的要求。`placeProjectCard()`(`ProjectHoverCard.tsx`)把卡片左缘放在侧栏右缘外一个间隙处、顶边对齐悬停行;只有右侧真的没地方时才翻到侧栏**左侧**;两侧都放不下时就留在右侧并夹进视口——压住聊天区好过压住那个给项目命名的侧栏本身。**卡片 portal 到 `document.body` 且 `position: fixed`**:侧栏链路带 `backdrop-filter`(`.gui-main`、面板表面),它会成为 fixed 元素的包含块并改掉坐标;而 `absolute` 卡片只能活在块的包含块里——这正是第一版压住侧栏、并被 `.gui-sessions-list` 裁到只剩几像素的原因。因为离开了块的 DOM 子树,**包含关系从 DOM 搬到显式状态**:指针进入卡片时取消块的收卡计时、离开时重启,块的 `blur` 把落在卡片内的 `relatedTarget` 视为仍在内部,块的最后一个控件把 Tab 交给卡片第一个控件,卡片第一个控件把 Shift+Tab 交回(portal 节点在 `body` 末尾,原生顺序够不到)。**展开遵循 hover 契约,绝不用 `:focus-within`**:指针悬停,或键盘焦点落在匹配 `:focus-visible` 的控件上时展开;开关由 React 状态决定(`SessionSidebar` 的 `projectCard`)而不是 CSS,因为卡片里有按钮,鼠标点击会把焦点留在块内,`:focus-within` 就永远关不掉。Escape 与指针/焦点离开(120ms 宽限,块→卡移动不闪灭)收起,它挂靠的会话列表滚动也收起——但**卡片自己的目录列表**滚动不收起:那一列正是看到其余目录的途径(包括焦点落到折叠下方按钮时浏览器自动做的那次滚动),所以 `window` 捕获阶段的滚动监听会忽略目标在卡片内的任何事件。下方装不下时翻到行的上方(`.gui-project-hover-card--above`)。契约:`test/project-hover-card.test.tsx`(状态、portal、翻转决策)与 `test/project-hover-card-geometry.test.ts`(真实 Chromium 的几何与滚动宽度)。
- **溢出契约也适用于这张卡**:`.gui-project-hover-card-list` 同时声明 `overflow-y: auto` 与 `overflow-x: clip`。只声明纵向时横向按规范计算为 `auto`,于是 `nowrap` 的路径行在「内容其实完整」的卡片里长出横向滚动条——这是用户的第二个反馈,也是下面那条规则必须做成仓库级而不是补丁级的原因。

**溢出契约(2026-11-22):** 滚动容器要声明它用哪个轴,以及它**不许**用哪个轴。只设置 `overflow-x`/`overflow-y` 之一时另一个会计算为 `auto`,于是纵向列表悄悄变成横向滚动容器,第一个比内容盒宽的行就长出滚动条。规则是:**一个轴滚动,另一个轴显式声明**(`hidden`/`clip`),**`nowrap` 内容用省略号或换行**(绝不用滚动条去揭示一个本来就完整显示的值),**只有明示并登记的地方才允许横向滚动**。`scripts/check-overflow-axis.ts` 强制执行「声明」这一半,并携带真正需要横向滚动的白名单(每项都写理由);`docs/gui/components.md` 记录契约并指明这份白名单。
- **design 预设空态**(设计稿 08 欢迎页对齐):design 预设 armed 时欢迎页输入框与会话 composer 同款——同一行风格 chips(`composer/design-styles.tsx`,共享 `DesignStyleChips` + `DESIGN_STYLES`)渲染在输入卡上方,点风格即写入 `design style brief update {style}` 句;placeholder 从静态基础提示切为 `design empty placeholder`。模式 chip 背后的数据链:daemon `session.modes`/header → view-store `mode_id` 列(幂等迁移)→ `session.list` → app `sessionMeta` → 悬浮卡。

## 轮渲染语义

**架构事实（先明确，避免重复建设）**：desktop-app 的消息渲染不是自有实现，而是直接复用 peer-client 的 React `Transcript` 组件（`ChatView.tsx` 以 `@musepi/peer-client` 包引入，daemon JSON-RPC 只负责供数）。因此 M1.1/M1.2 落在共享组件上的能力——**turn header、工作段折叠、tail/hook 行折叠豁免——desktop 天然全量继承**，无需移植编码。

本章节只登记 desktop 侧的三处接线与等价物映射：

1. **model prop 接线（已落地）**：`<Transcript model={snap.state.model ? provider/id : undefined}>`（`ChatView.tsx`），与 DetailsPanel 同一 compound key 约定；render-units 语义取 turn 内最后一个 model_change，轮内切换仍显示实际产出回复的模型。缺省（无 snap）时 header 不显示模型段。
2. **审批等待反馈——等价物映射，不照搬**：peer-client 用 ApprovalCard 底部 accent 进度线；desktop 的 ApprovalCard 已有 pulse border beam（`BorderBeam`）+ 提示音，且 ChatView 有 "paused for you" wave 语义（审批 pin waiting）。设计裁决：**desktop 保持 beam/wave 现状**，进度线不跨面照搬——两个面各自已有"卡片承担进度反馈"的实现，语义同构即可，视觉允许面差。
3. **loading 收敛**：desktop Composer 无 peer 式聊天 loading pill，工作态指示走 `snap.working` 既有链路；M1.2 的抑制矩阵（审批/ask/compact 期间抑制聊天 loading）在 desktop 无对应物可抑制，记为无需移植，仅保留语义对照。

**M1.3 滚动锚定**：将落在共享 `Transcript` 组件内（现有 followKey/lockRef 机制上补 timelineScrollAnchor 语义），一处落地 peer + desktop 两面同时生效，不设 desktop 单独验收。

**液态玻璃统一（roadmap M1.10 前置说明）**：turn header/折叠段 CSS（`.tr-turn-head`/`.tr-seg` 系列）已在 peer-client transcript.css 内以液态玻璃 token（`--glass-*`）实现，desktop 随包继承同一套样式；M1.10 的全产品统一设计稿将以 peer-client tokens.css 暗色段 + desktop gui.css 液态玻璃段为双基准做映射，不动本章节组件语义。

**验收**：desktop-app `tsgo --noEmit` + biome 全绿（已达成）；人工走查：折叠态/展开态/审批等待三视图（desktop 真机 daemon 会话）。

## 轮渲染视觉语言

参照 ZCode v4 轮渲染单元语义（`zcode/packages/ui/src/v4/conversationTurnRenderUnits.ts`）。**设计基线**：全部视觉值取自 `packages/client-core/src/styles/tokens.css` 暗色段，禁止发明新 token；品牌 accent #d9a441 金禁止改。

**轮结构（`ConversationTurnRenderUnit` 对齐）**：

```
turn
├── turn header        轻边界：turn 序号 · 模型 · 时间 · 聚合状态(✓/进行中 + 耗时)
├── user bubble        现有 tr-user 语言
├── workSegments[]     语义折叠单元（核心新增）
│    折叠态(默认历史)  单行：chevron + 段摘要 + 工具数 + 段状态 + 段耗时
│    展开态            工具行全序列表（各自状态+耗时）
├── latestAssistantTextRow  轮尾最终正文（复制/重试/分支操作栏）
├── tail rows          重试失败 / 异步结果 / token 用量 —— 永不进折叠
└── hookInvocations    hook 行（mono 细条 + 左边线）—— 永不进折叠
```

**折叠边界规则**：① 段划分 = 原始输入 + 每条 accepted guide 各一段（ZCode `workSegments` 语义），段内保持 CLI row 全序；② 历史轮一律折叠，当前轮工作段默认展开随流式追加；③ 聚合状态取段内最差（任一 err → err；否则 running；否则 ✓），耗时为段内工具耗时之和；④ 折叠的是"工作过程"不是"信息"——latestAssistantTextRow / tail rows / hook 行 / 用户气泡，以及产出物（`widget` / `board` / `schedule_task` 卡片，工具产出的图片——内容 image 块与 `generate_image` 的 `details.images` 同一条路径）所在行一律不参与折叠，折叠关闭态与回言行只收起卡片外壳；⑤ 展开/收起 `--spring-liquid` 0.25s，chevron 旋转同步。与既有 pre-compaction 折叠（`collapseCompacted`，按时间切）独立共存。

**IRC 流量行（`irc:*`）**：每条消息一行，不并入工作段折叠。路由（`from → to`）由 `details` 组成，`content` 里的 `[IRC …]` 头与 incoming 的 `<irc>` 模板都不渲染；三种 kind 只差视觉权重——`relay`（旁观的双方流量）最轻，`incoming` 读作发给当前会话，`autoreply` 带 `auto` / `reply` 标签。同一对 agent 的连续消息共享一次路由头，正文超过 3 行截断并提供显式展开——一段往返问答不再逐条重复发言人。展开/收起复用共享 collapse morph：clamp 在开始展开时摘下、收起结束后再挂回，高度按 220ms `--spring` 过渡，不会瞬跳。


**过程行的折叠锚点**：思考块、活动/运行汇总与工具卡片共用左侧折叠字形（`.tr-round-fold-icon` / 前置 `.tv-chev`）；思考块流式输出显示「思考中」，结束后显示「思考过程 · 时长」或「思考完成」。后台完成卡改为用户侧锚定（右对齐、与用户气泡同右缘），卡片头即折叠锚点，输出/payload 可整体收起。

**工具卡与资料库交付卡（W487）**：通用工具卡统一到一套 `.tv-card` 语言——12px 圆角、实底 raised 卡面、34px 头部、14–16px 图标、13px UI sans 工具名与正文（mono 只留给命令、路径与代码值）、胶囊 meta/徽标，展开内容由 2px 左侧竖线 rail 承接；折叠行与内容之间不再有横线，流式输出是正文下方的内嵌块。`library` 卡是完整交付卡而非折叠行：16px 卡面、可选的 16:10 真实页面预览（复用共享沙箱 `AppDocumentView`，限高且惰性）、没有有效预览时用克制的图标封面、15px 标题、版本/状态胶囊与主打开按钮；`list` 结果为完整紧凑目录卡。它与 widget/board 卡一样因是交付物而在回合折叠时保留。

**运行中后台任务 HUD（`AsyncJobBar`）**：会话有运行中的 job 时，输入框上方出现一张卡片，逐行列出命令、状态点、实时时长、取消与详情入口；收起后只留「后台 Bash · N」chip。桌面端点详情打开右侧「后台任务」surface（`JobsPane`：运行/全部过滤、实时输出尾部、取消）；web / Android / 鸿蒙没有右侧面板宿主时，同一卡片就地展开详情 sheet。读数只来自 `session.jobs` / `session.jobOutput` / `session.jobsCancel`，1s 轮询且仅在文档可见时进行；没有运行中的 job 时组件不渲染，也不轮询。

**设置开关（2026-09-26 补齐，Kimi Code 桌面端 parity，入口：外观 → 聊天设置）**：

- **消息自动折叠**（默认开）：回合完成（非流式 in-flight）时该轮工作段自动收为折叠态、仅展示总结——这是 §5r 折叠的默认行为，开关控制渲染默认态（`defaultRoundFoldExpanded` 取反，纯渲染偏好，不改折叠内核）。**流式中当前轮永不收**（in-flight 轮豁免，`working` 边界同 `buildRoundFolds`）。关闭 = 已完成轮的活动摘要默认展开、逐条呈现工具过程。存储键沿用 `musepi-gui-chat-roundfold` 的反义映射（键语义仍是"默认展开"），原「活动默认展开」开关由此替换，旧设置值无缝迁移、无需新存储通道。
- **工具调用汇总**（默认开，键 `musepi-gui-chat-toolsummary`）：回合内 ≥2 次连续工具动作（toolResult / bashExecution 行，按 `classifyTranscriptRow` 的 work 口径）聚合为**一行摘要**——`读取了 N 个文件 · 编辑了 N 个文件 · 运行了 N 个命令`（按工具类别聚合计数，i18n 双档；纯函数 `round-collapse.buildToolRuns`，摘要行 `.tr-run-summary` 复用 `.tr-round-fold` 的 token 语言）。单次工具调用不汇总（自有卡片已足够）；摘要行点击展开该段的完整行序、再点收回（折叠的是过程不是信息，展开态必须可回）；流式中延伸到条目末尾的 run 保持逐条（spinner 即进度，§D），已完结的 run 照常汇总；关闭 = 现状逐条渲染工具卡。与消息自动折叠正交：折叠关闭态由 活动 头承担摘要，汇总行只在展开态/当前轮生效。

**loading 可见性（判定表）**：权限确认 pending → 聊天 loading 隐藏，由 ApprovalCard 进度线承担（2px，`--glass-border` 轨道 + accent 40% 滑块，`plslide 1.6s var(--spring-liquid)` 无限，文案"等待用户决定"）；AskUserQuestion pending → 提问卡自身承担；compact 进行中 → compaction divider 承担；goalVerifier 活跃 → verifier 卡片承担（挂接点待确认）；正常流式 → 显示；pending resolve 后恢复。

**tail/hook 行**：tail rows 保持 CLI 全序原位渲染，chip 用 `--glass-bg-strong` + inset rim；hook 行 turn-local，mono 细条 + 2px 左边线（`--glass-border`），`hook 名 · 事件 · 耗时`，hover 出详情——永不并入工作段折叠（hook 是轮的"事后审计信息"）。

**流式进行态（D）**：turn header 圆点 accent + 旋转 spinner + "进行中"，耗时 `…`；当前轮工作段无底色（与历史段同为透明；旧 `.tr-seg--open.tr-seg--live` 玻璃段底已退役），live 与历史的区分靠 turn header 的 accent 圆点 + spinner +「进行中」文本，不靠段底——L1 内容面口径（#W302）；进行中工具行 spinner + `…`，完成立即转 ✓ + 实际耗时；滚动锚定视口钉在 `latestAssistantTextRow` 末行；流式 caret 8px×1.1em accent 块 0.9s steps(2)。

**遗留决策点**（随实现推进裁定，未裁定前按现状执行）：① turn header 是否保留模型名段（多模型场景有用，单模型是噪声——现状：接线后缺省不显示）；② 段摘要的 i18n 模板句 vs 规则拼接；③ token 用量行 settings 开关；④ hook 行是否默认聚合 "N 个 hook · 展开"。

## 液态玻璃材质与动效

> 总纲：**液态玻璃是悬浮交互层的材质语言，不是全产品默认皮肤；动效丰富流畅，一镜到底。** 静态内容容器（L0/L1）一律实底，玻璃只给与内容重叠的悬浮交互元素（L2/L3）——与 Apple HIG Materials、华为沉浸光感指南的共同规则一致，产品内以层级表为准。双基准：client-core `tokens.css`（web/安卓/desktop 共享渲染层，`--glass-*`/`--spring-liquid`）+ desktop-app `gui.css`（桌面壳，`--gui-motion-*`）。收敛方式是**单向映射层**而非合并词汇：desktop 壳保留 `--gui-motion-*`（motion-pack 皮肤机制是产品特性），取值与曲线锚定 client-core 玻璃语言；client-core 不引入 `--gui-motion-*`。

### 玻璃 = 三层配方（仅 L2/L3 悬浮与覆盖层适用；缺一不可，blur 缺席时后两层独立成立）

1. **底** `--glass-bg` / `--glass-bg-strong`（卡面 7% / 浮层 11%；亮色 55%/72%）。平色填充，不叠任何渐变洗层——旧的对角 sheen 层已退役，大卡面上读成廉价渐变面板。
2. **缘** `--glass-border` + 内 rim（edge-hi 上缘高光 30% / edge-lo 下缘收 7%）——"液态"读感主要来自 rim 的 1px 高光，不是 blur
3. **影** `--glass-shadow` 双层（近环 + 远落地）

**层级表（新增组件必须按级取值，禁止跳级发明）**：L0 内容面（滚动面板底/页面内容面：全无，实底）/ L1 内容卡（分组卡、消息卡、工具卡、图表卡等静态容器：实底 raised + 发丝线 + 浅阴影，不用玻璃）/ L2 悬浮交互件（岛、握柄、悬停卡、预览浮层、composer 浮动条、移动端悬浮胶囊：液态玻璃全量配方——强底+缘+rim+近环）/ L3 覆盖层（对话框、菜单、全局遮罩：双层全量）。

**玻璃判定三问**（新增或改动材质时逐项回答，任一为是才允许玻璃）：①元素是否与内容重叠（浮在内容之上而非排在流内）？②是否瞬态出现或移动（出现即消失、跟随指针/拖拽）？③是否需要按压/悬停反馈面？三问全否——静态内容容器——不得用玻璃。控件的 hover/active recessed 玻璃填充属交互态，允许在 L1 实底面之上保留（底色实底，仅交互态升一步玻璃填充）。

**活态**（仅 L2/L3 悬浮件；L1 内容卡不随状态升玻璃）：streaming/进行中 → rim 高光换 accent、底升 strong；审批等待 → 进度线（peer）/pulse beam（desktop）+ 底升 strong；冻结态回落实底。

### 动效语言

- **曲线统一锚点**：常规变形 `--spring`（linear()）；entrance"弹入" `--spring-liquid = cubic-bezier(0.34,1.56,0.64,1)`（两面对齐到此，写进规范防漂移）；退出 `--spring-snappy`（无 overshoot）；俏皮（宠物/彩蛋）`--spring-bouncy`。
- **时长阶梯**（desktop `--gui-motion-*` 保留，取值成规范）：130ms 菜单浮层 → 160ms 淡入淡出 → 180ms chip/小件 → 240ms 高度形变/滚动 → 280ms 模糊 → 480ms 大高度形变上限；高度形变一律 delta/6 capped；位移 6px（小）/10px（大）；模糊量 8px/24px。
- **一镜到底（核心交互原则）**：场景切换不许黑场/闪白/整屏淡入淡出——共享元素持稳定 identity（data-morph-id）从原位置连续变形（desktop `morphFrame` 先例收编：单 rAF 链 translate+scale 插值）；非共享元素就地收缩/滑出（高度形变到 0 + 8px 下滑），整屏 opacity 动画禁用（系统级 overlay 除外）；会话切换（welcome→chat、chat→chat）按此执行，聊天内发送视为同场景增量；场景 morph 总长 300-420ms。
- **降级**：`gui-motion-off`/`prefers-reduced-motion` → morph 与浮层 entrance/exit 都即时完成（玻璃材质保留，材质不是动效）；`prefers-reduced-transparency`、不支持 `backdrop-filter` 与 `[data-platform="win32"]` → 浮层 blur 归零，切换不透明可读底色并保留 border/rim/shadow（通知卡例外：win32 不列实时通知卡、手机底部条与 OTA 更新 toast，保留真实液态玻璃；减少透明度还会隐藏 `.gui-liquid-glass-warp` 并停用 frost，回退填色落在圆角卡面而非方形外盒）。

### Token 映射表（落地契约）

| 统一语义 | client-core | desktop-app |
|---|---|---|
| 玻璃底/强底 | `--glass-bg(-strong)` | `--gui-glass-alpha` 派生 overlay（对齐 7%/11% 两档） |
| 玻璃缘 | `--glass-border` | 同名对齐，否则 gui.css 引 client-core 值 |
| entrance 曲线 | `--spring-liquid` | 同名（已天然一致） |
| 淡入淡出 | 160ms ease（不新建变量） | `--gui-motion-fade-in/out` 时长语义 |
| 高度形变 | delta/6 capped | `--gui-motion-height(-max)` 同一规则 |

**纪律**：新组件先查本表与层级表；两表没有才提案新增，新增必须双面上报（更新本章）。玻璃 token（`--glass-*`）仅供 L2/L3 与控件交互态消费；L0/L1 静态面引用即违规。

### 批次计划（随里程碑推进）

A（顺手带）：设置面板按层级表审计收口（分组卡/右面板实底，#W299/#W300）；回到底部按钮（L2 规格，已落地）。B（peer/安卓壳）：ConnectScreen→会话 morph、移动端列表↔会话 morph、composer 浮层升 L2。C（desktop 壳）：面板浮层（ContextPanel/DetailsPanel）层级审计到 L2/L3；会话切换 morph 推广到 chat→chat。D（收口）：映射表 CI lint（check-radius-tokens 先例）、双平台截图对比报告。

**验收**：映射表与层级表即本章（已合入）；逐面板收敛 biome+tsgo 全绿、无"表外" token、motion-off 无中间帧；Windows blur 缺席下与 macOS 并排截图对比可读性；动效抽查（无黑场、entrance 全走 `--spring-liquid`、时长落阶梯）。

## 顶栏架构

> 背景：A2 批次曾在顶栏内联加入会话 tabs strip（与会话标题 pill 并排），评审认定"四不像"——tab 与标题挤在顶栏同一层级、折叠侧栏时标题 pill 与浮动控制簇重叠。本章为顶栏的最终设计约束，后续顶栏改动以本章为准。

### 设计依据（来自参考实现的实测结论）

- **openchamber**（`packages/ui/src/components/layout/TitlebarLeftControls.tsx` + `Header.tsx` renderDesktop）：浮动控制簇（侧栏开关 + ProjectActions）是 drag header 的 fixed 子节点；簇用 ResizeObserver 实测自身宽度，发布为 CSS 变量 `--oc-titlebar-controls-width`；头部内容区左侧放两个 spacer——① 红绿灯 drag inset、② no-drag carve spacer（宽 = controls-width，220ms 宽度过渡）。侧栏顶部另有 `SidebarTopBar` 预留条（drag inset + no-drag carve + drag 剩余）。
- **openchamber `sessionTabsEnabled` 默认 false**：会话 tab 是实验功能；开启时由 SessionTabsStrip **承载标题**（活动 tab 内嵌标题列，是"替换"而非"与标题并排"）。
- **zcode（zai-org/ZCode）桌面端 GUI 存在于 `packages/desktop` + `packages/ui`**（本地 `zcode/` 克隆即含，初始开源提交即有；2026-09-22 实证）：顶栏模型 = `WorkspaceHeader`（TitleSection + ActionSection 两段，**无 tab 条**；`DesktopWindowFrame` 的 `tabBar` 插槽语义是"渲染在 header 内标题**后面**"，不与标题并排）；Win/Linux 用**内联自绘窗口控制按钮**（`DesktopWindowControls`，min/max/close 在 ActionSection 最右，`[app-region:no-drag]`，最大化态经 platform 事件同步换 restore 图标）而非原生 `titleBarOverlay`；mac 避让 = 状态感知 padding 类（pl-38/48/58/66，按全屏 × 更新就绪角标取值，更新角标占红绿灯区），过渡显式限定 `transition-[padding]`（注释说明：限定 transition-property 避免非合成动画拖慢大会话 resize）；Linux 外壳 16px 圆角 + `clip-path` 合成裁切防圆角丢失 + win/linux 不透明根底（mac 才有 vibrancy 透明底）。
- 结论：**tab 若未来要做，走 openchamber 模式（tab 承载标题）或内容容器内的 tab 条（zcode tabBar 插槽同属此类），必须先出设计稿评审；顶栏本身永远不放与标题并排的 tab。** 窗口控制：维持我们的原生 `titleBarOverlay` + 150px 右避让（零维护、白得系统 snap/贴边布局）；zcode 内联自绘按钮列为已评估替代方案——若未来要主题化窗口按钮或在标题栏塞更新角标再切换。

### 我们的窗口 frame 配置（`apps/desktop/electron/main.cjs`）

主窗 `titleBarStyle: "hidden"`；macOS `trafficLightPosition: {x:16, y:17}`；Windows/Linux 用原生 `titleBarOverlay {height: 48}`（右上原生最小化/最大化/关闭，命中区约 138–150px，内容右避让取 150px）。

### 避让三件套（落地契约）

1. **左浮动簇** `.gui-float-controls--overlay`：fixed，`left: 84px`（mac，红绿灯避让）/ `16px`（win/linux），`top: 11px`，z 50，header 子节点保证 no-drag 生效。簇内容 = 侧栏开关 + openin 胶囊（自动发现/停止 + 预览 + 项目动作），对应 openchamber toggle + ProjectActionsButton。
2. **折叠 spacer** `.gui-header-spacer`：仅 `data-collapsed="true"` 时渲染宽度——win/linux `calc(var(--gui-float-controls-width, 86px) + 8px)`；mac `calc(68px + var(--gui-float-controls-width, 86px) + 8px)`（84 − 16 基础 padding + 簇宽 + 8 间隙），220ms 宽度过渡。**禁止**再用内联 `paddingLeft` 凑数（已删除的 mac 172 / win 16 hack 即为反面教材——win 折叠态 16px 让标题 pill 被浮动簇压住）。
3. **簇宽变量** `--gui-float-controls-width`：GuiHeader 内 ResizeObserver 实测簇宽发布到 `document.documentElement`。簇宽随运行态变化（devRunning 时多出预览按钮），必须实测而非常量。

右侧避让：`hasOverlay`（win/linux）时头部 `paddingRight: 150`，与 `titleBarOverlay` 命中区对齐；右侧功能簇（暂停组 → mini-chat → openin）层级与 P-tier 退避维持 §3.1 既有约定，不在顶栏加新常驻项。**2026-10-21 减法**：「终端」「board」「右侧面板」三个按钮已移出顶栏——终端开关改居会话右缘 RightRail 底部组（与面板折叠钮相邻，dsh 位置）；board 入口在侧栏菜单；右侧面板折叠仍由 RightRail 底部钮兜底。原实例按钮（本地/远程守护进程、版本、延迟、浏览器桥诊断）整块迁至侧栏底栏左侧（`InstanceButton`，状态点 + 「本地」胶囊，菜单内容不变），侧栏 footer 呈「实例在左、设置在右」两段布局。

### 会话导航回归 switcher

会话切换 = 标题 pill 的 switcher 下拉（openchamber SessionSwitcherDropdown parity：新建会话 + recent sessions，折叠侧栏时尤为关键）。它只出现在「会话」目的地（W438）：bot 车道只保留 bot 标签条/身份，页面目的地的工作区标题在页面卡内，顶栏不再画会话标题或最近会话按钮。`surface-tabs.tsx` 的 SurfaceTabStrip 保留——那是多实例面板的 tab，属内容容器语义，与本章不冲突。

### 验收

- 折叠侧栏：标题 pill 与 `.gui-float-controls--overlay` bounding rect 不相交（走查脚本 step 04 断言此条）。
- 展开侧栏：spacer 宽 0，头部无多余留白。
- 簇宽变化（dev server 启动出现预览按钮）后 spacer 自动跟随，无重叠帧。
- mac/win 双平台 data-platform 分支各自生效。

## 查找栏、撤销 toast 与命令面板

三件低风险吸收同批落地。实现契约与它们暴露出的工具链陷阱见
`implementation.md` §45。

### 查找栏（⌘F，会话内）

- **位置**：绝对定位于 transcript **顶边**之上、右对齐（`.gui-find`，`gui-chat.css`），
  两侧都让开 TurnNavigator 的标记槽与原生滚动条。
- **硬规则——绝不让 transcript 重排**。查找栏是 `.gui-transcript-wrap` 内的
  `position: absolute`；若放进常规流，打开瞬间会重测每一个虚拟行。
- **材质**：§5s 玻璃配方，`--color-surface-raised` 82% + `backdrop-filter`
  blur/saturate。零新增 token。
- **控件**：输入框（打开时自动聚焦并全选）、命中计数（`n/total`，tabular-nums；搜索中为
  `…`；无命中显示 无结果）、↑ / ↓ / ✕。Enter 下一个、Shift+Enter 上一个、Esc 关闭。
  查找栏用 `stopPropagation` 独占 Esc/Enter —— 未被认领的 Escape 会中断正在生成的回复
  （`lib/escape-stop`）。
- **预览行**：单行、超出省略、点击即跳。它的职责是标明命中，不是变成第二份 transcript。
- **渲染在滚动容器之上**，以免遮住它自己要揭示的那一行。

### 撤销 toast（归档）

- **位置**：右下角——与更新 toast 同柱共存（`.gui-toast-corner`，z 910）：OTA 卡片落在角落，
  撤销小药丸叠在它上方，二者不再争夺同一角落，因此**绝无重叠**（不再是「底居中避开右下」
  的两角分居）。这个角落是应用主动通知的唯一归处；`.sh-toasts`（底部条带，z 60）保持让开。
- **种类**：每条 toast 带一个 `kind`——`info`（默认）/ `success` / `warning` / `error`——画成前导图标，
  图标与描边按 kind 微染，玻璃底色保持中性。应用级 `musepi-gui-toast` 事件改路由进这条
  栈（此前走顶部错误横幅）：detail 接受共享 toast 输入或纯字符串，缺省 `error` 以保留
  旧横幅语义；守护进程连接类错误仍用顶部横幅。
- **内容**：可选标题、正文、独立换行的详情和可选 accent 动作按钮。L2 强玻璃底 + 完整上下缘 + glass-shadow，
  200ms 入场（`translateY(8px)` → 0）。
- **替换与容量**：相同 `dedupeKey` 替换先前内容；未提供时使用正文作为 key。最多同时显示三条，优先移除临时通知，再移除持续显示的错误。来源恢复后可只关闭自己的通知。这些约束由 store 保证，而不是由视图各自处理。
- **单一共享 store（2026-11-08）**：store 位于 `client-core`（`lib/action-toast.ts`），桌面模块只做 re-export，因此桌面角落与 peer 底部条带共用同一份列表、同一张 TTL 表和同一个容量。会话级 daemon 事件（`notice`、自动重试、自动压缩）经 `session-notice.ts` 映射进来，不再被丢弃。详见 `notifications.md`。
- **堆叠交互**：两条及以上通知按最新优先折叠成卡堆在头卡之后——头卡（带计数角标）保持完整大小，较旧的卡是缩放的玻璃边；悬停/聚焦（触屏上点角标）展开整列完整高度，所以折叠只藏头卡后面的边，绝不藏读者打开过的消息。单张卡的高度上限是窗口三分之一，更长的正文在卡内滚动（见 `notifications.md` §4/§7）。单张实时卡只绘制自己的圆角玻璃面；减少透明度与不支持 backdrop-filter 的回退填色落在这个圆角面上——手机底部条的 `.sh-toast-pane` 与 OTA 更新 toast 的 `.gui-update-toast-pane` 同理——而不是方形动画外盒，所以圆角后方不会露出矩形底板，且减少透明度会隐藏 `.gui-liquid-glass-warp` 让 frost 停止采样；win32 回退块不列出通知卡，保留真实液态玻璃（tint、warp 与 frost）。到达时滑入淡入 220 ms；用户主动关闭、点动作或取消时，行继续挂载 240 ms 播退场（桌面飞进铃铛），下一张卡在同一提交里顶上头卡位置；会自行关闭的通知在关闭钮外有一圈倒计时环，整个栈暂停时环也一并冻结；可选取消按钮先执行再关闭。减少动态效果时关闭过渡动画并隐藏倒计时环。
- **每一次归档都给撤销**，包括「归档并立即跳走」的头部动作 —— 这是全应用最不可恢复的
  一条路径。之所以不需要确认对话框：归档本身是 localStorage 列表编辑
  （`client-core/session-archive.ts`），反向操作同步且零成本。

### 命令面板增量

- 面板组新增 **Reload UI** —— 所有渲染进程侧的恢复路径（失效的扩展插槽、热重载冲掉的
  派生状态）最终都归结为一次整页重载；没有这条命令，用户只能手动重启窗口。
- **粘贴完整 session id 精确命中该会话**。模糊搜索做不到这点：id 是一长串 hex，
  永远匹配不到标题。这类行会把 id 作为自己的副标题显示，让这次命中读起来是刻意的，
  而不是像出了 bug。
- **面板记住上一次的 query**（关闭时捕获、打开时回填），所以重新打开不会抹掉敲了一半的
  搜索词。
## 表面 keep-alive 与入口不变量

- **keep-alive 铁律——必须活过表面切换的状态不得放在 pane 组件内部。**`ContextPanel` 的
  `renderPanelBody` 只挂载当前 tab 的 body，pane 内 `useState` 跨表面切换即死。清单（已审计，
  非推断）：
  - 终端 dock：首次打开即挂载、永不卸载（`ChatView`——折叠是高度归零，pty + 回滚在会话切换后存活）。
  - 浏览器：`<webview>` peer 常驻 `ManagedBrowserHost`，面板只是槽位矩形，面板关闭不丢导航/会话。
  - 设置页往返：chat 列 + 侧栏 `display:none` 常驻，回来状态全在（见 §1 settings-shell 条目）。
  - 编辑器未存文本：宿主 `lib/file-workspace.ts` 的 `filePreviewBuffers`（绝对路径键；保存/改回 saved 即删条目）
    在 files→他表面→files 导致文件插件卸载后仍保留草稿。Cordis 插件只消费这份存储，不建立第二个草稿所有者。
    Monaco 只拥有编辑视图，不拥有文件缓冲：编辑器修改更新 `edit.text`，但 React 不得把任何值回写到已挂载的 model，
    从而保留光标、选区、撤销历史和 IME 组合输入。切换到其他路径时通过重挂编辑器创建新文档。
    初始 CRLF 和末尾换行保持不变。纯文件树标签选中首个文件后直接成为该文件页；文件页展开的非模态树再选其他文件时
    新开标签，保留原文件。单击打开可替换的预览标签，双击将其固定；跨文件定义跳转打开固定标签。同文件和跨文件定义跳转都会进入
    按工作区隔离的编辑位置历史。文件头按钮和 Alt+←／Alt+→ 执行后退／前进，并恢复精确光标位置。普通光标移动只更新当前历史项，
    普通标签点击不新增历史项。后退后发生新定义跳转会截断前进历史。历史仅在运行时保存，切换工作区后清空。
    Alt+F12 或 Ctrl/Cmd+Shift+F10 在当前位置内嵌打开定义速览，Shift+F12 打开引用速览；两者都不切换当前文件标签，也不写入位置历史。
    多个定义或引用可在速览结果列表中切换。速览编辑器可直接编辑；Ctrl/Cmd+S 通过同一文件缓冲和保存链路保存当前结果，
    保存期间继续输入仍保持未保存状态。Escape 关闭速览。F12 保留跳转并记录历史的原有行为。Ctrl/Cmd+F12 跳转到实现，Ctrl/Cmd+Alt+F12 跳转到类型定义；
    两者都会记录编辑位置历史。两种速览在明暗主题下都使用共享的液态玻璃圆角、描边、光泽、模糊和阴影；结果列表与编辑器表面保持透明，
    以透出玻璃材质且不改变 Monaco 的列表几何尺寸。F2 打开 Monaco 原生重命名输入框，跨文件应用符号修改且不切换当前文件标签。
    每个受影响文件分别保留未保存草稿并独立保存；各自执行保存前不写入磁盘。包含文件创建、删除或移动操作的重命名编辑会整次拒绝。
    定义速览、引用速览、重命名、实现和类型定义快捷键在快捷键注册表的固定「编辑器」组中展示。草稿缓存键统一斜杠方向并忽略 Windows 盘符大小写，
    因此未打开文件中的重命名修改在后续读取和标签切换后仍然保留。文本直接进入编辑，不再有预览到编辑的切换。HTML 在全宽实时预览与全宽 Monaco 之间切换，
    不再强制左右分栏。相对样式表经工作区文件 RPC 读取并内联到 opaque sandbox；引用 TypeScript／JSX 源码模块的页面显示明确的构建提示。Markdown 默认进入带顶部格式工具栏的单栏可视化编辑器；工具栏始终保持一行，放不下的命令收进锚定的「更多操作」菜单。
    切换源码时以全宽 Monaco 替换可视化界面，不显示左右分栏预览。模式切换保留当前草稿；可视化文档未发生实际修改时保留原始源码。
    YAML Front Matter 会显示提示和立即查看源码的操作。Markdown 还可把当前缓冲区导出为真正的 `.docx`。空间不足时，路径栏可横向滚动。
    点击路径层级会打开贴着该层级的可搜索非模态目录菜单。在该菜单里右键文件行提供「加入对话」：文件以与 `@` 引用同型的原子 chip
    暂存，其 token 落在保留的选区之后——草稿文本与选区都保住，也不发送。路径本身不进入草稿，所以含空格或方括号的文件名也不会破坏 token。
    目录行、或当前无法接收引用的输入框，会把该菜单项禁用并写明原因，而不是点击后静默失败。主聊天与侧边会话同时存活时，引用落入持有焦点的那个输入框，其次是最近操作过的那个；关掉其中一个，只要另一个还能接收引用，菜单项就不会变灰。展开的文件树与编辑器共享内容行，不改变路径行；长代码行横向滚动，不重新换行。
    在文件树中点击当前已打开文件不会再打开标签。编辑器选区接入完整五项选区工具栏；内容区上方空间不足时，工具栏改到选区下方，
    不得遮挡文件头。没有选区时，头部引用操作引用整文件。关闭未保存标签必须确认；确认关闭会丢弃缓存草稿，后续重开不得恢复。Monaco 中的 Escape 只关闭编辑器自身的
    悬浮提示、补全、诊断、定义速览或引用速览浮层。PDF 使用内嵌阅读器，支持缩略图、页码跳转、缩放、旋转、搜索和外部应用打开。
    工具栏始终保持一行，放不下的尾部命令收进「更多操作」。PDF 文字选区接入同一组五项操作；跨页引用保留起止页码、字符索引和每页矩形几何，
    点击后回到起始页并恢复原选区。输入框将文件引用与会话引用分别折叠为带数量的芯片，点击芯片在弹层中查看完整引用。
    选区高亮只存在应用层，不修改 PDF 文件。Word、Excel 和 PowerPoint 文件在内嵌页面中打开，
    并接入同一组五项选区操作。仅当包结构允许安全的定向文本写入时，Word 段落、工作簿单元格和演示文稿文本形状才可编辑；
    公式、复杂或超大工作簿保持只读。PowerPoint 明确标注为文本版式预览，不冒充完整视觉渲染器。
    Office 草稿沿用宿主的未保存标记、标签关闭确认、跨标签缓冲、顶部保存和 Ctrl/Cmd+S。
    引用保留 Word 段落、工作簿工作表／单元格范围或 PowerPoint 页码／形状位置；激活后恢复目标表面和文本选区，
    输入框的分组引用卡片同步显示该位置。
  - 明确不保留（接受现状）：文件树 `scrollTop`、trajectory 列表滚动——重挂即重置；进会话默认落尾，
    jump-to-entry 按需滚动。加滚动缓存须另立设计说明。
- **入口不变量（openchamber 对等，只记文档）**：表面只许从 rail、命令面板、内容内链
  （jump/reveal）、composer 菜单四处打开。别处浮钮不得直链表面。
- **Escape 不变量（现状追认）**：弹窗在 `document` 捕获阶段认领 Escape（`DialogFrame`、
  prompt-dialog 前例）；无人认领的 Escape 中断当前轮次（`lib/escape-stop`）；portalled 菜单自理
  关闭。新层按此顺序来，不自创新语义。
## 顶栏会话标签页

对 §5t「顶栏不放内联标签带」原则的修订——开一个**可选**逃生门：默认仍是单会话标题，现状不变；打开设置后，最近使用的会话以标签带形式进入顶栏。

- **设置**：外观 → 聊天 → 「多会话标签页」（`PrefToggle`，localStorage `musepi-gui-session-tabs`，`"1"`=开，默认关）。设置页与顶栏分属两棵子树，切换经 window 事件 `musepi-gui-session-tabs-changed` 生效（`lib/session-tabs.ts` 的 `useSessionTabsEnabled`，`useSyncExternalStore` 订阅 storage + 伴随事件）。
- **标签是纯客户端投影**：`musepi-gui-session-tab-ids` 以 JSON 数组存会话 id 与顺序，`musepi-gui-session-preview-tab-id` 独立存唯一 preview id；标题、工作/未读状态、存活与否全部在渲染期由 `sessionMeta` + 会话树解析。关标签永不删会话；删会话会摘掉对应标签并清除其 preview 标记。
- **生命周期**：新打开的会话成为 preview，并在原位置替换旧 preview；重开固定标签不会降级。点击已打开的 preview、双击或选择「保持打开」都会固定。没有现存 preview 时新标签追加在末尾；软上限 `MAX_SESSION_TABS = 10` 溢出时挤掉**最旧**的标签，永不挤正在打开的那个。客户端解析不了的 id（`sessionMeta` 与树双双缺失）保留存储但不渲染——会话列表只加载了一半时不得摧毁工作集（「幽灵」id）。
- **关闭语义**（`lib/session-tabs.ts` 的 `closeTabAndActivateNeighbour`）：关闭当前标签激活其右邻（无右邻取左邻，皆无返回 `null` → 调用方经 `startNewTask` 开全新草稿）；关闭非当前标签仅移除。中键关闭不激活；关闭钮悬停出现，标题宽度不变。
- **快捷键**：快捷键注册表新增 `tab-next` / `tab-prev`（默认 ⌘Tab / ⌘⇧Tab，可改键，分组「会话」）。每标签 ⌘1–9 直达 v1 刻意不做——与 `panel-surfaces` 的裸 ⌘1–8 冲突。
- **标签带行为**：dnd-kit 横向排序（整个标签即拖拽把手，8px 触发距离保证单击仍是单击）；纵向滚轮映射为横向滚动（Shift/Cmd-滚轮与原生横向增量放行）；滚动容器两端 24px 渐隐（`SESSION_TAB_EDGE_FADE_PX`），激活标签自动滚入视野且在渐隐前停住（`lib/session-tab-reveal.ts`）。
- **状态**：`working` 在标签上转小加载图标；`unread`（非当前）显示强调色小圆点——两者与侧栏同源（`sessionMeta` / `unreadSessions`）。
- **统一标签尺寸与标签带滚动**：当前与非当前的工作台标签共用 176px 宽度（`--gui-session-tab-w`）、padding、字号和标题元素；bot 车道标签在同一标签带内共用一个更窄的 140px 宽度（`--gui-session-tab-w-bot`），16px 头像座位与名字垂直居中对齐（头像盒自己吃掉 line-height，去掉约 3px 的继承行盒上浮，W438）。选中只增加 accent 背景与前景，hover 不清除选中色。草稿与 preview 标题斜体。只有「会话」目的地保留标签带外的紧凑最近会话按钮（非 tab 标题共用同一个 switcher 菜单）；bot 车道与页面目的地不画这个 switcher（W438）。
- **标签带：等宽、保留滚动、隐藏指示器（2026-11-22）**：顶栏标签带与右栏 `.gui-surface-tabs` 遵循同一契约，规则只写在 `gui-chat.css` 的「Header session tabs」一处。① 每条标签带里的每个标签持有一个固定宽度（顶栏工作台 `--gui-session-tab-w` = 176px；bot 车道 `--gui-session-tab-w-bot` = 140px；面板 `--gui-surface-tab-w` = 132px，因为它的面板最窄可到 260px），拥挤时不再挤压标题——过长的标题在自己的标签内省略。② 拥挤时标签带仍然滚动：`overflow-x: auto` 保留，指示器只用 `scrollbar-width: none` + `::-webkit-scrollbar { display: none }` 隐藏。用取消滚动来隐藏滚动条正是本契约要防的回归；指针在标签带上的纵向滚轮映射为横向滚动（`scrollTabsWithWheel`）。③ 激活标签会把它带入视野——顶栏经 `lib/session-tab-reveal.ts`（在两端渐隐前停住），面板经 `scrollIntoView`。拖拽重排不受影响：槽位保持固定宽度，落点与插入间隙的几何不变。面板的固定宽度写在 `max-width` 上，因为进出场关键帧动画的就是该属性；关闭中的标签仍可收拢。测试：`test/tab-strip-geometry.test.ts`（真实层叠）与 `test/session-tabs-strip-wheel.test.tsx`。
- **共享菜单**：尾部「⋯」与右键渲染同一组 `ContextMenu` 项，右键不激活标签。保持打开、重命名、复制 ID、导出、mini chat、工作树、归档、删除、关闭其他与关闭均按菜单所属标签 id 执行；归档非当前标签不切换会话。
- **测试**：六个会话标签/Markdown 测试文件（每种入口 locale 各 43 例：preview 迁移、持久化、尺寸、固定手势、共享菜单、tab 模式导航、跨文件 locale/DOM 隔离与精确 pre-seed locale 恢复）。

## PR 与问题看板页

PR/问题中心是**主视图整页**，不是右侧面板页签（右栏 Git 面板只保留「工作区改动 + 提交历史」两页签）。侧栏菜单新增「问题与拉取请求」入口（git-pull-request 图标，打开时按下高亮），经应用既有的视图切换机制把聊天列换成面板页——与看板 / 定时任务 / 能力中心同一套模式（聊天保持挂载在底下、`ChatSurfaceShell` 模糊过渡、`leavingView` 让页面撑过 150ms 退出）。

- **页面拆分**：`PrBoardPage.tsx` 是页面骨架（页头；一级目的地不带返回控件）；`pr-center.tsx` 承载共享主体（`PrCenter`，PR / 问题两个子页签，选择记在 `musepi-gui-prcenter-tab`）。工具栏只放子页签。其下是三列工作区：筛选轨（顶部是仓库切换器——看板自己的项目记忆，已从页头移入轨内）、卡片列表（顶部是自己的搜索框）、详情。筛选轨是**唯一的状态控件**——不再保留顶部的状态分段控件：它与范围树是同一维度，服务端计数与树内的客户端计数可能对不上。
- **PR 子页签**：一次 `Promise.all` 加载（prStatus + prs + git.status + git.branches + authStatus）。`prs` 恒以 `all` 请求（daemon 上限 100），范围在客户端收窄，故每个计数都是其背后列表的大小。筛选轨顶部是排序区（最后更新/最近创建/编号行，已持久化）；刷新是页脚里的图标钮（加载中转圈禁用）。筛选轨分组：状态（打开/草稿/已合并/已关闭）、我的（由我创建/分配给我/请求我审查）、全部、标签（按原色着色的芯片，计数由已拉取列表派生，`countLabels`，单选切换）。行是卡片：复选框、`#编号 · 作者 … 相对时间`、两行钳制的标题、diff 条 + 文件数、逐桶检查计数（`✓3 ✗1`）、评论数、至多两个原色标签、head→base 引用。当前分支的 PR 只在行上打「当前分支」标，不再单独出一张重复的卡片；无持久化选中时它默认选中。分支没有 PR 时，创建表单收在虚线「新建拉取请求」开关行之后（提示与待推送计数就在开关上），不再永久占据列表列。工作区下方一条细页脚：可见条数 + 上次刷新时间。
- **问题子页签**：与 PR 同款筛选轨——状态行（计数来自同一次 `all` 拉取）、标签/作者服务端输入（均按仓库持久化）——加同款卡片行（标签按原色着色、评论数、相对更新时间）、列表顶部搜索与页脚。
- **搜索**：每个子页的列表列顶部各有一个搜索框（参考看板的放法）；查询状态双页签共享并持久化——标题子串（不分大小写）或 `#编号`
  精确命中；粘贴一条 PR/问题链接会在列表上方浮出钉住的「打开链接」行（`isLinkQuery` 只认
  http(s)）。纯函数 `matchesQuery` / `isLinkQuery` 在 `pr-center.tsx`，`test/pr-search.test.ts`
  覆盖。搜索词持久化（`musepi-gui-prcenter-query`）。i18n：`general.prSearchPlaceholder`、`general.prOpenLink`。
- **刷新行为**：重新加载时沿用上一份数据继续渲染、后台重取；骨架行（`.gui-skeleton-row`）
  只在首次加载且无任何缓存时出现——刷新绝不把面板清空。页脚刷新图标加载中转圈并禁用，页脚盖上次成功加载时间。
- **daemon RPC**（`packages/coding-agent/src/daemon/services/github-service.ts`）：共享助手 `runGh(cwd, args, timeoutMs)`（token 注入 + 默认 15s 超时；`exitCode === null` 表示 gh 未安装）。`github.prStatus`（当前分支 PR；无 PR 返回 `{pr: null}` 而非报错）、`github.prs`（状态透传；看板恒传 `all` 且上限 100，使每个范围都从同一次拉取计数）、`github.issues`（打开/已关闭/全部，支持 `--label`/`--author`）、`github.prCreate`（标题必填；正文缺省用标题；可选 `--draft`；30s 超时；PR URL 用正则从 stdout 解析）、`git.push`（报无上游时以 `-u origin HEAD` 重试）。`prView`/`issueView` 请求 `milestone` 供详情边栏。`github.summary`（{kind, cwd, number}）是手动 AI 摘要：经宿主 registry/settings 按会话摘要模型链（override → smol → tiny → 首个可用）解析模型，对已拉取详情（正文/评论已截断，`buildGithubSummaryPrompt`）发一次 `completeSimple`；无模型配置时在触碰 gh 之前直接报错。
- **纯函数助手**（`apps/desktop/src/lib/pr-status.ts`）：`rollupCheckState`（FAILURE/TIMED_OUT/ACTION_REQUIRED/CANCELLED/STARTUP_FAILURE/ERROR → 失败；SUCCESS/SKIPPED/NEUTRAL → 通过；畸形/缺省 → 进行中/null）；`checkEntryState` + `rollupCheckCounts`（行扫描线与详情摘要背后的逐桶计数）；`prVisualState`（{isDraft, state} → draft/open/merged/closed 徽章档）；`branchToTitle`（分支名 → Title Case，含 `/` 的分隔符都转空格）；`sortPrs`（更新/创建/编号，时间戳兜底到编号）；`countLabels`（筛选轨芯片计数）；`stripHtmlComments`（渲染前剥除 agent 的 `<!-- … -->` 标记；未闭合注释原样保留）。`test/pr-status.test.ts` 覆盖。

## 顶栏减法

顶栏右上角只留工作状态与运行控制。本轮减法：**「终端」挪进会话右缘 RightRail 底部组**（与面板折叠钮相邻，dsh 同款位置；`RightRail` 新增 `terminalOpen`/`onToggleTerminal` prop，app.tsx 把 `toggleTerminalDock` 改喂 ChatView）；**「board」「切换面板」按钮移除**——board 入口仍在侧栏菜单，右侧面板折叠由 RightRail 底部钮兜底。**实例信息（本地/远程守护进程、版本、延迟、浏览器桥诊断）迁出顶栏**，落成自包含组件 `apps/desktop/src/components/InstanceButton.tsx`（状态全自管：meta 轮询、hosts 表单、browserHost 外部 store；props 只有连接事实与增删改回调），挂**侧栏 footer 左侧**（`justify-between`，右侧仍为设置/协作/断开组）；GuiHeader 卸下 `connected/daemonUrl/onReconnect/hosts/onSwitchHost/onAddHost/onRemoveHost` 七个 prop。header 的开发服务器按钮与项目动作仍保留 `terminalOpen/onToggleTerminal`（运行命令要先开 dock）。EN 版 §5t 右侧功能簇条目已同步。
- **持久化**：子页签（`musepi-gui-prcenter-tab`）、搜索词与排序（阅读者全局）；按仓库键 `musepi-gui-prcenter-<suffix>:<cwd>` 存 PR 范围/标签/选中/创建开关、问题状态/标签/作者/选中、创建表单草稿（标题/正文/目标分支 JSON，仅创建成功才清）、逐条评论/评审草稿（仅发表成功才清）。选中项是派生不是副作用：当前选择 → 已持久化选择 → 当前分支的 PR → 过滤后第一条，池子恒为过滤后的列表。新建 PR 的草稿勾选记在 `musepi-gui-pr-draft`。
- **i18n**（general 域）：`pr board`、`open pull requests`、`issues`、`state open/closed/all`、`no open issues`、`no pr for branch`、`pr no checks`、`pr checks passing/failing/pending`、`pr mergeable`、`pr has conflicts`、`pr review approved/changes/required`、`pr title placeholder`、`pr base branch`、`pr description`、`create as draft`、`push and create`、`pr ahead count`、`pr new`、`pr sort`、`pr sort number/updated/created`、`pr current branch`、`pr milestone`、`pr meta branch`、`pr meta dates`、`pr meta none`、`pr labels`、`pr updated at`、`pr closed at`、`pr ai summary`、`pr ai summary generate`、`pr ai review`、`pr ai review action`、`pr filter`，以及 `pr search placeholder`、`pr open link`。
- **CSS**（`gui-workspace.css`）：`gui-pr-check-dot(--success/--failure/--pending)`、`gui-pr-merge--ok/--conflict`、`gui-pr-review`、`gui-pr-create*` 表单族 + `gui-pr-create-toggle`、`gui-issue-label`、`gui-prboard-title/body`、`gui-pr-search-row` + 复用 `gui-ext-plugins-search` 胶囊、`gui-skeleton-row`（首载骨架，与 `gui-cap-diag-skeleton` 同配方）；行卡片（`gui-pr-row-head/number/author/time`、`gui-pr-row-checks-*`、`gui-pr-current-branch`、两行钳制的 `gui-pr-list-title`）、筛选轨标签芯片（`gui-pr-label-chip`）、轨内输入（`gui-pr-rail-inputs/input`）、仓库选择器（`gui-pr-repo-picker*`）、`gui-pr-footbar` + `gui-pr-footbar-refresh`、AI 摘要（`gui-pr-ai-summary/-head/-body`、`gui-pr-ai-regenerate`），以及详情族（`gui-pr-detail-head/byline/actions`、`gui-pr-body-card/head`、`gui-pr-avatar`、`gui-pr-detail-grid/main`、`gui-pr-meta-rail` + `gui-pr-rail-*`）；徽章档复用 `gui-changes-badge` + `gui-pr-badge--{open,draft,merged,closed}`（详情头里徽章由单字母格加宽为文字胶囊）。看板宽 ≤1150px 时详情边栏用 `@container`（挂在 `.gui-prboard-body`）堆叠到正文上方成为紧凑条。圆角只用 token（`--radius-xl/lg`，胶囊 999px）。

- **滑动拇指（规范化的列表选择）**：所有单选轨共用一个移动的选区洗色——`useSlidingThumb`（`apps/desktop/src/lib/use-sliding-thumb.ts`）+ `.gui-slide-thumb`（`gui-side-panel.css`），由模型选择器轨（该机制的发源地）抽取成型。契约：容器 `position: relative` 并接 hook 的 ref 回调；容器内恰好一个拇指 span；激活行带 `data-thumb-active` 且不自paint底色（拇指即填充——宿主经 `--slide-thumb-bg`/`--slide-thumb-radius` 调色调与圆角）；几何由激活行自身量测（`offsetLeft/Top/Width/Height`），绝不写死偏移；首次落位不带过渡，后续切换以共享缓动滑行 220ms，motion-off 与 reduced-motion 原地跳变。多个选择互相独立的分组每组实例化一个 hook（PR 轨：排序/状态/我的各一；PR 列表行自己的左侧竖条选择是行内惯例，不在此列，保持不变）。消费方：模型轨（保留 `data-rail-active` + `gui-model-rail-thumb` 别名供其探针）、设置导航（整条滚动列表共用 accent-soft 洗色）、PR/问题筛选轨、AppRail 目的地（滚动带内 accent-soft 洗色；其下的账户/页脚动作不参与）、会话列表（单个拇指放在按视图 key 重挂载的滚动容器里，跨分组/按项目/搜索模式承载当前打开的会话，模式切换时原地落位；行自身的左竖条与强调色标题不变，仍是行内标记）。此后新的单选轨一律用此机制，不再逐行写 `--active` 背景。明确不消费：顶栏/面板页签条（其契约是等宽页签、选中只加底色）、`Segmented`（已有自己的索引式横向拇指）。

## PR 与问题看板行

看板列表行不再是「跳外部浏览器」的发射钮——点击行选中它，右侧**详情面板**（`pr-center.tsx` 的 `PrDetail` / `IssueDetail`）显示预览，与参考看板「列表 → 预览」的约定对齐：

- **点击行 = 选中，绝不跳转**：每子页的激活项都按派生规则（当前选择 → 已持久化选择 → 当前分支的 PR → 过滤后第一条，见上「持久化」）在过滤后列表上求出；激活行加 `gui-changes-row--active`。外部打开/复制链接放在详情头部的操作行上，而不是列表行。
- **详情布局**：20px 标题（`gui-pr-detail-title`）、副行（状态文字胶囊 + 作者 + 相对时间），其后是操作行——主要操作在顶部，不沉到评论之后。下方网格：主列（检查、正文卡带作者头行、审查结论、代码讨论、评论、输入框）与元数据边栏（审查者、处理人、标签、里程碑、分支 head→base、变更、创建/更新/关闭日期；空分区渲染 `pr meta none` 而不是消失）。CI **只渲染一次**：开关行带 rollup 摘要计数，展开才拉逐项列表（`github.prChecks`，按 gh `bucket` 分组，失败/进行中优先）。旧实现把平铺的 rollup 列表压在开关下面（截断 20 条、与拉取的逐项列表重复）已移除。正文经 `stripHtmlComments`，agent 标记（`<!-- CURSOR_AGENT_PR_BODY_BEGIN -->`）不再以正文形式露出。两处 AI 都是**手动触发**——打开详情不耗任何 token：AI 摘要卡的生成钮调一次 `github.summary`，结果按条目+更新时间缓存；边栏的 AI 审查动作经 `musepi-gui-quote-append` 把审查请求（附给 agent 自己工具的 `gh pr diff` 指引）写进输入框，用户在聊天里发送后才花钱。审查结论与行级讨论各自独立分区；线程保留回复与可折叠 diff。当前 RIGHT 侧行可在固定文件标签中打开并定位 Monaco 行号，diff 与评审正文可引用给 Agent。过期或删除侧评论、缺失当前行及不安全路径会禁用本地打开，但讨论与 GitHub 链接仍保留。
- **详情操作**（合并仅限打开且非草稿的 PR）：合并走方式选择（`merge`/`squash`/`rebase`）+**两步确认**（第一次点击进入 `pr merge confirm` 确认态，第二次才真正执行）→ `github.prMerge`；关闭/重开 → `github.prState`（已合并的 PR 不出任何状态钮——GitHub 不允许重开已合并 PR，给了只会报 gh 错误；向外的浏览器/复制操作保留）；边栏里逗号分隔的输入框回车即加标签/审查者（芯片可移除）→ `github.prEdit`。批量关闭同样只作用于打开中的行。问题关闭/重开 → `github.issueState`。任何变更成功后都通过子页的 `load` 同时刷新详情和父列表。
- **问题过滤**：过滤行里的标签/作者输入框（`.gui-issue-filters`，窄屏自动换行）原样传 `--label`/`--author` 给已有的 `github.issues` RPC，并与状态分段控件一起按仓库持久化；顶部搜索框仍是在此之上的客户端标题/#编号过滤。
- **daemon RPC**（全部走共享 `runGh` 调 gh CLI）：`github.prView`、`github.prMerge`（30s 超时）、`github.prState`、`github.prEdit`（标签/审查者增删列表，全空时 no-op）、`github.issueView`、`github.issueState`。全部返回 `{ok: true}` 或 `{error: gh stderr}`；每个处理器都拒绝非正整数 `number`。六个方法都进了 `legacy-routes.ts` 白名单，紧挨既有 `github.*` 路由。
- **圆点配色修复**：列表行用的 `gui-pr-check-dot--{success,failure,pending}` 类在标记里早就有，但样式表缺对应规则（行上的圆点一直是无色的）；修饰规则现与 `gui-pr-detail` 并排放在 `gui-workspace.css`，颜色与卡片里的父级选择器一致。批量复选框已改名 `.gui-pr-check` → `.gui-pr-row-check`：旧名与检查状态行共用，复选框的固定尺寸与边框会落到状态行上。
- **i18n**（general 域，中英同 key）：`pr merge`、`pr merge method merge/squash/rebase`、`pr merge confirm`、`pr close`、`pr reopen`、`pr reviewers`、`pr assignees`、`pr add labels placeholder`、`pr add reviewers placeholder`、`pr comments {count}`、`pr no description`、`filter by label`、`filter by author`。

## 会话列表渲染

侧栏会话列表此前在 `SessionSidebar` **每次**渲染时都对全部会话重新排序、重新分组——搜索键入、右键菜单、悬停状态、5 秒状态轮询，各自都会触发每个日期分组的一次完整 `sortSessionTree`（递归重建节点 + 每组排序）、折叠剪枝、扁平化、子计数 map 和 fork 父级查找。此外轮询每 5 秒把整个 `session.list` 载荷 JSON 序列化一遍，且只要任何后台会话的 messageCount 变化，就重建**每一条** meta 行对象，使侧栏里所有下游 `useMemo` 全部失效。修复分三层：

- **轮询合并（app.tsx）**：`pollRowEquals` 按字段比对轮询写入的字段（working/live/messageCount/paused/title/timestamp/updatedAt/cwd/modeId/agentCount）与已有行；未变化的行保持对象引用不变，全部无变化时 `sessionMeta` **map 本身保持引用**，React 直接跳过整棵子树。JSON 快照 key 已删除（字段比较取而代之）。`status`/`model` 仍归 `refreshSessions` 全量替换所有，id 集合漂移检查仍会强制刷新树。
- **列表管线（SessionList.tsx）**：排序/扁平化/剪枝/子计数链 memo 化到 `[nodes, sort]` / `[ordered, effectiveCollapsed]`，组件外包 `memo`——无关的侧栏重渲染不再重排任何分组。行组件本就 memo 在原语 props 上，该契约不变（调用方仍需保持回调引用稳定）。
- **分组（GroupedSessionList.tsx）**：日期分桶 memo 化到 `[nodes, locale]`（`useLocale()` 为非响应式 `t()` 订阅语言切换），组件同样 memo 化。

明确不做的事：不做列表虚拟化（memo 行 + memo 管线已让单次渲染开销随可见行数线性增长；仅当数百会话的 profile 仍显示吃紧时再回头做）；不做 `session.list` 的守护进程侧分页（载荷本就很小，成本在客户端重复派生，不在 RPC）。

## 标注工具

一套标注界面服务所有可视宿主——受管浏览器的实时页面和任何 HTML widget 卡片——工具相同（选元素、框选区域、自由绘制）外加带序号的注释钉。浏览器里"选元素"不再是独立的一次性拾取模式，已并入同一套叠加层。

- **内核在 client-core**（`packages/client-core/src/annotation/`）：注入脚本在访客文档内构建叠加层 DOM（类名全部带 `musepi-ann-` 前缀）。提示词正文不论界面语言恒为英文。载荷契约（`contract.ts`）在到达时逐字段校验——半合法的载荷直接丢弃并拆除叠加层，不做半吊子应用。
- **截图合成在 client-core**（`screenshot.ts`，纯 canvas）：先铺底基础截图，再按载荷自身坐标重描每个形状，注释扛得住压缩；长边上限 1600px。宿主只提供底图——浏览器走新增的 `managed-browser:capturePage` IPC，widget 卡片走 `ToolRenderHost.rasterizeCard`（ChatView 实现，底色取 computed style，pixelRatio 2）。
- **元素悬停框形变**：指针在元素间移动时，悬停框的 transform/width/height 以 110ms 共享 ease-out 补间，而不是直接跳变；框选与已选轮廓保持即时/稳定。减少动态效果时直接跳变，不延迟命中测试。
- **附图通道**：标注完成时在宿主 window 上派发 `musepi-gui-attach-annotation`。`Composer` 与 `HeroComposer` 监听后把注释文本追加进草稿、经 `addFiles` 登记 PNG——监听 effect 必须写在 `addFiles` 定义之后（前向引用会以 TDZ 错误暴毙），且双方经 ref 注册，避免每次渲染都重挂 DOM 监听。
- **浏览器栏**：受管浏览器主行新增三个玻璃图标按钮——标注（铅笔）、开发者工具（code-slash，对 webview 调 `openDevTools()`）、外部打开（external-link，`shell.openExternal`）——归入 `gui-browser-tools` 组；缩放三件套收进 ⋯ 菜单（`gui-browser-menu-zoom`）。旧的选元素菜单项、选中选择器 chip 与 `pickElement` 宿主导出已删除。
- **卡片入口**：`HtmlCard` 右上角挂液态玻璃悬浮按钮（`.gui-widget-annotate-btn`）；srcdoc 卡片经 postMessage 握手。ContextPanel 回退面板的旧拾取器不动。
- **所有展示面都有入口（2026-11-08）**：只要宿主提供 `ToolRenderHost.rasterizeCard`，按钮就渲染，内联工具卡、独立小组件卡与全屏浮层都会传这个能力（独立卡此前漏传，所以标注入口只出现在展开的工具卡里）。截图在点击时解析卡片元素，而不是渲染时读取 ref。取消标注现在会经同一条 `musepi-widget-annotated` 通道回传空结果：此前 iframe 内的 `__musepiAnnotateRunning` 守卫在取消后不复位，按钮之后的每次点击都被静默丢弃。
- **收起行（2026-11-08）**：小组件工具的括号内显示小组件标题，没有标题才回落到类型。此前重复卡片标签与类型（「组件 · html」），而摘要槽是 `flex: 1`，文字被拉满整行、右括号被顶到行尾。
- **一个面，原位替代（2026-11-08）**：开启独立展示后，小组件卡片**替代**工具调用行，而不是渲染在它下面——同一份 payload 此前被画两遍（折叠行 + 消息末尾的卡片）。`ToolCard` 对成功的 `widget` 结果直接返回共享的 `WidgetCard`，位置、菜单、全屏与标注都属于这一张卡；回合折叠时该行仍被保留（`round-collapse` 把 widget 调用列入 exempt）。产物卡（`widget`/`board`/`schedule_task`）不再默认收起，`musepi-gui-widget-expanded` 只作用于关闭独立展示时的内联卡。
- **全屏一镜到底与折叠按钮悬停（2026-11-08）**：打开小组件全屏时测量卡片矩形，面板从该矩形放大（`computeMorph` + WAAPI，`MORPH_MS`）；关闭时按重新测量的卡片位置缩回再卸载；减少动效时两段都跳过。飞行期间内容层加模糊并暂停命中测试，合成层只缩放一张栅格，页面与 iframe 不必在每个中间尺寸重排重绘，落位瞬间恢复清晰。三处面板按钮各归其位：标题栏保留 panel-close/open，右侧栏改用镜像的 panel 图标（原来是箭头），会话信息卡换成 info 图标。三者都在展开/收起之间形变，并共用一条悬停规则：`data-collapsed` 决定轻推方向（左栏展开态向左、收起态向右，右栏镜像），悬停/聚焦位移，按下略微缩小，`gui-motion-off` 去掉位移。折叠的「查看更多（N）」是整行文字按钮，不再塞进 20px 的图标位。
- **工具条行与高度记忆（2026-11-08）**：标注入口归入卡片自己的操作组（`WidgetHeadActionsSlot`）：face 把按钮 portal 进卡片头，与复制、菜单、全屏同一行，铅笔↔关闭经 `MorphIcon` 形变。只有没有卡片头的宿主（看板画布、HTML 导出）才保留页面上方那一行（`.gui-widget-html-tools`），且无论按钮是否出现都占位。入口是 22px ghost 图标，卡片悬停与键盘聚焦时出现，触屏常显。iframe 实测高度按页面内容记住（有界 Map，键是页面字节的哈希），虚拟列表卸载再挂载时恢复原高度，不会从 320px 下限重新长一遍。卡片本身撑满消息列（`.tr-widget-inplace`）：它此前是 `align-items: flex-start` 的 flex 列子项，横向尺寸取标题的 max-content，iframe 于是停在 300px 固有宽度。overlay 通过注入内联 `<script>` 进入沙箱：渲染进程 CSP 允许 `'unsafe-inline'` 但没有 `'unsafe-eval'`，srcdoc iframe 继承该策略，原来的 `eval` 被静默拦截——按钮只会回传一个空结果，看起来毫无反应。注入的源码必须是裸表达式：它原先自带结尾分号，包装后成为语法错误，沙箱只能回「overlay did not start」。
- **iframe 生命周期与交互（2026-11-08）**：首次 load 或尺寸上报之前保持 `opacity: 0`，深色主题下虚拟列表重挂不再白闪（空间按记住的高度占住）。页面按内容高度显示（下限 48px、上限 20000px）——启动样式不再给 html/body 设 `height:100%`，那会让上报高度变成循环——根字号跟随对话正文，并同步 `--page-rem`，让 kit 样式与 rem 标记一致。页面获得焦点时保留所有按键，bootstrap 把自己没有处理的 ⌘/Ctrl 组合键转发出去（复制/全选/撤销除外，页面自己的输入框内除外），宿主在 frame 元素上回放；滚轮或滑动被页面自己的滚动容器处理掉时不上报，其余情况宿主回放，让对话围着页面滚动。需要用户选择的页面（`awaitAnswer`）在下方保留「等待你的选择」，直到页面提交回答。
- **i18n**：`annotation.*`（13 个 key）+ `tools.browserDevTools`，tools 域，中英同步。

## 用户消息附件卡

- 非图片附件以参考行 `[Attachment] blob://<hash> (name)` 传输，因为模型就是靠它寻址。transcript 只在**渲染时**把这些行剥离（存储与提示词逐字节不变），改渲染成一排文件卡：扩展名徽标、文件名、`attachment.stat` 的大小、预览、复制引用。`[Attachment:名]`（只有名字、没有地址）不生成卡片，原样留在正文。
- 预览按 8 MiB 分页走 `attachment.get`。首字节含 NUL 或 UTF-8 解码失败的内容判为二进制，不解码；宿主提供 `save` 时该状态变成另存动作。
- 能力是可选的（`ToolRenderHost.attachment`：stat/read/save）。缺失时卡片照常渲染、预览动作不出现，peer 与 HTML 导出不会因此报错。
- 手机与浏览器访客的输入框用同一套 RPC 发附件：8 MiB 以内 `attachment.put`，更大走 `attachment.begin/chunk/commit`（3 MiB 分片）。远程客户端不能用 `attachment.putFile`——路径在设备上，不在 daemon 宿主机上。

## 浏览器 Agent 控制

- **控制界面**：agent 驱动当前可见受管标签时，accent 细环框住页面，底部液态玻璃胶囊显示当前动作、已控制时长和「我来接管」按钮。细环不是装饰：环内铺着一层指针拦截层，点击、双击、右键与拖拽都停在这里，不会作用到 agent 正在操作的页面上。被拒绝的交互由胶囊自己回应——细环与胶囊转成危险色，胶囊抖一下，第二行改成「Agent 正在操作此页，接管后才能点击」，1.4 秒后回到实时动作。滚动与键盘不拦：阅读页面是被动的，而在 agent 驱动的标签上键盘输入本来就在主进程里完成同一次移交。后台标签的工作显示同一胶囊与「Agent 正在使用浏览器」「查看 Agent 标签页」动作，不在当前页面上绘制细环，也不拦截任何东西——那张页面属于用户。细环绝不移动、隐藏或重挂 webview。动作变化经 polite live region 播报，每秒计时只做视觉更新、不重复播报。窄容器收起次要文字；减少动态效果时去掉入场、退出位移与抖动（危险色保留）。接管是控制权移交，不是终止回合：胶囊消失、标签归用户，agent 在这张标签上的下一条命令会带着可读原因失败，让它等待用户而不是和指针抢。已接管的标签保留「你已接管此标签 / 交还控制」胶囊，交还是 agent 重新获得该标签的唯一方式（不会自动恢复）。
- **接管**：按钮把现有页面交给用户，并结算该标签上进行中的 agent 命令；回合继续。它绝不关闭 agent 标签、重载文档或丢弃登录/DOM 状态。后续新消息开启新的自动化回合，不伪造暂停/恢复协议。
- **视口工具条**：设备预设、数字宽高、显示比例和外框背景集中在一行。显示比例（fit 或 25–200%）只改呈现；页面缩放仍是独立的 per-tab WebContents 设置，设备仿真负责布局尺寸和 UA 身份。放大后的页面允许滚动而不是裁切。背景只影响外框和留白，不改网页自身颜色。
- **操作转录**：浏览器卡片在流式和重载后显示同一份累计高层操作，包括观察元素数、目标、失败和截图。连续调用汇总页面和最高频的两类操作，其余失败与已恢复重试分别计数。展开保留每次原始调用；只有后续出现同 agent、同 tab、同规范化 run 输入和同操作目标的成功，才把先前失败归为已恢复。
- **动作结果**：视觉坐标检查只找到附近交互候选时，卡片明确显示「未执行点击」并列出候选，绝不把它们呈现成已点击目标。元素文本卡保留范围与快照身份；面板激活卡展示宿主权威可见性，不暗示标签已切换。这些状态沿用现有紧凑行与按需展开的原始数据，不增加新的卡片层级。
- **材质**：胶囊使用 `.gui-liquid-glass`、玻璃边缘/光泽/阴影和 190ms 入場。操作结束后保留最后一条活动，经过 180ms 淡出/滑动退出再卸载；接管按钮在取消期间进入单个进行中的暂停状态，防止重复请求。玻璃关闭时由全局 overlay token 提供不透明回退，不另造主题或模糊开关。

## 工作态尾部预留与面板 clearance

"最新消息被悬浮输入框盖住"的两个修复：一个处理工作态，一个处理提问卡。

- **工作态尾部**（`ChatView.tsx` 尾部 spacer）：会话工作中，预留带不再跟随增长余量，改为预留 `max(--chat-composer-tail-inset, --chat-composer-inset + 8px)`——输入框玻璃与最后一行的间距重新等于悬浮间隙。状态条（工作中 / 实时尾部渐隐）住在那个间隙里；没有这条 max，长进余量区的输入框（排队消息、状态条）会让最后一行整场回合都压在玻璃下。
- **悬浮面板 clearance**（`lib/composer-inset-readers.ts`）：提问卡位于输入框上方，`position: absolute; bottom: calc(100% + 4px)`——高度永远进不了 wrap 的 ResizeObserver 测量，不另开通道就会在它弹出时盖住末尾消息。面板挂载期间发布 `ceil(height + 4px)` 为 `--chat-floating-panel-clearance`（ResizeObserver 监听面板，卸载时 withdraw）；尾部 spacer 与末尾渐隐带都加上这个变量。两条通道都只写到 reader 叶子上，绝不写列（列上的自定义属性会让每个虚拟行重排样式）。
- **回到底部按钮 clearance**：按钮叠加同一组实测 composer inset 与浮动面板 clearance，再保留 24px 安全间距。输入文本、附件/引用卡和统计行改变整个 composer 高度时，按钮始终位于其上方安全区。工作条是被测 wrap 的子节点，因此不需要单独的 `--chat-status-row-clearance`。

## 工作状态面板中的连接器

连接器在输入框上方胶囊之外有了第二个宿主，欢迎页（无会话）输入框也能选连接器了。

- **两宿主并存**：会话输入框上方胶囊与欢迎页 dock 胶囊不变；工作状态卡（StatusCards）在 git 与 agents 之间新增连接器 section，复用 connector-row 的 label + checkbox + transport + 状态点行结构。`useConnectors(rpc, sessionId, cwd)` 优先按 sessionId 解析快照，回退到纯 cwd 查询——daemon 侧 `connectorsSnapshotForCwd` 与创建会话同一条代码路径构建/复用每 cwd 的 MCP manager。
- **空态（pending）采纳**：没有 sessionId 时选择无处持久化，因此该状态下的 `setSelection` 把按 cwd 的条目写入 localStorage（`musepi-gui-connectors-pending`）并乐观更新快照。sessionId 出现（草稿 → 正式会话）时，hook 把 pending 条目原样经 `connectors.setSelected` 写回（暂存 `null` 表示「全量」）后清除。边缘场景，接受：首条消息之前做的选择可能赶不上当回合的工具列表。
- **选择态唯一来源**：`selected` 仅在存在 sessionId 时读取；cwd 回退快照不带选择态，也从不虚构。
- **展开面板头部预留**（`ChatView.tsx`）：工作状态卡绝对定位锚在会话视图右上角，展开面板原先会盖住右侧最新几行消息。面板展开时按 `46px（卡的 top 偏移）+ 实测面板高 + 8px` 在 transcript 滚动器顶部插入 spacer（static 包装 div 上挂 ResizeObserver），收回胶囊时撤掉——折叠态不预留，常态全宽。滚动内容从面板下经过可接受（与一切悬浮面板同性质）。

## 液态玻璃边缘折射

磨砂玻璃模糊背景；液态玻璃还弯折边缘。共享样式与运行时服务桌面卡片和 Android／移动 PWA 底栏；鸿蒙底栏保持原生。

- **弯折层**：由 `packages/client-core/src/lib/liquid-glass.ts` 插入的真实子元素（`.gui-liquid-glass-warp`，面板 `isolation: isolate` 下 z-index −1）承载一个比面板四周各放大 2×模糊半径的 frost 盒，再由 warp 的 `overflow: hidden` 加面板实测圆角裁回——Chromium 会欠模糊承载模糊的盒子远端边缘，而 `clip-path` 裁不住 backdrop-filter 的输出。面板自身只保留 Tint 与 rim，文字保持锐利；isolation 是必要条件，缺了它负 z-index 层会被画到页面背景之后。
- **位移滤镜**：`ensureLiquidGlass()` 监听每个 `.gui-liquid-glass` 承载面，为每个面板单独建滤镜——`feImage`（`data:` URL；百分比尺寸与元素引用都不会渲染）→ `feDisplacementMap`，滤镜区域等于面板自身。位移图按（尺寸, 圆角, 模糊）在像素空间生成，画在**方形** 256×256 canvas 上（Chromium 会丢弃非方形的 `feImage`）并按（尺寸, 圆角, 模糊）缓存，因此四周带宽一致、圆角跟随真实半径；贴图先解码再交给滤镜，否则首帧拿到空图后不会重绘。`ResizeObserver` 更新尺寸，挂载时隐藏的面板在首次布局后补上滤镜。
- **边缘高光**：`::after` 用 inset 阴影画亮边——上下 2 px 实心带、一层柔和 spill、左右 1 px 侧线与外侧发丝线。inset 阴影跟随 border-radius，所以亮边会顺着圆角弧线走；被替换掉的两条矩形渐变溢出在圆角处是直着撞上弧线再被裁掉的，这正是「玻璃边缘和承载面边界对不上」的来源。
- **安全门**：弯折只作用于带 `data-lg-filter` 的面板，该标记在实测尺寸后置位；没有它（JS 关闭、注入失败、非 Chromium 引擎）面板渲染为普通磨砂。

## 转录尾部预留与边缘渐变

悬浮输入框的预留间距只有成为滚动内容的一部分，才能真正护住最后一行。

- **根因**：`gui-chat-tail-spacer` 一直是 `.gui-transcript`（滚动容器）**下面**的兄弟节点，而不是它的子节点。滚动容器的 scrollHeight 从不包含这段预留，钉底时最后一行贴死在滚动容器底缘——正落在悬浮输入框底下——而流外的垫片只是白白溢出 wrap。任何重新钉底（拖窗口、新开会话、切布局）都会重新暴露；切走再切回恰好落在一个可用位置，让这 bug 看起来飘忽不定。
- **修复**：垫片移进 `.gui-transcript`，紧跟 `</CodeHighlightProvider>` 之后。reader-channel 契约不变（`registerComposerInsetReader`；`--chat-composer-tail-inset` + `--chat-floating-panel-clearance`；高度仍由 §5ae 的 working/rest 公式驱动）。
- **边缘渐隐＝透明模糊＋内容遮罩（W435）**：会话列表两端的渐隐一度是直接画在 `.gui-transcript` 上的 `mask-image`；它每滚一帧都要重合成整个列表，也追不上只写到 reader 叶子上的实测输入框 inset。后来由两个绝对定位后置兄弟（`.gui-chat-fade--top` / `.gui-chat-fade--end`）接管，画的是 `--color-surface` 的色洗。那个填充是旧卡片底色：自 #W344 起聊天列已经无框，直接浮在共享工作区玻璃上，于是 52–70% 的卡片 tint 读成聊天流里一块更亮的面板（W435 报的「中央面板与四周色差」）。现在带子**完全不填充**——只叠三层 backdrop 模糊（2/6/14px），由带子自身的 mask 逐级淡出——行滑到边缘时溶进同一片玻璃。内容本身则通过滚动容器两端的有界 `mask-image` 羽化到透明（`[data-top-scroll="true"]` 顶部 36px、`[data-bottom-scroll="true"]` 底部 20px）：这是对内容做遮罩，不是给表面盖色。end 带仍是注册 reader（输入框观测器把 `--chat-composer-inset` 写到它身上），跨 `inset + clearance + 24px`（`data-live-tail` 时 8px），因此模糊覆盖输入框区域但不重画它的底色。top 带仍由 `[data-top-scroll="true"]` 驱动，沿用同一套属性契约。
- **层级**：两条带子 `z-index: 1`，位于所有悬浮控件之下——回合导轨（20）、Chat/Canvas 切换（30）、会话树触发钮/面板（20/40）、sticky 的回到底部钮（5），recap 行补了显式 `z-index: 3`（不补的话，常亮的 end 带会盖过绝对定位的 recap）。
- **测试**：`floating-composer.test.ts` 的 "fades the transcript's end with a band fed by the composer inset" 经计算样式断言：`data-live-tail` 下带子短、静止时带子长，且不画任何底色（W435），并断言 top 带默认 `display: none`；`progressive-blur-dock.test.ts` 锁住三层模糊、透明带子与滚动容器的内容遮罩羽化。

## 设置壳层边角

- **设置导航折叠（≤900px）**：导航列与侧栏槽一起折成 64px 图标栏（两条宽度必须在同一条媒体查询里——分开写就是当年漂移的根因）。搜索框不能被挤成「放大镜加一条缝」：`SettingsNav` 用 `matchMedia` hook 镜像断点，把行内 `<label>` 搜索换成居中的放大镜按钮；点击弹出 React 渲染的悬浮面板（输入框 + 实时过滤的分区列表，自带标签/分组样式——图标栏会隐藏 `.gui-settings-nav-label` / `.gui-settings-nav-group`），点外部或按 Esc 收起。纯 CSS 的 `:focus-within` 下拉试过又放弃：点图标根本不能可靠聚焦到隐藏的输入框。
- **侧栏拖拽柄随所属面板一起隐藏**：设置页保留会话侧栏挂载（display:none）。`.gui-resize-x--side` 以前在它隐藏时照常渲染，在设置页上留一条贯穿的细线（位置 `left: sideWidth - 3`）。现在只有侧栏真的可见时才挂载拖拽柄。
- **数组芯片编辑器的两条纪律**：声明成员制的数组设置渲染成芯片。(a) 芯片容器用专用类 `.gui-settings-chips`，不用工具类——否则芯片宽度跟着构建产物的风吹草动走（分段控件给 `.gui-seg-btn` 的 `flex: 1` 会把每颗芯片拉成行宽等分；图片 URL 后端约 50 个候选时退化成每芯片一个字）。(b) 候选超过 8 个就收进「已选芯片 + 一个添加下拉」——优先级链，不是芯片云。可排序列表只在已选芯片上保留 ←/→ 移动钮。
- **插件设置面板的三个家**：`settings.tab.<id>` 整页进设置导航；`settings.extensions`（插件自带管理面板）与 `settings.item.*` 紧凑卡进插件详情弹窗的「插件设置」区；「扩展与诊断」能力清单底部只放每行 `settings.item.*` 卡——整页面板永不出现，卡片标题一律经扩展注册表解析显示名，不用入口文件 basename。
- **设置槽位只有两种：页，或某页里的一行——命名空间说了是哪种**：页是 `settings.section` 列表里的一个条目，自带导航身份（`id`、`label`、`order`、`icon`、`keywords`）；同名内置页存在时接管它那一行（内置行的 id、关键词与深链都保留，只有真正新出现的 id 才补一行 `ext:`）。页内行是 `settings.item.<page>.<row>`：拥有**被点名那一页**的插件声明它（`provides`，dsh `children` = 声明即授权）并在其声明的页内位置渲染，永远不会单独得到导航行，设置壳也不会在页背后第二次挂载。这条规则防的是插件自己的卡片出现两次——一次在所属页里、一次在页背后（壳旧的前缀扫描尾渲染曾让季节卡如此重复），或变成同名的第二个设置页（`ui-theme` 旧的行插槽，标签「滚动进度轨」，就曾在「外观」旁边这样多出一页）。

## 远程主机管理

Peer／移动端顶栏使用 `HostManager` 统一完成已保存电脑的切换、重命名、删除和添加。宽屏使用液态玻璃对话框，手机使用底部玻璃 Sheet，最大高度为 `min(76dvh, 680px)`，内容在内部滚动；共享焦点、Escape 和 Android 返回键层栈保持一致。删除当前电脑或选择添加电脑会回到连接页。列表只显示电脑名称、连接地址和已知路径类型，不显示房间密钥或写入令牌。手机上的会话标题保持单行省略，顶栏以轻量玻璃动作组保留面板、电脑、子代理和退出；外观控件仍可在连接页调整。连接页是开放的远程工作区页面，不再是一整块技术表单卡：品牌与任务导向的大标题在前，随后是已保存电脑、扫描桌面二维码主按钮，以及折叠的配对码／链接次级入口。主题、强调色和语言控件放在同一行。点阵和 accent 洗光保留在内容后方，只使用装饰性对比度。桌面分享对话框命名为 `RemoteAccessDialog`，当前 RPC 使用 `remote-access.*`；旧 `collab.*` RPC 和旧链接继续兼容。

原生壳与远程浏览器共享三档宽度布局：compact 为宽度 `<600px`（也包括高度 `<480px` 且宽度 `<1024px` 的短横屏），medium 为 `600–839px`，wide 从 `840px` 开始。compact 使用两段式 Composer：收起时只保留附件、文字和语音／发送；聚焦、附件、模型 Sheet、语音活动或多行文本会展开完整模型、思考等级与编辑控制，textarea 始终挂载。Sheet 沿用桌面客户端的玻璃材质、圆角阶梯和弹簧动效。子代理栏在 `<840px` 时为覆盖层，只有 wide 才允许常驻；首个子代理出现时不得在 compact／medium 自动遮挡 transcript。远程桌面网页保留 Workspace 目录与宽屏多栏行为。

桌面顶栏的实例胶囊统一打开 `InstanceManagerDialog`（只管实例——项目文件在哪由「添加项目」决定，见 `settings.md`）；侧栏独立的「断开」按钮移除，断开本身留在 rail 账户菜单与管理对话框页脚里（未连接时不可点）。新 daemon 连接只有通过元数据探测后才保存。设置、新功能弹窗和实例管理分别呈现桌面壳与已连接 daemon 的版本：两者不一致时提示完全退出并重启应用，不误报为应用更新。

待发送消息在桌面使用内联队列面板，在 compact／移动壳使用底部玻璃 Sheet。两端都支持暂停／恢复、取回、删除、立即发送和清空；桌面另支持编辑和同组拖拽排序。暂停只停止队列投递，不中止当前回合。消息文本、附件、稳定行 ID、顺序和暂停状态在应用重启后保留，空闲会话也能继续查看和操作队列。只读协作链接可以查看宿主队列，但不能修改。

## 品牌图标

上线的标识是已认可的香槟金球加修订后的耳机，放在官方 S5 超椭圆卡上，再从这张 1024 母稿缩放。`apps/desktop/build/icon.png` 就是这张母稿（1024×1024 RGBA，四周 100px 透明边）。`build/icon-dock.png` 与它字节相同。`build/icon.png` 同时是打包源和 win32 窗口图标（`ICON_PATH`）。

- **卡面**：1024 画布，边距 100px（824/1024 = 80.5%），超椭圆 n=5，球心 `(608.5, 616.8)`，半径 `381.4`。官方 81 枚点阵（`r=4.2`，`fill=rgba(236,232,233,0.09)`）已经烤进光栅。不画轨道环。卡面保持 80.5%，以便和旁边的卡中卡应用一样大；不要把卡铺满整块 tile。
- **缩放**：32px 及以上是 1024 母稿的 Lanczos 纯缩放。16px 只在 64→32→16 的过程中，给已经存在的白色特征（眼、笑、头箍和耳罩）加浅暗缝和轻微反锐化。耳机和脸都保留，没有另一张 16px 形象。
- **容器**：`build/icon.icns` 含 icp4/16、icp5/32、icp6/64、ic07/128、ic08/256、ic09/512、ic10/1024。`build/icon.ico` 含 16/24/32/48/64/128/256，全部 32 位。两者里 16px 是轻描边那一档，更大的尺寸都是纯缩放。`installerSidebar.bmp` 与 `uninstallerSidebar.bmp` 是同一张 164×314 位图；`installerHeader.bmp` 为 150×57；`apps/desktop/installer/ui/assets/brand-mark.png` 为 280×280。
- **SVG 嵌入的是光栅，不是新描的脸。** 嵌入 1024 卡面母稿的有：`build/icon.svg`、`assets/icon.svg`、`packages/client-core/public/favicon.svg`、`web/assets/musepi-mark.svg`、`apps/harmony/AppScope/resources/base/media/app_icon.svg`、`apps/harmony/entry/src/main/resources/base/media/app_icon.svg`。`web/assets/musepi-mark.svg` 和两份鸿蒙 `app_icon.svg` 与 `build/icon.svg` 字节相同。同一角色完整放进卡内、双耳罩都可见的有：`build/icon-mini.svg`、`build/icon-mini-plain.svg`（同一张母稿，不是第二张脸）、`build/icon-android-fg.svg`。由该角色派生的剪影嵌入有：`build/icon-android-mono.svg`、`build/icon-stat.svg`、`build/icon-orb-lineart.svg`、`build/icon-tray-solid.svg`、`build/icon-tray-hollow.svg`。
- **Favicon** 在 `packages/client-core/public/`（`favicon.svg`、`favicon.ico`、`favicon.png`，以及 16/32/180/192/512 的 PNG）使用这张母稿。16px 仍保留耳机。`assets/icon.svg` 是站点标记用的同一张母稿。
- **Android** 启动图标、圆形启动图标、自适应前景、单色和闪屏 PNG 都在 `apps/mobile/android/app/src/main/res/` 下，是同一角色在原有画布上的缩放。`mipmap-anydpi-v26/*.xml`、`drawable/ic_launcher_background.xml`、`values/ic_launcher_background.xml` 保持原样（`#1B191F`）。
- **鸿蒙** `media/` 仍然只接受 SVG——放进 PNG 文件会让应用白屏（见 `docs/mobile-design.md`）。两份 `app_icon.svg` 保持 SVG，并在其中嵌入光栅母稿。ArkUI 会不会把这张嵌入图画出来，还没有在真机上验证。
- **打包**：开发态 Dock 调用 `app.dock.setIcon(build/icon-dock.png)`。打包版使用 bundle icns，所以只换 png、不重打包，打包版 Dock 仍是旧图标。手动同步 icns 之后必须重签：`codesign --force --deep --sign - release/mac-arm64/MusePi.app`。
- **不要用 `scripts/regen-brand-icons.py` 重生成这套文件。** 该脚本仍把 SVG 当成按尺寸分开的矢量母稿，并会改写 favicon PNG、Android 光栅，以及 `apps/desktop/electron/tray.cjs` 里的托盘 base64 帧。仓库里的文件就是已认可的字节。32px 及以上是 1024 母稿的缩放；16px 是轻描边帧，不是重新光栅化的矢量。
- **不属于这张母稿**：`apps/desktop/build/ic_stat_musepi.xml` 与 `apps/mobile/android/app/src/main/res/drawable/ic_stat_musepi.xml` 仍是 24dp 矢量。`apps/desktop/electron/tray.cjs` 里嵌着的托盘帧不会因为 `build/icon-tray-*.svg` 更新而改写。营销横幅和 OG 图（`assets/banner.png`、`assets/readme-banner.png`、`web/assets/og-card.png`、`web/assets/og-card.jpg`、`packages/client-core/public/og-image.png`）是另一套图。鸿蒙的 `connect_*.svg` / `tab_*.svg` 是界面图标，不是应用图标。

## 图标 morph 与色彩管线

### 图标 morph 三则（StateIcon，规范板「图标 morph 规范与缺口清零」）

- **形状互换 → `<StateIcon on pair>`**（`components/StateIcon.tsx`）：凡随运行时状态翻转的图标对（play/pause、eye/eye-off、展开/收起、已存/下载、面板方向、全屏切换）一律弹簧交叉形变而非硬切换。两个形状常驻 inline-grid，出场收缩（scale .4 / −90° / 120ms fade）同时入场从对侧长出，`--spring` 计时。纯 CSS 是刻意的：`.gui-motion-off` / `prefers-reduced-motion` 全局降级零接线。已迁移 29 处（commit d55086d6d）；三态类别图标保持普通 `<Icon>` + TODO(P1) n-ary 变体。
- **同形旋转 → 保持 transform**：chevron 旋转 180° 不是图标变化——旋转本身是最短路径。只旋转的不 morph。
- **渲染期选型 → 普通 `<Icon>`**：按静态事实（条目类型、配置）选的图标永不 morph——没有状态翻转可言。
- **为什么 sprite 世界不直接用 MorphIcon**：`MorphIcon`（morphicons）渲染单条 stroke 插值路径（lucide 语言）；全应用 sprite 是 fill 造型（Remix 系 `<use>` 形状）。路径形变会把实心图标变描边轮廓——StateIcon 是 sprite 世界的同读感等价物。stroke 图标（引导页步骤图标）直接用 `MorphIcon`。
- API：`<StateIcon on={cond} pair={["开时图标", "关时图标"]} className="h-4 w-4" />` —— `on` 为真显示 `pair[0]`。

### 色彩管线判定（chroma.js PoC，规范板「色彩管线 · chroma.js 评估」）

- **chroma-js（peer-client）负责**：自定义强调色派生（`theme.ts deriveCustomAccent` —— OKLCH hover ±0.07 远离静止态、降 chroma 色域钳制、按对比度选前景）与 ColorPicker 未来的对比度门禁（chroma.contrast，WCAG）。冷路径：仅 accent 偏好变更时调用（约 19KB gzip，一次调用，非逐帧）。
- **CSS `color-mix(in oklab, …)` 负责**：全部逐帧运行时混色——原生零成本，已有 60+ 处。那里永远不要上 JS 库。
- **tokens.css 手调 oklch 值负责**：静态真相（预设、表面、图表色）。不要用脚本生成它们——这些值本身就是设计决策。
- **回归锁**：`packages/client-core/test/derive-custom-accent.test.ts` —— 8 组强调色 × 双主题 accent-fg ≥ 4.5:1；旧 sRGB 派生在品牌金上只有 2.2:1。

## 引用、会话层级与角色模型

结构化引用、子会话折叠、会话阅读状态和角色/回退模型思考等级见 **`docs/gui/context-and-session.md`**。批注现在暂存 display context，不再把原始 prompt 直接插入输入框。

## 文件工作区与浏览器设备栏

- **文件树行**：文件夹与文件共用 28px 行高、14px 展开槽与 14px 图标槽；只有左侧缩进移动文字列，跨层级文件名因此对齐。图标按文件族选择（代码、配置、数据、图片、表格、文档、音视频、压缩包），不再统一用通用文档图标。行操作仍放在悬停操作区，不加逐行文字标签。
- **打开方式胶囊**：一个控件——左侧胶囊用记住的应用打开，右侧 chevron 展开应用菜单。胶囊显示记住应用的真实图标（已知应用有回退字形），菜单标记当前应用，选择经 `musepi-gui-openin-app` 与顶栏打开方式共享。「用默认应用打开」与「重新扫描」是菜单行，不占页头。
- **Markdown 文件预览**：以文件所在目录为 base path 渲染 Markdown，README 的相对图片因此可解析并内联；共享渲染器为聊天安全会转义 HTML，所以预览先把 README 常用的原始 HTML（图片、链接、`<br>`、`<kbd>`、居中包装）归一化为 Markdown。网页链接交给系统浏览器，工作区内路径在文件面板打开。
- **导入会话面板**：两步（来源 → 会话），选择来源后才扫描。结果先按来源、再按工作区分组，支持搜索、按工作区全选，已导入行就地标记并禁用；底部固定区域承载进度、失败与主操作。引导弹窗的导入分支内嵌同一组件（`embedded`），不重复标题与说明，除只读安全提示外不再堆叠次要描述。每一行按「源标题 → 首条消息 → id」取名，工作区取自源会话自己记录的 cwd（`session` 头的 `cwd`、Kimi 的 `state.json`、OpenCode 的 `directory`），不从会话目录的编码名反推；选择键是源路径而不是 id，因为不同源的 id 可能重复，同一个 id 会命中另一条会话。列表一次列全，不再静默截断。每个来源在选择器与结果分组头共用一个图标：Kimi Code、Codex 与 DeepSeek Harness 用 `@lobehub/icons` 的 Mono 品牌标志，其余来源经 `MorphIcon` 沿用 lucide 字形，未知来源保持通用机器人；品牌标志导入的是叶子模块 `@lobehub/icons/es/<Brand>/components/Mono`——品牌目录入口还会拉起 `Avatar` / `Combine`，它们又回引 `features/agentConfig`，在渲染该对话框的文件里会让品牌模块在求值阶段死锁。品牌 SVG 是普通组件，因此不走 `MorphIcon`——它只 morph lucide 风格的路径节点。来源记录了参考根（主目录之外的额外工作目录）的会话，行上多一条淡色读数「将一并加入 N 个目录」，悬停给出完整路径：导入后这些目录一并可达，没有这一行时多目录会话看起来与单目录无异。只有主目录的行不显示，窄容器下这条读数与其余次要元信息一起隐藏。
- **浏览器设备栏**：一行共享控件——仅图标的 `Segmented` 预设、尺寸胶囊（fit 预设下隐藏）、`GuiSelect` 显示比例，以及支持方向键的背景色板。可折叠为一行提示条，折叠状态按窗口存于 `musepi-gui-browser-device-toolbar`。粗指针环境目标 44px。
- **插件市场界面**：卡片、元信息与空态图标都用矢量组件（不用表情符号）；空目录与筛选无结果使用不同的图标与文案，加载失败时不显示空态。
- **引用工具栏**：五动作胶囊按手势落点定位，而不是选区包围盒——拖选取鼠标松开位置，键盘选择取最后一行矩形；材质走共享液态玻璃（`--glass-border`、`--glass-shadow`、液态弹簧入场）。
- **浏览器 Agent 控制**：设置 → 浏览器 统一管理 Agent 开关、搜索引擎、下载策略（询问 / Agent 目录 / Agent 大小上限）、默认缩放、自定义 UA，以及应用内上传确认卡。Agent 下载不弹框；用户下载在开关开启时询问。站点发起的文件选择器由 tab worker 拦截、面板卡片处理，不再出现 Chromium 原生对话框。操作行显示元素坐标、页面标题与操作后缩略图（每次运行最多 24 张）。
- **插件入口按层级分工**：能力中心的「插件」只列用户可启停或可配置的官方插件（排除预设专用，以及没有配置/组件声明的只读包）与已安装/自建插件；完整库存（含只读提示词/渲染包与预设专用 persona，行内带 id、只读/预设专用标签与配置/组件数）在能力中心的全部库存模式；设置 → 扩展与诊断是全类型能力巡检（工具/技能/规则/MCP…）与槽位诊断面。插件图标来自清单 `musepi.icon`（emoji、字形或 URI），画在 32px 透明细边框内——声明图标不再垫色块，URI 解码失败回退名字字形。
- **会话列表与输入区**：子会话引导线画在折叠槽里（标题与父会话同列；最后一个子会话用 ⌊ 收口，不再延伸进下一个根会话，祖先分支结束后也不再画多余竖线），无标题的顾问行显示「顾问会话」，思考标签不再竖排，运行中插件 chip 与连接器同处输入框上方一行。设置的插件管理是带分隔线的紧凑清单，能力中心保持带图标磁贴与安装动作的发现式卡片。


## 消息附件、右栏与浏览器浮层

- **拖拽文件到会话添加附件(2026-11-06)**:从系统拖文件到窗口任意位置时，当前会话卡上浮出一条虚线提示「松开鼠标添加附件」，指针位于卡片（或欢迎页卡片）内才显示；松手即把文件交给当前挂载的 composer，图片按既有规则在前端缩放成 data-URL chip，其他文件成文件 chip。整个窗口里无人认领的文件拖拽都由这个锚点接管：已处理 `dragover` 的表面保留自己的 `dropEffect`，指针位于弹窗表面时不落盘；在卡片外松手不会产生附件，也不会让 Chromium 把窗口导航到该文件；按 Esc 或移出卡片即撤销提示。提示层本身不接收指针，覆盖范围随活动场景（会话 / 欢迎页）切换。
- **拖入锚点的浮层约束（2026-11-06）**：提示层不是 dialog-like 浮层，用 `--z-overlay`（低于 `--z-modal`），入场 130ms 对齐 menu 浮层档；Esc 必须 `preventDefault()` 认领按键，防止裸 Esc 中断正在运行的轮次。每次 `dragover` 用同一次布局读取同时得到命中判定与绘制矩形，右栏弹簧或场景切换移动卡片时，虚线卡不会留在旧位置。两个输入框各自阻止 `dragover` 默认行为，锚点是兜底而不是它们唯一的拖入通道。
- **视频附件与媒体块**:在输入框选择、拖入或粘贴的视频，只要桌面桥能读到文件路径，就以原生 `video` 内容块（`file://` URL）随消息发出，而不是变成工作区文件引用；粘贴的片段没有路径时仍走工作区文件通道，字节不会被丢弃。transcript 的用户消息与工具结果都就地播放。内联视频字节在持久化时外置到会话 blob 存储、加载时还原，与图片同一机制；模型声明支持视频输入的供应商直接接收该块，其余以 `[video omitted]` 占位。全新会话的首条消息由欢迎页 composer 使用同一规则。仅当所选模型声明支持视频输入（Gemini）时，`file://` 本地片段会在会话边界读成内联字节，请求无需上传服务即可带上视频。
- **缺图要说出来，而不是留一块破图**：`ImageCardStack` 是会话里所有图片的唯一卡片——用户消息、工具结果、桌面截图都走它。当字节已经不在（过期的 `blob:sha256:` 引用、无法解码的负载），卡片保留原槽位与 4:3 几何，重读历史时版面不会跳动，同时画出不可用面而不是浏览器的破图图标：细虚线边框、4% 墨色斜纹、居中的 `ImageOff` 图标和一行「图片已不可用」。这里不用告警色——图片缺失是一种「没有」，不是错误——视觉语言沿用会话的待定占位（`.tr-mermaid-async`）。这一面是惰性的：没有 `role="button"`，也不挂指针与键盘处理，灯箱永远不会在它上面打开。卡片栈会自动落在下一张还能加载的图上，滑动与方向键只在可显示集合里循环，计数报出的是能看到的张数（两张里坏一张读作 `1 / 1`），而不是卡片总数。契约见 `test/image-card-stack.test.tsx`。
- **来源卡**:每轮末尾以折叠卡汇总本轮浏览,头部按状态显示「只读 N 个页面」或「读了 A 个页面 · 经过 B 个页面」;展开后分「读过的页面」「经过的页面」两组,行内是标题、已读/经过标签、重复访问次数与完整 URL。右侧打开、系统浏览器打开、复制链接三个动作按能力可用性禁用,复制后显示短反馈;无页面时整卡不渲染。
- **本轮修改文件卡**:标题为「N 个文件已修改」并带本轮 `+A/−R`,默认展示前 5 行,「还有 N 个文件」展开、「收起」收回;每行给文件路径与增删数,无法逐项统计时显示说明文案,「打开文件」在文件面板定位。与来源卡一样只在有数据时出现,且只在轮次结束后出现(交付/来源卡同理)。
- **工具标题**：工具头从「已使用 终端命令(命令摘要)」改为动作名加参数摘要（`运行命令（bun check）`、`读取文件（…/types.ts:2980-3010）`），运行与完成只由 spinner/状态点表达，不再每行重复「正在使用/已使用」；参数摘要复用各渲染器已有的摘要节点，不另起一套；失败时摘要槽追加结果首行（红字），不展开也能看到原因。扩展与动态插件的生命周期工具（`extensions_list` / `extension_load` / `reload` / `status` / `validate` / `rollback`、`cordis_define` / `cordis_run` / `cordis_stop` / `cordis_undefine` / `cordis_inspect`；旧的 `ext_*` 名字作为历史 transcript 别名）有专属卡片：路径、插件名与用途、插件/版本/运行 ID、新增或移除的工具、错误列表与原始负载；这些工具以 `write xd://<tool>` 到达时，运行期就按真实工具分派，不再先显示成「写入文件」。运行汇总把这类调用单独计为「插件操作 N 次」，不再计入「编辑了 N 个文件」，`inspect_image` / `web_search` / `ast_grep` 这组下划线 wire 名也按其真实类别计数。未知工具保持原名与无括号。
- **进展更新与工具状态**：`notify_user` 是一条可折叠的进展行——折叠箭头、标题、右对齐的发布时间（本地 `HH:MM`），运行中默认展开并显示脉冲点，完成后默认收为一行；点标题可展开/收起，正文始终挂载。工具卡右端给出可见状态读数：运行中为 `运行中 · 3s`（每秒走表，结算即停），失败为红色 `失败`，被截断的调用为 `已中断`；成功不另加文字，由绿色状态点与结果体表达。
- **会话信息卡**:不在右侧面板标签里。它是聊天列与右面板之间的一个工作区列(288px、内容自适应高度、圆角玻璃、内部滚动),不覆盖 transcript;面板展开时,整行还放得下两者(`sessionInfoSeat`)就留在原位,否则折叠、面板占满整行,卡片不换座位,transcript 随之推开/收回;这一列与面板共用一条宽度动效,会话列每次开合只朝一个方向动一次。可见性是每会话一个偏好、默认展开,面板开合从不改写它。对话/地图切换与信息卡开关同处会话卡顶部一行(切换在左缘、开关在右缘),都不再浮在消息行上。行宽不足、无法停靠时,浮卡只在用户显式点开后才出现,按 Esc 或点外部即收起且不改写偏好——它盖住所汇总的 transcript:它停在 transcript 右缘、从顶部行之下开始、止于输入框上方,层级低于菜单与 tooltip,关闭先淡出再卸载。项目目录、连接器、运行中插件、子代理、待办与资源读数统一收进卡内,输入框不再保留第二套入口。主目录与每个附加目录使用同一种可折叠行(分支、文件数、±,展开后是逐文件列表),只有主目录带徽标;点击文件或“打开改动”打开聚焦该根的 Git。标签与可打开表面全部列出、卡片自身滚动,不再用“查看更多”隐藏任何一项;连接器是可折叠分区,折叠时头部操作仍可用。资源分区三行「标签 / 细条 / 数值」——MusePi 进程的常驻内存与 CPU、整机 CPU、内存已用/总量;还没测到的 CPU 显示破折号与空条而不是 0%,空闲因此不会被读成一次测量。
- **项目与工作目录**:侧栏项目来自 daemon 注册表(托管/隐式两种),支持新建、重命名、删除、设为主目录;项目菜单可管理附加工作目录,重复目录就地提示。文件面板的根目录下拉在多个目录间切换,附加根使用绝对路径注册标签。隐式项目只读,可一键转为托管项目。
- **浏览器网页右键菜单**:页面内右键提供复制、粘贴、标注、检查元素、复制选中文字的链接;不可用项禁用。菜单与 rail tooltip 属于同一浮层栈:打开时在网页宿主上铺透明关闭层,点击网页即关闭,不再需要先点面板空白处。
- **启动页诊断**:加载页以交叉淡入淡出的状态槽显示当前阶段。每个阶段独立计时(§3a):超过本阶段预算只显示「仍在继续」的信息提示;仅当单阶段超过「预算 + 15s」或整次启动超过 60s,才提示 daemon 可能卡住并提供「导出诊断」与「重启应用」。导出在 daemon 未连通时也可用,连接失败页同样提供这两个入口。
- **插件市场状态**:卡片区分已装版本与可更新(`v旧 → v新`),提供升级与全部升级;市场分「已装 / 目录 / 自定义源」,源可添加、刷新、移除并显示逐源失败;安装、卸载、升级前用同一确认框展示来源与版本。- **会话管理页**:设置中的「会话」改为完整管理页。顶部是项目/状态/更新时间筛选与查询/重置,下面是搜索框、可排序分页表格(会话名、项目、状态、最后一条 prompt、最后更新、完成时间、操作)与多选批量归档/恢复/删除;行内可直接打开会话。会话默认值与保留策略仍留在同页底部,不因页面重构而丢失。
- **项目显示名**:所有面向用户的项目名称都显示文件夹名,不再显示完整路径或磁盘工作区键。两目录重名时自动补父级(如 `a/demo`、`b/demo`),完整路径只放在悬停标题里。
- **引用评论**:选中文本后的浮条新增「评论」。点击后在同一条浮层里展开引用预览、评论输入与取消/添加;回车添加、Esc 关闭、点外部只丢弃草稿。评论随引用卡进入输入框,可继续编辑,发送时作为引用正文的一部分。
- **HTML 文件在侧边面板浏览器打开**:HTML 预览头部提供一个侧边面板浏览器按钮,用受管浏览器的本地预览通道完整渲染页面(样式、脚本、相对资源),相对链接与锚点在页面内继续导航,而不是只在文件面板的沙箱 iframe 里查看。
- **引用锚点与原文高亮**:引用记录选中文本及其上下文位置,源消息中被引用的文字以强调色高亮;点击引用卡滚动到原文并闪烁一次,锚点失效时退回按消息跳转。
- **表格与复制**:表格工具栏可加宽/恢复默认宽度,复制与下载仍提供 CSV/TSV/Markdown;会话菜单可复制全部对话为 Markdown 或仅复制最终总结。在单元格之间拖出矩形即选中一个区域:只高亮行列(浏览器那层蓝色文字选中高亮会被清掉),由通用选择工具栏的引用到聊天/评论/复制/新建会话/添加到笔记以该区域的 Markdown(含表头)引用,表格上方不再单独浮出「引用该区域」按钮。选中范围包含表格之外的正文时按文字选区处理:正文与该选区经过的每张表的所涉行(带该表真实表头)一起引用。
- **结构化标注卡**:元素标注显示标签/类名、定位与几何、语义与状态、data-* 属性、页面与捕获信息，评论区与「引用发送截图」开关在同一张卡内；区域与手绘只保留几何与评论。分区可折叠，关闭开关后发送内容不含截图。
- **连接器管理归 MCP 设置**:不设独立「集成」页或集成概念;MCP 连接器在设置 → MCP 服务器管理与启停,插件在能力中心安装（设置 → 扩展与诊断只巡检与诊断）。需要平台专属工具/面板的能力以 Cordis 插件发布并默认关闭,由用户按需启用。
- **粘性当轮提问**:向上滚动后,当前轮次的用户提问以单行玻璃胶囊钉在消息区顶部,点击回到该提问并释放底部跟随;提问行本身可见、滚到顶部或该轮由顾问开启时不显示。
- **MCP 设置可完成浏览器授权**:设置 → MCP 服务器列出已配置连接器的传输、地址与认证方式;OAuth 类显示「登录」,在系统浏览器完成授权后自动回到应用并刷新连接,不需要手工粘贴 token;Token 与 stdio 凭据仍由 `mcp.json`/子进程管理,页面不提供假输入框。
- **当前分支 PR**:信息卡在改动统计下显示当前分支关联的 PR 编号与状态(开放/草稿/已合并/已关闭),点击用系统浏览器打开;没有 PR 时不占位。
- **复制会话快捷键**:`Mod+Alt+C` 复制全部对话为 Markdown,`Mod+Alt+Shift+C` 只复制最终总结;输入框、文本域和可编辑区域内保持原生复制。
- **会话行以年龄读数（2026-11-24）**：侧栏行尾时间改成紧凑的最后活跃年龄——`刚刚`、`5m`、`12h`、`3d`、`2w`、`4mo`、`1y`（Kimi Code 对齐），不再对今天显示时钟时间、对更早的行显示月/日。阈值统一由 `compactAge`（`packages/client-core/src/lib/format.ts`）决定；`.gui-session-time` 是 `3.4em` 右对齐的 `tabular-nums` 固定槽，单位变化不会移动标题的截断位置。模块级 30s 时钟（`useSyncExternalStore`）让空闲行在两次 `session.tree` 刷新之间继续走时；行 tooltip 仍保留最后活跃与创建的完整时间戳。

## 分段控件与账户头像

- **三选换成真正的分段控件**(`settings-sections/git.tsx`):这行原本把 `自动 / 像素脸 / 首字母` 塞进三个 38px 见方的 `.gui-avatar-opt`——那是给图标按钮定的盒子(引导流程的个性化步骤仍在用),文字在里面竖排折行,「自动(GitHub → 像素)」被切成四段,三个选项读成一团色块。现在直接复用下方「更改视图」的 `Segmented`:等宽分段、单一滑块位移、方向键/Home/End 键盘路径,两行的控件宽度与位置因此对齐。标签压成 `自动 / 像素脸 / 首字母`,回退链(GitHub 照片 → 身份派生的像素脸 → 首字母)交给行描述,不再由一个被截断的按钮承担解释。
- **选项改为每次渲染构造**:`t()` 读的是当前语言,而模块级常量在 bundle 导入时就固化了文案——切换语言后控件仍显示旧语种。两个分段列表(更改视图、头像来源)都改成函数,渲染时现取。
- **分段控件可拖动(与阶梯同一手感)**:按下并移动超过几像素,拇指以分数索引跟随指针(拖动中关过渡,`gui-seg--dragging`),松手落到最近分段并只提交一次;无位移的按下仍是普通点击,捕获重定向的尾随 click 被吞掉不会二次触发。悬停预览、方向键/Home/End 与按压下沉保持不变。会话侧栏的「分组/项目」切换已换成这个控件(compact 变体):原手写胶囊连同自测拇指一并删除,只保留它独有的一件事——量宽驱动的图标化形变(仍由隐藏量宽副本决定,喂给 `iconOnly`)。侧栏同时删掉冗余的 ⌘K 搜索行(全局搜索归顶栏胶囊,会话搜索归页签行的放大镜)与底部页脚(实例席位在顶栏胶囊、账户在 AppRail,原页脚块在桌面壳里恒关、属死代码,连同其 props 一并删除)。
- **开关只有一个且可拖**:`Switch`(`@musepi/client-ui-settings-form`)是设置页里唯一的开关——此前各页手写的 `gui-toggle` 按钮(schema 设置、各插件页、输入区模式开关、引导流程)全部改为渲染它,类名(`gui-toggle`/`gui-toggle--sm`/knob)保持不变以兼容既有 CSS 与探针。拖动与阶梯同一模型:旋钮跟随指针分数位移,松手落在旋钮所在一侧,单击仍是切换,空格/回车不变;嵌在可点击行内的开关传 `stopPropagation`。深浅适配:旋钮保留两套配色通用的白底,但加一道主题墨发丝边,深色下黑色投影消失的问题由发丝边补足边缘定义;轨道底色两套配色都是 text-mix token。思考/刻度阶梯的 token 已逐项按对比度实测过(`gui-chat.css` 的 `--gui-slider-*` 注释含两套配色的实测比值),颜色无需调整。
- **阶梯只有一个家**：`useSliderDrag`/`SliderTrack`/`clampLadderValue` 与两个阶梯头都归 `@musepi/client-ui-settings-form`（`LadderSliderBase.tsx` = 共享数学+轨道+思考阶梯，对外导出 `ThinkingLadderSlider`；`LadderSlider.tsx` = 设置刻度阶梯，对外导出 `SettingsLadderSlider`）。桌面端那份逐字拷贝（`components/LadderSlider.tsx`）已删除，`agent-info-pane` 与其他消费方一样从包导入。
- **写本地存储要广播**:GitHub 头像地址只在 `github.authStatus` 返回时写进 `musepi-gui-user-avatar`,却从不发 `musepi-user-avatar-changed`;而聊天气泡是同步读该键、只在这个事件上重渲染。连接、禁用、注销账号后,已挂载的气泡继续挂旧头像,要等一次无关的重渲染才对上。现在写入前后比对,变化才广播(避免每次进设置页都惊动全部气泡)。
- **气泡侧的读取也要是状态**:`UserAvatar` 原先在渲染期直读 localStorage,失败闩锁只在挂载时复位——图片一旦 404,换账号后仍然停在兜底脸,直到重启。现在 URL 与模式一起进 state,在 `musepi-user-avatar-changed` 与 `storage` 上同步,键一变就清闩锁;存坏的模式值在读取时归一化成 `auto`,控件不再悬空在没有选中项的状态。

- **顶栏分组与单一外观入口（2026-11-15）**：宽屏顶栏用细线把面板按钮组与工具控件分开，图标目标收到 32px、字形 15px，841–1199px 之间收起模型/上下文元信息，并把主题分段、强调色、语言三个控件合并为一个调色板弹层。十二个同权重的控件原本像工具栏倾倒；分组后标题与会话状态先被读到。输入区模型名的上限从 108px 提到 168px，行内有空时不再截断 “Claude Haiku 4.5”。
- **角色名保持横排（2026-11-15）**：transcript 的 gutter 是 28–40px 的窄栏，中文昵称会在气泡边缘被折成竖排。名称现在单行并在放不下时省略（桌面 12px），完整值保留在格的 title 里。
- **代理栏有标题（2026-11-15）**：顶部新增粘性 `智能体 · N` 行；此前列表直接从窗口边缘开始，没有名称。

- **一对一会话去掉角色栏与真正的平板带（2026-11-16）**：会话只有两个具名参与者时，角色 gutter 输出空串并撤掉整列（`:has(> .tr-gutter:empty)`），助手正文从内容边缘开始而不是缩进 40px。600–839px 之间正文与输入区限制在 760px 阅读列，文件面板恢复两栏，toast 抬到底栏之上。鸿蒙原生 Tab 图标改为描边感的填充环（ArkUI 只给 fill 着色），设置从“录音圆环”改成三条滑杆。

## 智能体胶囊与账户入口

会话胶囊打开 Agent 标签页，并把头像形变为该页身份；账户入口承载设置、快捷键与远程访问。完整几何、交互与设计记录见 [Agent 身份 ADR](../adr/2026-11-21-agent-identity.md)。

### 头像岛的 pod 层

头像岛是载体，不只是身份药丸：岛下挂着**会话状态**的一层紧凑行，点开一行就在原地展开面板。目前的 pod 是「待批准」、会话待办清单和运行中的后台任务——后两者原先占着输入框上方的两个 dock，现在撤掉了，因为会话状态只有一个家。审批那行是**跳到**已停靠的决策卡，不是第二处决策面。

机制守则：同一时刻只开一个 pod，且由调用方（不是 pod）持有这个选择；deck 即使为空也保持挂载，所以第一个 pod 出现时是 0 → 其高度的弹簧形变而不是突然出现；展开/收起走共享弹簧的 `HeightMorph`——绝不用 CSS transition，也绝不出现第二个高度驱动；紧凑行是常驻 chrome，所以滚动容器预留 deck 的实测静高（`--gui-island-deck-h`，写在滚动容器叶子上），而展开的面板像任何浮层一样覆盖；Esc 或外部按压关闭；减少动态效果时直接落到终态。pod 只在有话说时存在，空闲会话不显示 deck。

## 会话未读与失败标记

- **两个标记，一个位置。** 普通未读行保留标题后的 6px accent 点（`.gui-session-row--unread .gui-session-title::after`）；未读且最近完成轮失败的行走另一条路：`SessionList` 撤掉未读类，改画 `.gui-session-failed`（共享 `.gui-dot .gui-dot-danger` 原语，8px、`--color-danger`），并带 `role="img"` 与「未读 · 最近一轮失败」的可访问名称。两个标记不共存——一个失败行同时画 accent 点和 danger 点，会让「未读」和「未读且失败」读成两种可叠加状态。移动端 `SessionsSheet` 用行首同一个 8px 槽位：`.ss-item-dot--unread` 取 `--accent`，`.ss-item-dot--failed` 取 `--err`（行首点几何不变，行不左右跳），状态名并入行按钮的名字。
- **失败来自阅读状态，不来自生命周期。** 危险点只在「未读 + 最近完成轮失败」时出现；`session.list` 的持久化生命周期状态可能描述更早一轮，不能用它推导失败标记。打开会话或显式已读后，两个点一起消失；之后成功的一轮也会清掉失败。
- **权威端是 daemon。** 记录（完成轮计数、已读游标、`lastFailed`、手动未读）由 `SessionReadStateService` 保存并持久化，因此桌面窗口、手机壳、重启后的 daemon 看到同一个答案。语义与 RPC 细节见 `docs/gui/context-and-session.md#会话阅读状态`；GUI 不再保存消息计数游标。
- **标记动作。** 侧栏右键菜单的 标记为已读/未读 发送 `sessionStatus.mark`，行立即更新、5 秒轮询再对账；「全部已读」发送 `sessionStatus.markAll` 并同时清掉两个本地集合，桌宠角标与欢迎页提醒面板消费同一集合。手机端打开行即发送已读，桌面点随之消失。

## 流式听写

听写预览在落稿前不进入文档，写入只作用于一个冻结区间；全局听写在 MusePi 内驱动当前输入框，在外部应用使用不抢焦点的 HUD。完整协议与设计记录见 [实时听写 ADR](../adr/2026-11-27-live-dictation.md)。


## 会话意图摘要

摘要是一套系统,而不是卡片的细节:轮次结束后由一趟带闸门的后台生成,按意图读一遍会话,存进一个能自证新鲜的 sidecar。悬浮卡的「概要」行读它,只有在没有摘要时才回落到最后一条回复。设计记录见[会话意图摘要 ADR](../adr/2026-11-29-session-intent-summaries.md)。
