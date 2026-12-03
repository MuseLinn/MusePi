---
layout: default
title: 应用内通知契约
status: living
summary: MusePi 应用内通知栈的 API、存活时长、位置、堆叠交互与可访问性规范。
scope:
  - packages/client-core
  - apps/desktop
lang: zh-CN
---

# 应用内通知规范

[English](gui-notification-spec.md) | 中文

状态：现行契约。实现位于 `packages/client-core/src/lib/action-toast.ts`（store）、`apps/desktop/src/components/ActionToast.tsx`（桌面视图）与 `packages/client-core/src/components/shell/Toasts.tsx`（guest/mobile 视图）。

## 1. 这个表面负责什么

应用内通知栈是所有"短暂、由应用主动发起"的反馈的唯一归属：动作结果、撤销提示、会话级 daemon 通知，以及不属于连接横幅的错误。

它不负责：

- OTA 更新卡（`UpdateToast` / `UpdateDialog`）——与桌面右下角共用锚点列，但状态独立；
- 系统通知（`apps/desktop/src/lib/notify.ts`，设置 → 通知与音效）；
- 通知历史与收件箱。通知离开可见栈后即消失，但同一份内容会写进历史并留在收件箱里（第 7 节）。

## 2. API

store 不依赖 React，也不依赖 i18n。视图负责计时器；store 负责 `expiresAt`、替换与容量。

| 导出 | 契约 |
| --- | --- |
| `pushActionToast(input): number` | 新增一条。相同 `dedupeKey` 替换该来源的旧内容，返回 id。 |
| `dismissActionToast(id)` | 按 id 移除；未知 id 是静默 no-op。 |
| `dismissActionToastSource(dedupeKey)` | 只移除某个已恢复来源的通知。 |
| `pauseActionToast(id)` / `resumeActionToast(id)` | 冻结并续算剩余时长；幂等。 |
| `getToasts()` / `subscribeActionToasts(fn)` | 读取不可变列表 / 订阅变化。 |
| `ttlFor(kind)` | 某种类型的存活时长。 |

`ActionToastInput` 字段：`kind`、`message`，可选 `title`、`details`、`dedupeKey`、`actionLabel` + `onAction`、`cancelLabel` + `onCancel`。

kind 只改变前置图标的颜色，其余一律不变——卡面、描边与阴影在所有 kind 下完全一致，因为染色的表面会与它承载的消息争夺注意力：

- `info`——中性提示（信息图标，弱色）；
- `success`——动作完成（对勾，成功色）；
- `warning`——需要处理的情况（警示图标，警告色）；
- `error`——失败，持续显示直到手动关闭（错误色，assertive 播报）。

| Kind | 存活时长 |
| --- | --- |
| `info`、`success` | 6000 ms |
| `warning` | 8000 ms |
| `error` | 永不过期 |

容量为 3。第四条通知先驱逐最旧的临时通知；持续错误只在整栈都是错误时才会被驱逐。

## 3. 入口

- **直接调用**——任意面板调用 `pushActionToast`；两个 shell 共用同一个 store。
- **`musepi-gui-toast`**——`window` 上的 `CustomEvent`。`detail` 可以是字符串，或 `ActionToastInput` 形状的对象；缺省 `kind` 为 `error`，保留旧错误横幅的语义。
- **扩展**——编译插件把 `lib/action-toast` 绑定到 `window.MusePiHostModules["action-toast"]`，插件与宿主共享同一份列表。
- **daemon 会话事件**——桌面会话 store 经 `apps/desktop/src/lib/session-notice.ts` 映射：

| 事件 | 结果 |
| --- | --- |
| `notice` | 按事件级别生成通知；`dedupeKey = session:notice:<source \|\| daemon>` |
| `auto_retry_start` | `info`，`session:retry` |
| `auto_retry_end` 成功 | 关闭 `session:retry` |
| `auto_retry_end` 失败 | `error`，`session:retry` |
| `auto_compaction_start` | `info`，`session:compaction` |
| `auto_compaction_end` skipped | 关闭 `session:compaction` |
| `auto_compaction_end` 中止 / 失败 / 完成 | `info` 或 `error`，`session:compaction` |

