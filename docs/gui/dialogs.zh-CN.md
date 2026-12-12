---
layout: default
title: 弹窗与浮层契约
status: living
summary: 基座与共享焦点、尺寸档位、修饰类、滚动容器、焦点与叠层、检查清单、尺寸形变、共享元素转场、浮层定位、动效阶梯、scrim、层级与材质。
scope:
  - apps/desktop/src/components
  - packages/client-core/src/components
  - apps/desktop/src/lib
  - apps/desktop/src/styles
lang: zh-CN
---

# 弹窗与浮层契约

[English](dialogs.md) | 中文

> 本文拥有每一个 Dialog、Panel、Popover、Sheet、Menu、Modal、Overlay：它怎么定尺寸、怎么滚动、怎么持有焦点、怎么认领键盘、怎么叠层、怎么运动。外壳的通用动效语言见 `docs/gui/design.md`；组件目录见 `docs/gui/components.md`。本文与代码不一致时以代码为准——这里记录的是实现真正在执行的那套约束。

## 基座与共享焦点

| 层 | 入口 | 何时用 |
| --- | --- | --- |
| 模态对话框 | `DialogFrame`；client-core 的危险/普通确认使用 `ConfirmDialog` | 需要用户先处理完才能继续的：设置、确认、快捷键说明 |
| 非模态浮层 | `ContextMenu` / `MenuPopup` / `AskPopover` | 锚定在元素上的菜单、气泡 |
| 内嵌面板 | 右栏 / 底部 dock 的既有容器（`gui-surface-tabpanel` 一族） | 与主内容并存的常驻区域 |

`DialogFrame` 已提供、**不得重复实现**的行为：

- **两阶段进出场**：首帧 opacity 0 且不带动画类，让磨砂背板先合成，避免「透明→玻璃」闪一下；随后 `--entered` 跑缩放淡入。`open` 翻 false 后组件保持挂载直到退场动画结束。
- **常驻挂载**：宿主必须无条件渲染并用 `open` 驱动。**不要条件挂载**（`{open && <DialogFrame/>}` 会丢掉退场动画）。
- **键盘归属**：只有共享栈顶弹窗处理 Escape；普通确认允许 Enter，危险确认禁止 Enter 提交。任何按键都不得漏给背后的 composer。
- **焦点**：共享 `useModalFocus` 在打开时移焦（第一个可聚焦元素，否则弹窗本身），关闭栈顶时归还可连接的 opener；Tab / Shift+Tab 仅在栈顶循环。
- **`label` 必填**：作为 `role="dialog"` 的可访问名称。

其他私有 modal、drawer、sheet 不强制改用 `DialogFrame`，但必须复用 `useModalFocus` / `isTopModal`，不得另写平行焦点栈。

## 尺寸档位

`.gui-dialog` 的默认值是 **600×420 的设置框**。它是基类，不是弹窗的默认尺寸——用它装一张两栏的快捷键表就是把内容挤爆。

| 档位 | 圆角 | 宽 × 高 | 用于 |
| --- | --- | --- | --- |
| 紧凑 | `--radius-xl` | `width: auto; max-width: 380px`，高 auto，22×24 内边距 | 确认框、输入框、更新决策卡（`.gui-dialog--confirm` / `--prompt`） |
| 标准 | `--radius-2xl` | `min(600px, 90vw)` × `min(420px, 80vh)` | 单列表单类设置面板 |
| 宽 | `--radius-2xl` | `min(1040px, 94vw)`，高 `auto` + `min-height: min(58vh, 620px)` | 多分组列表、需要滚动容器的参考面板（`.gui-dialog--shortcuts`），以及由内容定宽的：SaveImage 760px、命令面板 620px、连接向导、技能抽屉 480px |
| 高瘦表单 | `--radius-2xl` | `min(440px, 100vw − 48px)`，高 `auto` 上限 `min(960px, 100vh − 64px)`，内容内边距 `--gui-space-5/6/4` | 超过 420px 的单列身份/设置表单（bot 设置，`.gui-dialog--bot-settings`） |
| 全屏面板 | `--radius-2xl` | 上限 `min(88vh, 880px)` | 设置中心、扩展中心 |
| tour | `--radius-2xl` | 一个居中的浮面，四边各留 ≥80px 玻璃留白；每张卡自定阅读宽度——Onboarding `min(1000px, vw−160)` × `min(620px, vh−160)`、Announcement `min(680px, vw−160)` × `min(560px, vh−160)`、Reward `min(520px, vw−120)` × auto | Onboarding / Announcement / Reward |

