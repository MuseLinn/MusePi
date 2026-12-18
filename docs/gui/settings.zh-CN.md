---
layout: default
title: 设置面板契约
status: living
summary: 设置行、设置控件、schema 驱动的设置页，以及面板自身的材质契约。
scope:
  - apps/desktop/src/components
  - apps/desktop/src/styles
  - packages/client-core/src/components
lang: zh-CN
---

# MusePi 设置面板与主题

[English](settings.md) | 中文

## 1. 桌面壳与入口

- **Electron**(`apps/desktop/electron/main.cjs`,加载 `apps/desktop/dist/index.html`)——不是早期文档规划的 Tauri。
- 启动:`bun run desktop` = `bun run build && electron .`;`bun run desktop:run` 只启动 Electron(**不重新构建**,改代码后必须手动 `bun run build`)。
- 渲染进程通过 `RpcClient`(JSON-RPC over WebSocket)连 daemon(`musepi serve --port`)。

## 2. 设置面板布局

2026-09-24 起设置壳层**以槽位替换复用主布局**(不再覆盖聊天列):设置导航填入应用侧栏槽位,`SettingsView` 填聊天列。三部分:

```
gui-main (flex ROW)
├─ .gui-settings-nav-slot   ← 侧栏槽位的替身(壳层激活期间挂载);
│   (width = sideWidth)       SettingsView 将导航列 PORTAL 进这里(按 id 查找)
│                             └─ gui-settings-nav-col ← 分组导航
│                                (基础设置 / AGENT 能力 / 数据与统计)+ 底部引导
└─ gui-chat-col
   └─ .gui-view-enter > gui-settings-view   ← 铺满聊天列
      ├─ gui-settings-drag       ← 48px 窗口拖拽条(与 header 行同一条带)
      └─ gui-settings-main       ← flex:1
         └─ gui-settings-surface ← 全局 L1 浮动卡(gui-glass.css:
              --radius-2xl + 玻璃描边/填充/阴影;顶边 56px、底边距窗 16px、外侧 gutter 8px)
            └─ gui-settings-content ← 居中列 width:100% / max-width:840px /
                 margin-inline:auto(openchamber SettingsPageLayout parity)
```

- **工作区 keeper**:真实 `SessionSidebar`(`.gui-side-keeper`)与聊天列 header + surface(`.gui-chat-col-keeper`)在壳层激活期间保持挂载、仅 display:none——关闭设置恢复它们(分组展开态/转录/虚拟列表全部保留)。恢复 keeper 不是「进入」:列 keeper 不播任何动画,alt 页面的 keeper 只用透明度淡入。入场放在 keeper 基础类上会每次显现都重播,因为 `display` 变化会重启动画;在那里共用视图模糊,等于每次关闭设置都做一次整列 `filter: blur(10px)`。真正进入的视图保留模糊。槽位与 keeper 的决策表在 `src/lib/settings-shell.ts`,契约测试 `test/settings-shell.test.tsx`;动效分工由 `test/keeper-entrance-motion.test.ts` 守住。
- **已退役**:`.gui-settings-host`(聊天列绝对定位覆盖层)——侧栏不再与第二根导航列并排漂浮;设置导航就是侧栏槽位的内容。
- **插件拥有的壳层**:壳本身是内置 `settings-shell` 插件(`plugins/settings-shell/SettingsView.tsx` + `SettingsNav.tsx`),占据 `settings.shell` 槽位;`app.tsx` 挂该槽位并注入 `settingsShell` 通道(provider 事件、返回、落点分区/行、开会话/建新会话、实例 pill)。分区页仍是壳内渲染的 `settings.section` 贡献,访问过的分区在壳实例内保活(上限 8,最久未访问逐出)。停用插件即移除设置面——宿主不保留备用壳。

- **圆角卡片**:与主聊天区一致的圆角阴影卡片,与左侧导航在磨砂玻璃背景上分隔。早期"平铺无卡片"实验已被用户否决,恢复卡片。
- **内容列**:840px 居中,左右留白对称;内边距 `calc(32px * density) / calc(48px * density)`。
- **分区**:`.gui-settings-section`(border-t 1px 分隔线,首区无分隔线)+ 标题/描述;字段行 `.gui-settings-field`(224px 标签列 grid,控件右对齐);开关行 `.gui-settings-row`。
- 侧栏导航项、分组标题、下拉控件均按 openchamber 1.18 样式移植。
- **总览页**(`ui-settings-overview`,默认落点):三个 `gui-settings-section` 小节,标题全部使用其他设置页开篇的 `gui-settings-section-title` 标准标题——**需要你注意的事**(实时派生的处理行:警告色图标块 + 标题 + 可换行的说明 + 一个动作按钮;一切正常时是同一卡面的一行,强调色盾牌对勾块,不再是一行裸露的浅色小字)、**状态速览**(六张 dsbot 概览形状的信息卡:图标块 + 标签 + 箭头的头行、大读数 + 单位、以及读数背后的事实行——模型数下是供应商名 chip、已连通连接器名、近 7 天 token 柱 + 今天总量、Bot 名、经验的项目/全局拆分与后端、外观卡是当前预设名 + 明暗点;数据未到时显示 `—`,记忆关闭时经验卡隐藏,因为上方提醒行已经表达了这个状态)、**快捷入口**(带图标块与随 hover + `:focus-visible` 点亮的箭头的导航按钮卡)。所有卡面穿 on-pane 玻璃材质(平底色一档 + 内嵌亮带/暗边/暗渲,不叠对角渐变洗层——渐变在大卡面上读成廉价面板,从不描边,`gui-overview.css`);修复仍在归属页面完成。信息卡整卡导航到归属分区(Bot 卡没有设置分区,保持读数)。全部导航走统一的 `musepi-gui-open-settings-section` 事件进入 `openSettings`,路由由 `settingsOpenAction`(lib/settings-shell.ts)决定:未打开 → 模糊打开并落到目标分区;已在设置内 → 走 ⌘K 同款的行 nonce 通道原地切分区(`SettingsView` 只在挂载时读初始分区);正在关闭或无目标 → 不处理。(此前四项白名单吞掉跳转、随后裸返回又吞掉已打开时的请求,两层都读起来像死按钮。)契约:`scripts/gui-probe-scenarios/settings-overview.tsx`(亮暗双主题、健康与待处理两种状态;第一小节标题钉死在标准标题几何上,旧的会话列表胶囊回来会被立刻抓住)。
- **使用统计**(`ui-settings-usage`):全站共用的 `Segmented` 范围切换(7d/30d)、主条卡(区间 token 总量 + 每日柱 + 今天/日均/成本)、玻璃面统计卡(同款 on-pane 配方,带次级指标)、Token 构成占比条(输入/输出/缓存),然后是玻璃面板里的活跃热力图、按智能体拆分、请求与错误折线、按模型每日柱;模型行带请求占比条。契约:`scripts/gui-probe-scenarios/settings-usage.tsx`。
- **一页多组**:「会话与记忆」是第一个合并页。它的导航项(`session-memory`)用分段控件切换三组——会话行为与候选输入建议、记忆后端、预设提示词。记忆独占一屏,因为它带着后端、计数与维护操作;这一屏以顶部的**状态 banner** 开篇（图标、后端/状态胶囊、紧凑的关键数字/元信息与维护操作——原有全部信息与动作仍可达，不再有独立计数表格），再从上到下是 **后端**（先选后端，再把它自己的设置作为分组列在其下）与**工作区记忆**（`local` 后端的文件）。空闲整合开关位于**记忆维护**之下,而不是与后端选择并列——两者的依赖关系由分组表达,而不是靠文字说明。退役的 `sessions` / `memory` / `suggestions` 仍作为能力别名有效(`lib/settings-nav.ts`),扩展 slot `settings.tab.sessions` / `settings.tab.memory` 渲染在自己那一组里,而不是占满整页。

