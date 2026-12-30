---
category: 改进
---

- **桌面端缩放流畅度、渐进式滚动虚化与经典动效升级**：非核心桌面样式拆分为按需延迟加载，窗口缩放期间合并 ResizeObserver、平滑过渡并消除强制重排卡顿；滚动边缘虚化升级为合成器驱动的渐进式遮罩，工作台接入启动烟雾交接、欢迎页双向变形飞行、经典微动效与透明设置导览；项目设置升级预算视图并展示插件/全局/工作区来源徽标，回滚时保留欢迎页引用与已勾选模式。
  - EN: Smoother desktop resizing, compositor scroll-edge blur, and classic motion polish: non-core desktop stylesheets load lazily while pooled ResizeObservers and layout containment eliminate window-resize jank; scroll-edge blur upgrades to compositor-driven progressive ramps across desktop and mobile; the workbench adds a brand-mark poof boot hand-off, bidirectional welcome composer morph, classic micro-effects, and a transparent Settings tour; project settings upgrades its token budget view with source badges, and rollbacks preserve welcome quotes and armed modes.
