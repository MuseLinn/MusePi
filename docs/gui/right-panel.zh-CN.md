---
layout: default
title: 右栏契约
status: living
summary: rail、标签带与 git 面板——同一个工作区，同一个宽度，同一个活动表面，一套入口规则。
scope:
  - apps/desktop/src/components/ContextPanel.tsx
  - apps/desktop/src/components/RightRail.tsx
  - apps/desktop/src/components/surface-tabs.tsx
  - apps/desktop/src/components/git-panel.tsx
  - apps/desktop/src/lib/panel-tabs.ts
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

### 模型选择器(provider 复合键)

- **模型身份 = `provider/id`**,绝不是裸 id——两个供应商可提供同裸 id(opencode-go / opencode-zen 都出 `deepseek-v4-flash`):收藏(`musepi-gui-fav-models`)、DEFAULT 图钉(`modelRoles.default`)、选中态、角色行赋值全部按 `provider/id` 键控(旧裸 id 条目兼容匹配、toggle 时清理);`session.setModel` 携带 `provider` 让 daemon 精确解析(daemon 侧 provider 限定查找已加)。
- **composer/欢迎页**模型菜单行 = 模型名 + provider 徽标 + 收藏星 + **DEFAULT 图钉**(target 图标,当前默认实心)——点图钉即写 `modelRoles.default`(设置页 DEFAULT 角色同键,两边一致);菜单固定 480px 宽、420px 高，窄窗口钳到 `calc(100vw - 24px)`。
- **单触发、单菜单(ds-bot parity)**:composer/欢迎页胶囊是**一个**按钮——模型品牌图标 + 模型名 + 思考等级（`gui-model-capsule-level`，安静的后缀读数，不是控件）。等级在**模型菜单里**选：`ThinkingSection` 把头像岛同一条 ladder（`LadderSlider`，每档一个圆点、`off` 与 `auto` 都在、超过模型上限的档位空心）放在模型列表下方，并且**坐在一张内层卡片里**：弹层表面是 `--radius-xl` + 4px 侧框，所以这张卡片取 `--radius-lg`（12 − 4），与包着它的卡片同心——就是输入框外层 shell 与内层 frame 的那套配方。以前的整幅分隔条读成列表下面又接了一节；一张内凹卡片读成菜单自己的一部分，因为等级本来就是同一个决定的另一半。一个决定拆成两个按钮，用户得猜哪个管等级；现在模型行决定跑什么、下面的 ladder 决定想多深。未传或 `efforts` 为空则不渲染 ladder 与分隔线。新建 bot 弹窗的模型选择器（`BotChoicePicker`）带同一段，因为 bot 把等级存进模型选择器本身（`provider/id:level`）。composer frame 宽度不足时模型名与等级一起收成品牌图标（`@container` 以 `.gui-composer-frame` 为基准，180ms 淡出，`gui-motion-off` 瞬切）；胶囊先于底排换行而收缩，拥挤的动作行既不会把它挤没，也不会把控件顶到第二行；hover 高亮贴合胶囊。零新 RPC：ladder 仍来自 `models.detail` / `session.thinkingInfo`，`getSupportedEfforts` 语义未变。
- **筛选 rail（magpie 对齐）**：菜单主体是 rail 与列表并排，rail 完全照参考的几何——43px 一列、31px 方块、3px 间距，滑块同样 31px，原生滚动条隐藏（该列只有滑块会动）。每个 rail 项只有图标：网格（全部）、星（收藏）、24px 分隔线，再每个供应商一个品牌图标。名字来自 rail 自己画的 tip（固定贴在图标右侧，贴近窗口边缘时翻到左侧；首次悬停 450ms、相邻图标立刻显示；rail 滚动时隐藏）——不用原生 title，它落在指针下面会盖住下一个图标。hover 点亮整行，按下缩到 .94，选中项的图标沿与滑块相同的 220ms 曲线放大 4%。切换筛选时是**列表**做交叉转场：75ms 向离开的一侧滑出并淡出，行在透明时替换，再 190ms 从进入的一侧滑入（`gui-motion-off` / 减少动态效果下瞬切）。一次只列一组，可见行不重复。收藏是**快捷入口**，不是独占视图：被收藏的模型仍留在其供应商分组里。收藏筛选只列收藏（不再按供应商重分组）；最近保持快捷入口，不在供应商分组中重复。`inline` 座位（Agent 标签页、bot 选择器）不渲染 rail。rail 内 ↑↓ 移动 rail 焦点，不扰动列表的键盘高亮。
- **一个菜单，一个宽度**：卡片是 `width: 480px`（窄窗口钳到 `calc(100vw - 24px)`），不再用 `min-width`/`max-width`。作为定宽弹层的 flex 子项，较窄的分组以前会把整张卡片挤窄，切换 rail 时搜索框会跳、行会重新截断；定宽让切换筛选变成内容变化而非布局变化。高度同理固定 420px：用 `max-height` 时搜索 + 列表会随滚动条与行加载状态重新测量，底部锚定的弹层会肉眼可见地跳。
- **两个滚动容器都羽化，滑块按实际盒定位**：rail 与列表都带 `gui-fade-scroll` 并挂 `useScrollShadow`，各自在真正溢出的那一边淡化自己的内容——一行被硬切断读起来像列表被截断，而不是后面还有；供应商一多，rail 就会溢出。滑块的位置、尺寸与行程都取自活动行自己的两个轴（`offsetLeft`/`offsetTop`/`offsetWidth`/`offsetHeight`），不用带 padding 的常量：rail 的内边距、分隔线与隐藏滚动条槽都会挪动内容盒，此前写死 `left: 5px` 让滑块偏离每个图标 3px。
- **滚动即加载，没有"显示更多"按钮**：列表先挂载 `MODEL_LIST_INITIAL_ROWS` 行，读到距末尾 `LIST_GROW_AT_PX` 以内时再补 `MODEL_LIST_GROWTH_ROWS` 行。滚动本身就是"要更多"，列表正中的按钮会被读成需要操作的折叠项，在 400 个模型的目录里它常年卡在行与 ladder 之间。收藏与最近始终全量渲染（用户自钉、通常很少，且收藏分区自己持有拖拽排序，必须看到全集）。
- **折叠要有缓动，筛选不能被自己锁死**：折叠分区的高度是动画的（240ms，`cubic-bezier(.22,1,.36,1)`）——折叠时该分区的行必须**保持挂载**，因为决定挂多少行的预算不能同时决定可见性：在启动折叠的同一帧把预算清零，`Reveal` 就没有任何内容可量，过渡退化成 `0 → 0`（瞬切）。可见性归折叠，不归行预算。在左侧栏选中某个供应商，就是「我要看这个供应商的模型」，之前记录的折叠不该拦路：筛选视图始终显示行，头部保持隐藏（已经没有可折叠的东西，而 rail 本来就说出了供应商名）。在此之前，在全量列表里折叠过的供应商，从左侧栏点进去会得到**一个空列表**，而它唯一的控制——头部——也被隐藏了。
- **一个内缩量，一套圆角**：弹层是 `xl`（12），它里面每一层表面都在那 4px 侧框内取 `lg`（8）——就是输入框 16 → 12 的那一步往下降一级。规则就这么简单：内缩量统一了，两个子角落就不可能在「弧线从哪开始」上打架，而那种不一致正是「这些圆角和输入框对不上」的来源。搜索框以前是唯一内缩 12px 的子项（侧框之外还加了 8px 外边距）却仍按 8 圆角，弧线起点和紧邻的行不在同一处；标题、行、底部快捷键提示也统一到同一条 8px 文字基准线上（10 / 8 / 12 三个内边距让说明、模型名和提示落在三条竖线上）。
- **供应商分组内一行，供应商不可辨时两行**：供应商分组的行是 `品牌图标 · 名称 · 能力图标 · 上下文 · 图钉/星/勾`，34px、7px 圆角，列表在自己的盒子里绘制（`contain: paint`）。快捷分区（收藏、最近）**混**了多个供应商，所以它的行多一行淡色供应商名（10.5px/12px，`--color-text-faint`）并长到 42px：两个供应商可能同名又同图标（`agnes` / `agnes-global`），光看图标分不出来。重复分区标题的供应商 chip 已从供应商分组中去掉（图标和选中的 rail 行已经说明），"文本输入"图标去掉了（所有聊天模型都有），星/图钉各用一个 sprite 图标而不是两层 fill-wipe。列表滚动条是主题 faint/muted 配色的细圆滑块，不是系统的箭头加轨道——毛玻璃卡片旁边再留一条系统沟槽会读成第二块面板。
- **模型品牌图标(`@lobehub/icons`,MIT)**:胶囊左段与模型菜单行均按 `provider` 渲染品牌 logo(Mono 单色变体,`size 14`;`model-brand-icon.tsx` 内联 24 个 provider→图标映射 + 按 modelId 子串兜底),未知 provider 回落 oc-icons `ai-agent`;深度导入(`@lobehub/icons/es/<Brand>`)保证 tree-shaking 只打包用到的品牌。
- **角色思考等级动态**:角色行 thinking select 渲染 `resolvedRoleModels[role].efforts`(daemon `getSupportedEfforts`,模型无 thinking 支持则为空)——绝不固定七档;每次角色模型变更经 `applyRoleModels`(set 成功后重拉 resolvedRoleModels)让"自动选择"派生行与等级列表即时刷新。
- **供应商配置入口按真实认证方式归一**：浏览器/设备授权供应商提供「登录」，纯 API Key 供应商只提供一个「导入 API Key」入口，不再用两个按钮打开同一套密钥提示。设置页与首次引导共用该规则；导入失败会留在弹窗中显示。