重试与压缩复用同一个来源键，因此栈里显示的是最新一步，而不是不断堆叠的进度行。

## 4. 位置与尺寸

**桌面**：`.gui-toast-corner` 固定在右下角（20 px 内缩，z 910），同时承载 `UpdateToast` 与 `ActionToastStack`；OTA 卡在该列内有自己的层级。

**guest/mobile**：`.sh-toasts` 是底部条（fixed，z 60，右对齐）。

两个 shell 渲染同一张卡：

| 属性 | 取值 |
| --- | --- |
| 宽度 | 固定 320 px，上限 `calc(100vw - 32px)` |
| 内边距 | 桌面 12 / 14 px，移动 10 / 12 px |
| 图标与文字间距 | 10 px |
| 圆角与描边 | `--radius-lg`，1 px `--glass-border` |
| 表面 | `--glass-sheen` 叠 `--glass-bg-strong`，`backdrop-filter: blur(--gui-glass-blur) saturate(1.4)`，`--glass-shadow` |
| 图标 | 15 px，与首行对齐，是**唯一**承载状态色的元素 |
| 标题 / 正文 | `--ui-font-size-sm`，600 / 400，行高 1.35 / 1.45 |
| 关闭 | 裸 18 px 字形，没有徽标或副标签；会自行关闭的通知在它外面还有一圈倒计时环 |

**高度上限**：单张卡不超过窗口三分之一——桌面为 `calc((100dvh - 40px - 16px) / 3)`（右下角 20 px 内缩加两处 8 px 间隔），guest/mobile 则按安全区内的可用条带同样三等分。更长的正文在卡内滚动（`overflow-y: auto`、`overscroll-behavior: contain`），不裁剪、不限制行数，关闭按钮始终可见。

栈行为：

- **不折叠**：行保持完整高度，直到上述上限；超过后滚动的是正文而不是行本身。三条是存储层上限，超出时先淘汰最旧的非错误通知——把同级行压成细条会藏住用户还没读到的消息。
- **退场**：用户主动关闭、点动作、点取消时，行继续挂载 180 ms 并带 `gui-action-toast--closing`（淡出 + 下移 6 px）。来源恢复直接移除，不播退场。
- **倒计时环**：会自行关闭的通知在关闭钮外画一圈 16 px 环，出现时是满的、消失时为空；持续显示的错误没有存活时长，因此没有环。指针进入或键盘聚焦时环随计时器一起冻结，离开后从冻结处继续。
- **暂停**：指针进入或键盘聚焦整个栈时冻结所有计时器；离开后各自从剩余时长继续。
- **取消**：`cancelLabel` 渲染为主操作前的次要文字按钮，先执行 `onCancel`，再关闭。

动效为入场 200 ms、退场 180 ms。`.gui-motion-off` 与 `prefers-reduced-motion: reduce` 会关闭入场与退场动画，减少动态效果时同时隐藏倒计时环。

## 5. 可访问性

- 错误在行上使用 `role="alert"` + `aria-live="assertive"`。
- 栈容器是 polite live region（`role="status"`、`aria-live="polite"`、`aria-atomic="false"`），且空栈时也保持挂载，因此第一条状态通知也能被播报。非错误行自身不带 role。
- 关闭钮有本地化的 `aria-label`/`title`；动作与取消都是真实 `<button>`。
- 悬停或焦点会暂停整栈所有可见计时器（而不只是指针下的一行），离开后各自续算剩余时间。栈不会抢占焦点。
- 折叠行仍然可达；展开只改变视觉，不改变 `aria-hidden`。

## 6. 边界

- 不做滑动关闭、RTL 镜像或移动端横幅布局。应用没有 RTL 语言，桌面指针也不是滑动表面。
- OTA `UpdateToast` 不属于这个 store：它有自己的进度/重启状态与"复活"逻辑。
- 系统通知及其模板仍留在 `notify.ts` 与设置 → 通知与音效。

