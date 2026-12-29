---
layout: default
title: 动效曲线与经典微效
status: living
summary: 消息飞入弹簧曲线、零样式跳变飞行契约、插件扩展缝以及经典微效库在 MusePi 全产品的落点规划。
scope:
  - packages/client/motion
  - packages/client-core
  - apps/desktop
---

# 动效曲线与经典微效

[English](motion-effects.md) | 中文

MusePi 设计系统与动效体系按职责分为 5 类资产：

1. **视觉基础与材质（Foundations & Materials）**：`tokens.css`、液态玻璃 `gui-liquid-glass`、滚动条皮肤（`ui-theme`）、季节氛围皮肤（`ui-seasonal-touches`）。
2. **交互控件（Controls）**：`@musepi/client-ui-primitives/controls`。
3. **信息与状态（Data & Status）**：`@musepi/client-ui-primitives/data`、`@musepi/client-ui-charts`、`@musepi/client-ui-status`。
4. **动效与结构原语（Motion & Primitives）**：`@musepi/client-motion`（物理内核、飞入曲线、View Transitions）与 `@musepi/client-ui-primitives/motion`（`FoldRegion`、`Reveal`、`HeightMorph`、`SlidingIndicator`、`useFlipList`）。
5. **感官与反馈特效（Effects & Sensory）**：`@musepi/client-motion/effects`（`effects.css`）、`disintegrate.ts`、`visual-effects.ts`、`cuelume` 微声效。

## 消息飞入弹簧曲线

定义在 `packages/client/motion/src/client/send-flight-curves.ts`（零 DOM，桌面、移动、鸿蒙与插件共用），默认预设为 **`fluid`（流体弹簧）**。

| ID | 名称 | 手感特征 | 抛弧高度 |
| --- | --- | --- | --- |
| `fluid` | 流体弹簧 | 默认预设。多通道耦合弹簧（位 0.44s/0.99、缩 0.34s/0.86、高 0.38s/0.96，带轻微速度脉冲） | `0px` |
| `crisp` | 干脆直达 | 临界阻尼（0.34s，ζ = 1.0），彻底零过冲，高频连发最安静 | `0px` |
| `arc` | 轻弧抛射 | 位移绑定的柔和抛物线微弧 + 轻微弹性落位 | `24px` |
| `slingshot` | 弹弓弹射 | 高初速发射 + 明显弧线与回弹 | `34px` |
| `pillow` | 棉花糖轻落 | 慢起柔落、轻飘缓冲感 | `18px` |

### 零样式跳变契约

`packages/client-core/src/lib/send-flight.ts` 将**真实挂载的 `.tr-md` / `.tr-prose` / `.tr-user-plain` 用户气泡克隆**放入 `document.body` 固定门户（`z-index: 1200`，与 `.gui-scene-chat` 裁剪容器、`.gui-chat-column` 层叠上下文和滚动遮罩彻底隔离），同时让原文档流气泡以 `opacity: 0` 占位防塌缩。克隆节点完整复制计算后的背景、边框、非对称圆角、阴影、`backdrop-filter`、内边距、字体排印与换行宽度，保证落点末帧与静止态零跳变。`trackRaf` 循环在尾部消息上推时同步跟随气泡与 Poof 白烟层偏移（`EffectHandle.setOffset(dx, dy)`）。欢迎态首条消息启用 `deferStartToPaint: true`，先锁定在 `t = 0` 等首帧绘制完成后再正式起飞及倒计时落地特效，并由 `Transcript` 门控 `TailPresence` 至着陆回调（`onLanding`）。

### 空态 ⇄ 会话态双向输入框形变

`packages/client/ui-conversation/src/client/composer-morph.ts` 在 `.gui-scenes` 内放置零回流的 `.gui-composer-morph-shell`（`z-index: 4`、`contain: strict`、钳制圆角 `<= height / 2`、`settleTransitions: true`），同时让常驻 `composerWrapRef`（`z-index: 5`）以无 `scale()` 的纯 `translate3d` 跟随，避免文字与按钮拉伸变形。欢迎态→会话态提交前通过 `captureWelcomeExitChrome` 克隆非表单欢迎元素并做 150ms 轻上浮淡出，配合 `GuiSessionStore.promoteSessionId` 实现单 Store 原地升格。

## 经典微效库与全产品落点规划

所有特效均在 `@musepi/client-motion/effects` 中以零外部依赖实现，统一遵守 `.gui-motion-off` 与 `prefers-reduced-motion: reduce`。