## 3. 主题体系(三个正交轴)

`packages/client-core/src/lib/theme.ts` + `packages/client-core/src/styles/tokens.css`:

| 轴 | DOM 属性 | 取值 | 存储 key |
|---|---|---|---|
| 配色方案 | `data-theme` / `data-color-scheme` | `light` / `dark`(始终显式解析,无 system) | `musepi.theme.preference.v1`(迁移自 `omp-collab-theme`) |
| 强调色 | `data-accent` | `brand` / `mono` / `ocean` / `jade` / `custom` | `musepi.theme.accent.v1`(+ `.accent-custom.v1`);迁移自 `omp-collab-*` |
| 界面主题 | `data-ui-theme` | 浅色:`default` / `warm` / `cool`;深色:`default` / `midnight` / `graphite` | `musepi.theme.ui-light.v1` / `.ui-dark.v1`;迁移自 `omp-collab-ui-theme-*` |

- **解析规则**:`data-ui-theme` = 方案为 light 时取浅色主题选择,dark 时取深色主题选择;tokens.css 用 `[data-theme="light"][data-ui-theme="warm"]` 形式限定,浅色预设不会漏进深色方案。
- **自定义强调色**:用户在设置里选色后,`applyAccent()` 内联写入 `--accent` 全家桶(`--accent-fg` 按 WCAG 亮度取深/浅、`--accent-muted` 18% 透明、`--accent-hover` 深色方案提亮/浅色方案压暗、`--accent-bd` 35%、`--brand-mark-gradient` 渐变);切回预设时清除内联变量,恢复 tokens.css 预设块。
- 顶部栏 `AccentToggle` 只循环 4 个预设;自定义色在设置面板管理。
- **模块初始化陷阱**:`initThemeModule()` 必须放在文件末尾调用(前面所有 `let` 存储已初始化),`applyResolvedTheme` 会触发 `applyUiTheme` + `applyAccent`,顺序错误会 TDZ 崩溃。

## 5. 磨砂玻璃

- 玻璃配方:`color-mix(in oklab, var(--bg-overlay) var(--gui-glass-overlay, calc(N% * var(--gui-glass-alpha, 1))), transparent)`(N = 40/55/88)。
- `--gui-glass-alpha` = 透明度滑杆(30-90%,`musepi-gui-glass`)。
- **窗口透明度开关**(`musepi-gui-glass-enabled`):关闭时设置 `--gui-glass-overlay: 100%` 使所有玻璃面不透明,并隐藏滑杆;开启时移除该变量。
- **玻璃底色**(`musepi-gui-glass-tint`):所有液态玻璃 pane 始终保留磨砂、边与抬升;关闭时根节点 `data-glass-tint="off"` 把共享的 `--glass-pane-tint-neutral` 清零,所有 pane 都不再铺底色。
- **原生窗口玻璃**(2026-08-04):桌面窗口 `vibrancy: "under-window"` + `backgroundColor: "#00000000"`(无需 `transparent: true`),桌面壁纸透过窗口显示;`base.css` 的 `body { background: var(--bg) }` 由 gui.css 的 `html body` 覆盖为透明(浏览器访客不受影响);`.gui-shell` 透明,侧栏/导航轨/详情面板用 `color-mix(…, transparent)` 半透明蒙层,聊天卡片/设置卡片保持不透明。开关同时通过 `gui-vibrancy` IPC 调用 `setVibrancy`/`setBackgroundColor`(`BrowserWindow.fromWebContents(event.sender)` — 不能直接用 `event.sender`,那是 WebContents)。
- 桌面运行环境:**Electron 45.3.4**(Chromium 156、Node 24.22,2026-11-18 从 43 升级;43.2.0 本身于 2026-08-04 取代 37)。沙箱 preload 只用到 `electron`/`process`,所以 45 移除的 `events`/`timers`/`url` shim 与 `Buffer`/`setImmediate` 全局不影响它们;主进程仍是完整 Node 环境。natives loader 的 `import.meta.dir ?? import.meta.dirname` 回退在 Node 24 下无需但无害。

