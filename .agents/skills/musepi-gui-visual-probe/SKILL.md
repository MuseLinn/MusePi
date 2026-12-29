---
name: musepi-gui-visual-probe
description: 用真实样式表渲染 MusePi GUI 组件并返回截图、结构化测量、视频 (--mp4)、关键帧拼图 (--contact-sheet) 与动图 (--gif)，验证布局、层级、交互态与动效；改动 GUI 组件、修样式回归、或需要视觉证据时使用。
---

# MusePi GUI 视觉验证

把"改完看一眼"变成可复跑的证据：**真实样式表 + 真实组件 + 结构化测量 + 截图**，一次运行同时回答"长什么样"和"为什么是这样"。

工具在 `apps/desktop/scripts/gui-probe.ts`；示例场景在 `apps/desktop/scripts/gui-probe-scenarios/`。

## 什么时候用

- 改了 `apps/desktop/src/components/` 或 `packages/client-core/src/components/` 的组件
- 改了 `apps/desktop/src/styles/gui-*.css` 或 `packages/client-core/src/styles/`
- 用户报"视觉层级乱""动效不对""控件重复"
- 提交 GUI 改动前需要证据，而测试只断言 DOM 结构

不要在只改文案或纯逻辑时用：它启动一次 Chromium，比跑单测慢。

## 用法

```bash
# 跑一个场景文件，亮暗两套主题
bun apps/desktop/scripts/gui-probe.ts apps/desktop/scripts/gui-probe-scenarios/connection-locations.tsx

# 单主题、改宽度、减少动效、只输出 JSON
bun apps/desktop/scripts/gui-probe.ts <scene.tsx> --theme dark --width 560 --reduced-motion --json

# 仅跑指定场景（逗号分隔），减少调试等待
bun apps/desktop/scripts/gui-probe.ts <scene.tsx> --scenario plugins-inventory-mode,plugins-rich-detail-overview

# 设备预设 + 动效视频/关键帧拼图 + 紧凑清单（供 Agent 单次巡检）
bun apps/desktop/scripts/gui-probe.ts <scene.tsx> --theme dark --preset phone --mp4 --contact-sheet --agent-summary

# 失败时保留临时目录排查
MUSEPI_GUI_PROBE_KEEP=1 bun apps/desktop/scripts/gui-probe.ts <scene.tsx>
```

常用参数补充：

- `--scenario <a,b>`：仅运行场景文件中指定的场景名（逗号分隔），未知名称直接报错退出。
- `--preset <phone|foldable|tablet|desktop>`：同时设定视口默认宽高与指针/悬停仿真（`phone` 390×844 触控 + `hover: none`；`foldable` 940×820 `hover: none` + `pointer: coarse`；`tablet` 1024×768 `hover: none`；`desktop` 1280×860 精细指针）。显式 `--width` / `--height` 仍可覆盖预设宽高。场景对象本身也可声明 `preset`、`width`、`height` 作为默认值；优先级为 CLI 参数 > 场景 `width`/`height` > 场景 `preset` > 默认 900×1100。
- `--agent-summary`：在输出末尾打印紧凑 JSON 清单，列出全部产出路径（`png`、`mp4`、`gif`、`sheet`）、视口、耗时、通过/失败计数与失败断言；与 `--json` 同时使用时仅输出该清单。

Windows PowerShell 5.1 下多档宽度不要直接套用 bash `for` 语法（且不要使用 `&&` / `||`）：

```powershell
foreach ($w in 360, 390, 430) {
  bun apps/desktop/scripts/gui-probe.ts apps/desktop/scripts/gui-probe-scenarios/mobile-connect.tsx --width $w --out .tmp/gui-probe/w$w
}
```

输出每个主题一张 PNG（默认 `.tmp/gui-probe/`）加一段测量 JSON，失败项以 `✗` 标出并以非零码退出。`--reduced-motion` 会同时设置 `prefers-reduced-motion: reduce` 与 `html.gui-motion-off`，用于确认动画停转时静态配色与可读性仍保持完整（例如品牌色滑块保留渐变填充但停用扫光/星尘，平滑光标隐藏，`CSS.highlights` 清空）。