**弹窗高度由内容撑开，不由固定值撑开。** 只在「内容可能超过视口」时才给 `min-height`，并同时加大行距去填满它——只给 `min-height` 会留下一块与内容无关的死空间。

**滚动区与内容区的间距必须大于组内间距。** 否则多个分组会读成一整串列表。

**表单弹窗间距已令牌化**：内边距/间距读 `--gui-space-*`（tokens.css，4px 步进；高瘦表单档为 space-5/6/4）。`.gui-dialog` 自身不带内边距——不声明的弹窗会贴着玻璃边。

### 确认框：标题只写动作，解释进正文

`confirm(message)` 的 `message` 是**标题**：一行说明这次操作会做什么（「撤回这一回合？」「删除 3 个会话？」）。需要解释后果、补充约束或引用原文时，把说明放进第三个参数的 `body`；正文按空行分段，正文区自带 `--ui-font-size-sm` 与 `--color-text-muted`。

- 不要把整段说明塞进标题：`.gui-dialog--confirm h3` 是 17px/600 的标题字阶，整段正文会被当成标题排版（用户报告：「撤回」弹窗读起来像一整块粗体正文）。
- 标题里已经引用过的原文不要在正文重复一遍。
- 正文过高时由 `.gui-dialog-body` 自己滚动（`max-height: min(46vh, 320px)`），弹窗不跟着长高，按钮始终可见。

## 修饰类必须写成 `.gui-dialog` + 修饰名

这是本文件最重要的一条，因为它的失败是静默的。

`gui.css` 的 `@import` 顺序是固定的：`gui-chrome.css` 在 `gui-composer.css` **之前**。而 `.gui-dialog` 定义在 `gui-composer.css`。同特异度下**后加载的样式表赢**，所以只写修饰类、且该修饰类所在文件比基类更早时，修饰类里的每一条声明都不生效。

```css
/* 错：这条规则可能从未生效，且没有任何报错 */
.gui-dialog--shortcuts {
  width: min(1040px, 94vw);
}

/* 对：靠特异度取胜，不依赖 import 顺序 */
.gui-dialog.gui-dialog--shortcuts {
  width: min(1040px, 94vw);
}
```

**规则：新增修饰类一律写成 `.gui-dialog.<修饰名>`。** 已在 `gui-composer.css` 内、且位置在 `.gui-dialog` 之后的修饰类（`--confirm` / `--prompt` / `--pending` / `--entered` / `--closing`）是历史遗留的例外，不要模仿。

配套检查：`bun run check:tools` 的 `css-structure` 门禁只管括号平衡，**不管遮蔽**。遮蔽靠这条约定 + review。

## 滚动容器：两侧羽化，且只羽化被遮住的一侧

可滚动列表硬裁在圆角边框上，看起来像渲染故障。

- 滚动容器必须有 `min-height: 0` 和 `overflow-y: auto`，并且在 flex 链上拿到剩余空间（`flex: 1 1 auto`）。
- **弹窗的主动作在滚动区之外。** 内容可能超过 `max-height` 的弹窗由三段组成：固定标题、唯一滚动容器、承载当前状态唯一决定性动作的底栏。按钮留在滚动内容末尾，等于在小窗口里把它藏起来。
- **`DialogFrame` 的 `.gui-dialog-morph` 默认是块级。** 块级包装会让正文的 `flex: 1 1 auto` 静默失效，内容随 `max-height` 被裁掉而不是滚动；需要滚动的弹窗必须自己把这一层续成 flex 列（`display: flex; flex-direction: column; min-height: 0; overflow: hidden`），再让滚动容器声明 `flex: 1 1 auto; min-height: 0`。参照 `.gui-collab-dialog`。
- **不要写固定 `mask` 羽化。** 内容装得下时固定 mask 会把首行和末行也淡化，那是错的。正确做法是由组件按实时滚动位置设 `data-scrolled-top` / `data-scrolled-bottom`，CSS 只对被遮住的一侧加渐变。
- 参照实现：`.gui-shortcuts-grid` + `ShortcutsDialog` 的 `measure()`。
- **不要用 `gap-N` 之类的 Tailwind 工具类表达栏间距。** 生成产物 `tailwind.out.css` 是 content-scan 的，只含被扫到的工具类；任意写一个 `gap-8` 不会报错也不会生效。间距写进自有 CSS 规则。

