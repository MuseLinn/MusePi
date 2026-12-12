# `@musepi/client-motion`

全客户端共用的一镜到底动效层：View Transitions 形变助手（`morphSurfaceFrom` / `morphSurfaceBack` / `morphSurfaceClip` / `withViewTransition`）、动效开关读取（`motionDisabled`，应用开关 + 系统偏好）与从 CSS token 读取的动效曲线（`oneTakeMotion` / `dismissEasing`）。

它刻意放在客户端栈的最底层：`client-core`、下层 UI 包（如 `ui-plugin-market`）和 `client-locale` 都消费它，任何一层都不得反向依赖。一种能力一个包——与 daemon 侧 Cordis 服务相同的颗粒度，落到渲染层：形变都是以整面命名的共享容器转场，不手写 FLIP。