`--width` 是**全局**的：它同时决定 `#root` 的最大宽度和 `page.setViewport({ width: width + 60 })`。`--height` 同理（默认 1100）——手机的真实可用高度是 844 到 640 甚至更短，**固定 1100 会把「页脚被挤出视口」「底部栏没位置」这类问题全部藏起来**，短屏必须单独跑。所以"手机多档尺寸"要跑多次独立进程，并把 `--out` 分开，否则后一次会覆盖前一次的截图：

```bash
cd apps/desktop
for w in 360 390 430; do
  bun scripts/gui-probe.ts scripts/gui-probe-scenarios/mobile-connect.tsx --width $w --out .tmp/gui-probe/w$w
done
```

探针的 `stylesheetText()` 已自动拼接 `packages/client-core/src/styles/composer-editor.css`、`packages/client/ui-primitives/src/client/*.css` 以及 `packages/client/ui-*/{src/client,src/composer}/*.css`；新增独立 CSS 目录时必须同步加入探针，否则会测到未样式化的裸标签。

## 桌面光学、动效与高频视觉坑

除移动端外，桌面新组件（统计卡、滑块、编辑器、引导、流式文本）至少覆盖以下断言：

| 检查 | 写法 / 防护目标 |
| --- | --- |
| 分段控件防截断 | `Array.from(root.querySelectorAll(".gui-seg-item")).every(el => el.scrollWidth <= el.clientWidth + 1)` — 捕获 `30 天` 被挤成 `30 ...` |
| 品牌色不发浑 | 半透明能量层叠在暖金 `--color-accent` 上会让冷色（如蓝）混成橄榄色；覆盖底层 `.gui-slider-fill` 或只用能量变量控制光晕/星尘 |
| 减少动效双跑 | 正常态与 `--reduced-motion` 各跑一次；条件断言 `reduced ? caret.display === "none" : caret.width === "1.75px"`，并确认 `CSS.highlights` 桶大小归零 |
| 无多余重复控件 | 调色板/设置行检查是否同时渲染了两个同义色块或按钮（例如色块按钮旁边又并排放了一个原生 `<input type="color">`） |
| 像素渲染与无底影 | 停靠伙伴及子代理迷你宠物必须 `imageRendering === "pixelated"` 且 `boxShadow === "none"`（`docs/gui/companion.md` §7） |
| 流式高亮 API | 通过 `(CSS as unknown as { highlights?: Map<string, Set<Range>> }).highlights` 验证零 DOM 注入高亮注册成功 |

## 验证移动端界面
移动端与桌面端共用 `packages/client-core`，不是另一套实现，所以同一套探针直接可用。差别只在三处：

