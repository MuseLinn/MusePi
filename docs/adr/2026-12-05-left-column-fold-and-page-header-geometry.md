# ADR: The left column's fold transition and first-class page header geometry

- Status: accepted

## English

### 1. Fold transition: two independent root causes

Folding the left panel on a bot destination showed two things at once — the animation "did not run", and it landed off-target. They are two separate bugs on one path; fixing either alone is not enough.

**Cause A: the transition captured the wrong pane.** `toggleSidebar` picked "the first `.gui-pane-side` that is not `.gui-scheduled-slot` or `.gui-capability-slot`". Every pane stays mounted and the home pane is first, so `home` / `scheduled` / `capability` happened to resolve correctly while every **plugin** destination (`panelId: "bot"`) resolved the zero-width, hidden home pane. Measured with `data-docked-panel="bot"` and a 256px pane: the resolved node was not the contributed one, and its rect was **2×2 @ (20,20)** against the real panel's **256×548 @ (106,76)**. The clip was therefore computed in a coordinate space that does not exist.

Fix: `lib/sidebar-surface.ts` resolves the docked pane from `data-docked-panel` by slot class and returns null when it is not mounted, so the caller degrades to a plain state change rather than animating toward a guess. Seven unit tests pin it, including "a plugin destination must not resolve the home pane".

**Cause B: `::view-transition-group` was sized from the collapsed state.** `::view-transition-group(gui-sidebar-surface) { animation: none }` left the browser default: it sizes the group from the **new** state, and a fold's new state is a zero-width pane. The group collapsed to a 2×2 box in the window corner and the old snapshot was squeezed into it, so the panel vanished instead of folding into the button.

Fix: `morphSurfaceClip` publishes the measured rect as `--gui-vt-surface-*` in the same read that computes the clip, and the stylesheet pins the group to it. A folding transition publishes the pre-fold rect; expanding publishes the post-change rect from inside the update. The finish handler restores whatever was there, so rapid toggles keep the latest state.

Verified: the group now measures `256×548 @ (38,76)`, pixel-identical to the pre-fold panel, and a 4000ms slow-motion capture shows the panel growing out of and returning into the button rect.

### 2. Page headers: four destinations, four left edges

`WorkspacePageHeader` carried `padding: 14px 18px 10px` while each page root added its own inset again: the task center `18px 20px`, the board `12px 16px 16px`, the PR board an extra `px-4` on the body, the capability center an override at `14px 20px 8px`. The same title therefore sat at 38, 34, 18 and 20px — and the task center, with two stacked insets, was the worst of them.

Fix: exactly one owner. The header declares `--gui-page-inset` (20px); page roots add no side padding; every body region reads the same token. The task center's tab strip also needed two fixes: `display: inline-flex` (its icon and label were stacking into a tall circle) and an indent derived from the back button's real box (`26px + 2px border + 10px`) instead of a hand-counted 34 that landed 2px short of the title block.

Verified: three destinations' titles at `(121, 46)` at the same width, and the tab strip on the copy block's left edge.

### 3. Two false greens in the probe itself

The GUI probe measured unstyled markup and still passed, twice:

1. **Entry-level stylesheets were not concatenated.** `gui.css` is not the only source; `app.tsx` also imports `gui-taskcenter.css` directly. The probe only inlined `gui.css` imports, so the task center rendered as bare text while its expectation passed.
2. **Shared UI package stylesheets were not concatenated.** Components in `packages/client/ui-*` import their own sheets, so a scenario rendering one got the component without the CSS.

Both are now gathered explicitly (entry sheets by name, shared UI sheets by package scan). This explains "I changed the CSS and nothing happened" — the stylesheet was not in the measurement environment at all.

## 中文

### 1. 折叠转场：两个独立根因

在 bot 界面折叠左栏会同时看到两件事：动画「没生效」，以及落点偏移。它们是同一条路径上的两个独立缺陷，只修其中一个都不够。

**根因 A：转场取错了面板。** `toggleSidebar` 取「第一个不是 `.gui-scheduled-slot` / `.gui-capability-slot` 的 `.gui-pane-side`」。所有面板常驻挂载且 home 排在最前，于是 `home` / `scheduled` / `capability` 恰好取对，而每个**插件**目的地（`panelId: "bot"`）取到的都是零宽、隐藏的 home 面板。在 `data-docked-panel="bot"`、面板宽 256 的实测里：解析结果不是插件那条，量到的矩形是 **2×2 @ (20,20)**，真实面板是 **256×548 @ (106,76)**——clip 于是算在一个并不存在的坐标系里。

修法：`lib/sidebar-surface.ts` 按 `data-docked-panel` 与槽位 class 精确解析已停靠的面板，取不到就返回 null，调用方退化为直接切换状态而不是动画到一个猜测的位置。7 个单测锁定，含「插件目的地不得取到 home 面板」。

**根因 B：`::view-transition-group` 按折叠后的状态量尺寸。** `::view-transition-group(gui-sidebar-surface) { animation: none }` 走的是浏览器默认行为：用**新状态**给组框量尺寸，而折叠后的新状态是零宽面板。组框因此塌成窗口角落的 2×2，旧快照被压进那个框，面板于是「消失」而不是收进按钮。

修法：`morphSurfaceClip` 在算 clip 的同一次读取里把量到的矩形发布成 `--gui-vt-surface-*`，样式表把组框钉在它上面。折叠发布折叠前的矩形，展开在 update 内部发布变更后的矩形；结束时恢复原值，连点以最后状态为准。

验证：组框现在是 `256×548 @ (38,76)`，与折叠前面板逐像素一致；把时长拖到 4000ms 拍慢放，面板确实从按钮矩形里长出来、又收回按钮矩形。

### 2. 页头：四个目的地四种左缘

`WorkspacePageHeader` 自带 `padding: 14px 18px 10px`，而每个页面根容器又各加一层：任务中心 `18px 20px`、看板 `12px 16px 16px`、问题与 PR 正文再加 `px-4`、能力中心覆盖成 `14px 20px 8px`。同一个标题因此落在 38、34、18、20px 四个位置——任务中心叠了两层，最不协调。

修法：只留一个归属。页头声明 `--gui-page-inset`（20px）；页面根容器不加侧内距；每个正文区读同一个 token。任务中心的标签条另修两处：`display: inline-flex`（此前图标与文字竖排成一个高圆），以及按返回按钮真实盒子推出的缩进（`26px + 2px 边框 + 10px`），此前手数的 34 差 2px 对不上标题块。

验证：同宽下三个目的地的标题都在 `(121, 46)`，标签条落在标题文案块的左缘。

### 3. 探针自身的两处假绿

GUI 探针两次「测到未加样式的标记却判过」：

1. **入口级样式表没有拼进去。** `gui.css` 不是唯一来源，`app.tsx` 还直接 import `gui-taskcenter.css`。探针只内联 `gui.css` 的 import，于是任务中心渲染成裸文字而断言仍然通过。
2. **共享 UI 包的样式表没有拼进去。** `packages/client/ui-*` 的组件自己 import 样式表，场景渲染到它们时只有组件、没有 CSS。

现在两处都显式收集（入口样式按名、共享 UI 样式按包扫描）。这也解释了「改了 CSS 却看不出变化」——那份样式表根本不在测量环境里。