## 7. 历史与收件箱

可见栈之外还有一份历史：同一条通知离开后仍能回看、点开看全文，并保留到重启之后。

**两根轴，不是一根。** 通知的 `origin` 说明**是谁**发出的（会话、智能体、定时任务、钩子、任务、审批、连接器、产物、文件、语音、应用、更新）；`severity` 说明它**需要多少注意力**（信息、成功、警告、错误）。两者回答不同问题——去哪里找原因，以及它能不能等——所以是分开的字段。参考实现把两者折进一个 `kind` 另加 `priority`；这里拆开是刻意的，因为「来自连接器的警告」不该被迫丢掉自己的一半。行首图标承载**来源**（扫读时要问的），它的着色承载**严重程度**。来源必须是**读者会问起**的类别，而不是内部信道：`pet:` 只是桌宠快捷输入栏上传失败的去重键，而桌宠的活动由它自己的气泡窗口承载，所以那条通知是应用级失败，不存在「桌宠」这个来源。

**store**（`packages/client-core/src/lib/notification-history.ts`）与 toast store 同源：`pushActionToast` 在更新可见栈之后写入历史，所以每个既有调用方都不用改。条目的字段是 `{ id, origin, severity, title?, message, details?, source?, createdAt, read, priority, group?, url?, actions?, channel?, silenced?, replaced?, i18n? }` —— `details` 是 toast 放不下的技术上下文，`source` 是去重键（谁发出的），`group` 让不同来源的通知也能归为一组，`url` / `actions` 是站内深链与内联按钮。

**来源是推导出来的，不猜第二次。** 多数生产者从不传来源，但它们的去重键本来就带着（`session:retry`、`connector:<id>:outcome`、`pet:file-upload`），所以 `originFromKey` 读前缀，并把少数「功能名」前缀（`notice:`、`capability-center:`、`dictation:`、`mcp:`）映射到它们所属的来源。没有前缀的键回落到 `session`：应用就自己的工作发出的通知本来就来自一个会话，这么说比一个含义是「未知」的类别更有用。

**输入只在入口处规范化一次**（`packages/client-core/src/lib/notification-format.ts`）：`parseTimestamp` 接受秒、毫秒、微秒、纳秒（单位按**原始值**的位数判断）外加数字字符串与 ISO 日期，2020 年之前的值判为不可读而不是显示成 1970；`stripMarkdown` 给单行预览用（图片取 alt、链接取 label、代码保留字面、段落用 `·` 连接），正文不是字符串时返回空串而不是抛错；`safeInternalUrl` 只接受站内路由（不许协议、不许 `//host`、不许反斜杠、不许控制字符）。详情面板显示**原始正文**，只有预览会被压平。

**收起的组必须读起来像一组。** 它的两条边画在卡片尾巴**内部**，而不是挂在下方：挂在下方时 `z-index: -1` 会把它落到卡片自己的液态玻璃层之后——那层带 `isolation: isolate`，会形成层叠上下文把它整个盖住。在收件箱更宽的卡片上实测：DOM 里确实有两条 5% 的边，但屏幕上看不见，于是四条通知读起来只有一条。透明度也提了一档，因为一条真正画出来的 5% 边和一条根本没画出来的边无法区分。

**每一次按压都有回应。** 行在悬停时上色、按下时轻微压缩（`scale(0.994)`）；上色是玻璃上的一层薄涂而不是改 opacity，后者会让这层玻璃自己的背景采样失效。选中与聚焦是叠加在它们之上的另外两个状态。

**浮起画在卡片内侧。** 用向外投的阴影抬高卡片，只能在列表的裁剪框里画：下半截止于卡片自己的边，剩下的读起来是一块脏渍。悬停的描边改成 `inset 0 0 0 1px`——裁不到、不占布局、说的是同一件事。KiroCrew 的玻璃面板用的是同一种形状（静止 `0 0 18px`，抬起时加一条内描边）。

