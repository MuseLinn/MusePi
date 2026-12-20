---
name: musepi-ui-design-guide
description: MusePi UI/UX 需求澄清与组件库设计指导：在动手改界面前引导用户明确交互/视觉目标（如 Hero 卡 vs Banner 卡、动效可打断性、视效替代冗长文案），并规范 @musepi/client-ui-primitives 液态玻璃组件库的选型、沉淀与性能优化。
---

# MusePi UI 需求澄清与组件库设计指南

本技能服务于两件事：**先帮用户把模糊的视觉/交互直觉翻译成明确的设计契约**，再**严格基于 `@musepi/client-ui-primitives` 液态玻璃设计系统落地并沉淀可复用原语**。

## 一、需求澄清协议（动手改 UI 前先对齐）

当用户提出偏主观或宽泛的界面诉求（例如“这里不够高级”“加个卡片”“动效怪怪的”“排版不协调”）时，不要直接盲改，先用 1–3 个具体选项帮用户对齐核心意图：

1. **辨别卡片语义（Hero 卡 vs. Banner 卡）**
   - **Hero 卡**：页面的第一视觉锚点，承载核心指标/实时状态/品牌主视觉，**常驻不可关闭**，使用 `InspectorCard variant="hero"` + 指针追光 + 径向棱镜光晕 + 内高光线，适合放动态微视效（如 `LiquidPrismGauge`、`VoiceOrb`）。
   - **Banner 卡**：临时提示、告警、系统公告或跨区引导条，**扁平克制、可关闭或状态解除后消失**（如暂停横幅、报错横幅、归档提示条）。
   - *提问模板*：「这块是用来常驻展示本页核心状态的 **Hero 焦点卡**，还是临时提醒/告警用的 **Banner 横幅**？」
2. **用视效克制文字冗长表达**
   - 优先问清楚“用户最想一眼看懂哪 1–2 个状态”，用**液面高度、蚀刻阈值线、分段比例条、色温变化、双向悬停高亮**代替整段解释文案。
   - 严禁在同一张卡片内重复显示同一数值（例如球心已有 `19%`，右侧不再放 `已用 19%` 胶囊；底部已有绿色缓存命中条，右上角不再重复放橙色命中率胶囊）。
3. **交互与动效预期**
   - 明确“静息态 / 悬停态 / 点击态 / 告警态”分别传达什么信息。
   - 展开折叠、列表切换、抽屉伸缩必须确认**中途点击可随时平滑打断**，绝不接受播到一半点击就跳变。

## 二、组件库原语选型矩阵（`@musepi/client-ui-primitives`）

改动任何桌面端界面前，先查下表直接复用，**禁止在业务页面里复制粘贴一次性卡片/进度条样式**：

| 需求场景 | 首选原语 | 关键能力与约定 |
| :--- | :--- | :--- |
| 液态玻璃检视卡 / 设置页焦点卡 | `InspectorCard` | 内置 `usePointerLight` + `.gui-edge-glow`；支持 `variant="default" \| "hero"` 与 `tone="neutral" \| "ok" \| "warn" \| "hot"` |
| 容量 / 配额 / 阈值可视化 | `LiquidPrismGauge` | 棱镜液态光球；4 档状态（`idle`/`ok`/`warn`/`hot`）、85% 蚀刻阈值线、指针跟随球面高光、点击涟漪切换主/副读数 |
| 多段构成比例条 / 单值进度条 | `StackedMeter` | 支持 `activeKey` / `onHoverKey` 与 `StatTile` 双向悬停联动高亮；`sm` / `md` 两档高度 |
| 紧凑 KPI 指标格 | `StatTile` | 统一 `stacked`（大数在上）与 `inline`（色点 + 标签左对齐、等宽数右对齐）布局，支持 `active` / `dimmed` 联动态 |
| 内容高度变化（Tab 切换 / 展开详情） | `HeightMorph` | 物理弹簧形变，支持**中途打断并继承当前实时高度与速度** |
| 显隐折叠区（`.gui-collapse`） | `useCollapse` | 读取 `getBoundingClientRect().height` 实时渲染高度，中途反向点击平滑折返且按剩余行程缩放时长 |
| 动态数值变化 | `SlidingNumber`（`@musepi/client-core`） | 弹簧垂直滚动数字，用于 Hero 主指标与光球中心百分比 |
| 卡片边缘指针追光 | `usePointerLight`（`@musepi/client-core`） | 同一视图内的同级卡片应**全部统一接入**，避免只有单张卡片发光造成割裂 |

## 三、何时沉淀新原语回组件库

满足以下任一条件时，**必须把组件抽入 `packages/client/ui-primitives/src/client/` 并从 `index.ts` 导出**，而不是留在 `apps/desktop/src/plugins/`：

- 相同视觉结构在 **2 个及以上**页面出现（如用量统计卡、设置页、右面板）。
- 包含光学/物理交互逻辑（指针追光、弹簧形变、球面高光、涟漪反馈）或无障碍/降级契约（`prefers-reduced-motion` / `.gui-motion-off`）。

## 四、视觉与性能红线（交付前自检）

1. **零后台 `requestAnimationFrame` 空转**：常驻微动效（波纹、气泡、呼吸光晕）一律用纯 CSS `@keyframes` 驱动 `transform: translate3d(...)` 与 `opacity`，跑在 GPU 合成层；交互态（如球面高光偏移）仅在 `onPointerMove` 时更新 CSS 变量。
2. **重绘隔离**：带内部循环动画的组件必须声明 `contain: layout style paint` 与 `isolation: isolate`。
3. **动效降级**：所有自定义动画必须同时适配 `@media (prefers-reduced-motion: reduce)` 与 `.gui-motion-off`。
4. **中途打断测试**：凡涉及展开/折叠/切换动画的改动，必须验证连续快速点击（展开到一半立刻收起、收起到一半立刻展开）无跳变、无卡死、无高度锁定残留。
5. **验证闭环**：改完后运行 `bunx biome check --write` 与对应 `bun test`；涉及复杂视觉布局时配合 `musepi-gui-visual-probe` 截图核验。