## 焦点与叠层

- **嵌套 modal 允许共存。** `useModalFocus` 按激活顺序压栈；只有 `isTopModal` 命中的栈顶处理 Tab / Shift+Tab 和 Escape，底层保持打开但不响应这些键。
- 关闭栈顶时，若 opener 仍连接则归还焦点；opener 已断开则不抛错、不强行选新焦点。关闭底层或任意组件卸载都不得从剩余栈顶抢焦点。
- `CommandPalette` 保留自己的输入焦点、方向键导航和 Escape 处理，不属于共享栈；不要假设所有带 `role="dialog"` 的元素都自动入栈。
- 浮层里的可聚焦元素必须能被 Tab 走通；不可聚焦的装饰元素标 `aria-hidden`。
- 任何 `Enter` 有歧义的场景（发送消息 / 提交表单），在浮层里显式声明归属，不要指望浏览器默认。普通确认允许 Enter；`destructive: true` 禁止 Enter 提交，Promise confirm 初始聚焦 Cancel，Escape 仅由栈顶认领。

## 新增弹窗的检查清单

写完一个浮层，逐条核对：

- [ ] `DialogFrame` 无条件挂载并用 `open` 驱动；私有宿主保留既有挂载契约，但焦点必须接入共享栈
- [ ] 传了 `label`
- [ ] 尺寸取自上面档位表之一；修饰类写成 `.gui-dialog.<名>`
- [ ] 修饰类所在文件的 `@import` 顺序已确认（`gui-composer.css` 之前 = 必须复合选择器）
- [ ] 可滚动的话：滚动容器加了 `min-height: 0` + `flex`，羽化按滚动位置开关
- [ ] 没有依赖未在生成产物里的 Tailwind 工具类
- [ ] 内容量 > 组内间距
- [ ] 只有栈顶处理 Escape 与 Tab，关闭后归还可连接的 opener；危险确认不允许 Enter 提交
- [ ] L2/L3 材质取自六类选择表，motion-off/reduced-motion 同时关闭入场和出场
- [ ] `bun run --cwd=apps/desktop check` 与该包的测试通过

## 尺寸形变

`DialogFrame` 接受可选的 `morphKey`。当它变化时（步骤切换、面板展开、等待态变为结果），弹窗高度走共享 spring（`HeightMorph`，0.32s、按距离限幅的过冲）而不是突跳；固定高度的弹窗不要传。

- `morphKey` 必须命名一个内容身份（步骤、条目 id + 展开项），不要传每次渲染都变的随机值。
- 形变期间内容被裁剪，由 `HeightMorph` 在收敛后释放；弹窗内部不要再写第二套高度动画。
- reduced motion 下仍然改变高度，但不产生位移。

### 共享元素转场（一镜到底）

有可见触发者的弹窗走浏览器的 View Transitions：触发元素在旧快照里被赋予 `view-transition-name`，目标弹窗的类名携带同名（`connector-surface` / `connector-import` / `device-signin`）。浏览器把两个矩形匹配成一组，同时做位置与尺寸过渡，并交叉淡化内容；两侧快照各按自身尺寸绘制，所以任何一边都不会被拉伸。曲线取鸿蒙的 friction 曲线 `cubic-bezier(0.2, 0, 0.2, 1)`、280ms：起步和落位都有重量，不用采样 spring 的线性尾部。运动编排上出场快、进场稍晚：旧快照 120ms 加速淡出，新快照 180ms 减速淡入并延后 32ms，两者不会叠在一起。

