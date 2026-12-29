# `@musepi/client-ui-primitives`

不依赖词表或产品状态的共享交互原语：

- `FoldRegion`：所有可折叠表面共用的 grid-track 折叠。
- `Checkbox`：唯一的 token 化复选框（`button[role="checkbox"]`，支持 checked / indeterminate / disabled、可见 label 或 `ariaLabel`、≥32px 命中区，粗指针下 44px）。
- `useScrollShadow` / `attachScrollShadow` / `useDeepScrollShadow`：通过共享 data 属性实现滚动边缘羽化。
- `ScrollEdgeBlur`（`ScrollEdgeBlur.css`）：面向 `.gui-scroll-frame` 与 `overlay` 宿主的滚动边缘模糊带；开启 `progressive` 后在无 mask 的外层内渲染 5 层自遮罩渐变模糊（`1 → 2.5 → 5 → 9 → 14px`），零 tint 叠加（通过 `--edge-blur-top-solid` / `--edge-blur-end-solid` / `--edge-blur-tail` 控制，`--edge-blur-solid` 仅作顶边兼容回退），确保半透明玻璃卡片无色差（`ΔRGB = 0`）。