| 特效 ID | 经典出处 | MusePi 规划落点 | 触发时机与克制规则 | 减弱动效回退 |
| --- | --- | --- | --- | --- |
| `poof-random` | macOS Dock Poof | 用户消息气泡落地（默认） | 物理触地瞬间触发一次；按气泡周长自适应加密，4 套白烟噗变体随机轮换且不连重 | 直接落位，无云团 |
| `poof-vanish` | macOS Dock Poof | 输入框附件芯片移除、模式按钮切换消失、快捷标签删除 | 用户主动移除时在元素中心播一团经典 8 瓣白烟噗（`mode: "vanish"`） | 即时隐藏/移除 |
| `comic-puff` | Cartoon Puff | 消息落地可选预设、桌宠互动回馈 | 设置 → 外观 → 效果可选；描边漫画云瓣 + 气环 + 4 角星 | 直接落位 |
| `ripple` | Material / 液态玻璃 | 消息落地可选预设、发送按钮确认 | 同圆角双层玻璃涟漪 + 斜向高光掠过 | 静态高亮态 |
| `spark` | Classic Sparkle | 消息落地可选预设、收藏/置顶切换 | 8 颗四角星沿边缘轻升闪烁 | 即时切换状态 |
| `speedline` | Persona / Celeste UI | 消息落地可选预设、命令面板快捷执行确认 | 240ms 短促放射速度线，永不循环 | 无放射线 |
| `genie` | macOS Dock Genie | 消息收进排队胶囊、通知收进铃铛图标、卡片收进右侧栏 | 梯形收腰 clip-path 吸入锚点矩形 | 直接折叠/淡出 |
| `attention-bounce` | macOS Dock Bounce | 后台子代理完成、待审批 Agent Island / 侧栏图标提醒 | 1–2 下真实重力加速弹跳 + 落底微压扁；每个事件最多触发一次 | 静态徽标提示 |
| `invisible-ink` | iMessage 隐形墨水 | 密钥库明文窥视、敏感环境变量预览、思考过程剧透预览 | 微闪粒子遮罩按钮，点击/Enter/Space 径向吹散显露 | 点击直接显隐 |
| `gooey-morph` | Dynamic Island | Agent Island 合并/分叉副状态胶囊（录音、排队、工具调用） | 仅在短变形窗口内挂载临时 SVG 融合滤镜，落定立即卸载以防破坏毛玻璃采样 | 普通几何显隐 |
| `magnetic-sheen` | Nintendo Switch 焦点 | 欢迎页快捷卡片、主题预设卡、插件市场卡片 | 仅限 hover 与 `:focus-visible`（严禁 `:focus-within`），轻微磁吸位移 + 光泽扫过 | 静态边框高亮 |
| `confetti` | 独立游戏成就 | 首次引导完成、插件安装成功、任务清单全部清零 | 14–20 片几何小纸屑（~560ms），仅限里程碑完成 | 静默成功提示 |
| `stamp-thud` | 审批盖章 UX | 审批卡批准/拒绝定格、校验通过、任务归档 | `scale(1.32 → 0.95 → 1)` 干脆落定 + 同形圆角冲击环 | 直接显示最终徽章 |
| `disintegrate` | 粒子化消散 | 通知中心删除/清空、历史条目移除 | 零依赖 WAAPI 化灰消散（`playDisintegrate`）；原有 `animejs` 调用点保留不动 | 160ms 短淡出 |

## 化灰消散双实现说明（`disintegrate.ts` 与 `playDisintegrate`）

- **`packages/client-core/src/lib/disintegrate.ts`**（依赖 `animejs`）：带渐进式 `linear-gradient` `mask-image` 擦除前沿与 `blur(1.6px)`，并提供**批量共享粒子层 `disintegrateCards()`**（单次最多 900 粒子总预算、每卡 18ms 错峰），用于通知中心单条/分组/清空（`bell.tsx`、`page.tsx`、`NotificationFeed.tsx`），防止 25+ 张卡片同时清空卡顿。
- **`playDisintegrate`**（`@musepi/client-motion/effects`，零依赖 WAAPI）：单元素采样背景/文字色与 `mask-image` 关键帧擦除，用于轻量单条删除（待办任务删除、已归档会话删除）。

## 已接入的产品表面

