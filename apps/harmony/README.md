# MusePi HarmonyOS WebView Shell

一等地壳（非兼容层）：ArkTS `Web` 组件加载 peer-client 移动 bundle（rawfile），
沉浸/相机/权限全部原生，UI 与 Android 壳共享同一份 dist。

## 构建

```bash
# 1. 构建 web bundle
cd packages/client-core && bun run build

# 2a. 无 IDE（推荐，CI/agent）：拷资源 + 调用官方 headless CLI 出 HAP
cd ../harmony && node scripts/copy-web-assets.js && node scripts/build-hap.mjs

# 2b. 或者：DevEco Studio 打开 apps/harmony，签名后运行/出包
```

`rawfile/` 已 gitignore（构建产物）。

### 工具链要求

`devecocli`（`npm i -g @deveco/deveco-cli`）驱动 hvigor/ohpm/hdc，需要一个已安装的
HarmonyOS 工具链，二者其一即可：

| 方式 | 环境变量 | 说明 |
|---|---|---|
| Command Line Tools | `DEVECO_CLI_CLT_PATH` | 无 IDE、体积最小，构建用这个就够 |
| DevEco Studio | `DEVECO_CLI_STUDIO_PATH` | 默认探测 `C:\Program Files\Huawei\DevEco Studio` |