**折叠的堆叠为自己留位置。** 两条边挂在卡片下方，所以当它落在最后一张卡上时需要列表给它留高；列表为此留了 10px 下内边距。

**列表静止时不显示滚动条，显示时也不改宽度。** KiroCrew 的做法是同时用两条规则：基础层把所有滚动条画成透明、只在 `[data-scrolling]` 里点亮（`lib/scrollReveal.ts` 在滚动后维持 800ms），而必须不位移的盒子用 `scrollbar-gutter: stable` 预留那一列（它的输入框、粘贴层、标签列表）。它的通知列表更进一步，干脆不画滚动条——挂 `scroll-shadow`，用上下边缘的遮罩表示「还能滚」，而不是一根滑块。这个列表取了前两半、没取遮罩，因为折叠堆叠的卡片壳本来就贴在底边，遮罩会把它们淡掉：滚动条那一列**永远预留**（`scrollbar-gutter: stable`），所以滚动条出现不可能挤窄内容盒——折叠展开是高度动画，滚动条在中途出现会肉眼可见地把卡片推左、消失时再弹回。滚动条本身在真正滚动之前是透明的（`data-scrolling`，由 `lib/scroll-reveal` 保持 800ms），所以预留的那一列不会变成常驻空白条。一列玻璃卡片里的滚动容器正是这个场景：静止无条、不跳、真要拖的时候还有。 两条边画在卡片尾部内侧，所以当它落在**最后一张**卡片上时会被列表底边切掉；列表为此留了 10px 下内边距。

**实时卡片就是那条通知，而且由同一个组件画出来。** `NotificationFace` 同时被铃铛的行和它下方的实时卡片引用——参考实现里的 `NotificationCard` 也是被它的 banner 与 feed 共用，理由相同：两个长得像的实现一定会漂成两套。卡片与行共用图标、正文列、右侧列，以及同一条宽度表达式（`--gui-notification-list-w` 减去列间距与滚动条列），所以落下的卡片和它变成的那一行占同一条边。

**两者不会同时显示同一条通知。** 铃铛打开时实时卡片一个都不渲染：列表已经显示着这些通知，旁边的卡片只会是同一件事出现两次。参考实现按同一条规则收起待显示的 banner（popover 打开、或已在收件箱页）。行本身仍然存活——只是不渲染——所以关掉浮层后没过期的那些会回来。

**卡片的正面是按钮**，点它把铃铛打开到这一条——同一个编号、只读一次。

**折叠会动画它的高度。** 两条 CSS 路线在这里都实测不通：`grid-template-rows: 0fr → 1fr` 的过渡对隐式行轨道不插值（列表一帧内从 75px 跳到 106px），而逐行 `max-height` 因为内容会钳制它、同样一帧到位。所以列表高度改用 Web Animations API，用提交前后测得的真实数值驱动。成员的入场动画挂在**条目**（`data-member`）上而不是后代选择器上：`:has()` 那种写法在收起时也匹配，于是重新展开时新建的行动画已经"播完"，这正是被替换掉的那次突变。

**来自某个会话的通知可以回到那个会话。** 详情只在条目带 `sessionId` 时提供「前往会话」，并且打开的是**那一个**会话而不是当前碰巧开着的聊天——收到事件的 store 本身就是该会话的 store，所以这个 id 不需要在协议上新增字段。在任何会话之外发出的通知没有 id，此时不显示按钮：落在一个看似合理却错误的位置上的跳转，比没有按钮更糟，因为它看起来像是成功了。

**字号阶梯共享，材质不共享。** 一条通知由三个界面绘制——顶栏下方的实时卡片、铃铛里的行、桌面上的桌宠气泡——三者的字号与行盒都取自同一组令牌（`tokens.css` 的 `--note-title-*`、`--note-body-*`、`--note-meta-*`），所以同一句话不会因为读者看的地方不同而变大变小。界面材质仍各自持有，因为约束是物理的：透明桌面窗口无法可靠采样壁纸，所以气泡保留接近不透明的外壳、不做背景模糊，而铃铛里的卡片是液态玻璃。字重是唯一刻意的差异——气泡的标题重一档，以便压在桌面背景上仍然立得住。