## 5. 设置页各分区(外观页)

- **本地化**:语言 / 时间格式 / 周起始。
- **界面设置**:界面主题(system/light/dark)、浅色主题、深色主题(独立选择)、界面字号、界面字体、对话字体(`--font-transcript`)、间距密度(`--gui-density` 无单位因子,1=100%,calc 乘法必须用数字不能用百分比)、强调色(4 预设 + 自定义)、窗口透明度开关 + 磨砂玻璃透明度、玻璃底色、背景色调。
- **代码设置**:浅色/深色代码主题(GitHub/One/Solarized 等,与界面主题正交)、显示行号、长行换行、代码字号、代码字体、终端字号、终端字体(`--font-terminal`)、终端位置(底部/右侧,终端标签支持拖拽与 Alt+左右键排序)。
- **代码预览**:两张 CodePreviewCard 并排,当前生效方案带"当前生效"标签。
- **效果**:头像开关等。

## 5b. 通知与音效(2026-11-13 重做)

- **通知投递**:系统通知、聚焦时也发送系统通知(应用内 toast 独立)、通知提示音(系统音或应用内音效,二选一;默认应用内音效,避免同一事件响两次)；测试通知按钮会同时触发两条通道。
- **通知事件**:完成 / 子任务 / 错误 / 提问各一行,同时提供桌面通知开关、音色选择与试听;音色显示可读名称并支持「无」。
- **应用内通知**:通知事件同步进入右下角 toast 栈(可关闭);窗口聚焦、系统通知被抑制时仍会显示;未聚焦期间产生的 toast 保留到回窗口后再短暂自动关闭。
- **音效**:总开关、音量、免打扰时段、触感反馈;交互音效(发送、审批、停止、切换、工具等)单独分组。
- **默认映射**:`tool` 与 `switch` 默认静音;完成→ready、提问→arrival、审批→pulse、子任务→droplet、拒绝→press。

## 6. 代码高亮(2026-08-04 新增)

- 桌面端聊天代码块与设置预览高亮,复用 **TUI 同款 Rust tree-sitter**(`@musepi/pi-natives` `highlightCode` → ANSI 行)。
- 渲染进程被 sandbox 隔离,原生模块在主进程加载:`main.cjs` `gui-highlight` IPC handler → `preload.cjs` 暴露 `electronAPI.highlightCode` → `apps/desktop/src/lib/highlight.ts`(`nativeHighlight`/`useChatHighlight`,按深浅方案给 GitHub 风 token 色板)。
- 转换纯函数在 peer-client `transcript/highlight.ts`(`ansiLineToHtml`/`highlightToCodeHtml`),`Markdown` 经 `CodeHighlightProvider` 上下文注入;浏览器访客无桥接 → 纯文本降级。
- Markdown 代码块带 `data-hl-hash`(FNV-1a),effect 按 hash 缓存异步高亮,流式重渲染不重复调用桥接。
- 已知坑:Electron 37 / Node 26 无 `import.meta.dir`,natives loader 需 `?? import.meta.dirname` 回退(已修,2026-08-04)。

## 7. 已知要点

- CSS calc 乘法:`calc(28px * var(--gui-density, 1))` 合法;`var(--gui-density, 100%)`(百分比)非法,整个声明静默失效(padding 变 0,无报错)。
- tokens.css 中禁止自定义属性自引用(`--border: var(--border)` 会使 token 变成 guaranteed-invalid,全 app 边框消失)。
- 参考实现:openchamber 已升级到 **v1.18.0**(本地 checkout 在 `/Users/muselinn/harness-engineering/openchamber`,tag `v1.18.0`)。

## 8. 设置控件、设置页与契约

> 这些条目原本陈述于设计规范里（在设置面板有自己的文档之前）。它们是设置面板自己的契约，所以放在这里。

