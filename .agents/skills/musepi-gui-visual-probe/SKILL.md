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
rtk bun apps/desktop/scripts/gui-probe.ts apps/desktop/scripts/gui-probe-scenarios/connection-locations.tsx

# 单主题、改宽度、减少动效、只输出 JSON
rtk bun apps/desktop/scripts/gui-probe.ts <scene.tsx> --theme dark --width 560 --reduced-motion --json

# 设备预设 + 动效视频/关键帧拼图 + 紧凑清单（供 Agent 单次巡检）
rtk bun apps/desktop/scripts/gui-probe.ts <scene.tsx> --theme dark --preset phone --mp4 --contact-sheet --agent-summary

# 失败时保留临时目录排查
MUSEPI_GUI_PROBE_KEEP=1 rtk bun apps/desktop/scripts/gui-probe.ts <scene.tsx>
```

常用参数补充：

- `--preset <phone|foldable|tablet|desktop>`：同时设定视口默认宽高与指针/悬停仿真（`phone` 390×844 触控 + `hover: none`；`foldable` 940×820 `hover: none` + `pointer: coarse`；`tablet` 1024×768 `hover: none`；`desktop` 1280×860 精细指针）。显式 `--width` / `--height` 仍可覆盖预设宽高。
- `--agent-summary`：在输出末尾打印紧凑 JSON 清单，列出全部产出路径（`png`、`mp4`、`gif`、`sheet`）、通过/失败计数与失败断言；与 `--json` 同时使用时仅输出该清单。

Windows PowerShell 5.1 下多档宽度不要直接套用 bash `for` 语法（且不要使用 `&&` / `||`）：

```powershell
foreach ($w in 360, 390, 430) {
  rtk bun apps/desktop/scripts/gui-probe.ts apps/desktop/scripts/gui-probe-scenarios/mobile-connect.tsx --width $w --out .tmp/gui-probe/w$w
}
```

输出每个主题一张 PNG（默认 `.tmp/gui-probe/`）加一段测量 JSON，失败项以 `✗` 标出并以非零码退出。`--reduced-motion` 会同时设置 `prefers-reduced-motion: reduce` 与 `html.gui-motion-off`，用于确认动画停转时静态配色与可读性仍保持完整（例如品牌色滑块保留渐变填充但停用扫光/星尘，平滑光标隐藏，`CSS.highlights` 清空）。

`--width` 是**全局**的：它同时决定 `#root` 的最大宽度和 `page.setViewport({ width: width + 60 })`。`--height` 同理（默认 1100）——手机的真实可用高度是 844 到 640 甚至更短，**固定 1100 会把「页脚被挤出视口」「底部栏没位置」这类问题全部藏起来**，短屏必须单独跑。所以"手机多档尺寸"要跑多次独立进程，并把 `--out` 分开，否则后一次会覆盖前一次的截图：

```bash
cd apps/desktop
for w in 360 390 430; do
  rtk bun scripts/gui-probe.ts scripts/gui-probe-scenarios/mobile-connect.tsx --width $w --out .tmp/gui-probe/w$w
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
rtk bun apps/desktop/scripts/gui-probe.ts apps/desktop/scripts/gui-probe-scenarios/island-notice-stretch.tsx --theme dark --mp4 --contact-sheet --agent-summary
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

## 端到端验证：起真 daemon，用真浏览器
探针只证明"给定 props 时长什么样"。配对、连接、会话这些链路必须跑真 daemon——而且**必须开一条真窗口以外也要检查的断言**，否则很容易写出假通过。

```bash
# 1. 隔离 daemon（永远不要用用户的）：两个 env 都要设
PI_CODING_AGENT_DIR=$PWD/.tmp/e2e/agent \
MUSEPI_DAEMON_DIR=$PWD/.tmp/e2e/daemon \
  bun packages/coding-agent/src/musepi.ts serve --port 8399

# 2. 驱动真浏览器
bun apps/desktop/scripts/verify-mobile-pair.mjs --daemon-port 8399
```

**三条硬教训**（每条都曾让脚本"通过"但功能是坏的）：

| 假通过 | 真相 | 怎么防 |
| --- | --- | --- |
| 断言"连接页消失" | 页面空白，卡片先卸载 | 同时断言外壳存在 **且** `body.innerText` 非空 |
| 断言"有 tab bar 就算连上" | tab bar 在连接页本来就在 | 断言状态点 `.sh-dot-workspace/-live` |
| 只断言请求没报错 | 9 MB 脚本被截断，页面全白 | 断言 `#root` 有子节点 + 截图里能读到内容 |