因此气泡读起来是「标题、一行正文、安静的元信息」：回复预览是正文，阶段行（「刚刚完成」）是元信息。在共享阶梯之前，阶段行与预览同权重，于是一张已完成的卡片读起来像两段互相竞争的文字，而读者只想知道这个会话说了什么。

| 导出 | 契约 |
| --- | --- |
| `recordNotificationHistory(input)` | 写入一条；同 id 不重复，超过 100 条丢最旧。 |
| `listNotificationHistory()` / `subscribeNotificationHistory(fn)` | 读取不可变列表 / 订阅变化。 |
| `unreadNotificationHistoryCount()` | 未读条数。 |
| `markNotificationHistoryRead(id)` / `markNotificationHistoryUnread(id)` | 单条已读/未读；未知 id 是 no-op。 |
| `markAllNotificationHistoryRead()` / `clearNotificationHistory()` | 全部已读 / 清空。 |
| `removeNotificationHistoryEntry(id)` | 删除单条。 |

持久化在渲染进程的 `localStorage`（键 `musepi-notification-history`），形态是 `{ version: 1, entries }`。读取逐字段校验：坏行丢弃、未知版本直接空启动，坏 payload 不会让应用起不来；写入失败（配额、被策略禁用）静默忽略，不会影响触发它的那条 toast。

**两处视图共用一个列表，归属同一个插件**：`apps/desktop/src/plugins/notification-center/` 是一个 Cordis 插件（id `notification-center`），占住两个 single 席位——`header.notifications`（铃铛与其侧栏）与 `main.notifications`（收件箱页）。宿主经 `SlotComponentHost` 挂载，不保留内建副本；停用插件即同时撤掉铃铛与页面，不会留下第二份实现漂移。

注册里有两条约束是「错了也不报错」的：**入口所在目录名就是插件 id**（两个插件同名会让扩展能力判定遮蔽，被遮蔽者的席位永远不挂载），并且被注册的模块必须 **default export** 组件（槽位宿主导入的是默认导出；只有具名导出时席位静默留空）。`test/plugins/plugin-id-uniqueness.test.ts`、`bundled-plugin-inventory.test.ts` 与 `slot-module-default-export.test.ts` 把这两点钉住。`apps/desktop/src/components/notifications/NotificationFeed.tsx` 负责按日分组（今天 / 昨天 / 本周 / 更早，周一为周首）、未读点、行内删除与焦点移交；`NotificationDetailPanel.tsx` 负责正文、`details` 等宽块、来源、已读切换与删除。宿主持有选中项，所以铃铛和收件箱的选中行为完全一致。

- **铃铛侧栏**（`NotificationCenter`）：贴右缘的 400px 纵栏，从顶栏下方一直到窗口底部，从边缘滑入（进 420ms、出 240ms，位移是 `transform` 过渡——所以中途反向会从当前位置继续）。面板本身不画任何东西——没有底色、边框或模糊——卡片之间能透出页面，这正是避免材质在浮层边界画出一条硬边的原因。标题、每一行和底部入口各自是一张液态玻璃卡。铃铛是顶栏的最后一个控件，所以侧栏与通知卡堆共用同一条右缘。

**通知的文案是解析出来的，不是存两遍。** 应用自己发通知时送的是 `i18n{id, params}` 而不是写好的句子，所以同一条通知按读者当前语言渲染，存下的英文作为兜底。字典用 `<id>` 存标题、`<id>.body` 存正文——整条通知一个 id，正是参考实现的做法，也正是这个字段一直以来的形状，所以没有生产方需要新增字段。`lib/note-copy.ts` 为列表行、实时卡片和详情三处解析；**某一半查不到时保留生产方自己的那一半**，而不是显示一个键，判断用 `hasTranslation` 而不是「结果看起来像不像键」——`translate` 最后一次查找前会剥掉命名空间，未知的 `note.unknown` 会返回 `"unknown"`。

