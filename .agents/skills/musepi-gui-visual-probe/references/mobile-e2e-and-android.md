# 移动端端到端验证与 Android 真机/模拟器

## 端到端验证：起真 daemon，用真浏览器
探针只证明"给定 props 时长什么样"。配对、连接、会话这些链路必须跑真 daemon——而且**必须开一条真窗口以外也要检查的断言**，否则很容易写出假通过。

```bash
# 1. 隔离 daemon（永远不要用用户的）：两个 env 都要设
PI_CODING_AGENT_DIR=$PWD/.tmp/e2e/agent \
MUSEPI_DAEMON_DIR=$PWD/.tmp/e2e/daemon \
  bun packages/coding-agent/src/musepi.ts serve --port 8399

# 2. 驱动真浏览器
bun apps/desktop/scripts/verify-mobile-pair.mjs --daemon-port 8399
```

**三条硬教训**（每条都曾让脚本"通过"但功能是坏的）：

| 假通过 | 真相 | 怎么防 |
| --- | --- | --- |
| 断言"连接页消失" | 页面空白，卡片先卸载 | 同时断言外壳存在 **且** `body.innerText` 非空 |
| 断言"有 tab bar 就算连上" | tab bar 在连接页本来就在 | 断言状态点 `.sh-dot-workspace/-live` |
| 只断言请求没报错 | 9 MB 脚本被截断，页面全白 | 断言 `#root` 有子节点 + 截图里能读到内容 |

**安全上下文是硬条件**：`crypto.subtle` 只在 https/localhost 存在。用 `http://` 打开 App 再连 `wss://` 链接，客户端会静默降级成明文封装，然后永远停在"正在重连…"——看起来像网络问题，其实是测试环境错了。手机的包本来就来自 relay 的 TLS 页，所以真实验证也要用那个源（`https://<lan-ip>:7655/mobile.html`）。

**输入控件**：触摸仿真下 Ctrl+A 之类组合键不可靠；`element.value = x` 对 React 受控输入无效，要 `Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value").set` 再派发 `input` 事件。

## 真机 / 模拟器：`verify-mobile-android.mjs`

上面所有场景跑的都是桌面浏览器套着手机视口。要验证真正的 Android WebView，用 `apps/desktop/scripts/verify-mobile-android.mjs`——它通过 adb 启动已安装的 APK，等画面稳定，读回截图与 WebView 自己的 console。

```bash
"$ANDROID_HOME/emulator/emulator" -avd MusePi-Mobile-Test -no-boot-anim -gpu swiftshader_indirect &
adb wait-for-device
cd apps/mobile && bun run build:android:debug
bun apps/desktop/scripts/verify-mobile-android.mjs
```

三条踩过的坑：

| 坑 | 现象 | 处理 |
| --- | --- | --- |
| Git Bash 路径转换 | `adb shell cat /sdcard/x` 报 `C:/Program: No such file`，dump 落到主机 | `MSYS_NO_PATHCONV=1`，或改走 `exec-out` |
| 冷启动截图是白屏 | 首帧还停在 splash，**DOM 断言全绿但画面全白** | 连拍直到字节不再变化，并断言画面不是单一颜色 |
| dump 早于渲染 | 刚 resume 时 dump 只有 2.6KB 空节点 | 轮询 dump，直到出现文字（最多 ~18s） |

**截图里"发虚"或"颜色不对"先别改代码，放大原图再判断。** 整图缩小到 1000px 时的重采样会让某一行字看起来模糊，放大到原始像素后完全正常——本会话因此误报过一次「字重跳变」，实际只有一种字重。放大取证的写法：`ReadMediaFile` 带 `region`（原始像素坐标）。

**每一个 devtools 读取都必须有超时。** 设备端会在两种情况下接受 socket 但永不回复：系统权限对话框盖住页面之后，以及 WebView 重载之后。此时手写的 `await new Promise(r => socket.onopen = r)` 会永久挂起——设备看起来完全健康（我遇到的是一次停了十分钟、零输出，而 App 其实在前台正常渲染）。收敛成一个 `evaluateInPage(expr, timeoutMs)`，超时返回 `null`，调用点按 `null` 处理。

