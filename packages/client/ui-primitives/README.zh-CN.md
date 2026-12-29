# `@musepi/client-ui-primitives`

按角色分为 4 个子入口的共享 UI 原语包（根入口保持全量再导出，既有 `./src/client/*` 深路径不受影响）：

- **`./controls`（交互控件）**：`Button`、`Checkbox`、`Switch`、`GuiSelect`、`PresetCombobox`、`SearchField`、`Disclosure`、`MenuPopup`、`useFloatingMenu`、`shortcuts`、`shortcut-registry`。
- **`./surfaces`（表面与滚动容器）**：`Card`、`DialogFrame`、`InspectorCard`、`FloatingNoticeCard`、`RailTooltip`、`SplitterGrip`、`FadeScroll`、`ScrollEdgeBlur`（`ScrollEdgeBlur.css`）、`scroll-shadow`。
- **`./data`（信息与状态）**：`StatTile`、`StackedMeter`、`LiquidPrismGauge`、`SlidingNumber`、`StatusText`、`ChannelBrandIcon`、`oc-icons`。
- **`./motion`（结构动效原语）**：`FoldRegion`、`Reveal`、`HeightMorph`、`SlidingIndicator`、`IconSwap`、`FillWipeIcon`、`StateIcon`、`useCollapse`、`useFlipList`。

弹簧物理求解器、消息飞入曲线与经典微效库（macOS Dock「Poof」白烟噗、神奇吸入、重力弹跳、隐形墨水、液态融合、磁吸扫光、微型纸屑、印章落定、化灰消散）归属底层 `@musepi/client-motion`。`seasonal-touches.ts` 仅作为兼容再导出留在根入口。
