---
layout: default
title: 输入卡契约
status: living
summary: 输入卡的自动长高与专注形变、底排控件、语音条、统计行，以及图片预览。
scope:
  - apps/desktop/src/components/composer
  - packages/client/ui-composer/src/composer/HeroComposer.tsx
  - packages/client/ui-composer/src/composer/SessionComposer.tsx
  - apps/desktop/src/styles/gui-composer.css
  - packages/client-core/src/components/composer
lang: zh-CN
---

# 输入卡契约

[English](composer.md) | 中文

> 本文拥有输入卡：它怎么定高与形变、底排上放什么、卡内的语音条、统计行，以及它打开的一镜到底图片预览。共享浮层见 `docs/gui/design.md`；组件目录见 `docs/gui/components.md`；模型胶囊与它的菜单见 `docs/gui/model-menu.md`。

## 定高与聚焦
- **输入框**:Composer/HeroComposer 共享 `autosize`(data-focused 感知);专注模式 morph 必须用 `useLayoutEffect`(passive effect 会先画一帧全宽再回跳)。
- **专注模式输入框形变（⌘⇧E）**：输入框是在**改变形状**——紧凑框长成全高编辑器。浏览器支持 View Transition 时，切换在该 transition 里完成：wrap 只在专注切换自己的转场类（`gui-vt-focus`）下带 `view-transition-name: composer-surface`——挂在通用转场窗口上会让无关形变（命令面板、置顶）把输入框抓进顶层交叉淡化，读成输入框跟着闪烁——由一个合成组完成矩形形变，两侧快照各按自身尺寸绘制——这是「一镜到底」标准，不是手写的 height/translate 双动画。不支持该 API 时才走下面的 WAAPI spring 回退；在 transition 内会跳过 WAAPI 并冻结 CSS height 过渡，避免两条动画同时写 height（这正是最初掉帧的原因）。这些转场都是"仅共享面"：root 快照被丢弃，窗口其余部分不参与交叉淡化（整窗淡化看起来就是闪一下）。spring 语言不变：`springEasing({ visualDuration: 0.28, bounce: 0 })` 采样成 `linear()` 停靠点，驱动 WAAPI 动画。这里是**临界阻尼**、刻意不过冲：输入框贴着底边，任何过冲都会把上沿顶出正在长入的表面，收敛过程读作「撞到窗口边缘弹回来」；空态表单同样是 280ms、零过冲，两种状态必须同一种观感。该动画走 WAAPI，CSS 的 `@media (prefers-reduced-motion: reduce)` **管不到它**，所以减少动态效果的判断在 JS 里显式做，并在钉住任何东西之前就返回。快速连按toggle 会 `anim.cancel()` 取消在飞的那个动画，而不只是挡住它的 release 回调——两条动画每帧写同一个 height 正是当初帧率崩掉的原因。`gui-composer-wrap--morphing` 标记则压住 wrap 自身的 CSS `transition` 与 textarea 的自动长高过渡，避免形变期间同一属性被双驱动；它同时让写 composer inset 的 `ResizeObserver` 在形变窗口内静默——逐帧发布会让整个视图重渲染并重新测量虚拟转录（空态没有这个 observer，所以从不掉帧）。目标 inset 在形变开始时（钉住目标高度后）发布一次，release 时再发布一次。
- **图片预览是一镜到底的共享面**：输入框附件、会话图片画廊与「预览→画板编辑」都在 surface-only View Transition 里完成（root 快照丢弃，不会整窗闪）。lightbox 舞台带 `composer-image` / `transcript-image`，画板带 `sketch-stage`；不支持该 API 时回退到 WAAPI 飞行或普通淡出——各路径的遮挡时序一致（见 implementation.md）。草稿/画板图片同样预览优先：单击打开预览，编辑按钮（或双击 chip）再进画板。图片组是替换而不是交叉淡化，缩略图的玻璃/强调色不会盖在照片上；预览→画板由宿主在同一个 update 里关闭 lightbox——lightbox 自己先关会启动第二次转场。欢迎页 ⇄ 会话的输入框是一个常驻宿主（openchamber 的布局）：wrap 挂在场景层之下、按当前卡片实测定位（所以 session-info 侧栏收窄列宽也会跟随），两张卡片只是它背后的表面。翻转时移动的是这一个节点（translate FLIP），卡片在它周围交叉淡化——不会再挂第二个输入框，也不会用 View Transition 去配对两套皮肤；草稿、附件、焦点都留在同一个节点上。欢迎座位把 wrap 撑满卡片，由 hero 根节点自己居中内部区块（与它还住在卡里时一致）；会话座位贴底，专注模式仍留在流内（宿主盒沿用卡片高度，尺寸形变的目标高度与以前一致）。飞行以输入卡本身为锚点而不是座位：欢迎座位比它居中的卡更高，真正被看作移动对象的是卡片自己的矩形。卡片入场只做透明度，也是同一个原因——会让卡片上移的入场动画会在飞行下面拖动被测的宿主。`surfaceOnly` 现在是有命名面的形变的默认值（含对话框）；只有普通布局转场（`withViewTransition`）默认保留整窗交叉淡化。
- **空态强调是一次入场而不是常驻循环**:欢迎页显示后让输入框光带跑 3 秒后停止——聚焦输入框不再重新触发,锥形渐变重绘不再和输入抢帧——专注模式完全不显示。创作类型 chip 各带一个图形,chip 排靠扫视即可区分;产物画廊在扫描到多种类型时才出现类型筛选。