- **设置行**:`gui-settings-row` = label+desc 左、控件右;`PrefToggle`(开关,`storageKey` + 可选 `onClass` 反相挂 documentElement)/`PrefSegmented`(分段选择)是两个标准控件,新设置优先复用。每个设置独占一个兄弟行，不得把一个设置嵌进另一设置的行内。所有数组编辑器(胶囊、优先级、值列表、JSON 列表)按内容定宽且较宽,独占标签下方整行,不再挤压标签列。
- **分段控件 = 单一滑块**:所有多选一都渲染共享的 `Segmented`(`packages/client-core/src/components/shell/Segmented.tsx`,样式在 `peer-client/src/styles/tokens.css` § Segmented control)——不要再新写 `.gui-segmented`/`.gui-seg-btn` 一行,也不要让每个按钮各自换背景(N 次重绘 + 硬跳;滑块只是一次合成的 transform)。几何契约:段为 `flex: 1 1 0` 且**没有 gap**,所以滑块宽恰为 `calc((100% - 4px) / var(--seg-count))`,并以自身宽度步进 `translateX(calc(var(--seg-index) * 100%))`;React 只写 `--seg-count`/`--seg-index`,其余几何归 CSS。手感规则:悬停**预览**落点(`thumbIndex = hoverIndex ?? activeIndex`),点击只是落定;transition 在挂载后一帧才 arm(`gui-seg--armed`),否则每个控件都会从第 0 格滑进来;重复点击的抖动动画用独立 `translate` 属性,绝不用 `transform`——`transform` 存着段位移,动画它会让滑块弹回第 0 格;`gui-motion-off`(设置 动效 → 关闭)与 `prefers-reduced-motion` 都会去掉滑动。变体:默认(拉伸到 `max-width: 260px`)、`gui-seg--compact`(贴合内容——弹层、预览条)、`gui-seg--icon`(纯图标,顶栏主题开关)。键盘:roving tabindex + ←/→/Home/End。标签永不被裁:等宽段共享同一个宽度,所以组件量出最宽标签及其 padding、图标和间距（不计入拉伸产生的空闲空间），把内容所需宽度写进 `--seg-min`,CSS 用它把控件下界定成 `var(--seg-count) × var(--seg-min)`(`min-width` 压过 260px 上限)。否则 `flex: 1 1 0` 的自动宽容器分的是各标签宽度**之和**——右栏任务面板的「运行中」+「全部」正是这样被裁的。两选项的 `GuiSelect` 会自动渲染成它,二值设置无需额外处理。不适用:多选 chip 行(一个滑块表达不了 N 个选中);变宽 tab 条不用共享的等宽控件,而是自己的实测滑块——SessionSidebar 的分组/项目胶囊按标签定宽、按当前 pill 实测滑块位置,并用一份隐藏的标签副本判断整行是否还放得下文字,放不下时整条胶囊 morph 成纯图标 pill(tooltip + `aria-label`)。
- **TUI 设置同步(合并进既有 tab)**:TUI 设置面板 10 个 tab 的 **336 项配置全部并入桌面设置**,不设独立"TUI 设置"页——**有对应 tab 就合并,没有就新增 tab,需要更名的更名**:外观(并入,原生主题卡 + schema 30 项)/模型设置(并入,角色模型 + schema 44 项)/任务与子智能体(原"子智能体"更名,并入 tasks 28 项)/新增 交互(41)·上下文(27)·Shell(16)·工具(60)·供应商(36);文件与 LSP、记忆 保持独立 schema section。全部 **schema 驱动**(daemon `settings.schema` RPC,与 TUI 同源)。控件按设置语义选择(`SchemaSettings.tsx` 的 `settingsControl`):boolean→toggle / enum→select(无 options 的 enum 由 daemon 合成;两项时渲染共享分段控件)/ string→input(凭据掩码保留)/ **带 `ui.options` 的 number→刻度阶梯**(每个预设一个档位,滚轮/拖动/方向键只能落在受支持的值上;当前档位标签常驻,存储值不在预设中时单独成档)/ **自由 number→滚动数字**(数字以滚轮列滚动、滚轮/方向键步进、拖动改值、点击键入;遵循 `ui.min/max/step`,否则每超过四位数字进一档——4 位端口步长 1、6 位超时步长 100)/ **声明式数组成员→胶囊/优先级列表**（优先级行用与右侧面板标签相同的 dnd-kit 拖拽：仅把手起拖、行抬起、落点实时让位；键盘聚焦把手后空格抓取 + ↑↓ 移动） / **自由数组→字符串逐行编辑,`ui.item: "record"` 用 JSON 列表;绝不逗号拼接**(逗号属于值本身:`bash.patterns` 正则、`prompt.sections` 文本)/ record→紧凑 JSON 输入(非法 JSON 内联报错,不提交);改动 `settings.set` 乐观写入、失败回滚。搜索框通过一次 `settings.schema {all:true}` 索引所有 schema 行：匹配的设置项列在页面导航之上，点击后打开所属页并把 `[data-setting-key]` 居中、闪一次高亮。存储值偏离 schema 默认值的行在标签行显示重置箭头（与 TUI 的 `changed` 对齐）；凭据行与无默认值行不显示。条件门控 CONDITIONS 与 TUI settings-defs 对齐(11 个;`hasImageProtocol` 在桌面恒真)。**i18n 全量中文**:从 coding-agent i18n 移植 966 条翻译进 peer-client zh-CN(标签/描述/选项/分组;模型/供应商/音色等专有名词保持原文,与 TUI 一致);未覆盖项回退英文。行为抽查:textVerbosity low≈150 字 vs high≈250 字(GUI→daemon→会话行为链路生效)。**重复定义审计修复**:①语言单源——`settings.locale`(config.yml)为唯一源:boot 经 `settings.get` 同步渲染器 locale(daemon 对未配置的 `settings.locale`/`defaultThinkingLevel` 不回填 schema 默认值,防止未配置时把中文 UI 强制切英文),常规语言 select 与交互 tab「界面语言」行均双写 RPC + localStorage 镜像;NAV_GROUPS 改渲染期求值(原模块级常量冻结首语言);②思考层级——删除 `musepi-gui-default-thinking` localStorage 镜像,HeroComposer 预选改为 boot 快照:`modelRoles.default` 的 `:level` 后缀优先(off→关闭思考),否则回退已配置的 `defaultThinkingLevel`(auto 允许),未配置保持 medium;boot 同时剥离后缀给模型预选;③`options:"runtime"` 的 schema 行(theme.light/dark)GUI 渲染为只读输入(防键入非法主题 id 写坏 config.yml),提示「选项由 TUI 运行时提供」。**导航去重合**:「智能体」更名「运行中智能体」(实时 roster,agents.list 2s 轮询)与「任务与子智能体」(tasks schema 配置)明确区分——两者内容本不重叠,命名消除混淆。**设置页 roster 全面移除**:「运行中智能体」设置 tab 与「任务与子智能体」内嵌 roster 均删除——live roster 由会话右栏 ContextPanel 的 AgentsPanel 承载(session stream 驱动的实时 HUD:主/子行、状态、活动、相对时间、进度/生命周期,比 agents.list 轮询更丰富);设置页回归纯配置语义。swarm GUI 盘点(对比 kimi-code apps/kimi-web):kimi 有转录内联 SwarmTool 卡片(成员手风琴+阶段点+概览条+done/total)、AgentDetailPanel 详情面板(暂停原因/流式输出/进度组)、ChatDock+TasksPane 底部 dock;我们现有右栏 AgentsPanel HUD + task/yield 工具卡片渲染 agent results,无转录内联 swarm 卡片、无详情面板。**task 工具卡升级为 SwarmTool 级**:头部 done/total chip(聚合失败红显)、body 顶部阶段概览(分段条 done/merge-failed/running/failed/aborted 五段 + legend)、成员行首阶段色点(running 脉冲)、每成员手风琴(点击 chevron 展开完整输出/错误/patch;已结束成员默认折叠,有详情才渲染 chevron);数据全部来自既有 TaskToolDetails.results/progress,无新数据管道。SSR 6 测试 + CDP 实测(2/2、3/3 chip、ok/run dots、chevron 展开 alpha 输出)。后续打磨:无内容的任务清单行(只有 #N 无 description)不再渲染空行;live/settle 时 AgentProgress 高级字段(retryState/extractedToolData/inflightTaskDetails)尚未消费。
**桌面子代理操作(TUI Agent Hub 对等)**:daemon 新增 RPC `agents.kill`(abort + release tombstone→aborted)/`agents.revive`(ensureLive)/`agents.chat`(ensureLive + prompt steer,与 collab host 的 agent-cmd 同构,server.ts agents.list 旁)。GUI 右栏 ContextPanel 的 AgentsPanel 选中行后渲染 AgentControls 操作条(apps/desktop/src/components/AgentControls.tsx):running→停止、parked/aborted→复活、chat 输入框(Enter 发送),错误小字展示。collab peer 走 agent-cmd 帧,桌面走 RPC——两条路语义一致。SDK events.ts 的 agent-progress payload 注释修正为 SubagentProgressPayload 包装(daemon 实际发送形状)。RPC 实测:kill idle→{ok}+ref aborted、kill/revive 错误路径、chat→ensureLive+steer 生效;running 态 kill 时序窗口未抓到(step-3.7-flash 子代理完成过快),abort 路径与 collab host 同构。**i18n 补全**:schema 全部 UI 字符串覆盖 100% 可译项——标签/描述/选项标签/选项描述全量中文(新增 ~240 条手译,复用 coding-agent zh 78 条),仅剩专有名词(模型/供应商/音色/硬件/API key 名/数值)保持英文与 TUI 一致;zh-CN.ts 经 biome --write 全量格式化。
- **设置键名**:一律 `musepi-gui-*`(如 `musepi-gui-chat-usermsg`、`musepi-gui-statusbar-indicator`);类开关类偏好(如 `gui-chat-hide-time`)在 documentElement 上切换,样式写在 gui.css 的偏好区。
- **设置 → 检查更新**:行内展示「当前版本 / 状态(检查中·已是最新·发现新版本)」+ 手动检查按钮;发现新版时在 desc 下方展开**更新说明摘要 + 明确的「前往下载」按钮**(不自动 window.open 弹浏览器)。启动自动检查(主进程 12s 后)推送的更新提示是**右下角 toast**(`UpdateToast`):版本(当前 → 最新)+ 说明 + 「前往下载」/「跳过此版本」(按版本 localStorage 记忆,bitfun parity)。**两条说明链路独立**:toast 读 `update-manifest.json.notes`(OTA 渠道),「新功能」弹窗读 `CHANGELOG.musepi.md`,发版都要填。manifest 只有一份中英混排字符串,toast/弹窗/设置里的更新行按当前界面语言用与「新功能」相同的 `- EN:` 规则选一种语言。实现细节见 `implementation.md §17`。
- **预览模式**:配置项带实时预览——外观页把应用场景直接放在页首当**头图**(真实左栏 + 会话卡 + 右侧栏,会话卡内是真实胶囊/转录行/输入卡且用完成回合的收起态折叠行),其余页用聊天或语音预览;一律复用**真实渲染组件** + 示例内容、由选项状态驱动,不要造静态假预览。
- **状态条**:braille/球体指示器(`--gui-status-accent` 会话色,TUI djb2 哈希移植)+ 流光/KITT/简洁文字效果;KITT 是文字渐变亮带(非独立条);扫光颜色可选默认色调/强调色。
- **暂停 UI(与 TUI /pause 同 gate)**:两级暂停,状态来自 daemon(重连/重启不丢,见 implementation.md §1c)。**全局暂停** = 全屏磨砂遮罩 `GlobalPauseOverlay`(`.gui-global-pause`,active 态遮罩 + 居中卡片:暂停图标 + "已暂停"标题 + 实时计时 `formatPauseElapsed` 分:秒,`data-paused-at` 锚定 pausedAt 不随组件重挂清零);header 暂停按钮发 `daemon.pause/pauseRelease`。**会话级暂停** = ChatView 内 banner + 实时 hold 计时(同样锚定 pausedAt),header 会话暂停按钮发 `session.pause/pauseRelease`。两级互不干扰:会话暂停只冻该会话(每会话独立 AgentPauseGate),全局暂停冻全部会话(进程级 gate,agent loop 先查全局再查会话)。暂停中会话 `working` 显示为 false(列表/树 paused 徽标同源)。恢复 = 重新拉 `pauseStatus` + 订阅流 `pause-state`/`global-pause-state` envelope 驱动。
- **⌘K 也能搜设置，输入框设置页并入会话与记忆，右侧面板首次展开不再失灵**:命令面板的查询现在同时搜索设置——页面名与 schema 行,用的就是设置侧栏那份 `settings.schema {all:true}` 索引(行结果按标题前缀/子串优先,其次描述);选中后打开对应页面并滚动定位到该行(页面 schema 未到时设置页会重试)。独立的“输入框”页只有一行,粘贴图片自动提及现在归入「会话与记忆」,导航行删除,旧 id `composer` 保留为能力别名,历史深链仍能落到该页。右侧面板是懒加载的编译插件,此前在首次展开时才挂载;现在面板折叠时即预热模块,首次点击立刻展开,不再把那一帧花在模块拉取上——加载期间的点击正是“点了没反应”的来源。
- **禁用控件不响应指针**:不能执行的控件也不能在悬停时改变外观。连接器的设备码登录主按钮是强调色实底主操作;处在禁用态“正在获取设备码…”时,`.gui-btn:hover` 把底色改成深色而文字仍是深色强调墨色,屏幕上唯一的进度文案因此变得不可读(指针停在上面多久就持续多久)。现在凡定义了 `:disabled` 的类,其悬停规则必须排除禁用态(`:hover:not(:disabled)`)或提供显式的 `:disabled:hover` 复位;`scripts/check-disabled-hover.ts` 在 `check:tools` 中兜底,生成产物里的资源包不在检查范围(契约约束的是源文件)。
- **连接器设置页**:设置 → 智能体 → 连接器是一条可搜索列表,不是第二套市场壳。每行复用 `gui-agent-card`:字母头像、名称、认证/状态 chip 和一个主操作(连接/断开);示例与文档链接在行内展开,不打开弹窗,浏览始终停留在一个视觉平面。连接可能进入浏览器 OAuth,等待态显示在该行,不用阻塞式遮罩。
- **凭证请求卡**：卡片出现在输入框上方，fill / allow / replace / login 四种形态共用一套层级：圆角头部图标块（密钥用 key 字形；登录用由请求站点推导的字母组合 monogram，不联网取图标）、15.5px 标题、标题下方单独一行等宽身份码（密钥为 `$MUSEPI_SECRET_<NAME>`，登录为站点主机），以及右上角一枚关闭按钮；折叠后仍保留标题与身份行。模型给的用途是 13px 正文；已保存的替代项仍是可直接点选的胶囊，下面跟一句「选中后，Agent 之后可以直接使用你选的那个」。`fill` 把遮罩输入、弱化的「取消」与唯一主按钮「保存」放在同一行；可用范围用共享 `Segmented`（仅本工作区 / 所有会话）；底部一条带锁说明同时承载 env/文件交付事实，并只在值过短时并入最短长度提示。`login` 把登录页地址与共享复选框「仅限这个确切地址（不含子域）」放在一起，下面依次是用户名、密码与可选的「两步验证设置密钥」，复用同一套范围选择与唯一主按钮「保存登录」。`allow` 显示「已保存，可直接允许 Agent 使用。」，配弱化的「替换值」「取消」与主按钮「允许」；点「替换值」会在原位切到填写态，隐藏范围选择、不提交 scope，标题改为「替换已保存的密钥」而身份行不变。每个待答形态只有一个主按钮和一条底部锁说明；可选的 `helpUrl`（仅 http/https）会在底部渲染为低调的「去哪里获取？」外链（`target="_blank"`、`rel="noopener noreferrer"`）。保存或允许成功后整卡收成一行紧凑的状态条（`role="status"`：图标、`已保存 · NAME` / `已允许 · NAME`、可用时的「在保险库中查看」链接、关闭按钮）；失败保留整卡并在 `role="alert"` 中原样显示 daemon 错误以便重试；取消立即清卡。非本机回环的 HTTP 页面仍会多一行明文警告，值仍可保存。
- EN: **Credential request card**: it floats above the composer, and its fill / allow / replace / login shapes share one hierarchy: a rounded header tile (a key glyph for a secret, a monogram derived from the request's site for a login — never fetched from the network), a 15.5px title and the credential identity on its own mono line beneath it (`$MUSEPI_SECRET_<NAME>` for a secret, the site host for a login), plus one top-right close control. The model's purpose is 13px body text; saved alternatives stay as pickable chips followed by one sentence saying the agent may reuse the pick from then on. `fill` puts one masked input, quiet `Cancel` and the single primary `Save` on one row; scope is the shared `Segmented` control (`this workspace` / `every session`); one bottom lock line carries the env/file delivery fact and, only while the value is too short, the minimum-length complaint. `login` groups the site field with the shared checkbox for “only this exact address” directly beneath it, then username, password and an optional 2FA setup key, reusing the same scope picker and one primary `Save sign-in`. `allow` shows the already-saved line with quiet `Replace value`, quiet `Cancel` and primary `Allow`; `Replace value` turns the card into the fill state in place, hides the scope picker, sends no scope, and updates the title while keeping the identity line. Every pending state has exactly one primary button and one lock-note footer; an optional `helpUrl` (http/https only) renders there as a quiet “Where to get it?” external link (`target="_blank"`, `rel="noopener noreferrer"`). Success (save or allow) collapses the whole card into a compact `role="status"` bar — icon, `Saved · NAME` / `Allowed · NAME`, a Vault link when available, and a close button; a failed answer keeps the full card with the daemon message in `role="alert"` for retry, and `Cancel` clears immediately. A page that is not HTTPS off loopback adds one warning line; the value can still be saved.
- **一次性验证码卡与浏览器接管卡**：两张更轻的凭据卡与密钥请求卡共用同一个输入框上方停靠位与头部语言——36px 着色图标块、15.5px 标题、等宽身份行与一条带锁说明。`OneTimeCodeCard` 显示来源站点主机与用途，下面是一条验证码输入（`autocomplete="one-time-code"`，挂载即聚焦）、弱化的「取消」与唯一主按钮「填入并继续」；空格与连字符被忽略，只接受 4–12 位数字或字母，非法时在 `role="alert"` 中提示并禁用主按钮，提交中同样禁用。成功后清空输入并收成一行紧凑的 `role="status"` 状态条「已收到验证码 · 将填入 `<host>`」（不宣称已填入），短留后调用 `onSettled`；取消立即清卡，失败保留整卡并在 `role="alert"` 中显示 daemon 错误以便重试；Enter 提交、Escape 取消。`BrowserHandoffCard` 讲清「待接管 → 已接管 → 交还或跳过 → settled」：待接管显示原文 reason、`待接管` 标签、弱化「跳过」与主按钮「接管浏览器」；`onTakeOver` 负责真正交出受管标签页（失败时留在待接管态并在 `role="alert"` 中显示错误，可重试）；已接管态把标题与强调色标签改为「已接管」、增加去浏览器面板操作的说明，并提供弱化「跳过这次」与主按钮「处理完了，交还」；交还或跳过回传 `done` / `decline` 后收成一行 `role="status"` 状态条，短留后调用 `onSettled`。两卡都不添加冗余 `title` 提示，禁用态不响应 hover，长 reason 任意换行且不产生横向溢出。宿主接线：`ChatView` 只按本会话的 `code-request` / `browser-handoff` 事件渲染对应卡片，并在 `-end` 时清理（本窗口已作答的卡片保留到 `onSettled`）；`OneTimeCodeCard` 应答 `code.answer`；`BrowserHandoffCard` 的接管走真实接管 API 领取该会话的受管浏览器标签页（没有时先打开浏览器面板创建会话标签），把浏览器面板带到前台，并在 `browser.handoffAnswer` 之前把标签页交还（超时或其它端结束时同样释放已接管的标签页）。
- EN: **One-time code & browser handoff cards**: two lighter siblings of the credential request card float in the same composer dock with the same header language — a 36px tinted tile, a 15.5px title, a mono identity line and one lock note. `OneTimeCodeCard` shows the origin host and the purpose, then one code field (`autocomplete="one-time-code"`, focused on mount) with a quiet `Cancel` and one primary `Fill in & continue`; spaces and hyphens are ignored and only 4–12 letters or digits pass, with a short format complaint in `role="alert"` and the primary disabled while invalid or submitting. Success clears the field and collapses to one compact `role="status"` line — `Code received · will be filled in on <host>`, never claiming the code was already filled — which lingers briefly before `onSettled`; cancel clears immediately, a failed answer keeps the card with the daemon error in `role="alert"` for retry, and Enter submits / Escape cancels. `BrowserHandoffCard` walks waiting → in control → hand back or skip → settled: waiting shows the reason verbatim, a `Waiting` chip, quiet `Skip` and primary `Take over`; `onTakeOver` hands the managed tab over (a failure keeps the pending state with the error in `role="alert"` for retry); the in-control state switches the title and accent chip to `In control`, adds the browser-panel instruction, and offers quiet `Skip this time` / primary `Done, hand back`; handing back or skipping answers `done` / `decline`, then collapses to a compact `role="status"` line that lingers briefly before `onSettled`. Neither card adds title tooltips; disabled controls do not react to hover; long reasons wrap anywhere and never force horizontal overflow.
- **每次使用确认卡**：每次把已保存的支付卡或联系人填入页面前，都会在输入框上方弹出同一凭据卡家族的确认卡，并重新询问——没有「总是允许」选项。头部是 36px 图标块（支付卡用钱包样式图形、联系人用人形）、15.5px 问句（「使用这张卡？」/「使用联系人信息？」）与等宽 origin 主机行；正文依次是条目的等宽名称胶囊（`VISA_PERSONAL`）、后端给出的摘要（`Visa •••• 4242 · 12/2028` 或 `联系人 · 李雷`）、一行「将填入：字段标签」以及一条锁说明（支付卡为「只填入当前浏览器页面，不会自动提交或支付。」，联系人为「只填入当前浏览器页面，不会自动提交。」）；不显示卡号、安全码或联系人字段值，`fields` 只是标签。答案只有弱化的「不用了」与唯一主按钮「允许这次使用」；提交中两个按钮禁用、被选中的那个显示「处理中…」；失败保留整卡并在 `role="alert"` 中显示 daemon 错误以便重试。允许后收成 42px 的 `role="status"` 状态条「已允许 · 仅填入当前页面」，拒绝后是「已拒绝 · 不会写入页面」，各自短留 1600ms 后调用 `onSettled`。卡内按 Escape 视为拒绝（处理中不触发）；Enter 不绑定任何决定；新 requestId 重置到待确认；长名称、摘要与字段列表任意折行。
- EN: **Credential-use confirmation card**: every fill of a saved payment card or contact floats the same credential-card family above the composer and asks again — there is no always-allow choice. The header carries a 36px tile (a wallet-like glyph for a card, a person glyph for a contact), the 15.5px question (`Use this card?` / `Use contact info?`) and the origin host on a mono line; the body shows the saved entry's mono name pill (`VISA_PERSONAL`), the supplied summary (`Visa •••• 4242 · 12/2028` or `联系人 · 李雷`), a `Will fill in:` line of field labels, and one lock note: `Fills only this browser page — nothing is submitted or paid automatically.` No card number, security code or contact value is shown; `fields` are labels only. Quiet `Not now` and the one primary `Allow this use` are the only answers; while an answer is in flight both disable and the chosen one reads `Working…`; a failure keeps the card with the daemon error in `role="alert"` for retry. Allow collapses to the 42px `role="status"` line `Allowed · fills the current page only`, deny to `Denied · nothing will be written`; each lingers 1600 ms before `onSettled`. Escape inside the card declines (never while busy); Enter is not bound to any decision; a new request id starts clean; long names, summaries and field lists wrap anywhere.
- **保险库页面**：设置 → 智能体 → 保险库 由标题与用途、保护卡（`本机密钥文件` / `口令保护` / `已锁定`）、动作与筛选行、唯一正文组成。动作行是 `已保存 · N`、次级「添加登录」、主操作「添加密钥」与「从 .env 导入」；有条目时下一行是共享 `Segmented` 类型筛选（`全部 · N` / `登录 · N` / `密钥 · N`）和搜索框（匹配名称、用途、站点、用户名、额外站点与额外字段标签）。正文永远只有一处：打开中的添加/替换密钥、添加登录、导入表单或「编辑/授权」面板取代行列表与空态。行是 `ul` 的 `li`，每行一张 L1 卡：左侧图标 + 等宽名称，受限授权时带「仅 <Bot>」/「仅 N 个 Bot」标签（所有 Bot 不显示）；登录行标 `2FA`（有验证器时），元信息为 `站点 · 用户名 · 用途`（收窄范围、受限授权与最后使用仅在存在时出现），并在存在时追加一行「另在 <origins> · 额外字段：<labels>」；密钥行元信息始终以交付方式开头（环境变量/文件），再有授权/范围与用途、最后使用；行尾是「编辑/授权」、MCP 授权、「替换值」与删除。添加登录表单含名称、站点、用户名、遮罩密码、可选的两步验证设置密钥（遮罩、只写不读、保存后随表单丢弃）、用途、只读「所有会话」提示、共享复选「仅限这个确切地址」、可选的「更多字段」（字段名、值、遮罩勾选，最多 6 个）与「其他站点」（精确 https origin，最多 10 个）；保存走 `secret.set` 的 `kind:"login"`，登录值不进环境变量、文件或脱敏列表，只供填表。「编辑/授权」面板可改同一条目的可用 Bot（「所有 Bot」/「指定 Bot」多选，名字来自 `bot.list`）与登录的非密码元数据（站点、用户名、仅限确切地址、其他站点、额外字段增删、移除已保存的两步验证密钥）：已存额外字段留空保留原值，新增字段必须有值，删掉的字段连同密文删除；密码不在这里改，仍走「替换值」；保存走 `secret.update`。锁定态禁用「添加登录」「添加密钥」与「编辑/授权」，筛选计数仍显示。空态解释请求卡；搜索无结果是一行淡色文字。焦点落在添加名称、替换值、导入文本域，Escape 关闭行内表单。页脚：值在本机加密保存，只以 bash 环境变量或私有文件路径到达 Agent，保存后不可查看、只能替换。
- **项目拥有文件，实例拥有守护进程**：此前的形状把两条轴并排放进 `InstanceManagerDialog`，并给第二条轴配了四步挂载向导。那是同一个问题的第二个答案——「添加项目」已经在问主目录——而且把实例列表挤进半屏，于是对话框读成「1040px 的框，右半边是空的」。弹窗归应用顶层，打开时关闭来源菜单，内部点击不再随菜单卸载。现在按归属切分：**实例管理**只列出与管理实例（一个分区、一个主操作、页脚里那个危险色的断开用一条细线与列表分开），**添加项目**拥有项目的目录与源码文件夹，会话的**运行位置**决定由哪个实例执行。对话框按它实际持有的那一个列表定尺寸——`min(560px, 92vw)`、无最小高度、正文单列、名称列 96px——因为按两个栏位定出的框，在第二个栏位消失后读起来像布局失败。**行结构**不变，仍由 `ConnectionLocationRow` 提供：固定宽度的前导槽位、固定名称列、距行尾固定偏移的状态槽位、行本身即点击目标。「在哪里运行」绝不猜测：目录条目给出真实机器，非回环端点本身就是位置，没有目录条目的回环端点读作「经隧道转发」。添加实例改为先用**传输方式卡片**（SSH / Docker / WSL）开场，而不是让用户在心知所需之前先选一套词汇；每张卡片说明自己的用途并带各自就绪状态，容器或 WSL 用不了就在可选处直接写明，而不是等提交失败。然后只在该问的时候问位置：容器可以在这台机器或某台主机上，WSL 发行版按定义就在本机，SSH 主机本身就是远端位置——三者都问一遍，等于把卡片已经说过的话又说一次，表单读起来像两个互相竞争的选择器。而这组描述「项目在哪台机器上运行」的 chip 归**添加项目**：`workspace.create` 在那台机器上解析根目录，所以目录选择器必须问同一台主机。接收创建请求的那个 daemon 是解析出来的，不是猜的：本机项目归当前 daemon；指名的主机若是已存实例，先把 shell 切过去；主机没有对应实例则带原因拒绝；容器实例不按主机名匹配，因为它的端点是转发出来的容器端口，不是那台主机的守护进程。到达不了的 daemon 让请求失败，而不是退回到「当前恰好连着的那台」——这正是 bitfun 对其工作区 provider 写明的规则，也是那条记录否则会指向接收机器看不见的路径的原因。本版本到达得了的组合都提供：远端容器在对端用同一条 ssh 连接执行 docker，容器发布的端口也由这条连接转发回来，所以它是真选项而不是一句拒绝；远端 WSL 仍带原因禁用，因为 WSL 发行版是本机 Windows 的能力，对端没有东西可连。带主机的容器行**就是**远端容器——位置从主机事实读出，不另存一份，因此已存的记录无需迁移。两个「在别处运行东西」的种类共用主机字段，因为一台构建机上的守护进程与同一台机上的容器回答的是同一组问题。一个值只配一个控件：容器下拉列出探测到的结果，只有列表给不出该名字时才换成输入框。添加表单用共享的 `ConnectionManager` 的 `formOnly` 模式，所以添加实例与断线页由同一个组件渲染。入口是顶栏的当前实例胶囊（`InstanceButton`，坐在 `GuiHeader` 前导行）：它按去 token 的方式与已存行匹配、写明 shell 正连着哪台实例，它的菜单管切换，本对话框管添加与删除。契约：`apps/desktop/test/instance-manager-axes.test.tsx`（一条轴、没有第二个选择器、逐字段标签）、`apps/desktop/test/instance-manager-keyboard.test.tsx`（Escape 关闭对话框、焦点约束、唯一滚动容器、宽度规则只声明一次）、`apps/desktop/test/connection-locations-geometry.test.tsx`（真实 Chromium 下 1280 与 720：对话框宽度始终低于 700px、内部只有一个分区、行内偏移恒定）与 `apps/desktop/test/instance-button.test.tsx`（胶囊的命名、开菜单探测、切换／删除与顶栏顺序）。