- **宽度**：`--width 360` 是最窄的真实机型（小屏安卓），390/430 覆盖主流 iPhone。先跑 360，它最先暴露挤压。
- **样式表**：手机外壳的样式在 `packages/client-core/src/components/shell/shell.css`，由 shell 入口单独引入；探针已把它拼进 `extra`。**`mobile.css` 与 `fold-posture.css` 也必须拼进去**——它们只被 `client-core/src/mobile.tsx` 引入，任何页面入口都不会带进来，漏掉时窄屏场景量的是桌面规则而照样全绿。这两个曾长期缺失：手机上头部按钮实测 40px、行内按钮 36px，全部低于触控门槛，却没有任何场景报红。新增手机端 sheet 时同样要加。**共享组件自带的 css（如 `packages/client/ui-primitives/src/client/SearchField.css`）是由组件文件 import 的，探针已整个目录拼进去**——漏掉时组件会渲染成裸标签（搜索框没有边框和圆角、放大镜压在输入框上方），看起来完全像布局 bug。断言里加一条「这个控件真的被样式化了」（`borderTopWidth > 0`）能立刻分辨。
- **触摸**：`--width < 600` 时探针会开启 `isMobile` + `hasTouch`，因为面板按 `pointer: coarse` 分支。这一点很要紧——在此之前窄屏跑的是「手机宽度的桌面窗口」，所有触摸规则（44px 触控高度等）一次都没被测到。断言里判断指针类型用 `matchMedia("(pointer: coarse)").matches`，别把 44px 写死成全局期望，否则桌面宽度的场景会红。
- **根节点类**：手机外壳不是组件 prop——`app.tsx` 按 `useMobileSurface()` 把 `sh-has-tabbar` 挂到 `<html>` 上，`shell.css` 里几乎所有手机规则都以它为前缀。场景不声明 `rootClasses: ["sh-has-tabbar"]` 时这些规则一条都不匹配，量到的是桌面排版；设置页就因此「全部通过」过一次，实际同页三个分段控件是三种尺寸。写手机场景时先问：我测的这条规则前缀是什么？
- **外壳差异**：`isNativeShell()` / `isHarmonyShell()` 在探针里恒为 false，所以「此设备无法显示本地通知」「立即扫描」这类**只有在 Capacitor/ArkWeb 外壳里才成立**的分支会走另一条路。截图里看到这些降级态是**预期**，不是缺陷；反之，如果某个功能只在外壳里存在，探针就证明不了它，必须在真机上另验。

推荐断言的几条（都对应真实缺陷，不是覆盖率）：

| 断言 | 防的是什么 |
| --- | --- |
| `noHorizontalOverflow` | 手机页面能横向拖动 = 先于一切就坏了 |
| 入口数量 ≥ 2 | 相机被拒的人仍要能配对；只剩一条路就是断头路 |
| 行高 ≥ 44 | 手指点的是行，不是链接 |
| 分区无空标题 | 一块没标题的控件区读起来就是没做完 |
| 首行在视口内 | 短屏（360×640）首屏看不到主操作 |

**横向溢出要对照视口，不能对照元素自身。** `el.scrollWidth <= el.clientWidth` 在元素比视口宽时仍然成立——一个写死 `width: 620px` 的容器在 360 宽的手机上会「没有溢出」，因为它在和自己比。正确写法是 `el.getBoundingClientRect().width <= window.innerWidth`。

**场景里写死容器宽度会让 `--width` 失效。** 一个固定 620px 的 fixture 在 `--width 390` 下量的仍是桌面排版，而它会通过——这条最隐蔽：看起来在测手机，实际一次都没测到。容器用 `width: 100%`，宽度交给 `--width`。改完要做一次**反向验证**：把宽度改回写死值，确认断言真的变红。

`portal` 到 `document.body` 的浮层（如 `SessionsSheet`）宽度由**视口**决定，包在一个 `width: 430` 的 div 里测不到——那种场景必须用 `--width` 控制，而不是外层盒子。

## 写一个场景

场景文件默认导出一个以名字为键的对象，每个值三项：

```tsx
import { t } from "@musepi/client-core";
import { MyPanel } from "../../src/components/MyPanel";
import { clickText, measure, mount, readBox } from "../gui-probe-helpers";

export default {
	"my-panel": {
		capture: ".my-panel",          // 截图裁到哪个元素；省略则整页
		preset: "desktop",             // 可选：phone | foldable | tablet | desktop
		width: 900,                    // 可选：默认宽度（CLI --width 可覆盖）
		height: 700,                   // 可选：默认高度（CLI --height 可覆盖）
		async render(root) {
			await mount(<MyPanel />, root);
			await clickText(root, "button", "展开");
		},
		async measure(body) {
			return {
				// elements 是断言的作用域：expect 里的键必须在这里出现
				elements: measure(body, { panel: ".my-panel", firstRow: ".my-row" }),
				rowCount: body.querySelectorAll(".my-row").length,
			};
		},
		expect: {
			// 精确值
			firstRow: { display: "flex", cursor: "pointer" },
			// 区间：布局缺陷是越界，钉死像素会因文案改动误报
			panel: { "box.h": { max: 460 } },
		},
	},
} satisfies Record<string, GuiScenario>;
```