**安全上下文是硬条件**：`crypto.subtle` 只在 https/localhost 存在。用 `http://` 打开 App 再连 `wss://` 链接，客户端会静默降级成明文封装，然后永远停在"正在重连…"——看起来像网络问题，其实是测试环境错了。手机的包本来就来自 relay 的 TLS 页，所以真实验证也要用那个源（`https://<lan-ip>:7655/mobile.html`）。

**输入控件**：触摸仿真下 Ctrl+A 之类组合键不可靠；`element.value = x` 对 React 受控输入无效，要 `Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value").set` 再派发 `input` 事件。

## 真机 / 模拟器：`verify-mobile-android.mjs`

上面所有场景跑的都是桌面浏览器套着手机视口。要验证真正的 Android WebView，用 `apps/desktop/scripts/verify-mobile-android.mjs`——它通过 adb 启动已安装的 APK，等画面稳定，读回截图与 WebView 自己的 console。

```bash
"$ANDROID_HOME/emulator/emulator" -avd MusePi-Mobile-Test -no-boot-anim -gpu swiftshader_indirect &
adb wait-for-device
cd apps/mobile && bun run build:android:debug
bun apps/desktop/scripts/verify-mobile-android.mjs
```

三条踩过的坑：

| 坑 | 现象 | 处理 |
| --- | --- | --- |
| Git Bash 路径转换 | `adb shell cat /sdcard/x` 报 `C:/Program: No such file`，dump 落到主机 | `MSYS_NO_PATHCONV=1`，或改走 `exec-out` |
| 冷启动截图是白屏 | 首帧还停在 splash，**DOM 断言全绿但画面全白** | 连拍直到字节不再变化，并断言画面不是单一颜色 |
| dump 早于渲染 | 刚 resume 时 dump 只有 2.6KB 空节点 | 轮询 dump，直到出现文字（最多 ~18s） |

**截图里"发虚"或"颜色不对"先别改代码，放大原图再判断。** 整图缩小到 1000px 时的重采样会让某一行字看起来模糊，放大到原始像素后完全正常——本会话因此误报过一次「字重跳变」，实际只有一种字重。放大取证的写法：`ReadMediaFile` 带 `region`（原始像素坐标）。

**每一个 devtools 读取都必须有超时。** 设备端会在两种情况下接受 socket 但永不回复：系统权限对话框盖住页面之后，以及 WebView 重载之后。此时手写的 `await new Promise(r => socket.onopen = r)` 会永久挂起——设备看起来完全健康（我遇到的是一次停了十分钟、零输出，而 App 其实在前台正常渲染）。收敛成一个 `evaluateInPage(expr, timeoutMs)`，超时返回 `null`，调用点按 `null` 处理。

**`pm clear` 会重置通知权限。** App 首次连上宿主时弹 `GrantPermissionsActivity`——一个系统 Activity 盖住整屏，此后所有点击都落在权限弹窗上，脚本静默卡死。启动前先 `adb shell pm grant <pkg> android.permission.POST_NOTIFICATIONS`。

**点击 WebView 里的元素：走 DOM，别用 `uiautomator`，也别写死像素。**

- `uiautomator dump` **不进入 WebView**：它能读到页面的文字，但节点没有可点的 bounds，按标签找坐标会返回空，于是"点击"根本没发生，而检查却继续往下跑。
- 写死设备像素会在多一行时整体错位：连接页每保存一台电脑就多一行，`tap(540, 1400)` 于是落在 Pair 按钮下方，点空了。这条正是设备套件时好时坏的真凶。
- 正确做法：连 WebView devtools，读元素的 `getBoundingClientRect()`，再按 `设备宽 / innerWidth` 缩放。底部 tab 用 `nav button` 精确匹配（页面上还有 "Connect another computer" 这种含同样字样的标题）。

```js
const scale = Number(wmSize[1]) / box.vw;
adb("shell", "input", "tap", String(Math.round(box.x * scale)), String(Math.round(box.y * scale)));
```

