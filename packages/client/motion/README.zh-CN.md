# `@musepi/client-motion`

全客户端共用的动效底座：闭式阻尼谐振弹簧求解器（`spring-motion.ts`）、5 套内置消息飞入弹簧曲线与插件注册表（`send-flight-curves.ts`）、零外部依赖经典微效库（`@musepi/client-motion/effects` + `effects.css`，含周长自适应 macOS Dock「Poof」白烟噗、Q 弹漫画噗烟、液态玻璃涟漪、微星芒、漫画速度线、神奇吸入、重力弹跳提醒、隐形墨水粒子遮罩、液态融合变形、磁吸微弹与表面扫光、微型纸屑礼花、印章落定及 WAAPI 化灰消散）、View Transitions 形变助手（`morphSurfaceFrom` / `morphSurfaceBack` / `morphSurfaceClip` / `withViewTransition`）、动效开关读取（`motionDisabled`，应用开关 + 系统偏好）与从 CSS token 读取的动效曲线（`oneTakeMotion` / `dismissEasing`）。

它刻意放在客户端栈的最底层：`client-core`、下层 UI 包（如 `ui-plugin-market`）和 `client-locale` 都消费它，任何一层都不得反向依赖。一种能力一个包——与 daemon 侧 Cordis 服务相同的颗粒度，落到渲染层：形变都是以整面命名的共享容器转场，不手写 FLIP。

## 统一动效方案（Motion scheme）

`src/client/motion-scheme.ts` 中的 `MOTION_SCHEME` 是 CSS、JS 弹簧与鸿蒙 ArkTS 共用的单一参数来源，采用 `(response, dampingFraction)` 参数格式：

| Token | 响应时间 (s) | 阻尼比 | 类别 |
| --- | --- | --- | --- |
| `spatialFast` | 0.28 | 0.70 | 位移/尺寸（允许轻微过冲） |
| `spatialDefault` | 0.32 | 0.80 | 位移/尺寸（允许轻微过冲） |
| `spatialSlow` | 0.36 | 0.88 | 位移/尺寸（允许轻微过冲） |
| `spatialRelease` | 0.28 | 0.64 | 拖拽松手 / 取消回弹 |
| `effectsFast` | 0.20 | 1.00 | 透明度/颜色（无过冲） |
| `effectsDefault` | 0.28 | 1.00 | 透明度/颜色（无过冲） |
| `effectsSlow` | 0.40 | 1.00 | 透明度/颜色（无过冲） |

- **生成与校验**：`bun run gen:motion-tokens` 生成 `packages/client-core/src/styles/generated/motion-tokens.css`（`--motion-<kebab>` `linear()` 曲线与 `--motion-<kebab>-duration`）及 `apps/harmony/entry/src/main/ets/common/motion-tokens.ets`（返回 `ICurve` 的 `motionSpatial*()` / `motionEffects*()` 辅助函数）。`scripts/check-motion-tokens.ts`（已接入 `check:tools`）校验生成文件新鲜度，禁止在 `motion-tokens.ets` 之外直接调用 `springMotion` / `responsiveSpringMotion` / `interpolatingSpring`，并拒绝与 motion 辅助函数同处一个对象字面量内的无效 `duration:` 字段。
- **别名与 JS 桥接**：`tokens.css` 与 `gui-base.css` 中的 `--spring-snappy` 指向 `var(--motion-spatial-fast)`。`client-core/lib/spring-motion` 的 `springPhysics()` 按「显式 `stiffness`+`damping` → `response`/`dampingFraction` → 旧版 `visualDuration`/`bounce`」优先级解析；`schemeSpring(token)` 按名读取方案参数。