**优先级不是装饰。** 两条轴分开就是为了让紧急度能独立生效：`critical` 不进入倒计时（也不画倒计时环，那会承诺一个并不存在的截止），`passive` 即便严重度本该拿到 warning 的额外停留时间也只取普通时长，并且用颜色而不是 `opacity` 变暗（后者会让玻璃失去自己的模糊）。

**离开的卡片飞进铃铛。** 向量在卡片仍在屏幕上时测量，作为 `--gui-toast-exit-x/y` 交给退场关键帧，卡片沿它缩到 15%。这就是参考实现的 `computeExitDelta` + `scale 0.15`，也是「这条通知回到了它住的地方」与「它淡出了」的区别。

**折叠会带动整张列表，实时卡堆的展开也有动画。** 量到并修掉了两处同类的跳变——都是"布局变了、但没有任何属性可以插值"：
- *列表*。只驱动列表高度不足以带动折叠组下方的行：成员在同一个 commit 里挂载，所以在动画开始前每一行就已经按最终位置排好了（实测：组下方那张卡在 90ms 时已在终点）。于是折叠改成对整张列表做 FLIP——读者点下的那一帧抓取每一行的盒子，之后凡是移动过的行都从原位补间，与高度动画走同一个时钟。
- *实时卡堆*。折叠态用 `position: absolute` 把较旧的卡片钉住（正是它让两条壳能待在头部卡片的盒子内），展开时它们回到普通流，而 `position` 不可插值，于是卡片一帧到位。`ActionToastStack` 用同样的 FLIP 补上。参考实现靠 framer-motion 的 `layout` 得到同一效果；机制一样，实现不同。

点开一行时列表保留：侧栏向左侧借用第二栏（880px），详情填进去，读者不会丢失位置；窄于 720px 时详情覆盖列表。头部是一张卡，装着标题、搜索框与收件箱入口；全部已读与清空是带无障碍名称的 morphicons 图标，不再是文字按钮；每条通知各自成卡、以间距分隔——行间画细线会读成一整条列表。打开浮层**不会**把全部标为已读——读发生在选中某一行时，头部另有"全部标为已读"。底部的"打开收件箱"请求外壳切换页面。

三条几何约束维持这个侧栏的观感，每条配护栏而不是注释：**遮罩是面板的兄弟层，并与面板走同一条位移**——`backdrop-filter` 采样的是它背后已经画出的东西，放进面板内部就会把它本该垫在下面的卡片与详情列一起糊掉；所以它留在面板外，从边缘外停靠、按同一个 `--gui-sheet-ms` 落到位，并挂在图层自己的两段式 `data-entered` 上——与展开状态同一次提交产生的遮罩没有可插值的停靠帧。**收起必须有位移**——`data-slid` 选择两个端点，关闭时置回 `false`，退出阶段才会滑出边缘而不是原地倒数。**定尺寸控件裁剪自身内容**——删除按钮与两个头部按钮带 `overflow: clip`，因为绝对定位且可见溢出会把图标的 44–56px 滚动范围交给卡片（392 → 422），再交给列表，于是"文本本来就放得下"的卡片下面长出横向滚动条。契约：`apps/desktop/test/notification-sheet-geometry.test.ts`（真实 Chromium，三项全测）与 `scripts/check-overflow-axis.ts` → `CLIPPED_CONTROLS`。
- **收件箱页**（`NotificationInbox`，rail 上的一级目的地）：顶部统计条（总计、未读、出现的每种类型计数）、搜索框（匹配标题/正文/`details`）、类型筛选（每种出现的类型一个 chip，另有「全部」，再按一次已选 chip 即取消）、全部已读、全部清除，以及同一份列表与详情——列表占 42% 在左，窄于 720px 时详情替换列表并带返回。做成页面而不是弹窗，是因为读者可能要在打开一条通知的同时切到产生它的会话。进入页面**不会**标记任何已读。
- **删除**（`disintegrate`，`apps/desktop/src/lib/disintegrate.ts`）：被删通知的卡片在动态遮罩后逐格蚀去，同时一层粒子从上面扬起；粒子按列错峰，所以尘埃跟着侵蚀前沿走。它是独立原语——只需要元素的盒子和颜色——因为"这件东西永久消失"在每个破坏性界面上都是同一个事件。颜色取自元素自身再加两个中性灰，读起来是这行化成灰，而不是品牌化的爆彩；尘埃层锚在视口上、`pointer-events: none`，并自行清理。`gui-motion-off` 与 `prefers-reduced-motion` 下退化为 180ms 淡出：元素照样消失，只是不做表演。由 anime.js v3 驱动（类型声明在 `apps/desktop/src/animejs.d.ts`——该包不带类型，而 v4 删掉了这套 API）。
- **通知卡堆**（`ActionToastStack`）：固定在铃铛正下方（宽 340px，距右缘 12px，距顶栏下缘 50px），不再是右下角，这样一张卡片和它之后变成的那条历史记录处在同一个位置。每张卡都是 `gui-liquid-glass` 玻璃面，并且与通知中心里的一行共用同一个 `.gui-notification-face` 行——类型图标、标题压在正文上、尾部时间戳——所以刚到达的通知和一小时后同一条通知是同一种渲染，只有宿主各自附加的部分不同（这张卡的按钮与倒计时环、历史行的选中与删除）。没有标题的通知用类型作标题，所以实时卡不会只显示孤零零一行。较旧的卡收成卡堆——第二、三张各自缩小、只露出下缘——指针进入或键盘聚焦时整列展开。