**logcat 不要 `-c` 后立刻 start。** 缓冲区是全进程共享的，清空与启动竞争会让健康的启动读到 0 行。改为记录启动时刻，只统计之后的行。

**设备脚本的稳定性：一次通过不算数。** `verify-mobile-android.mjs` 的带 `--daemon-port` 套件会在 22/22 和 20/22 之间摆动，同一条基线在连续运行里也时好时坏——**每一项检查都依赖前一项留下的 App 状态**（深链把它切到已连接、`pm clear` 重置、飞行模式重载 WebView）。看到一次绿就当成证据，是本会话最大的方法论错误。要修这条，正确做法是每项检查前显式重置到已知状态并等待可见证据（连接页出现、状态点为 workspace），而不是继续调 `sleep` 的秒数——固定时长在负载变化的模拟器上永远靠运气。

判定门槛用「不同字节数」不能太严：一张正常深色截图的 PNG 头可能只有 256 个不同字节值，所以阈值设 24 左右即可，配合上面的「连续两帧相同才截图」才不会误判。

**更强的一层证据：连进 WebView 的 devtools。** debug 包会开放 `@webview_devtools_remote_<pid>`，转发后就能直接查 DOM、算几何、注入样式做对照，比截图可靠得多：

```bash
PID=$(adb shell pidof com.musepi.mobile)
adb forward tcp:9222 localabstract:webview_devtools_remote_$PID
curl -s http://127.0.0.1:9222/json    # 拿 webSocketDebuggerUrl
```

用它量出过截图看不出来的问题：键盘弹起时底部栏停在 820–881，而键盘从 623 开始——截图里它只是"不见了"，devtools 里能证明它仍在 DOM 中、只是被盖住。判断「有没有被劫持/有没有让位」这类问题，一律走这条路。

**返回键的断言要成对**：「某层被关掉」和「之后仍能退出」缺一不可——只验前者，一个永远返回 `true` 的处理器也能通过。

**跑一整轮：`--expect-reply "…"`。** 光证明「帧发出去了」不等于「回合跑完了」——要断言模型自己的话出现在转录里。前提是测试 daemon 有可解析的模型：在它自己的 `agent/models.yml` 里写一个 loopback provider，再起一个 ~30 行的 OpenAI 兼容 SSE 假服务，全程不碰真实供应商。注意挑一个没被本机其他服务占用的端口（本机 8799/8811 被一个 Companion 服务占着，会返回它自己的错误文案，很容易误判）。

**接真宿主：`--daemon-port`。** `musepi://connect?link=...` 是扫码、通知点击、分享链接共同的落点，也是唯一能证明「这台设备真的连上了一台宿主」的路径——其余检查只能证明界面渲染了。带上 `--daemon-port <port>` 时脚本会起分享、发 intent、再用 devtools 读状态点：截图里 `Reconnecting…` 和已连接长得几乎一样，只有 `.sh-dot-workspace` 是证据。同时断言 `isSecureContext` 且无明文横幅，因为 `wss://` 链接在缺少 `crypto.subtle` 时会**静默降级成明文**，然后永远连不上。

### 别手工起 daemon：用 `smoke-mobile-android.mjs`

带宿主的套件有三次失败不是产品缺陷，而是脚手架：

| 现象 | 真因 |
| --- | --- |
| `EADDRINUSE 0.0.0.0:7654`，栈里是 socket handler | 上一轮遗留的 daemon 还占着 LAN share 的默认端口 |
| 后半段 `daemon not reachable on :93xx` | 手工起的 daemon `timeout` 到点，正好落在套件中途 |
| 会话列表里有上一轮的 bot | fixture 目录跨轮复用 |

```bash
bun apps/desktop/scripts/smoke-mobile-android.mjs --shots .tmp/smoke-android
```

它自己清端口、建一次性 `agent/` + `daemon/`、起假模型、轮询等 daemon 就绪、跑套件、`finally` 里全清掉。**手工复现时也走这个**——否则排查的是环境噪声。

**CDP 的 `Network.emulateNetworkConditions` 不会断开已建立的 WebSocket。** 想用它模拟"断网再恢复"是无效的：页面全程显示 `workspace`，`collab:` 一行日志都不出。要真的断，只能在设备上开飞行模式（见下），或者停掉 relay 进程。