### 获取可用模型(自定义供应商表单)

- **配置界面形态**:添加自定义供应商是**规范弹窗**(DialogFrame,`gui-dialog--settings`),由「自定义供应商」tab 内点击「添加自定义供应商」打开——**不是独立 tab**(用户反馈:添加自定义供应商应是有设计规范的弹窗;旧 add-tab 已移除)。Base URL 与 API 协议(openai-completions / openai-responses)确定后点「获取可用模型」——**只对 OpenAI 兼容协议可问**:anthropic-messages / google-generative-ai 没有可读的模型列表,错误提示引导手工填写(discover-models 同哲学:配置期对草稿的一次性询问,不写任何配置)。**引导界面(OnboardingOverlay ProviderSetup)的自定义表单同样提供「获取可用模型」**,不必手填 model id。
- **询问即草稿**:RPC 参数 = 表单当前值(baseUrl/api/apiKey/provider 名),**apiKey 仅用于这一次询问、daemon 绝不落盘**;无 baseUrl 时按钮禁用并 hover 提示「请先填写 Base URL」。
- **候选弹窗**(DialogFrame,始终挂载由 `candidates !== null` 驱动,嵌套于配置弹窗内):勾选列表(id + name,端点序)+ 全选/取消全选(全选时「取消全选」)+ 「添加所选」;采纳后候选并入表单模型列表(`adopted`),每行带删除;错误(协议不支持/401/404/端点无模型)内联展示在按钮下方,不弹窗。
- **提交语义**:`models.add` 的 models 数组 = 已采纳列表 + 手工单条(modelId/modelName/compactionModel)合并;校验改为「供应商名称、Base URL 与至少一个模型为必填」——单条与采纳列表至少满足其一。
- **成功反馈**:保存成功关闭弹窗,返回「自定义供应商」tab 在添加按钮原位置显示短暂「供应商已添加」反馈(2.5s 后消失);引导界面显示 added 卡片。