- 触发处调用 `apps/desktop/src/lib/view-transition.ts` 的 `morphSurfaceFrom(element, name, update)`；它在更新后清掉触发元素的临时名字，并先把仍占用同名 `view-transition-name` 的退场弹窗让名——旧状态里出现两个同名元素时，浏览器会忽略这组转场并退回普通淡入。
- 目标名字由弹窗类名提供，不要在调用处再写内联名字。
- 过渡期间 `<html>` 带 `gui-view-transition`：弹窗的首帧透明与入场动画在这段时间关闭，避免与浏览器的几何动画叠加。
- 由转场打开的弹窗在整轮打开周期里不播放入场动画（`gui-dialog--static`）：否则转场结束、标记类移除时，入场动画会从头再播一次，读作闪烁。
- 关闭用 `morphSurfaceBack(from, trigger, name, update)`：旧快照里的表面交出名字，目标元素在更新里接过，浏览器反向匹配两个矩形；目标元素已不存在时回退为既有 exit。
- 已接入：连接器卡片 ↔ 详情弹窗、导入按钮 ↔ 导入弹窗、设备码、插件市场卡片 ↔ 详情弹窗（双向）、插件市场合集卡片 ↔ 合集 sheet（双向；sheet portal 到 body——就地渲染的 `fixed` sheet 会被能力中心 pane 入场动画填充的 transform 与玻璃页卡困在滚动体里，覆盖的是滚动高度而不是视口、并随列表滚动，开着时由它自己接管 Escape/焦点/滚轮，上层确认弹窗打开时 Escape 让给它）、技能卡片 → 详情抽屉头部（展开）、看板卡片 ↔ 聚焦卡片（双向）、自定义供应商卡片 ↔ 供应商弹窗（双向；编辑先同步 seed 列表行再后台刷新）、获取模型按钮 ↔ 候选模型弹窗。
- 不支持该 API、关闭动效或 reduced motion 时回退为普通更新，弹窗走既有入场。
- 没有触发者的弹窗（命令面板、启动即弹、跨页面唤起）不参与，保留默认入场。
- 关闭仍走既有 exit 动效；触发元素在关闭时已不存在不影响结果。

## 浮层定位

**单入口铁律**：所有 popup 浮层（菜单、下拉、右键菜单、取色器、附件菜单）一律走 `components/Pop.tsx` → `lib/use-floating-menu.tsx`（唯一实现：portal 到 React 根、全局互斥、`gui-menu-in/out` 动画）。**禁止手写 `position: fixed/absolute` 的 popup 浮层。** openchamber 用 `@base-ui/react`（内部是 floating-ui popper 引擎）；本项目手写同一套语义，不引入该依赖。

- **碰撞语义（flip + shift）**：垂直方向在锚点下方放不下（或上方空间更多）时向上翻；水平方向在左右溢出时整体位移进视口（夹到 `[8, innerWidth − menuW − 8]`，shift 永不翻转）——右对齐菜单把右边缘钉在锚点右边缘，并在空间紧张时向右挪，而不是被窗口边缘裁断。
- **两阶段测量**：首次打开时菜单尚未挂载，先按 260×300 估算位置，再在挂载帧上重测一次 `offsetWidth/Height` 精确重定位（`measuredRef` 防循环）；因此右对齐菜单仍能精准落在锚点上。
- **垂直翻转要算高度**：`flipUpForBottomOverflow = r.bottom + 6 + menuH > innerHeight − 8`——挂在低锚点下方的超高菜单同样上翻；绝不允许底部溢出。
- **常驻浮卡（不是 popup）**：btw 提问卡、角标卡这类固定角落卡必须自己夹进视口（`maxWidth: calc(100vw − 48px)` + `max-height: min(60vh,520px)` + 正文滚动）；无边界裸 fixed 禁止。
- **键盘**：浮卡/菜单必须兑现自己的 Esc 承诺（btw 卡的「Esc 关闭」提示 ↔ onKeyDown Escape）；提示与行为不得分叉。
- **四条必须**——每个浮层合并前必须同时满足：
  1. **可关闭**：外部点击与 Escape 都能关，且 Escape 必须 `preventDefault` 认领这个键（未认领的 Escape 会漏进窗口级的裸 Esc 绑定，打断正在跑的回合）。
  2. **适配视口**：flip/shift/max-height 夹取——绝不出窗，永远内部滚动而不是截断。
  3. **不被裁切**：逃出每一个 `overflow` / `transform` / `backdrop-filter` 祖先（即 portal），且不被相邻元素盖住。
  4. **滚轮归属**：浮层拥有滚轮。指针下的滚动容器原生滚动并在两端停住，绝不转发给背景；指针落在浮层不滚动的装饰区（搜索框、表头行、padding）时驱动浮层内第一个可滚动容器；没有可滚动容器的浮层吞掉滚轮，只有声明了 `blockPage: false` 的文档型浮层（引用卡）才继续转发。浮层自己的滚动容器声明 `overscroll-behavior: contain`。