`measure()` 拿到的 `body` 是**整个文档**——`DialogFrame` 的弹窗 portal 到 `document.body`，查挂载容器会什么都找不到。

## 方向与形态：横屏不是竖屏放大

竖屏和横屏坏的方向相反，一个场景覆盖不了两边：

- **竖屏**怕挤：内容比视口高时要能滚（滚动容器在 `.sh-tab-page`，不在 `.sh-mobile-settings`），点控要够大。
- **横屏**怕空：视口 904px 宽、371px 高时，只按竖屏思路写的一列内容只占 **36%** 宽度，人还要把一列内容滚过三分之一的高度。这不是「能看」，是浪费。

所以横屏场景必须量**宽度占比**，不能只量「没溢出」：

```ts
widthShare: pageBox.width / window.innerWidth   // 实测 36% 是缺陷，修后 65%
```

它也会暴露内边距叠加：`.sh-tab-page` 和 `.sh-mobile-settings` 各留 16px，竖屏是对的，横屏是双重留白。发现这类问题先查**同一方向有几层容器在加边距**。

**断言要按方向开关。** 同一个场景在竖屏视口下跑横屏契约，红了只说明问错了问题。用 `...isLandscapeWindow() ? {...} : {}` 让期望条件化，而不是让竖屏跑出一个「失败」。

**折叠形态同理，但触发条件不是宽度。** 鸿蒙把 `folded` / `expanded` / `half` / `dual` 写到 `data-harmony-fold` 上，四个形态的断言各自独立；`half` 的重点是「输入区落到下半屏」和「正文不贴着折痕」，用 `flex-direction: column` 与滚动容器的 `padding-bottom` 来验。写死一个数值会把正常基线（正文自带 24px 内边距）误判成 bug——先量基线，再量叠加。

## 触控密度：扫全部，别抽查

「这个按钮 48px」不是证据，「页面上所有可点元素都 ≥ 门槛」才是。写一个遍历 `button, [role='button'], [role='tab'], [role='switch'], a[href], input, select, textarea` 的函数，过滤掉零尺寸的，然后**在失败时列出类名**——只报一个数量，等于让下一个人重新找一遍。

一个例外必须显式编码：**分段控件里的每一格不是独立目标**，手指点在整条 48px 轨道上。所以 `.gui-seg-item` 用 40 的下限，轨道本身按 44 验。把例外写成命名的常量加注释，而不是悄悄放宽全局阈值。

**这条扫描必须做反向自检**：故意塞一个 36px 按钮，确认它真的被抓到。永远为绿的检查比没有检查更糟。

## 动效录制（--mp4 / --contact-sheet / --gif）

静态截图证明不了动效。场景可在类型上声明 `steps`，探针通过 CDP screencast 抓取整段交互帧与时间戳（留在 `gif-frames-<scenario>-<theme>/`），并按参数生成对应产物：

- `--mp4`：自动查找 `ffmpeg`（先查 `PATH`，再查 Windows WinGet 的 `Links\ffmpeg.exe` 与 `Packages\Gyan.FFmpeg*\**\bin\ffmpeg.exe`），编码 H.264 `.mp4`（`yuv420p`、`+faststart`、偶数尺寸）到 `outDir/<scenario>-<theme>.mp4`，可直接用 `read_file(..., VideoOptions)` 逐帧看动效；缺失 `ffmpeg` 时打印警告并优雅跳过。
- `--contact-sheet`：用 Pillow 均匀抽取 6–8 个关键帧并标注相对时间戳（`0ms`、`240ms`…），拼成单张 `outDir/<scenario>-<theme>-sheet.png` 供单次扫视；开启 `--mp4` 或 `--gif` 时默认启用，可用 `--no-contact-sheet` 关闭。
- `--gif`：用 Pillow 组装为 `outDir/<scenario>-<theme>.gif`。