**`adb forward` 绑定的是进程 pid。** 应用被 `force-stop` 后重新拉起，旧的 `localabstract:webview_devtools_remote_<旧pid>` 仍然接受 TCP 连接但永不回包，于是每次 DOM 读取都等满超时——25 次轮询就是几分钟的静默。正确做法是每次读取前 `pidof` 比对，pid 变了就重建转发。

**devtools 的 `fetch` 必须自带超时。** WebView 在内存压力下会让 `/json` 挂在半空（连 `/json/version` 也返回空），`fetch` 默认等系统超时。`AbortSignal.timeout(2_000)` 把"挂住"变成"下一轮再试"。

**relay 的 7654/7655 也要清。** 套件只清 daemon 端口是不够的：上一轮遗留的 relay 占着这对端口时，新 daemon 的 share 静默绑定失败，手机连进**旧房间**，表现为 `connection lost (code 1006)` 之后 `Your computer didn't respond in time`。这看起来完全像"手机连不上宿主"，实际是端口没释放。

**客端结束原因要看 logcat。** 状态点只会停在 `sh-dot-ended`，原因原本只存在于一条 i18n 文案里。`client.ts` 现在在 `#handleClose` / `#end` 各打一条 `console.debug("collab: …")`，Capacitor 会把它镜像进 logcat；套件在 `ended` 时自动把最后两条贴到失败详情里：

```bash
adb logcat -d | grep "Capacitor/Console" | grep "collab:"
```

**冷启动 deep link 是间歇失败，不是稳定失败。** 同一条 `musepi://connect?link=` 两次手动复现，一次 `workspace`、一次 `ended`。因此「跑一次绿」不能证明修好了——至少要连续两次，并且失败时读上面那条日志区分「welcome 超时」与「socket 没开」。

**桌面浏览器复现同一路径更快。** 不必先碰模拟器：用 390×844 手机视口连真实 daemon 的 `webLink` 的 `mobile.html`，从 workspace draft 发一条 `ping`，能立刻判断问题在协议层还是 WebView 层。`verify-mobile-pair.mjs` 已经把这套（配码、手机视口、真 daemon、真实客户端 bundle）做好了，15 项全绿。

## 移动端重叠审计：先量，再判断

看截图判断「这里压住了」很容易错，本会话错过两次：一次拿**容器**和它的**子元素**比（父子永远重叠），一次把**悬停才出现的 tooltip** 当成错位标签。凡是怀疑遮挡，先跑：

```bash
bun run --cwd apps/desktop audit:mobile-overlap --daemon-port <port>
# 默认 390x844 / 360x740 / 320x568，每个视口出截图与 audit-<w>x<h>.json
```

它只比较满足全部条件的两个元素：**可见**（非零盒子、非 `visibility:hidden`、非 `opacity:0`）、**互不包含**、**同一层叠父级**（`offsetParent` 相同）。命中即真重叠，并按「被覆盖面积 / 较小元素面积」给比例——2px 相碰与整个控件被盖住不是一回事。

刻意排除的三类（都属于设计如此，不是缺陷）：占位符与输入面、`aria-hidden` 装饰层、tooltip / 模态遮罩 / 浮动底栏。**这个名单要随界面增长**：新加一类全屏浮层时，把它加进 `intentional()`，否则下次跑会报一堆假的。

**多视口必须每轮重建共享**：`collab.start` 在 workspace 模式会**复用**已有共享，而配对码用一次就失效，于是第二个视口永远进不去（表现为 `waitForSelector` 超时）。每轮先 `collab.stop` 再 `collab.start`。

**浏览器能报、审计器报不了的两类**，只能看截图且要看**真实像素**：

- 文字被挤断（320px 下「语言」竖排成两行）：横向挤压发生在**同一个元素内部**，没有两个盒子相撞。
- 内容滚到一半自然露出的行：`.sh-panel` 底部 492、底栏顶部 496，那 4px 说明它是对的；判断「有没有被盖住」要看**滚动容器的 bottom 与底栏的 top**，不是看截图里露出的半行字。

### 能耗与流畅：用真实数字说话

「动效流畅、能耗优秀」不能靠看代码或数 `@keyframes` 判断。设备上两个命令就够：