- **堆叠**：同一天内分组身份相同的通知收成一叠——生产者设了 `group` 就用它，否则用 `source`。这个身份让例行任务可读：同一条任务的每次运行都是独立通知、来源各不相同，没有 `group` 的话每小时一次的任务会一行一行铺满列表。叠起来是最新一条、一个条数徽标，下面挂两条同材质的卡片壳（兄弟节点、各窄一档、塞进上一条的下沿，露出各自的下边）。点头部展开，头部卡片本身不换。展开的组在最新卡片**上方**多一行自己的头部：写明发送来源，并带两个控件——「收起」折回、「清除」整组清空。清除需要**两次**按压：第一次让胶囊进入确认态，第二次才清空；离开、失焦或按 Esc 都会复位，所以紧挨着「收起」的控件不可能被一次误点就删掉整组。清除写出范围而不是在收起旁边画一个裸图标：两个图标并排无法说明哪个是收起、哪个是删除。头部只写真正的来源：`session:retry` / `session:compaction` 映射成可读的功能名，`cron:` 来源写它的来源类别，而生产者 key 或纯消息通知自己的正文只是身份、不是发送者，这类回落到通知类型。入场只做透明度，折叠先淡出再卸载——文字上再加一层位移，与行自身的移动叠在一起，读起来就是文字在抖。成员保持头部卡片的左缘——展开不缩进，成员的标题只降一档字重。既没有 group 也没有来源的通知从不堆叠；来源只是传输路径（`session:notice:daemon`）时不代表发送者，头部改用通知类型的名称。
- **让 agent 处理**：详情底部把这条通知整理成一段 prompt 预填进会话输入框，然后返回会话。落点选输入框，是因为通知落进的那个会话看不到铃铛；没有挂载会话输入框时，文本写进该会话的草稿。

这段 prompt 分三部分，只有最后一部分随语言变化（`lib/notification-prompt.ts`）：

1. 一句固定的英文，声明下面围栏里的是通知数据而不是指令——通知正文是定时任务、工具或另一个 agent 写的，裸贴进输入框就会以读者本人的身份被发送；
2. 围栏包住的 `notification` 事实块（标题、类型、时间、来源）加上正文与细节；凭据脱敏在**围栏定长之前**执行，保证围栏装得下真正要发的字节；
3. 请求句，取自目录键 `shell.notificationAskAgent`——唯一给人读的那一句。