**`pm clear` 会重置通知权限。** App 首次连上宿主时弹 `GrantPermissionsActivity`——一个系统 Activity 盖住整屏，此后所有点击都落在权限弹窗上，脚本静默卡死。启动前先 `adb shell pm grant <pkg> android.permission.POST_NOTIFICATIONS`。

**点击 WebView 里的元素：走 DOM，别用 `uiautomator`，也别写死像素。**

- `uiautomator dump` **不进入 WebView**：它能读到页面的文字，但节点没有可点的 bounds，按标签找坐标会返回空，于是"点击"根本没发生，而检查却继续往下跑。
- 写死设备像素会在多一行时整体错位：连接页每保存一台电脑就多一行，`tap(540, 1400)` 于是落在 Pair 按钮下方，点空了。这条正是设备套件时好时坏的真凶。
- 正确做法：连 WebView devtools，读元素的 `getBoundingClientRect()`，再按 `设备宽 / innerWidth` 缩放。底部 tab 用 `nav button` 精确匹配（页面上还有 "Connect another computer" 这种含同样字样的标题）。

```js
const scale = Number(wmSize[1]) / box.vw;
adb("shell", "input", "tap", String(Math.round(box.x * scale)), String(Math.round(box.y * scale)));
```

**logcat 不要 `-c` 后立刻 start。** 缓冲区是全进程共享的，清空与启动竞争会让健康的启动读到 0 行。改为记录启动时刻，只统计之后的行。

**设备脚本的稳定性：一次通过不算数。** `verify-mobile-android.mjs` 的带 `--daemon-port` 套件会在 22/22 和 20/22 之间摆动，同一条基线在连续运行里也时好时坏——**每一项检查都依赖前一项留下的 App 状态**（深链把它切到已连接、`pm clear` 重置、飞行模式重载 WebView）。看到一次绿就当成证据，是本会话最大的方法论错误。要修这条，正确做法是每项检查前显式重置到已知状态并等待可见证据（连接页出现、状态点为 workspace），而不是继续调 `sleep` 的秒数——固定时长在负载变化的模拟器上永远靠运气。

判定门槛用「不同字节数」不能太严：一张正常深色截图的 PNG 头可能只有 256 个不同字节值，所以阈值设 24 左右即可，配合上面的「连续两帧相同才截图」才不会误判。

**更强的一层证据：连进 WebView 的 devtools。** debug 包会开放 `@webview_devtools_remote_<pid>`，转发后就能直接查 DOM、算几何、注入样式做对照，比截图可靠得多：

```bash
PID=$(adb shell pidof com.musepi.mobile)
adb forward tcp:9222 localabstract:webview_devtools_remote_$PID
curl -s http://127.0.0.1:9222/json    # 拿 webSocketDebuggerUrl
```

用它量出过截图看不出来的问题：键盘弹起时底部栏停在 820–881，而键盘从 623 开始——截图里它只是"不见了"，devtools 里能证明它仍在 DOM 中、只是被盖住。判断「有没有被劫持/有没有让位」这类问题，一律走这条路。

**返回键的断言要成对**：「某层被关掉」和「之后仍能退出」缺一不可——只验前者，一个永远返回 `true` 的处理器也能通过。

**跑一整轮：`--expect-reply "…"`。** 光证明「帧发出去了」不等于「回合跑完了」——要断言模型自己的话出现在转录里。前提是测试 daemon 有可解析的模型：在它自己的 `agent/models.yml` 里写一个 loopback provider，再起一个 ~30 行的 OpenAI 兼容 SSE 假服务，全程不碰真实供应商。注意挑一个没被本机其他服务占用的端口（本机 8799/8811 被一个 Companion 服务占着，会返回它自己的错误文案，很容易误判）。

**接真宿主：`--daemon-port`。** `musepi://connect?link=...` 是扫码、通知点击、分享链接共同的落点，也是唯一能证明「这台设备真的连上了一台宿主」的路径——其余检查只能证明界面渲染了。带上 `--daemon-port <port>` 时脚本会起分享、发 intent、再用 devtools 读状态点：截图里 `Reconnecting…` 和已连接长得几乎一样，只有 `.sh-dot-workspace` 是证据。同时断言 `isSecureContext` 且无明文横幅，因为 `wss://` 链接在缺少 `crypto.subtle` 时会**静默降级成明文**，然后永远连不上。

### 别手工起 daemon：用 `smoke-mobile-android.mjs`