```bash
# 系统层的帧统计（含 GPU）
adb shell dumpsys gfxinfo com.musepi.mobile
# 页面内的真实帧间隔与仍在运行的动画
#   document.getAnimations() + requestAnimationFrame 采样 3 秒
```

本会话靠这两步定位到一个真缺陷：断线后界面卡在骨架屏，`document.getAnimations()` 返回 6 条 `sh-skeleton-pulse`（无限循环），采样稳定 30fps。原因是骨架屏的判据只排除了 `live`、没排除 `ended`——**一个"永不结束的加载态"同时是可用性缺陷和耗电缺陷**。修完后同一状态 0 条动画、稳定 60fps。

两条经验：

- **`getAnimations()` 比截图诚实**：截图看不出「这屏在空转」，动画列表 + 帧间隔能。
- **先分清是应用还是模拟器慢**：同一台设备上系统启动器也有 62% janky、中位 46ms；只跟**同一设备上的基线**比，别拿绝对帧率下结论。

### 手机场景必须有 viewport meta

场景页是拼字符串生成的，**漏掉 `<meta name="viewport">` 会让 `--width 390` 变成 980**：移动端按默认视口布局，再把结果缩小显示。症状极具迷惑性——截图看起来「手机上三列并排、文字竖排」，而加载样式一切正常。

```js
const inner = await page.evaluate(() => window.innerWidth);   // 应等于 --width + 60
```

不是 `--width` 就说明 meta 缺失。本会话因此把一条 `min-width: 840px` 的平板规则错当成了手机缺陷，还为一个不存在的问题改过 CSS（已撤回）。

**尺寸断言只测高度会放过这种错误。** 一行 85px 宽、56px 高仍然「够高」，所以探针此前全绿。宽度要和高度一起断言——塌成一列的卡片正是靠 `firstRowWidth` 才暴露。

### 布局改动要顺带量一次滚动，不只看静态截图

新加一条 CSS 规则（折叠、横屏、断点）不会让截图变红，却可能让页面每帧重排。判断方法很直接：在页面内用 `requestAnimationFrame` 采样，**同时**每帧改一次 `scrollTop`，再取中位与最差值。

```ts
const gaps: number[] = []; let last = performance.now();
// 每帧推进一次滚动，持续 1.5s，然后对 gaps 排序取中位/p95/最大值
```

本会话实测（桌面 Chromium，390×780 与 844×371 两个视口）：

| | 中位 | 最差 | 说明 |
| --- | --- | --- | --- |
| 空闲 | 7.6ms | 8.6ms | 无循环动画（`infiniteAnimations = 0`） |
| 滚动 | 7.6ms | 9.0ms | 与空闲持平，说明滚动没有引入重排 |

三条判据：

- **先看 `infiniteAnimations`**。非零说明有一屏在空转，那是耗电缺陷，与帧率高低同等重要。
- **滚动要与空闲比，不要跟绝对 60fps 比**。探针跑在桌面 Chromium 上，采样能力本来就高于 60Hz；7.6ms 说明「没有额外开销」，不是「144Hz 很快」。
- **折叠切换不产生动画**（`data-harmony-fold` 只是一条 media 式规则）。切换后 `document.getAnimations()` 仍应为 0；若不为 0，说明某条折叠规则动了可动画属性，需要换成布局属性。

### 空闲重绘：先量「有没有动画」，再量「多少帧」

`dumpsys gfxinfo` 的帧数只有在**知道当时有没有循环动画**时才可解释。本会话连续踩了两次：

- 12 秒 **741** 帧，页面上有一个 `pulse` 在跑；
- 关掉全部动画 → 12 秒 **39** 帧；
- 再一次 12 秒 **731** 帧，但 `document.getAnimations()` 里**没有**无限动画——因为那一刻刚好处在「已连接」而不是「重连中」。

正确的做法是把两者一起读：

```js
// 同一时刻：帧数 + 正在运行的动画
adb shell dumpsys gfxinfo <pkg> reset; sleep 12; adb shell dumpsys gfxinfo <pkg>
await page.evaluate(() => document.getAnimations().filter(a => a.playState === "running").map(a => a.animationName));
```