```ts
steps: [
	{ waitMs: 500 },
	{ hover: '[data-preview-button="composer"]' },
	{
		movePath: [
			{ selector: ".gui-welcome-stats", fx: 0.15, fy: 0.2, waitMs: 180 },
			{ selector: ".gui-welcome-stats", fx: 0.85, fy: 0.35, waitMs: 220 },
		],
	},
	{ drag: ".gui-slider-track", dragDx: 80, dragDy: 0 },
	{ type: "hello?" },
	{ key: "ArrowLeft" },
	{ click: ".gui-menu-popup .gui-mode-chip" },
	{ waitMs: 600 },
],
```

```bash
bun apps/desktop/scripts/gui-probe.ts apps/desktop/scripts/gui-probe-scenarios/island-notice-stretch.tsx --theme dark --mp4 --contact-sheet --agent-summary
```

几条实测的坑（都已在实现里处理，改录制路径时别重蹈）：

- **必须用 screencast，不能用 `page.screenshot` 连拍**：本机无头 Chrome 的每次截图都会触发一次 window resize，浮层（如 `useFloatingMenu`）在 resize 时清掉定位直接消失——录到的全是「浮层一闪而过」。screencast 不 resize。
- **screencast 帧是 CSS 像素尺寸，不是设备像素**：哪怕设了 `deviceScaleFactor: 2`，帧宽仍是视口 CSS 宽。组装时裁剪缩放必须用 `frameWidth / viewportCssWidth` 实测比值，写死 ×2 会裁出界补黑边（录制 GIF「一大半是黑的」就是这条）。
- **组装走系统 `python3` / `python` + Pillow**（探针自动按 `python3 ?? python` 查找，不自带编码器）：Windows 可先用 `python -c "import PIL; print(PIL.__version__)"` 确认；找不到 Pillow 时保留帧目录并在输出里明说。组装脚本由探针生成在 workDir 的 `gif-assemble.py`，逻辑是裁剪→合并重复帧→抽稀到 ~10fps→`optimize=True`。
- **steps 在测量之后执行**：`expect` 断言的仍是静止态；PNG 截图则是 steps 结束后的终态。需要断言中间态时，在场景自己的 `render` 里用现成的点击助手先操作再测。
- **无头 screencast 只在页面请求帧时产帧；且 harness 定位错会让量测形变永远走释放分支**：无头 Chrome 只在输入事件或 `requestAnimationFrame` 时产帧——纯定时器驱动的状态切换（如通知过期）若其后没有 rAF/输入，连那一帧都不会被录到（整段只录到点击帧）。录这类序列时在 harness 里挂一个无害的 rAF ticker（对不可见元素做 1↔0.999 的 opacity 翻转）只负责催帧，CSS 过渡会随这些帧正常推进并录到中间值。另一个实测坑是量测口径：`useMorphWidth` 量的是元素 `width:auto` 时的 `offsetWidth`——harness 若把真实代码里的绝对定位元素改成流内 `relative`，`fit-content` 会在父宽内撑到 `max-width` 上限，两态量到同一个值，`before === measured` 恒真、永远走立即释放、看起来像"过渡没跑"。素养：harness 必须保留被测组件真实的定位上下文（该 absolute 就 absolute，包一层相对定位的容器即可），动画类断言先用页面内 rAF 采样轨迹证明过渡存在（见场景 `island-memory-notice-transition`），再谈录制。

## 交互态怎么验

`gui-probe-helpers` 提供 `focusAndRead(node)`，读 `:focus-visible` 的实际 outline。悬停与按下需要节点在页面上，可在 `render()` 里直接 `node.focus()` 后测量，或在 `measure()` 里读 `getComputedStyle` 的 `transition` 确认过渡存在。

契约是 **hover 加 `:focus-visible`**（不用 `:focus-within`），见 `docs/gui/design.md`。

## 已踩过的坑（工具内部已处理，不要再自己绕）