带宿主的套件有三次失败不是产品缺陷，而是脚手架：

| 现象 | 真因 |
| --- | --- |
| `EADDRINUSE 0.0.0.0:7654`，栈里是 socket handler | 上一轮遗留的 daemon 还占着 LAN share 的默认端口 |
| 后半段 `daemon not reachable on :93xx` | 手工起的 daemon `timeout` 到点，正好落在套件中途 |
| 会话列表里有上一轮的 bot | fixture 目录跨轮复用 |

```bash
bun apps/desktop/scripts/smoke-mobile-android.mjs --shots .tmp/smoke-android
```

它自己清端口、建一次性 `agent/` + `daemon/`、起假模型、轮询等 daemon 就绪、跑套件、`finally` 里全清掉。**手工复现时也走这个**——否则排查的是环境噪声。

**CDP 的 `Network.emulateNetworkConditions` 不会断开已建立的 WebSocket。** 想用它模拟"断网再恢复"是无效的：页面全程显示 `workspace`，`collab:` 一行日志都不出。要真的断，只能在设备上开飞行模式（见下），或者停掉 relay 进程。

**`adb forward` 绑定的是进程 pid。** 应用被 `force-stop` 后重新拉起，旧的 `localabstract:webview_devtools_remote_<旧pid>` 仍然接受 TCP 连接但永不回包，于是每次 DOM 读取都等满超时——25 次轮询就是几分钟的静默。正确做法是每次读取前 `pidof` 比对，pid 变了就重建转发。

**devtools 的 `fetch` 必须自带超时。** WebView 在内存压力下会让 `/json` 挂在半空（连 `/json/version` 也返回空），`fetch` 默认等系统超时。`AbortSignal.timeout(2_000)` 把"挂住"变成"下一轮再试"。

**relay 的 7654/7655 也要清。** 套件只清 daemon 端口是不够的：上一轮遗留的 relay 占着这对端口时，新 daemon 的 share 静默绑定失败，手机连进**旧房间**，表现为 `connection lost (code 1006)` 之后 `Your computer didn't respond in time`。这看起来完全像"手机连不上宿主"，实际是端口没释放。

**客端结束原因要看 logcat。** 状态点只会停在 `sh-dot-ended`，原因原本只存在于一条 i18n 文案里。`client.ts` 现在在 `#handleClose` / `#end` 各打一条 `console.debug("collab: …")`，Capacitor 会把它镜像进 logcat；套件在 `ended` 时自动把最后两条贴到失败详情里：

```bash
adb logcat -d | grep "Capacitor/Console" | grep "collab:"
```

**冷启动 deep link 是间歇失败，不是稳定失败。** 同一条 `musepi://connect?link=` 两次手动复现，一次 `workspace`、一次 `ended`。因此「跑一次绿」不能证明修好了——至少要连续两次，并且失败时读上面那条日志区分「welcome 超时」与「socket 没开」。

**桌面浏览器复现同一路径更快。** 不必先碰模拟器：用 390×844 手机视口连真实 daemon 的 `webLink` 的 `mobile.html`，从 workspace draft 发一条 `ping`，能立刻判断问题在协议层还是 WebView 层。`verify-mobile-pair.mjs` 已经把这套（配码、手机视口、真 daemon、真实客户端 bundle）做好了，15 项全绿。


## 改过多轮之后必须重跑一次完整套件

单测和类型检查证明不了真机行为，而连续几个 session 改的都是**同一批表面**（`shell.css`、`app.tsx`、`Markdown.tsx`），组合起来的回归风险只有真机套件能暴露：

```bash
bun apps/desktop/scripts/smoke-mobile-android.mjs --shots .tmp/regress
```

它自己起假模型与一次性 daemon、跑 25 项、清理干净。本会话每次在「改了流式解析 / 底部栏 / 骨架屏判定」之后都跑一次，25/25 才算这一批改动没有互相破坏。

**诊断读取不要用会抛异常的 helper。** `adb logcat -d` 会偶发返回非零（缓冲区状态、瞬时负载），而它只是**读日志**——失败应当等于「暂时没有 console 行」，不是「这一项检查失败」。用 `adbSoft` 之类吞掉退出码的包装，否则一次读失败会在任何断言之前把整轮打死。