### 看板画布与组光效

- **画布自适应**:`.gui-board-surface` 布局宽固定 BASE_W(1092),`transform: scale(容器宽/1092)` 适配窗口;effect 依赖 `activeId`(挂载时 home 视图 ref null → deps `[]` 时 scale 永驻 1,画布 1092 布局溢出被裁——已修);`overflow-x: hidden` + `overflow-y: auto`(transform 不改布局,窄窗口必出横向滚动条伪影)。
- **ChromaGroup 组光效**(reactbits ChromaGrid parity,`components/ChromaGroup.tsx`):容器 pointermove 写 `--cg-x/--cg-y`(零 re-render),`.gui-chroma-glow` 纯 CSS 三层 RGB 错位径向渐变 + `mix-blend-mode: screen` + hover 淡入 + `gui-motion-off` 隐藏——**一个共享光晕同时照亮组内所有卡片**(看板画布 + 模型供应商网格);伙伴预设/桌宠市场**不适用**(滚动密集小卡网格上整片背景泛光 + 固定 inset-0 在滚动容器被裁——用户实测回退)。
- **合集预览是静态的同心圆角卡面**：预览按宽高共同适配且不放大，内层圆角随预览单元格 padding 递减。行情、历史、音乐和视频卡保留深色辨识度，同时共享标准玻璃高光、边框、阴影与主题强调色。实时请求、刷新定时器、音频分析和播放只属于真实看板，不在合集页启动。