- **输入框实时 Markdown**：设置 → 通用 → 输入 保存 `musepi-gui-composer-markdown`（缺省为开）。`ComposerEditor` 在原始草稿上绘制标题、强调、行内代码与围栏代码块；发送、复制与撤销仍使用这份原文。关闭后立即回到纯文本。输入法映射见 `implementation.zh-CN.md`。
- **输入框形态（方框默认 / 胶囊偏好，W574）**：设置 → 外观保存 `composerInputStyle`（`localStorage` 键 `musepi-gui-composer-input-style`，缺省为方框）。两种编辑器都在自己的元素上发布 `composerForm` / `composerContentHeight` / `composerFormThreshold`：textarea 来自去除过渡后的滚动探测，`ComposerEditor`（CodeMirror）在 `requestMeasure` 中读取 `view.contentHeight`，阈值均按各自行高与内边距计算（padding + 1.5 行；会话静态底线为一行）。`ComposerFrame` 只观察自身 shell 子树，多个输入框互不串读；胶囊偏好下内容在单行内时整颗外壳与内框变为胶囊（`--radius-full`，隐藏附件/引用/底排行与 spotlight 光晕），并在下一帧按写入的阈值复核；折行、多行、带附件或欢迎页主输入框（`frameOnly`）保持方框。外观头图预览跟随 `inputStyle`（隐藏工具行、长占位省略号）；外观设置行把渲染时取文案的 `Segmented` 放回 `.gui-settings-field-control`，低于 600px 纵向排布。

## 底排控件

- **托盘才是玻璃面，输入卡只复用它的边**（`gui-composer.css`）：外壳浮在页面之上，所以 `.gui-liquid-glass` 挂在外壳。托盘里的子元素弯不到背后的东西（采到的只是托盘自己的填充），所以内层卡只复用材质的 1px 边——上下两条亮带，以及夹在它们之间的左右暗线，四角不闭合。托盘把共享中性色叠到 62%，配 14px 磨砂——参考实现的 thick 档——在滚动文字上仍可读，但不会变成一块板；「外观 → 玻璃底色」会一次清掉所有 pane 的底色。

