# 鸿蒙（HarmonyOS）真机与模拟器验证

## 鸿蒙（HarmonyOS）

**`devecocli` 提供完整的设备验证能力**，等价于 Android 侧的 CDP：

```bash
devecocli emulator list            # 本机已有 MusePiPhone / MusePiFold
devecocli emulator start MusePiPhone
devecocli device list              # 127.0.0.1:5557
devecocli ui layout --device …     # ArkUI 节点树，含 bounds
devecocli ui find "type=Text" --device … --format json
devecocli ui screenshot --device … --path out.png
devecocli ui click/swipe/text …    # 输入注入
```

`apps/harmony/scripts/verify-harmony.mjs` 把上面收成断言：

```bash
cd apps/harmony && bun run verify:system -- --device 127.0.0.1:5557   # 4/4，不需要装包
```

三条踩过的坑：

- **`execFileSync("devecocli", …)` 报 `ENOENT`**：它是 `.cmd` shim，必须经 `cmd /c`（脚本里已处理）。
- **`ui find` 默认返回单个对象而不是数组**，`--all` 才是数组；输出尾部还有一行版本提示，解析要从第一个 `{` 切到最后一个 `}`。
- **`ui layout` 只锁屏也能读**：所以 `--stage system` 在任何有模拟器的机器上都能跑，可以先把工具链问题与 App 问题分开。

### 装包：口令来自哪里，以及为什么不能手工喂 keytool

签名本身不是问题，**口令的形态**才是。`devecocli auth login` 只给登录态；真正生成签名材料的是：

```bash
devecocli signature generate --type debug
```

它把**密文**写进 `apps/harmony/build-profile.json5`。所以手工把那段密文喂给 `keytool`
必然报 `keystore password was incorrect`——密文不是明文密码，只有 `devecocli build` 会解密。

因为 `build-profile.json5` 是被跟踪文件，凭据必须放在仓库外（当前是 `.tmp/harmony-signing.json5`，
已被忽略）。`apps/harmony/scripts/deploy-harmony.mjs` 收好了整条链路：

```bash
cd apps/harmony && node scripts/deploy-harmony.mjs --device 127.0.0.1:5557
```

临时挂载凭据 → 重建 web 包 → `copy-web-assets.js` → `devecocli build` → `hdc install` → 启动，
`finally` 里还原被跟踪文件（成功时会打印 `tracked build-profile.json5 restored`）。
**提交前确认这句出现过**，否则凭据会进 Git。

### 截图：模拟器的帧可能是冻结的

`snapshot_display` 抓的是合成器呈现的帧。模拟器上 WebView 走 `ASYNC_RENDER`
（`Index.ets` 的 `renderMode()`），异步表面只呈现首帧之后就不再更新——于是
**DOM 在变、截图不变**。两个不同的构建产出过字节完全相同的 JPEG，一次 CSS 修复因此被误判成
"真机不生效"，绕了好几轮。

```bash
# 原生chrome（头部、底栏、sheet）——合成器帧，可能过期
node scripts/harmony-shot.mjs --out .tmp/hm.jpeg

# web 层——走 CDP 抓引擎真正画出来的那一层
node scripts/harmony-shot.mjs --cdp --port 9611 --out .tmp/web.png
```

判据：改了 web 层却在 `snapshot_display` 里完全看不出来时，先跑 `--cdp` 确认，再考虑代码。
反过来，`--cdp` 看不到原生 ArkUI（头部、底栏、sheet），那部分只能看合成器帧。

顺带一条：CDP 能读到**空 DOM 而屏幕有内容**。那通常不是「第二个 WebView」，
而是页面在启动时抛异常、整棵 React 树卸载了，屏幕上是旧帧。先 `Runtime.enable` 抓一次
`exceptionThrown`，再谈样式。