- **「被裁切」是这个组件家族最主要的失败模式，而且它不是样式写错**：`.gui-right-rail` 是一张 44px 的卡，带 `overflow: hidden`（圆角卡必须裁切，否则子元素溢出它的角），于是任何画在里面的 `position: absolute` 浮层会被整块裁掉。成因不是某个组件「属性写错」，而是**裁切容器 + 绝对定位子元素**这个组合本身，它根本不该存在。三条硬规则：
  - **浮层外壳（`.gui-menu-popup`）拥有位置**（`position/top/right/z-index/animation`）；**内容类只管内部布局**（`display/gap/min-width/padding`）。外壳的内联 `position: fixed` 才是把浮层提出裁切树的那一步。同族先例：`.gui-context-menu`、`.gui-select-menu`。
  - **贴窗口边缘的触发点必须朝它有的空间展开。** 右缘 rail 的浮层用 `side: "left"`（`useFloatingMenu`）向左飞出。向下展开会被视口 shift 夹成一条缝——这是与裁切相互独立的第二个缺陷：只修 portal 依然不可用。
  - **飞出菜单自己的菜单卡不是它的可用空间。** `side: "right"` 以拥有该行的卡（`flyoutAnchor`）为测量基准，绝不是行，也绝不是卡的 `overflow`。卡为圆角而裁切，但它是一个 portalled 浮层：把它当可用空间，会让每个二级菜单被夹回打开它的那个菜单上（二级菜单遮挡一级菜单），而以行为锚点则止步于卡的内边距。读卡的**布局盒**，不要读 `getBoundingClientRect()`——入场关键帧会缩放它，rect 回答的是动画中间态（188px 读成 180.48px），而且之后不会重测。右侧没空间时翻到卡的左侧；只有窗口窄到两侧都放不下，才允许浮出菜单盖住父级。
- **手写规则的调研与范围**：[ADR 2026-11-29](../adr/2026-11-29-floating-layer-positioning.md) 记录了参考调研、为什么定位要手写复现 floating-ui 的 flip/shift/clamp、为什么拖拽排序改用 `@dnd-kit`，以及为什么没有任何调用点带 `portal` 标志。

## 弹窗动效与样式

### 浮层选择：六类表面

每个浮层都是六类之一，类型决定它的材质与动效。发明第七类，或为已有类型重新推导一套材质，都是禁止的。

| 类型 | 层 | 材质 | 成员 |
| --- | --- | --- | --- |
| 模态对话框 | z-3000 | L3 玻璃（`--glass-bg-strong` + 双缘 + 阴影） | 所有 `DialogFrame` 模态、`TaskModal` |
| 命令面板 | z-4000 | L3 玻璃，必须压过所有模态 | `CommandPalette` |
| 系统级阻断 | z-9999 | 不透明遮罩 | `GlobalPauseOverlay`、未来的强制更新层 |
| Tour / 引导 | z-200，卡 z-210 | L2 玻璃 + 重 scrim | 引导家族、tour、reward |
| 非模态浮层 | z-900 | L2 玻璃 | `UpdateToast`、`ContextMenu`、`Pop` |
| 内容内浮层 | ≤120 | 历史遗留，正被并入 | 旧式容器内浮层 |