- **托盘上的每个控件都穿同一套 on-pane 材质**（`gui-composer.css`）：顶部的项目／记忆／连接器 chip 与底排的审批、设计风格、圆图标、模型胶囊、排队与发送控件是**同一组**——都取材质自己的 1px 边（上下两条亮带、左右两条细暗线、托盘同款的底部暗渲）、加同一中性色的再厚一档 tint（`--glass-on-pane-tint`）和对角高光。它们**不带** `backdrop-filter`：pane 是它们的 backdrop root，磨砂只会弯一层已糊的填充。这圈边不是 border，而两条亮带把左右暗线在上下断开，轮廓因此不会合上。hover 是再加一档 tint 加一圈落影；armed 状态只让**颜色**承载状态。欢迎页的建议 chip 落在托盘下方，所以它们本身就是 pane。
- **一个 class 只有一个归属:`.gui-approval` 属于审批卡片,不属于 footer 胶囊。** 这个 class 同时被审批**卡片**(`ApprovalCard.tsx`,它画 `--color-warning-soft` 是正当的)和 footer 胶囊(`approval-mode-button.tsx`)使用,改这个共享类就会给无边框胶囊底下画出一整个警告色胶囊。所以 footer 胶囊带 `--pill` 修饰类清掉 padding/radius/background(`padding: 0; border-radius: 0; background: transparent`),而不是把共享类改透明。**改共享 class 前先 grep 全部使用点。**

**伙伴。** 桌宠——眼动、头像预设、主题跟随色板、尺寸、装饰、配饰、两个窗口、气泡与快捷胶囊——由 [`docs/gui/companion.md`](companion.md) 拥有。


## 语音输入

- **30px 胶囊是动效预算,不是文案预算**(`composer/action-buttons.tsx` 的 `VoiceButton`):按钮只通过染色 + 脉冲(录音中)与 spinner(转写中)承载状态——秒数时钟、相位文案、取消提示永不回灌。控件装不下自己的反馈时,把反馈挪到装得下的地方;在胶囊里缩小字号读作坏了,不是紧凑。
- **反馈长在输入卡内部，但不再套一层方框**(`VoiceStatusStrip`,composer children、textarea 上方——与错误胶囊同位)：紧凑状态带以玻璃麦克风、阶段文案和实时识别文字为主，波形只辅助显示音量；右侧使用 Esc 键帽与取消文案。录音显示红色麦克风和计时，转写切换为品牌色处理环，整个等待期都保留反馈。经 `role="status"` / `aria-live="polite"` 播报。
- **真实音频驱动视觉状态**：麦克风 RMS 直接缩放波形与多层声环，不播放自主循环假波形；转写阶段移除波形，避免误认为仍在录音。临时识别文本优先占据弹性预览区，无文本时显示当前阶段提示；窄输入框先隐藏辅助波形，再收起取消文字。减少动态效果时保留静态状态、进度和全部文字，停止波形过渡与处理环旋转。
- **预览与正式文本分流**（`use-dictation.ts`）：`partial` 只更新临时预览，`segment` 才插入正式文本。任一分段为 `uncertain` 时整段只保留草稿并禁止自动提交；`reject` 不产生转写。取消后迟到事件全部失效。停止录音后仍立即进入转写相位。
- **声纹录入使用固定且垂直居中的 `DialogFrame`**：四段朗读加一次独立验证，显示真实进度，只保留一个主操作。液态玻璃圆球区分准备、录音、处理、单段通过、失败和完成；录音由真实 RMS 驱动，处理态旋转，通过与完成提供短促的落定反馈。失败保留当前段并提供重试，完成后显示明确的完成操作。减少动态效果时保留静态进度、状态文本与错误。音频计算向量后立即释放，本机只保存声纹向量。
- **语音设置保持完整且可管理**：权威的 `voice` 标签与 `Speech` 分组统一承载语音输入、朗读、语音供应商和 Live Voice 控件，不再拆分到供应商与交互页面。语音包详情与完整设置页共用同一输入设备控件：设备菜单旁直接显示实时 RMS 电平，支持热插拔刷新以及内联权限或可用性反馈。不需要独立检测按钮，也不增加另一块录音面板；关闭或隐藏所属界面立即停止采集。停用 STT 或 TTS 包只隐藏对应依赖控件、模型选择器和测试操作，持久化的领域设置保持不变，重新启用后恢复显示。已缓存 STT/TTS 模型经确认后可删除；先停止对应 worker 再清缓存，当前页面不会立刻重新下载刚删除的模型。