| 坑 | 现象 | 原因 |
| --- | --- | --- |
| `file://` 下 module 脚本不执行 | 无报错、无 console、阶段标记全空 | Chromium 静默拒绝；必须走 loopback HTTP |
| 内联 module 不执行 | 同上 | 紧挨 1.4MB 内联样式表时不可靠；boot 脚本必须是独立文件 |
| `window` 上的值读不到 | 树已渲染但 `evaluate` 得到 undefined | 模块作用域与 evaluate 观察的全局对象未必同一个；结果改走 DOM `dataset` |
| `bun build` 的 CSS 不可用 | 圆角 0px、表单无宽度 | bundle 只带部分样式；必须按应用顺序拼接真实样式表 |
| 主题设了没用 | 截图仍是另一主题 | 应用挂载时会覆写 `data-theme`；需在场景稳定后重设 |
| 标题白底白字 | 看着像样式坏了 | 裸页面 `html` 不继承颜色 |
| favicon 404 报失败 | 每次都有无关失败项 | 浏览器在问一个这页永远不回答的问题；工具已过滤 |

## 断言必须先被证伪一次

「测试全绿」证明的只是它没红，不证明它能红。写完全部断言后，**故意把实现改坏一次**，确认它真的变红；改回来再跑一遍。这不是形式主义，两次实测都因此找到了「有测试但没保护力」：

- 一条 `main` 不可导入的断言：把 `main` 加进可导入集合后仍然全绿。原因是布尔分支只认 `pinned`/`hidden`，`main` 会掉进字符串分支被丢掉——断言靠的是巧合，不是规则。修法是同时锁住「其余字段仍完好」。
- 头部按钮从 48px 改回 40px 后所有场景全绿：扫描场景只挂了设置页和标签栏，**头部从未被渲染过**，而那里正是手机的返回键和菜单键。修法是补一个真正挂载头部的场景，并断言「控件数量 ≥ N」，否则空容器也能通过。

三种常见的不具保护力的写法：

| 写法 | 为什么无效 | 改法 |
| --- | --- | --- |
| 断言某字段不存在 | 它可能因别的原因不存在 | 同时断言其余字段仍正确 |
| 断言「没有太小的控件」 | 没渲染任何控件时恒真 | 同时断言控件数量 |
| 只断言元素存在 | 零尺寸元素也算存在 | 断言几何量（宽高 ≥ 门槛） |

变异不必写进测试文件，它是一次性的手工动作：改坏、跑、看红、改回。真正要留在仓库里的是修好之后的断言。

## 断言尺度

- **用区间断高度、宽度**，不要钉死像素：文案换行会改变盒子。
- **断言"存在唯一"用计数**（`querySelectorAll(...).length`），不要靠 `expect(node).toBeNull()`——渲染树序列化会让失败耗时到像超时，仓库有 `scripts/check-dom-assertions.ts` 专门拦这个。
- **每个断言对应一个真实缺陷**，不要为了覆盖率堆属性。写注释说明"这条防的是什么"。

## 延伸参考（按需读取）

以下专项验证流程已拆分到 `references/`，仅在进入对应场景时读取：

| 场景 | 参考文档 |
| --- | --- |
| 起隔离真 daemon + 浏览器端到端配对、Android 真机/模拟器 `verify-mobile-android.mjs` / `smoke-mobile-android.mjs`、多轮改动回归 | [references/mobile-e2e-and-android.md](references/mobile-e2e-and-android.md) |
| 移动端重叠审计 `audit:mobile-overlap`、能耗/帧率采样、`viewport meta`、GPU 检测、滚动卡顿排查 | [references/mobile-overlap-and-perf.md](references/mobile-overlap-and-perf.md) |
| 鸿蒙（HarmonyOS）`devecocli` 验证、签名装包 `deploy-harmony.mjs`、CDP 截图排查 | [references/harmonyos.md](references/harmonyos.md) |

## 收尾

- 截图与测量是过程证据，默认写到 `.tmp/`，**不要提交**。
- 需要长期保留的场景放 `apps/desktop/scripts/gui-probe-scenarios/`，它和组件一起演进。
- 只用一次的场景放 `.tmp/`，用完删掉。