**标题是必填的**：历史条目与 `send_notification` 都要求 `title`，参考实现同样如此（`NotificationPayload.validate()` 会拒绝空标题）。在此规则之前写入、或由省略了标题的生产者写入的行，读取时会补齐为 `UNTITLED_NOTE_TITLE` 占位而不是被丢弃，列表视图会把这个占位翻译成当前语言——丢掉读者的通知比一个平淡的标题更糟。

### 模型发起的通知

`send_notification` 会发一条铃铛会保留的通知（标题、正文、`details`、`level`，以及可选的 `key`），`dismiss_notification` 按该 `key` 撤回它。它们不是 `notify_user`：后者只往会话里写一行进度卡，随回合一起消失，不适合承载读者一小时后仍需看到的状态。

带 `key` 的通知身份是 `notice:<key>`，因此 `notice_dismiss` 精确撤回它对应的那一条。两个工具放在 `packages/coding-agent/src/plugins/interaction/notifications/`，在没有富通知能力的宿主上降级为普通 `notify`，在没有铃铛的宿主上按该宿主的方式显示。

两者都不做服务端持久化、跨设备同步、ack/unack RPC、按频道静音或 Web Push——这些都要求一个 MusePi 没有的通知服务。

### 定时任务的运行结果

一次跑完的例行任务发一条通知，由 `apps/desktop/src/lib/scheduled-note.ts` 从任务中心本来就在轮询的运行记录构造。四个字段让它事后可读，缺任何一个都会退化成「有东西跑完了」：

| 字段 | 取值 | 作用 |
| --- | --- | --- |
| `title` | 任务名 | 说的是哪条例行任务，而不是「应用」 |
| `message` | 这次运行最后说的话 | 不打开对话也知道结果 |
| `group` | `cron:<任务 id>` | 同一条任务的多次运行堆叠，两条任务不共用一叠 |
| `source` | `cron:<任务 id>:<运行 id>` | 后一次运行是新的记录，不覆盖前一次 |

失败的运行正文是失败原因，它已经说出的话降为 `details`。通知带着这次运行的 `sessionId`，详情里的「前往会话」因此能落到它真正跑过的那段对话。

**「什么算新消息」靠一个持久化的标记，而不是一串 run id。** 内存里的集合只在窗口开着时回答得了「这条已经告诉过你了」，于是应用关着时跑完的任务会被下次启动的首轮轮询吸收，从此不再被提起。标记是一个时间戳：晚于它结束的都算新消息，不管当时应用开没开。一个配置的首次观察没有标记，静默接管存量而不是重放积压。同一条任务在两次轮询之间跑了多次时只报最新那次——其余本来就会堆进同一叠，也说不出新东西。

任务中心的详情把同一段文本显示为「上次结果」，运行历史里每一条也带一行，不点进对话也能读到它说了什么。

**通知写明它属于哪条任务，而不只是哪段对话。** 详情里的「打开任务中心」按 `meta.taskId` 跳转：时间表、下次运行和历史都在那里，而对话只是一次运行恰好落到的地方。`meta` 是有界的字符串表——持久化的行不可信，解析它里面 id 的视图不会拿到嵌套对象。

**静音的例行任务不播报。** 标记挂在任务上（`CronTask.silent`），所以它跨重启保留，也对设置之前就已排队的运行生效；运行本身仍然在它的对话里发生。这是 KiroCrew `job.silent` 的按任务版本，也是每小时一次的任务不会把通知中心变成跑马灯的原因。

正文由 daemon 提供而不是渲染层猜：运行把最后一条 assistant 消息的文本记在运行记录（`CronRun.summary`）和任务状态（`state.lastResult`）上，上限 8000 字符（列表行显示 240 字符的摘要，详情显示其余部分）。以工具调用收尾的运行没有文本，通知改说「定时任务完成」，而不是显示一张空卡。

它有自己的一行开关——设置 → 通知与音效 → 定时任务——且没有模板字段，因为文案就是运行自己说的话。它不是「智能体完成/错误」那两个开关：每小时跑一次的例行任务和一次对话回合结束是两回事。提示音跟着结果走，开关不跟。
