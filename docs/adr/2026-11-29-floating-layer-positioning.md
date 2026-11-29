# ADR: Floating-layer positioning, the reference survey and the dependency scope

- Status: accepted

## English

## 5a. Why floating layers are hand-written, and what that rule does not cover

**Contract:** popup float layers hand-write floating-ui's flip/shift/clamp instead of depending on it. Drag-and-drop sorting does not follow that rule and picks its engine pragmatically. `useFloatingMenu` portals unconditionally, so a call site never carries a `portal` flag.

- **Surveyed 2026-10-18.** dsh's `Menu`/`Tooltip` are in-place `absolute` by default and rely on each call site passing an explicit `portal` to escape a clipping tree, so every call site that forgets is a latent clip bug (its `TabMenu.tsx` comment exists to record exactly this). openchamber uses Base UI, where `Portal` is structural and a call site cannot get it wrong. Neither repo has a mechanical gate that catches an in-place layer being clipped: dsh only has an AST test requiring `role=menu/listbox` to sit inside `MenuSurface`.
- **Aligned with openchamber.** A call site neither needs nor can forget a `portal` flag, because the layer portals unconditionally.
- **Why positioning is hand-written (2026-09-14).** floating-ui's flip/shift/clamp semantics are small enough to reproduce exactly with CSS + measurement, and they are deeply coupled to the `gui-menu-in/out` two-phase entry.
- **What the rule does not cover.** Drag-and-drop sorting is a genuine state machine — sensor arbitration with pointer and keyboard activation thresholds, collision detection, screen-reader reorder announcements, nested containers. When a dependency solves that well, use it: openchamber aligns all 14 of its drag sites on `@dnd-kit`. Hand-write only when the interaction is so simple that a dependency would be dead weight: no ordering semantics, a one-off placement, pure one-axis pointer motion. Rule of thumb: a drag that encodes an order which must persist takes `@dnd-kit`; one that just moves this thing over there takes pointer capture.

## 中文

## 5a. 浮层为什么手写，以及这条规则不覆盖什么

**契约：** 弹出浮层手写 floating-ui 的 flip/shift/clamp，不引入该依赖。拖拽排序不适用这条规则，按务实原则选型。`useFloatingMenu` 无条件 portal，调用点不携带 `portal` 开关。

- **2026-10-18 对照。** dsh 的 `Menu`/`Tooltip` 默认就地 `absolute`，靠调用点显式传 `portal` 逃出裁剪树——所以它每个漏传的调用点就是一个潜在裁剪 bug（其 `TabMenu.tsx` 注释正是在记录这个坑）。openchamber 用 Base UI，`Portal` 是结构性的、调用点无法写错。两家都没有机械门禁能拦住「就地渲染的浮层被裁」：dsh 只有一条 AST 测试要求 `role=menu/listbox` 包在 `MenuSurface` 里。
- **对齐 openchamber。** 调用点既不需要、也无法忘记 `portal` 开关，因为浮层无条件 portal。
- **定位为什么手写（2026-09-14）。** floating-ui 的 flip/shift/clamp 语义量小、CSS + 尺寸测量足以精确复刻，且与 `gui-menu-in/out` 两阶段入场深度耦合。
- **这条规则不覆盖什么。** 拖拽排序是实打实的状态机——传感器仲裁（指针/键盘激活阈值）、碰撞检测、屏幕阅读器 reorder announcement、嵌套容器。依赖能很好解决这类需求就用依赖：openchamber 全线 14 处拖拽同库对齐 `@dnd-kit`。只有当交互简单到依赖反而是累赘时才手写：无排序语义、一次性放置、纯指针的一维位移。判断标准：涉及「顺序」且需持久化的拖拽用 `@dnd-kit`；单纯「把这个东西放到那里」用手写 pointer capture。