### 出入场动效阶梯

表面的入场与出场取自共享阶梯；新浮层挑一级，而不是自己写一套关键帧。入场用 `--ease-appear-snappy`、出场用 `--ease-dismiss`，配 `--duration-calm` / `--duration-settle`。两阶段规则对它们全部适用：先以 opacity 0 的无动画类落地，下一帧再翻到 `--entered`。

### scrim 规范（只有两档）

只有两种 scrim，不得另发明：标准模态 scrim，与更重的 tour scrim。scrim 永远从 48px 顶栏之下开始，点击它恢复被它盖住的内容。模态内部的固定浮层（浮动滚动条、tooltip）层级要**低于** scrim，否则会读成面板内容。

### z-index 层级表

| 层 | z | 内容 |
| --- | --- | --- |
| 内容内浮层 | ≤120 | 旧式容器内浮层（当前无成员） |
| Tour / 系统浮层 | 200 / 卡 210 | 引导家族、GlobalPause 卡（GlobalPause 背板 9999，见下） |
| 非模态浮层 | 900 | UpdateToast |
| 模态对话框 | **3000** | 所有 DialogFrame 模态、TaskModal（从 120 迁入） |
| 命令面板 | **4000** | CommandPalette——必须压过所有模态，因为它可以从模态内部唤起 |
| 系统级阻断 | **9999** | GlobalPauseOverlay（以及未来的强制更新层） |

新的类弹窗组件**只**落在 3000/4000/9999 三档；120/200/210/900 是旧档位——碰到该组件时一并并入。常设例外：引导家族保持 200，好让它内部的 portal 浮层（卡 210）仍能逃出背板——规则记录在 `gui-widgets.css` 对应处。

### 键盘契约

1. **只有共享栈顶模态拥有键盘**：Escape 在 `document` 的**捕获阶段**认领；下层嵌套模态保持打开但不处理 Tab 或 Escape。
2. **焦点进出**：打开时移到第一个可聚焦元素（prompt 弹窗聚焦输入框，危险确认聚焦 Cancel）；关闭栈顶时归还仍连接的 opener，而关闭下层永不抢焦点。
3. **普通确认：Enter = 确认，Escape = 取消**；prompt 输入框：Enter 提交。**危险确认绝不用 Enter 提交**——Cancel 持有初始焦点，必须显式点确认按钮；Escape 仍在栈顶取消。
4. **强制/系统级浮层吞掉 Escape**：GlobalPause 的 Escape = 恢复（语义上是关闭）；未来的强制更新层忽略 Escape 且必须吞掉按住不放的 Enter/Space。
5. **`DialogFrame` 保持挂载、由 `open` 驱动**；prompt/confirm 的关闭把 Promise 的 resolve 推迟到 180ms 退场结束之后。

### 材质与降级

对话框、TaskModal、命令面板与确认卡都是 **L3 浮层**：平色 `--glass-bg-strong` 底 + 描边 + 完整上下双缘 + `--glass-shadow`（不再叠对角渐变洗层——平底 + 边缘光带即材质本身）。玻璃归容器；卡内内容保持纸质手感。降低透明度时保留实心表面与双缘；减弱动效时入场与出场都变成即时。

厚度跟随玻璃阶梯（见 `components.md` 的 Glass pane 节）：对话框落在 **thick** 档（`--glass-blur-thick`，14px），悬浮菜单/弹出层在 **regular** 档（8px）——从对话框里打开的菜单会比身后的模态更轻。危险确认带 `.gui-dialog--danger`：危险色以 pane 修饰的份额混进填充与边框，警告写在材质里，不只写在按钮文案上。

## 与其他文档的关系

- `docs/gui/design.md` 拥有外壳的动效与材质语言；本文件拥有浮层的执行约束。冲突时以**本文件**为准，因为它记录的是实现真正在执行的东西。
- `docs/gui/implementation.md` 记录 UI 改动的验证流程。
