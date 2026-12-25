# 移动端重叠审计、能耗与性能

## 移动端重叠审计：先量，再判断

看截图判断「这里压住了」很容易错，本会话错过两次：一次拿**容器**和它的**子元素**比（父子永远重叠），一次把**悬停才出现的 tooltip** 当成错位标签。凡是怀疑遮挡，先跑：

```bash
bun run --cwd apps/desktop audit:mobile-overlap --daemon-port <port>
# 默认 390x844 / 360x740 / 320x568，每个视口出截图与 audit-<w>x<h>.json
```

它只比较满足全部条件的两个元素：**可见**（非零盒子、非 `visibility:hidden`、非 `opacity:0`）、**互不包含**、**同一层叠父级**（`offsetParent` 相同）。命中即真重叠，并按「被覆盖面积 / 较小元素面积」给比例——2px 相碰与整个控件被盖住不是一回事。

刻意排除的三类（都属于设计如此，不是缺陷）：占位符与输入面、`aria-hidden` 装饰层、tooltip / 模态遮罩 / 浮动底栏。**这个名单要随界面增长**：新加一类全屏浮层时，把它加进 `intentional()`，否则下次跑会报一堆假的。

**多视口必须每轮重建共享**：`collab.start` 在 workspace 模式会**复用**已有共享，而配对码用一次就失效，于是第二个视口永远进不去（表现为 `waitForSelector` 超时）。每轮先 `collab.stop` 再 `collab.start`。

**浏览器能报、审计器报不了的两类**，只能看截图且要看**真实像素**：

- 文字被挤断（320px 下「语言」竖排成两行）：横向挤压发生在**同一个元素内部**，没有两个盒子相撞。
- 内容滚到一半自然露出的行：`.sh-panel` 底部 492、底栏顶部 496，那 4px 说明它是对的；判断「有没有被盖住」要看**滚动容器的 bottom 与底栏的 top**，不是看截图里露出的半行字。

### 能耗与流畅：用真实数字说话

「动效流畅、能耗优秀」不能靠看代码或数 `@keyframes` 判断。设备上两个命令就够：

```bash
# 系统层的帧统计（含 GPU）
adb shell dumpsys gfxinfo com.musepi.mobile
# 页面内的真实帧间隔与仍在运行的动画
#   document.getAnimations() + requestAnimationFrame 采样 3 秒
```

本会话靠这两步定位到一个真缺陷：断线后界面卡在骨架屏，`document.getAnimations()` 返回 6 条 `sh-skeleton-pulse`（无限循环），采样稳定 30fps。原因是骨架屏的判据只排除了 `live`、没排除 `ended`——**一个"永不结束的加载态"同时是可用性缺陷和耗电缺陷**。修完后同一状态 0 条动画、稳定 60fps。

两条经验：

- **`getAnimations()` 比截图诚实**：截图看不出「这屏在空转」，动画列表 + 帧间隔能。
- **先分清是应用还是模拟器慢**：同一台设备上系统启动器也有 62% janky、中位 46ms；只跟**同一设备上的基线**比，别拿绝对帧率下结论。

### 手机场景必须有 viewport meta

场景页是拼字符串生成的，**漏掉 `<meta name="viewport">` 会让 `--width 390` 变成 980**：移动端按默认视口布局，再把结果缩小显示。症状极具迷惑性——截图看起来「手机上三列并排、文字竖排」，而加载样式一切正常。

```js
const inner = await page.evaluate(() => window.innerWidth);   // 应等于 --width + 60
```

不是 `--width` 就说明 meta 缺失。本会话因此把一条 `min-width: 840px` 的平板规则错当成了手机缺陷，还为一个不存在的问题改过 CSS（已撤回）。

**尺寸断言只测高度会放过这种错误。** 一行 85px 宽、56px 高仍然「够高」，所以探针此前全绿。宽度要和高度一起断言——塌成一列的卡片正是靠 `firstRowWidth` 才暴露。

### 布局改动要顺带量一次滚动，不只看静态截图

新加一条 CSS 规则（折叠、横屏、断点）不会让截图变红，却可能让页面每帧重排。判断方法很直接：在页面内用 `requestAnimationFrame` 采样，**同时**每帧改一次 `scrollTop`，再取中位与最差值。

```ts
const gaps: number[] = []; let last = performance.now();
// 每帧推进一次滚动，持续 1.5s，然后对 gaps 排序取中位/p95/最大值
```

本会话实测（桌面 Chromium，390×780 与 844×371 两个视口）：

| | 中位 | 最差 | 说明 |
| --- | --- | --- | --- |
| 空闲 | 7.6ms | 8.6ms | 无循环动画（`infiniteAnimations = 0`） |
| 滚动 | 7.6ms | 9.0ms | 与空闲持平，说明滚动没有引入重排 |

三条判据：

