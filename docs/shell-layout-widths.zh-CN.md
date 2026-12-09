---
layout: default
title: 外壳布局宽度
status: reference
summary: 外壳既要样式化又要在计算中引用的宽度只在一处声明；生成样式表、阈值公式与测试加载器。
scope:
  - packages/client-core/src/lib/layout-metrics.ts
  - packages/client-core/src/lib/responsive-shell.ts
  - packages/client-core/src/styles/generated/layout-tokens.css
  - apps/desktop/src/lib/sidebar-drawer.ts
  - apps/desktop/test/style-fixtures.ts
---

# 外壳布局宽度——唯一来源

[English](shell-layout-widths.md) | 中文

外壳既要**样式化**、又要**在计算中引用**的每个宽度，只在
`packages/client-core/src/lib/layout-metrics.ts` 声明一次：

| 常量 | 使用方 |
| --- | --- |
| `RAIL_WIDTH_PX`、`RAIL_WIDTH_WIDE_PX` | `.gui-rail` 宽度、会话头间距、抽屉阈值 |
| `PANEL_RAIL_WIDTH_PX` | `.gui-right-rail`、抽屉与停靠阈值 |
| `CARD_GUTTER_PX` | `--gui-card-gutter`、各卡片外边距、两处阈值 |
| `SIDEBAR_WIDTH_DEFAULT_PX`、`…_MIN_…`、`…_MAX_…` | 侧栏持久化宽度、握把范围、抽屉阈值 |
| `PANEL_WIDTH_PX`、`PANEL_WIDTH_MIN_PX`、`PANEL_WIDTH_MAX_PX` | 停靠面板、拖拽下限与上限 |
| `MIN_CHAT_WIDTH_PX` | 面板宽度预算、抽屉阈值 |
| `HEADER_HEIGHT_PX` | `--gui-header-h`、卡片顶部偏移 |

## 为什么是模块 + 生成样式

媒体查询里的长度不能来自 CSS 自定义属性（浏览器只接受字面量），所以断点无法放进 CSS。它们与其它宽度同处一个模块，样式侧改为派生：

```
packages/client-core/src/lib/layout-metrics.ts   ← 唯一来源
        │
        ├─ bun run gen:layout-tokens
        │       → packages/client-core/src/styles/generated/layout-tokens.css
        │         （:root { --gui-rail-w: 52px; … }，两个入口都引入）
        │
        ├─ sidebar-drawer.ts、panel-width.ts、session-info-card.tsx、app.tsx
        │         直接导入常量
        │
        └─ responsive-shell.ts 用它们拼出媒体查询
```

生成文件过期、或 `responsive-shell.ts` 里出现手写断点时，`scripts/check-layout-tokens.ts`（挂在 `check:tools`）失败。

## 是阈值，不是断点

外壳不在固定窗口宽度处折叠。`sidebarDrawerThreshold()` 累加聊天列真正需要的宽度——图标栏、侧栏、最小可读聊天列、面板图标栏、三段间距，面板停靠时再加上面板下限——所以面板一打开，折叠点从 696px 移到 956px，不需要新增任何规则。

唯一的固定断点是 peer shell 的设备档（`SHELL_COMPACT_MAX_PX` / `SHELL_MEDIUM_MAX_PX`），回答的是「这是不是手机形态的外壳」，而不是「内容放得下吗」。

## 挂样式表的测试

只加载某一个应用样式表的测试，必须同时加载生成块，否则读取布局 token 的 `calc()` 会解析成空操作数。请使用 `apps/desktop/test/style-fixtures.ts`（`mountAppStyles`、`CASCADE_WITH_TOKENS`），不要手工拼接样式表清单。