## 统计行

> 范围：一条跟随 composer 常驻的统计行——时间/用量两颗丸，把会话性能与 token 账目摆在输入框旁，吸收 dsh 0.2.0 的 composer-dock 统计，**零新增统计 RPC**。

### 布局与落点（决策①——方案 A）

- `ContextRing` 留在原胶囊排（`footerRight`）不动。统计行是 composer footer 排**下方的一条独立新行**，经 `ComposerFrame` 新增的 `belowRow` 插槽渲染在输入卡磨砂面之外（与 `aboveRow` 对称），与 `footerRight` 同一网格右对齐；初始、空数据和两丸皆隐时保留 32px 最小行高并显示 `—`。
- 挂载跟着 composer 走（不挂聊天 transcript），transcript 滚动时数字保持可见——dsh `conversation.composer.dock` 同款。

### 玻璃与动效（§5s 层级，零新 token）

- 丸休眠态：**L1 card**——基材+缘取自 footer-pill 家族配方（`.gui-stats-pill` 加入 gui-composer.css 的家族选择器组；状态由颜色承载，遵守批次 C1 纪律）。
- 浮层：**L2 float** 走唯一 `.gui-menu-popup` 配方（`useFloatingMenu`，两阶段仅 transform 入场）——与批次 C2 同一收口契约；丸不得自声明 background/backdrop-filter/box-shadow。
- 动效：丸入场 180ms `var(--spring)`（§5s 时长阶梯的 chip 档）。浮层定位与动画分层：外层锚点始终保留 `translate(-50%, -100%)`，内层执行匹配的进入/退出 morph。

### 两颗丸（决策②）

- **时间丸**——`N 轮 M 步 · tok/s`（轮数 · 步数 · 解码速度）。popover 明细行：模型用时（请求墙钟合计）/ 工具用时（tool-call→tool-result 墙钟合计）/ TTFT（均值）/ 输出速度——有数据才开行；窗口**完全无计时数据**时退化为纯读数、不开 popover（dsh 契约）。
- **用量丸**——`总 tok · 缓存命中 %`。popover：input / cacheRead / cacheWrite / output 精确分桶（cacheWrite 为 0 时该行消失，dsh 同款）。

### 数据契约（决策③——零新 RPC）

- **token 数字读 daemon 持久投影**：`session.contextUsage` 已返回 `usage { input, output, cacheRead, cacheWrite, totalTokens, cost, cacheHitRate }`（TUI `cache_hit` 同款，daemon 侧计算）。Composer 已为 ContextRing 轮询该 RPC——统计行消费同一份 state。总量 = input + cacheRead + cacheWrite + output（计费输入三桶 + 输出）。分页/压缩永不改写这些数字。同会话 RPC 失败或返回 null 时保留最后有效读数；切换会话立即清空，等待新会话响应。
- **时间/轮/步数字走可见窗口 fold**（`deriveWindowStats`，`apps/desktop/src/lib/derive-window-stats.ts`）：daemon 没有逐轮计时投影，fold 回答「屏幕上有什么」，字段名刻意与 dsh `WindowStats` 同形，便于日后整体替换。
- **Fold 口径（契约测试守在 `apps/desktop/test/derive-window-stats.test.ts`）**：
  - `turns` = 窗口内非 synthetic 用户消息数；`steps` = **已 settled** 的 assistant 消息数（有 `stopReason`——流式中的条目还不算一步）。
  - `llmMs` = 已 settled 步的 `AssistantMessage.duration` 之和；`ttftMs`/`ttftSteps` = 记录了 ttft 的步的和/计数。
  - `decodeMs` = 兼有 duration 与 ttft 的步的 `max(0, duration − ttft)` 之和；`decodeTokens` = 这些步的 `usage.output` 之和；展示速度 = `decodeTokens / (decodeMs / 1000)`。
  - `toolMs` = `toolCallId` 配对且**双方都在窗口内**的 `max(0, toolResult.timestamp − 宿主 assistant.timestamp)` 之和；配对不全的不计入。
