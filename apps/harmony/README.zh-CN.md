# MusePi HarmonyOS WebView 壳

一等壳（非兼容层）：ArkTS `Web` 组件加载 peer-client 移动 bundle（rawfile），
沉浸/相机/权限全部原生，UI 与 Android 壳共享同一份 dist。

## 构建

构建步骤与工具链要求见配对文档 `README.md`。`rawfile/` 为构建产物，已忽略。

## 桥接

页面侧 `window.harmonyNative`（javaScriptProxy，同步 JSON 字符串返回）。
`Index.ets` 里的 `MuseBridgeObject` 接口、`bridgeObject()` 和 Web 的
`methodList` 三者必须逐一对齐：对象上有但白名单里没有的方法不会暴露给 JS。
当前表面包括系统栏/徽章/深链/返回层、原生连接表与会话表、主题与强调色、
窗口形态、原生输入框状态（`setComposerState`）、实况窗、通知、
Asset Store 凭证（`putCredential` / `getCredential` / `deleteCredential`），
以及 API 26 图像超分（`getImageSrCapability` / `superResolveImage` / `cancelImageSr`）。

## 图像超分

HarmonyOS 7（API 26）通过 `@kit.CoreVisionKit` 的 `imageSuperResolution.ImageSRAnalyzer`
做按需超分：`create()` → `process({ inputData: { pixelMap } })` → `destroy()`。
入口只在 `deviceInfo.sdkApiVersion >= 26`、运行时符号存在、且预创建成功时出现。
不能只靠 `canIUse('SystemCapability.AI.Vision.VisionBase')`，该查询在部分 API 26 之前的设备上也会返回 true。
输入边长必须满足 `16px < 边 < 2048px`；超界先等比缩小。同一时刻只处理一张图，
结束时释放分析器与 PixelMap。页面预览在能力可用时显示增强按钮，可在原图与增强图之间切换。
模拟器没有对应推理单元，真机行为需要 HarmonyOS 7 设备或 DevEco Studio 验证。

## 折叠屏与平板分栏

`easy_go.json` 声明平行视界配置。本壳只有一个 `pages/Index` WebView，
因此 `wideWindowMode` / `squareWindowMode` 保持 `original`，避免系统把同一页复制成两栏。
API 26 的 `wideSplit` / `squareSplit` 仍声明 `isDraggable: true`（1:2、1:1、2:1 吸附）。
真正的并排布局由页面内 Chat | Files / Terminal / Preview 分栏承担：宽屏可拖动分割线，
窄屏手机回落为全屏检查器。