**状态类无限动画要按「会持续多久」设计**：一个表示「重连中」的 6px 圆点可以在屏幕上待几分钟。给它 `transform: translateZ(0)` 独立成合成层（Android WebView 不认 `will-change: opacity`），并把周期放慢——实测 741 → 215 帧。同一元素若有第二种写法（这里是 `.sh-dot-reconnecting` 与 `.sh-banner-dot`），必须一起改，否则只改一半。

### 先确认模拟器有没有 GPU，再谈帧率

`MusePi-Mobile-Test` 这个 AVD 的 `config.ini` 里是 **`hw.gpu.enabled = no`**，于是系统用 **SwiftShader 纯软件渲染**：

```bash
adb shell dumpsys SurfaceFlinger | grep -i "GLES:"
# GLES: Google (Google Inc.), Android Emulator OpenGL ES Translator (Google SwiftShader)
```

后果是本会话浪费了**八轮以上**去优化并不存在的应用性能：

| 场景 | 桌面 Chrome（390×844） | 该模拟器 |
| --- | --- | --- |
| 同一段流式输出 | **8ms / p95 9ms（125fps）** | 100–133ms |

**同一个构建、同一个 fixture、同一段流式代码，差 12 倍。** 期间被否掉的假设包括 CSS blur、字符 span 数量、`contain: layout`、scroll-shadow 强制布局、批处理窗口——它们大多是拿软件渲染噪声当信号。

判定方法（做任何性能结论之前）：

1. `adb shell dumpsys SurfaceFlinger | grep GLES` —— 出现 `SwiftShader` 就说明没有硬件加速，**帧率数据只对该模拟器有效**；
2. 同一场景在**桌面 Chrome 的同尺寸视口**跑一遍做对照。桌面流畅而模拟器卡，结论是渲染器，不是应用；
3. 想拿到有意义的移动端帧率，需要在**真机**上跑，或给 AVD 打开 GPU（`hw.gpu.enabled = yes`）。

### 滚动卡顿：一次只去掉一个可疑项

滚动是唯一会持续重绘的交互，也是 `backdrop-filter` 最贵的地方。**别一次关掉所有模糊**，那样只得到「关了就好」，不知道是哪一处：

```js
// 逐项注入、每次都重测同样的滚动脚本
{ baseline: "", "no header blur": ".sh-header{backdrop-filter:none!important}", "no tabbar blur": ".sh-tabbar{backdrop-filter:none!important}" }
```

本会话用这张表定位到：两处都在 33ms，只关顶栏仍是 33ms，只关底栏 17ms —— 瓶颈是**固定定位的底栏**在滚动时重采样。把顶栏也改掉对性能毫无帮助（那是可读性问题），只有一条结论站得住。

两条附带教训：

- **同优先级规则写在原定义之前会被覆盖**。改完必须回页面读 `getComputedStyle().backdropFilter` 验证，别信 diff。
- **`position: fixed` + 模糊 = 每帧重采样**。悬浮元素越靠近滚动内容越贵；手机上这类装饰应当换成实色，保留形状、描边与阴影即可维持层次。

### 视觉审计的两个坑

**一个浏览器跑多个视口会在下一个视口崩溃。** 症状是 `TypeError: Illegal invocation`，位置总是在 `page.evaluate`，而且只在**第二个视口的第一步**出现。原因是共用的浏览器里，`page.close()` 之后仍有 CDP 调用在途，它的回调落到下一个视口的执行上下文上。每个视口独立 `puppeteer.launch()` 后消失——这不是业务代码的问题，别去改被测页面。

**`Illegal invocation` 也可能是元素被摘除。** toast 自动消失、列表重渲染都会让遍历中的节点失效，再取 `getBoundingClientRect` 就抛。所以逐对比较要各自 `try/catch` 跳过，一处抛出不该终止整轮。

## 鸿蒙（HarmonyOS）

**`devecocli` 提供完整的设备验证能力**，等价于 Android 侧的 CDP：

```bash
devecocli emulator list            # 本机已有 MusePiPhone / MusePiFold
devecocli emulator start MusePiPhone
devecocli device list              # 127.0.0.1:5557
devecocli ui layout --device …     # ArkUI 节点树，含 bounds
devecocli ui find "type=Text" --device … --format json
devecocli ui screenshot --device … --path out.png
devecocli ui click/swipe/text …    # 输入注入
```

`apps/harmony/scripts/verify-harmony.mjs` 把上面收成断言：