两者都要从 [下载中心](https://developer.huawei.com/consumer/cn/download/) 获取，
**需要登录华为账号**（官方安装文档明确要求），没有匿名下载通道。

`devecocli` 本身来自 npm（`npm i -g @deveco/deveco-cli`），装在 **node 自己的全局前缀**
（`C:\Users\universe\AppData\Local\Programs\node`）里，你的 shell 直接敲 `devecocli` 即可。

路径解析顺序（`scripts/build-hap.mjs`）：环境变量 → `local.properties`
（gitignore，键 `devecocli.clt.path` / `devecocli.studio.path`）→ Studio 默认路径。
所以「装了但没重启终端」不会再报找不到工具链。

本机已就位：CLT 26.0.0.865 解压到 `C:\Users\universe\deveco-clt\command-line-tools`
（SDK API 26 / hvigor 6.26.9 / ohpm 26.0.0），`DEVECO_CLI_CLT_PATH` 已写入用户环境变量，
`local.properties` 也写了同一路径作为兜底。

### 已验证 / 未验证

- ✅ 编译：`bun run build:hap` → `entry-default-unsigned.hap`（约 39 MB，rawfile 里带整份 web bundle）。
  签名配置为空时只出未签名包，hvigor 会警告跳过签名。这条命令会**先重建 `packages/client-core`** 再同步 rawfile：
  它此前假设 `dist` 已是最新，于是打包时静默带上一版 bundle（实测 rawfile 里是上一版的
  `bc5e1v6g.js`，而 dist 早已是 `1n6eqzjn.js`）——包能装能跑，只是跑的是旧代码。
- 签名：跟踪的 `build-profile.json5` 里 `signingConfigs` 保持为空，**不要把本机证书路径和口令写进仓库**。
  `devecocli signature generate --type debug` 生成的材料在 `~/.ohos/config/`；要装到设备上时用
  `node scripts/deploy-harmony.mjs --device <serial>`，它会临时挂载 `.tmp/harmony-signing.json5`
  并在结束后恢复跟踪文件。`.tmp/harmony-signing.json5` 已被忽略，不要提交。
- ✅ 模拟器（2026-11-11，API 26 / HarmonyOS 7.0.0，phone 镜像）：构建 → 签名 → 安装 → 启动 →
  connect → 会话主链路通过；`devecocli device app install <绝对路径> --device <serial>` 用绝对
  Windows 路径，相对路径会报 `install file path invalid`。
- ⚠️ **签名**：`bun run sign:hap -- --device <serial>`。设备只接受由**本应用开发者证书**
  签的 HAP，而这份材料（`~/.ohos/config/*.p12` + `*.p7b`，其中 `bundle-name` 就是本应用、
  `device-ids` 含本机模拟器 UDID）的口令由 DevEco 的加密凭据库保管，不在仓库里：
  用 `HARMONY_STORE_PASSWORD` 传入即可签。没有口令时脚本直接说明缺什么并退出。
  **SDK 自带的 `OpenHarmony.p12` 不能替代**——它的应用证书是自签的（所有者等于签发者），
  `sign-app` 找不到可校验的证书链。要生成新材料需 `devecocli auth login`（华为开发者账号）。
- ✅ **设备级 UI 校验**：`bun run verify:system -- --device <serial>`（4/4：布局树、窗口尺寸、
  选择器、截图），不需要装包，任何机器只要有模拟器就能跑。`verify:shell` 校验已安装应用的
  原生外壳，需要签名后的 HAP。`devecocli ui` 提供 `layout/find/click/swipe/screenshot`，
  等价于 Android 侧的 CDP 断言，只是作用于 ArkUI 节点。
- ⛔ 真机未安装：`devecocli device list` 能看到已连接的手机，但本仓库没有往用户设备上装包；
  需要时用 `devecocli run --device <serial>` 自行确认。
- 代理注意：本机命令行工具链调用要清掉代理环境变量（`HTTP_PROXY`/`HTTPS_PROXY`），
  否则 `devecocli` 的登录与云接口会报 `Invalid proxy authorization`。

### 模拟器验证记录（2026-11-11）

- **首屏空白根因**：ArkWeb 异步渲染（surface，独立送显）叠加 Web 组件的 `expandSafeArea`
  时整页不送显——DOM 完整、CDP 能截到页面、窗口只剩背景色。去掉 `expandSafeArea`
  即可恢复，但切到原生 Tabs 后异步面又会丢帧，因此固定为 `RenderMode.SYNC_RENDER`；
  同步渲染下重新保留 `expandSafeArea`，由页面自己铺满系统条。代价是不走 DSS 合成，
  这个壳只有一个全屏 Web 组件，取舍可接受。
- **调试通道**：debug 构建在 `aboutToAppear` 里开 `setWebDebuggingAccess`，可用
  `hdc fport tcp:9222 localabstract:webview_devtools_remote_<pid>` 接 CDP 读 DOM/console。
  release 构建不开。
- **半模态**：`SheetOptions.systemMaterial`（API 26+）给出原生沉浸光感，`THICK` +
  `backgroundColor: Color.Transparent`；低于 API 26 回落实色背景。ArkUI 的键盘避让
  （`TRANSLATE_AND_SCROLL` / `RESIZE_ONLY`）对 `FIT_CONTENT` 面板不可用：前者只把聚焦输入框
  抬出键盘、按钮留在键盘后，后者把内容压缩掉。因此输入框用 `enterKeyType` + `onSubmit`
  在软键盘「完成」上直接提交，用户不必先收键盘再点按钮。
- `devecocli check arkts` 在删除遗留的 `bridge/HarmonyNative.ets`（无引用，且调用早已移除的
  `getPendingDeepLink`）之后零 error。
- 会话切换器（原生）：`bindSheet` + `Search` + `List` 在模拟器上验证——两行会话、搜索过滤
  （输入 `board` 只剩 Board cleanup）、点行切会话、footer 的「设置」跳转都通过。

### 工程结构

工程结构已从 hvigor 5 模型升到 `modelVersion: 6.0.0`（根 `oh-package.json5`、
`entry/oh-package.json5`、`hvigor/hvigor-config.json5` 三处），并补了缺失的
`entry/hvigorfile.ts`（每个 module 必须有）；`compatibleSdkVersion` 仍是 `5.0.0(12)`。
`hvigor-config.json5` 里给了 `nodeOptions.maxOldSpaceSize: 8192`——打包 32 MB rawfile 时
默认 daemon 堆会 OOM（`00306056`）。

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

配对码／远程链接表单提交后由原生保持打开：页面接受这次提交后再调
`closeConnectSheet` 关闭；被拒绝的值（配对码错误、主机不可达）由页面通过
`setConnectInfo` 报告，表单留在屏幕上以便修改。

原生推送（runJavaScript）：`window.__harmonyDeepLink(uri)`（暖启动深链）、
`window.__harmonyKeyboard(vp)`（IME 高度）、`window.__harmonyBack()`（消费一次返回）、
`window.__harmonyColorMode(mode)`、`window.__harmonyChrome(...)`、
`window.__harmonyWindow(json)`、`window.__musepiTab(name)`、
`window.__musepiSessionAction(type, id)`（会话切换器的意图回传）、
`window.__musepiComposer(intent)`（原生输入框意图回传）。

会话切换器：页面把已本地化的行（标题／短路径／消息数／相对时间）打包成 JSON 调
`openSessionsSheet`，原生用系统 `bindSheet` + `Search` + `List` 渲染，点选后只回传
`pick|new|hosts|settings|closed` 与 id；列表变化时页面用 `setSessions` 刷新。会话数据与导航
仍归页面，原生不持有业务状态。

返回键：`Index.onBackPress()` 先走原生设置页自己的层级（二级页 → hub → 关闭设置，
宽窗口无 hub 时直接关闭），再收键盘（`imeHeightPx > 0`），然后交给页面层栈
（`backDepth > 0` → `__harmonyBack()`），都没有则交回系统（应用退后台）。页面通过
`setBackDepth` 同步层栈深度——`onBackPress` 必须同步作答，等不了 `runJavaScript` 的往返。

设置页的层级状态（`settingsPage`）由 `Index` 持有、以 `@Link` 传给 `MuseSettings`：
返回键在壳里，二级页的推入动效在组件里，两者必须操作同一份状态。

深链：`musepi://connect?link=<collab link>`，EntryAbility onCreate（冷启动存
AppStorage）/ onNewWant（暖启动直推）。

## 旋转动效

ArkWeb 与 Android WebView 同为 Chromium 内核，共享 peer-client 的断点几何过渡
（shell.css breakpoint/rotation transitions：320ms spring，双向 morph）。
ArkUI 窗口旋转动画为系统级，Web 内容过渡由 CSS 承担——双层动效无冲突，壳无需额外代码。

## 取舍（P3）

- 凭证回退 localStorage（未接 `@ohos.security.asset`）
- 通知/语音/原生图标均为 P3
- 若要真原生体验，connect + 会话列表 ArkTS 重写是独立工程