- **`poof-random`**：用户消息飞入默认落地特效（`packages/client-core/src/lib/send-flight.ts`）。
- **`poof-vanish`**：`GoalChip` 解除武装（`mode-chips.tsx`）、引用与图片批注移除（`quote-cards.tsx`）、排队消息删除（`queue-panel.tsx`）、输入框附件芯片移除（`composer-frame.tsx`，同时覆盖欢迎态与会话态）。
- **`comic-puff`**：消息落地可选预设与 `MultiPetStage` 双击互动回馈（`MultiPetStage.tsx`）。
- **`ripple`**：消息落地可选预设与 `SendButton` 发送确认点击（`action-buttons.tsx`）。
- **`spark`**：消息落地可选预设与 `SessionsSheet` 置顶切换（`SessionsSheet.tsx`）。
- **`genie`**：内联排队列表收起吸入计数胶囊（`queue-panel.tsx`）。
- **`attention-bounce`**：通知铃铛未读数增加（`bell.tsx`）、`IslandDeck` 新增警告/危险状态行（`island-deck.tsx`）。
- **`gooey-morph`**：`IslandDeck` 状态行在空与非空之间切换时作用于内部非毛玻璃容器 `bodyRef.current`（`island-deck.tsx`，绝不挂在 `backdrop-filter` 宿主上）。
- **`magnetic-sheen`**：插件市场卡片（`MarketplaceCard.tsx`）、欢迎页建议芯片（`packages/client-core/src/components/shell/SuggestionChips.tsx`）与外观主题预设卡（`apps/desktop/src/plugins/ui-settings-appearance/page.tsx`）。
- **`confetti`**：首次引导完成按钮（`OnboardingOverlay.tsx`）、插件安装成功（`PluginInstallDialog.tsx`）、待办阶段最后一项任务勾选完成（`todo-panel.tsx`）。
- **`stamp-thud`**：审批卡片批准 / 本会话允许 / 始终允许 / 拒绝定格（`ApprovalCard.tsx`）与侧边栏任务归档（`SessionSidebar.tsx`）。
- **`speedline`**：命令面板快捷执行（`CommandPalette.tsx`）。
- **`disintegrate`**：零依赖 WAAPI `playDisintegrate` 接入待办任务删除（`todo-panel.tsx`）与已归档会话确认删除（`SessionSidebar.tsx`）；通知中心批量清空继续使用 `packages/client-core/src/lib/disintegrate.ts`。
- **`invisible-ink`**：以 `<InvisibleInk>` 复用原语导出于 `@musepi/client-ui-primitives/motion`（`InvisibleInk.tsx`）；密钥库（`ui-secrets/page.tsx`）严格保持只写安全契约，绝不拉取或显示明文密钥，普通已展开的思考块也不强加多余点击门槛。
- **`splash-curtain` 与 `StartupSplash`（方案 C 漫画分镜噗烟揭幕）**：每次冷启动加载就绪（`ready` 变为 `true`）时，`StartupSplash.tsx` 直接以真实的 MusePi `BrandMark` / 用户所选伙伴球体为圆心触发 `playSpeedline` 与 `playPoof`（`mode: "vanish"`、`variant: "poof-dense"`），在不增加 `SPLASH_HANDOFF_MS` 等待的前提下让白烟飘散于新揭幕的工作台之上；`SplashCurtain.tsx` 使用同一套真实图标，仅响应 `musepi-play-splash` 显式重播（避免双开屏叠加）。
- **`onboarding-spotlight`（混合链式局部聚光与设置导览）**：`OnboardingSpotlight.tsx` 同时支持单步提示与多步非阻塞 SVG 挖孔导览（`showOnboardingTour`）。首次完成引导（`firstRun: true`）后在真实输入框弹出单步提示并于真实发送时 `playSpark` 收起；「开始使用」清单定位至设置内具体控件；设置左栏顶部 `?` 按钮（`musepi-settings-tour`）可启动「搜索/分类 → 当前页实时生效 → 底栏快速入口」3 步透明导览。

## 插件扩展能力缝

插件通过 daemon 侧 `motion` 服务（`packages/coding-agent/src/extensibility/plugins/services/motion-service.ts`）贡献声明式曲线与落地特效：

- `ctx.motion.registerCurve(curve)` / `registerSendFlightCurve(curve)`
- `ctx.motion.registerEffect(effect)` / `registerMotionEffect(effect)`

数据经 `extensions.list.{sendFlightCurves,motionEffects}` 下发，与内置目录按 id 合并（`contributed → built-in`）。所有物理参数均做安全范围钳制，任何包含 `url()`、`image*()`、`expression()` 的颜色值都会被拒绝。