- **性能边界**：fold 对可见尾部 O(n)（≤ ~200 条）。允许每渲染重算（字段读取很便宜），但行组件以派生数字 + usage 身份做 `memo()` 门控——流式 delta 不改任何 settled 数字，比较器判等即不重渲染（契约测试守护）。

### 简洁/详细两档（决策④）

- 设置项「性能与用量」（设置 → 外观 → 聊天分区 `ChatSection`）：Segmented **简洁 / 详细**，渲染端 localStorage 键 `musepi-gui-stats-mode`（默认 `detailed`）+ `musepi-stats-mode-changed` 窗口事件——与 `musepi-gui-chat-*` 同款偏好模式（GUI 专属偏好，零 daemon 改动）。
- **详细**（默认）：两颗丸带 popover，如上。
- **简洁**：只剩两个纯读数——解码速度与缓存命中——且各有数据才显示；无 popover、无计数。两者皆空 → 稳定行显示 `—`。

### 交互契约

- 两个 popover 共享一个 open 位——开一个关另一个（`useFloatingMenu` 模块级互斥已全应用强制）。
- 全空（无步数、无 token）→ 稳定行显示 `—`；纯用户消息的窗口只把计数丸显示为纯读数。
- 数字不随分页/压缩跳动：token 数字有投影背书；窗口数字只在窗口 settled 内容变化时变化。


## 周边细节

composer 周边的四个回归，同一个根因模式：布局没有为异步挂载的行预留位置。

- **`conversation.composer.dock` 是输入框下方的插槽**（修订此前一切「上方」措辞）：宿主把它挂在 `ComposerFrame` 的 `belowRow`，自成一行（`.gui-composer-below-dock`），位于输入卡正下方并自居中。读数类插件（性能与用量）属于 composer 的页脚行；上方 dock（`gui-composer-dock`）只放输入状态（连接器、消息队列、swarm）。会话状态不属于输入区 chrome：待办清单与后台任务 HUD 住在头像岛的 pod 层（见 `design.md` → The island's pod deck）。插槽表在 `collab-proto/extension-slots.ts` 里标注位置，daemon 侧契约保持一致。
- **插件平台面**：编译后的插件模块把 `React` 绑定到 `window.MusePiReact`，现在它是宿主命名空间展开 + `react-dom` 的 `createPortal`（react 命名空间里没有——用 portal 弹自己浮层的插件一打开就崩，报 "React.createPortal is not a function"）。peer-client Web 入口的同名暴露同样修正。
- **Tail-inset 暖机**（`lib/composer-tail-inset.ts`）：resting 高度的最小值只在首个真实测量后的 2 秒窗口结束后才开始锁存。结构性行（连接器 chip 在其 RPC 之后、插件行在 registry import 之后）都在该窗口内落地；把异步前的最小值锁存会冻结预留高度过小，转录区最后一行会整个会话藏在那些行下面。暖机期内只预留当前高度；暖机结束后恢复原「史上最小」语义（打字增长仍吸进 80px 间隙）。
- **连接器面板设计**：弹窗行换自绘复选框（accent 底 + clip-path 勾选，`appearance: none`——原生蓝色方块破坏玻璃材质），头部带标题（面板名 + 服务器数，操作链接右对齐），280px 上限。收窄态 chip 只读 `{已选}/{总数}`——「连接器」字样只留在默认态。

