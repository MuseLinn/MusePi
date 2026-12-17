# `@musepi/client-ui-primitives`

不依赖词表或产品状态的共享交互原语：

- `FoldRegion`：所有可折叠表面共用的 grid-track 折叠。
- `Checkbox`：唯一的 token 化复选框（`button[role="checkbox"]`，支持 checked / indeterminate / disabled、可见 label 或 `ariaLabel`、≥32px 命中区，粗指针下 44px）。
- `useScrollShadow` / `attachScrollShadow` / `useDeepScrollShadow`：通过共享 data 属性实现滚动边缘羽化。