### 设置搜索与新建项目

- **设置搜索**:侧栏搜索过滤**配置项级**(section label 或 `SECTION_SEARCH_TERMS` 关键词命中,双语);内容区匹配行 `.gui-settings-match`(accent 13% 底 + 24% 描边)命令式高亮 + 首个匹配 `scrollIntoView`(新查询/section 切换滚一次,继续打字不滚防抖动);`aria-hidden/inert` 折叠行跳过。
- **搜索规则（2026-11-21）**：列表搜索按用户的输入方式匹配，而不是按数据的存储方式。匹配折叠全半角、大小写与变音符号（`web` 命中 `ＷＥＢ`，`lodz` 命中 `Łódź`），名称接受词首子序列（`cpt` 命中 `Compact`）；描述、配置键与不透明 id 只接受连续子串，散落在长句里的字母不会变成噪声。标签的每种语言都是独立键，所以设置行、设置页、命令与会话标题在任一界面语言下都能用中文或英文命中。结果按「标签优先」分层——精确、前缀、子串、词首子序列、描述——空查询保持列表自身顺序而不是重新排序。唯一实现是 `TextSearchIndex`（`packages/client-core/src/lib/text-search.ts`，契约见 `docs/gui/components.md`）；新增搜索框必须用它，不得再写 `toLowerCase().includes`。会话正文搜索（`session.search`）与插件市场保留各自的索引。
- **新建空白项目**(kimiwork parity):侧栏项目 tab「添加项目/远程」菜单 + composer 项目菜单 → DialogFrame(名称 + 父路径 native picker)→ daemon `fs.mkdir { cwd: 父路径, path: 名称 }` → 打开 + `musepi-gui-project-added`;保存按钮双字段齐备才启用,失败内联展示。字段 = label 上控件下的紧凑布局(`gui-settings-field` 两列 grid 在紧凑弹窗里会把 input 挤到 76px)。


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
- 默认每表面预算维持 `PANEL_TABS_MAX_PER_SURFACE = 12`（openchamber parity）：逐出消耗该表面最旧的非活动标签。「+」遇预算打满时聚焦最旧标签并 toast 提示，不静默逐出。浏览器投影不设该上限，因为关闭投影也会关闭对应受管 guest；纯展示预算不得静默销毁浏览器会话。
- 溢出横向滚动，沿用现有左右羽化（`--gui-fade-x`，gui-chat.css horizontal 段）；标签带永不折行。

### 标签交互

