# entry-pc — HarmonyOS PC entry skeleton (dormant)

预埋的鸿蒙电脑端入口模块骨架。**未注册**：没有写进 `../build-profile.json5` 的
`modules[]`，所以 hvigor/devecocli 构建、HAP 签名和现有手机/平板包完全不受影响。

激活（开始做 PC 端时）要做的事：

1. 定路线：单 entry 加 `"2in1"` 自适应，还是启用这个独立 PC 模块（先确认同应用多 entry 的打包/分发规则）。
2. 把本模块登记进 `../build-profile.json5` 的 `modules[]`。
3. 给 PC 模块接上网页资源（扩展 `../scripts/copy-web-assets.js`，现在路径写死在 `entry`）；图标用 `entry` 的 `app_icon.svg` 替换这里的占位图。
4. 权限按 PC 实际需要补齐（相机/麦克风/后台任务的用途字符串）。
5. 签名 profile 覆盖 PC 设备，`verify-harmony` 增加 PC 阶段。

电脑模式的检测与自适应布局已在手机模块里（`entry/.../common/window-model.ets`
的 `desktopCapabilityOf`、`Index.ets` 的 `desktopMode`），PC 端激活时优先复用，
不要在 PC 模块里再写一套。