- **先看 `infiniteAnimations`**。非零说明有一屏在空转，那是耗电缺陷，与帧率高低同等重要。
- **滚动要与空闲比，不要跟绝对 60fps 比**。探针跑在桌面 Chromium 上，采样能力本来就高于 60Hz；7.6ms 说明「没有额外开销」，不是「144Hz 很快」。
- **折叠切换不产生动画**（`data-harmony-fold` 只是一条 media 式规则）。切换后 `document.getAnimations()` 仍应为 0；若不为 0，说明某条折叠规则动了可动画属性，需要换成布局属性。

### 空闲重绘：先量「有没有动画」，再量「多少帧」

`dumpsys gfxinfo` 的帧数只有在**知道当时有没有循环动画**时才可解释。本会话连续踩了两次：

- 12 秒 **741** 帧，页面上有一个 `pulse` 在跑；
- 关掉全部动画 → 12 秒 **39** 帧；
- 再一次 12 秒 **731** 帧，但 `document.getAnimations()` 里**没有**无限动画——因为那一刻刚好处在「已连接」而不是「重连中」。

正确的做法是把两者一起读：

```js
// 同一时刻：帧数 + 正在运行的动画
adb shell dumpsys gfxinfo <pkg> reset; sleep 12; adb shell dumpsys gfxinfo <pkg>
await page.evaluate(() => document.getAnimations().filter(a => a.playState === "running").map(a => a.animationName));
```

**状态类无限动画要按「会持续多久」设计**：一个表示「重连中」的 6px 圆点可以在屏幕上待几分钟。给它 `transform: translateZ(0)` 独立成合成层（Android WebView 不认 `will-change: opacity`），并把周期放慢——实测 741 → 215 帧。同一元素若有第二种写法（这里是 `.sh-dot-reconnecting` 与 `.sh-banner-dot`），必须一起改，否则只改一半。

### 先确认模拟器有没有 GPU，再谈帧率

`MusePi-Mobile-Test` 这个 AVD 的 `config.ini` 里是 **`hw.gpu.enabled = no`**，于是系统用 **SwiftShader 纯软件渲染**：

```bash
adb shell dumpsys SurfaceFlinger | grep -i "GLES:"
# GLES: Google (Google Inc.), Android Emulator OpenGL ES Translator (Google SwiftShader)
```

后果是本会话浪费了**八轮以上**去优化并不存在的应用性能：

| 场景 | 桌面 Chrome（390×844） | 该模拟器 |
| --- | --- | --- |
| 同一段流式输出 | **8ms / p95 9ms（125fps）** | 100–133ms |

**同一个构建、同一个 fixture、同一段流式代码，差 12 倍。** 期间被否掉的假设包括 CSS blur、字符 span 数量、`contain: layout`、scroll-shadow 强制布局、批处理窗口——它们大多是拿软件渲染噪声当信号。

判定方法（做任何性能结论之前）：

1. `adb shell dumpsys SurfaceFlinger | grep GLES` —— 出现 `SwiftShader` 就说明没有硬件加速，**帧率数据只对该模拟器有效**；
2. 同一场景在**桌面 Chrome 的同尺寸视口**跑一遍做对照。桌面流畅而模拟器卡，结论是渲染器，不是应用；
3. 想拿到有意义的移动端帧率，需要在**真机**上跑，或给 AVD 打开 GPU（`hw.gpu.enabled = yes`）。

### 滚动卡顿：一次只去掉一个可疑项

滚动是唯一会持续重绘的交互，也是 `backdrop-filter` 最贵的地方。**别一次关掉所有模糊**，那样只得到「关了就好」，不知道是哪一处：

```js
// 逐项注入、每次都重测同样的滚动脚本
{ baseline: "", "no header blur": ".sh-header{backdrop-filter:none!important}", "no tabbar blur": ".sh-tabbar{backdrop-filter:none!important}" }
```

本会话用这张表定位到：两处都在 33ms，只关顶栏仍是 33ms，只关底栏 17ms —— 瓶颈是**固定定位的底栏**在滚动时重采样。把顶栏也改掉对性能毫无帮助（那是可读性问题），只有一条结论站得住。

两条附带教训：

- **同优先级规则写在原定义之前会被覆盖**。改完必须回页面读 `getComputedStyle().backdropFilter` 验证，别信 diff。
- **`position: fixed` + 模糊 = 每帧重采样**。悬浮元素越靠近滚动内容越贵；手机上这类装饰应当换成实色，保留形状、描边与阴影即可维持层次。

### 视觉审计的两个坑

**一个浏览器跑多个视口会在下一个视口崩溃。** 症状是 `TypeError: Illegal invocation`，位置总是在 `page.evaluate`，而且只在**第二个视口的第一步**出现。原因是共用的浏览器里，`page.close()` 之后仍有 CDP 调用在途，它的回调落到下一个视口的执行上下文上。每个视口独立 `puppeteer.launch()` 后消失——这不是业务代码的问题，别去改被测页面。

**`Illegal invocation` 也可能是元素被摘除。** toast 自动消失、列表重渲染都会让遍历中的节点失效，再取 `getBoundingClientRect` 就抛。所以逐对比较要各自 `try/catch` 跳过，一处抛出不该终止整轮。