- **右键菜单**：浏览器标签提供随状态变化的动作列表——在右侧新建、刷新、复制、重命名、复制网址、外部打开、静音/取消静音、关闭、关闭其他、关闭右侧。空白页禁用页面动作；外部打开额外要求 HTTP(S)；最右侧标签禁用关闭右侧。复制浏览器标签按源 URL 新建受管标签而不是复制面板身份，用户重命名在本次运行内覆盖后续页面标题。其他表面保留复制、关闭、关闭其他与关闭全部。菜单动效与材质走 §5u（L2 float 配方 + `--spring-liquid`）。
- **面板状态按会话隔离**：右侧面板标签布局以聊天会话为存储键，受管浏览器标签带 owner 会话。切换会话恢复该会话自己的分栏、标签顺序和浏览器标签；其他会话的标签与 webview 保持挂载但不可见，因此 A 会话的网页不会出现在 B 会话。Agent 揭示只在活动目标属于当前会话时生效。
- **标签拖拽护盾**：拖动面板标签时挂载与面板宽度拖拽相同的固定手势护盾，层级高于页面宿主。指针越过浏览器 guest 时 dnd-kit 仍持续收到 move，因此浏览器标签也能正常同列排序并拖到右半区分栏。
- **两种布局共用一个头部行**：单栏与每个分栏都经同一个头部行（`PanelHead`）渲染标签带，行高、内边距、分隔线与底部留白由该行持有；标签盒是其中唯一可收缩的部分，加号与窗口按钮保持自身宽度。标签带不再重复声明这套几何，因此开关分栏不会再改变标签行的高度。新列从分隔线处滑入，拖拽时右半区的分栏目标淡入，被拖动的标签呈现抬升；`gui-motion-off` 与 `prefers-reduced-motion` 会同时关闭这三处动效。
- **落点判定**：`lib/panel-tab-dnd.ts` 为每个指针位置给出唯一判定，避免 `closestCenter` 在标签与整列区域之间来回跳。命中最小的包含盒优先，所以标签胜过包含它的整列；在拖动标签自己所在列的空隙松手时，重排到该列最近的其他标签；右半分栏目标不会回退成标签，因为它表示“新建一列”；在标签带外侧松手仍可落在 48px 内最近的标签上。跨列判定仍以列区域为准。
- **分栏分隔线**：两列之间是一条 7px 命中带、中间一条 1px 细线（VS Code sash / dsh divider 语义）。拖动按指针位置换算列 0 占轨道的比例，每列至少保留 160px；面板窄到放不下两列最小值时，下限退化为各占一半（另有 15% 的结构下限）。双击回到均分，聚焦后 ←/→ 每次 2%、按住 Shift 为 10%。比例随该会话的面板布局持久化，旧布局缺少该字段时按均分处理。拖动期间挂载与面板宽度拖拽相同的全屏手势护盾，指针越过浏览器 guest 也不会中断。
- 拖拽排序沿用现有 dnd-kit 实现；drop 只重排，不改变表面归属。
- 每个标签的关闭钮（×）：悬停显现，沿用现有样式；关闭活动标签激活其右邻（既有行为）。关闭浏览器投影也会关闭对应受管 guest，宿主侧发起的关闭则移除投影。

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
- **更改差异**：现有文件树展开为只读 `MonacoDiffEditor`，不替换文件树、暂存操作或面板页签。编辑器沿用 `musepi-gui-chat-difflayout`：内联和并排是固定模式，动态模式在宽度低于 720px 时转为内联。长段未修改区域折叠；工具栏显示当前差异位置，并提供上一处／下一处导航。二进制、过大或无法读取的内容保留原有补丁视图。
- **同步行**（`GitSyncControls`，挂在子页签栏上，三个 git 页签都够得到）：获取/拉取/推送图标钮 + 上游 `↑n ↓m` 计数（每次操作后重读 `git.status`；错误截断显示在按钮旁）。拉取**永远走变基**（`git pull --rebase --no-autostash`）——不产生合并提交，脏树大声报错而不是静默 autostash。
- **daemon RPC**（模块级 `runGit(cwd, args, timeoutMs)` 助手，与 `runGh` 同构）：`git.fetch`（`fetch --all`）、`git.pull`、`git.stashList`、`git.stashPush`、`git.stashPop`、`git.stashDrop`；`github.prs` 新增透传 `state` 参数（`open|closed|merged|all`）。`legacy-routes.ts` 白名单顺带补了之前漏掉的 `git.push` / `git.identity`（漂移修复——列表落后于处理器）。
- **看板状态过滤**：`PrPane` 按选中状态拉取（`PR_STATE_SEGMENTS` 在打开/已关闭/全部之外加了 已合并/`merged`）——gh 原生支持 `merged`，无需客户端过滤。详情里的标签/审查者变成可移除芯片（`gui-chip-x` 上的 × → `github.prEdit removeLabels/removeReviewers`，仅限打开的 PR）。
- **设置 Git 页账号卡**：`github.authStatus` 现在返回 `source: "oauth" | "gh-cli"` 和 `updatedAt`；卡片区分 设备授权 / gh CLI 两种来源（以前两种都写 gh CLI——是实打实的显示错误），设备授权连接的还显示连接日期。

本轮明确的非目标：hunk 级暂存/丢弃（需要字节级补丁校验）、历史里的合并/变基/cherry-pick、分支删除/重命名、GitHub 多账号（daemon 单 token）、GitLab/Linear 供应商。