```bash
cd apps/harmony && bun run verify:system -- --device 127.0.0.1:5557   # 4/4，不需要装包
```

三条踩过的坑：

- **`execFileSync("devecocli", …)` 报 `ENOENT`**：它是 `.cmd` shim，必须经 `cmd /c`（脚本里已处理）。
- **`ui find` 默认返回单个对象而不是数组**，`--all` 才是数组；输出尾部还有一行版本提示，解析要从第一个 `{` 切到最后一个 `}`。
- **`ui layout` 只锁屏也能读**：所以 `--stage system` 在任何有模拟器的机器上都能跑，可以先把工具链问题与 App 问题分开。

### 装包：口令来自哪里，以及为什么不能手工喂 keytool

签名本身不是问题，**口令的形态**才是。`devecocli auth login` 只给登录态；真正生成签名材料的是：

```bash
devecocli signature generate --type debug
```

它把**密文**写进 `apps/harmony/build-profile.json5`。所以手工把那段密文喂给 `keytool`
必然报 `keystore password was incorrect`——密文不是明文密码，只有 `devecocli build` 会解密。

因为 `build-profile.json5` 是被跟踪文件，凭据必须放在仓库外（当前是 `.tmp/harmony-signing.json5`，
已被忽略）。`apps/harmony/scripts/deploy-harmony.mjs` 收好了整条链路：

```bash
cd apps/harmony && node scripts/deploy-harmony.mjs --device 127.0.0.1:5557
```

临时挂载凭据 → 重建 web 包 → `copy-web-assets.js` → `devecocli build` → `hdc install` → 启动，
`finally` 里还原被跟踪文件（成功时会打印 `tracked build-profile.json5 restored`）。
**提交前确认这句出现过**，否则凭据会进 Git。

### 截图：模拟器的帧可能是冻结的

`snapshot_display` 抓的是合成器呈现的帧。模拟器上 WebView 走 `ASYNC_RENDER`
（`Index.ets` 的 `renderMode()`），异步表面只呈现首帧之后就不再更新——于是
**DOM 在变、截图不变**。两个不同的构建产出过字节完全相同的 JPEG，一次 CSS 修复因此被误判成
"真机不生效"，绕了好几轮。

```bash
# 原生chrome（头部、底栏、sheet）——合成器帧，可能过期
node scripts/harmony-shot.mjs --out .tmp/hm.jpeg

# web 层——走 CDP 抓引擎真正画出来的那一层
node scripts/harmony-shot.mjs --cdp --port 9611 --out .tmp/web.png
```

判据：改了 web 层却在 `snapshot_display` 里完全看不出来时，先跑 `--cdp` 确认，再考虑代码。
反过来，`--cdp` 看不到原生 ArkUI（头部、底栏、sheet），那部分只能看合成器帧。

顺带一条：CDP 能读到**空 DOM 而屏幕有内容**。那通常不是「第二个 WebView」，
而是页面在启动时抛异常、整棵 React 树卸载了，屏幕上是旧帧。先 `Runtime.enable` 抓一次
`exceptionThrown`，再谈样式。

## 改过多轮之后必须重跑一次完整套件

单测和类型检查证明不了真机行为，而连续几个 session 改的都是**同一批表面**（`shell.css`、`app.tsx`、`Markdown.tsx`），组合起来的回归风险只有真机套件能暴露：

```bash
bun apps/desktop/scripts/smoke-mobile-android.mjs --shots .tmp/regress
```

它自己起假模型与一次性 daemon、跑 25 项、清理干净。本会话每次在「改了流式解析 / 底部栏 / 骨架屏判定」之后都跑一次，25/25 才算这一批改动没有互相破坏。

**诊断读取不要用会抛异常的 helper。** `adb logcat -d` 会偶发返回非零（缓冲区状态、瞬时负载），而它只是**读日志**——失败应当等于「暂时没有 console 行」，不是「这一项检查失败」。用 `adbSoft` 之类吞掉退出码的包装，否则一次读失败会在任何断言之前把整轮打死。

## 收尾

- 截图与测量是过程证据，默认写到 `.tmp/`，**不要提交**。
- 需要长期保留的场景放 `apps/desktop/scripts/gui-probe-scenarios/`，它和组件一起演进。
- 只用一次的场景放 `.tmp/`，用完删掉。
