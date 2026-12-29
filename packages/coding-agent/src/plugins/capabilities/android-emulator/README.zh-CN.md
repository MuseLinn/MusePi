# Android 设备中心

将 Android CLI、设备中心（Device Hub）与 Compose 预览集成到 MusePi，支持管理设备与模拟器、查看界面布局、运行应用及预览 Jetpack Compose 组件。

## 核心能力

- **设备与模拟器中心**（`panel.tab.android-emulator`）：列出设备与 AVD、启停模拟器、截取屏幕或带标注截图、执行点击与滑动、运行应用并查看 logcat。
- **Compose 预览**（`panel.tab.android-compose-preview`）：在侧边栏直接渲染 Jetpack Compose `@Preview` 函数。
- **文件关联**：使用 `panel.tab.android-emulator` 打开 `.apk` 文件。
- **内置技能**：`android-cli`、`android-device-hub`、`android-emulator` 与 `compose-preview`。

## 配置

默认自动从 `PATH` 和常见 Android SDK 目录检测 `adb`、`emulator` 与 `android`。以下字段均为可选高级覆盖项：

- `adbPath`：手动指定 `adb` 可执行文件路径。
- `emulatorPath`：手动指定 `emulator` 可执行文件路径。
- `androidCliPath`：手动指定 `android` CLI 可执行文件路径。
