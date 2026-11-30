---
layout: default
title: Bot 通道
status: living
summary: bot 会话通道——身份目录、工作目录规则、一个 bot 一条连续对话的契约，以及宿主与访客各自读哪个字段。
scope:
  - packages/coding-agent/src/bots
  - packages/coding-agent/src/daemon/services/bot-service.ts
  - packages/coding-agent/src/daemon/session-host.ts
  - packages/coding-agent/src/daemon/session-list-kind.ts
  - packages/wire/src/index.ts
  - apps/desktop/src/plugins/bot-lane
lang: zh-CN
---

# Bot 通道

[English](bot-lane.md) | 中文

会话通道回答的是「这条会话是什么、归谁」。MusePi 有两条：**coding** 属于一个工作目录，与该目录的其它会话一起分组；**bot** 属于一个具名身份，在自己的工作目录里维持一条连续对话。bot 会话永远不进项目分组，即使它的工作目录本身就是一个项目目录。

通道由 daemon 记录，不由客户端推断。`session.list` 与协同的 `workspace` 帧用同两个字段报同一条事实，桌面外壳与访客端因此不必各自再算一遍。

## 两条通道

| | coding | bot |
| --- | --- | --- |
| 会话 `kind` | `coding` | `bot` |
| 会话 `owner` | `{ kind: "project", id: <cwd> }` | `{ kind: "bot", id: <botId> }` |
| `agentRole.id` | `coder`（任务子会话 `subagent`；顾问记录 `advisor`） | `bot`，带 bot 的名字 |
| 会话列表 | 按项目与时间分组 | 该 bot 自己一行；永不进项目分组 |
| 新建会话 | 一等动作 | 不存在；复用该 bot 已有的会话 |
| transcript 里的工具卡 | 按 `display.hideToolActivity`（默认显示） | 默认隐藏；失败的调用永远显示 |
| 工作目录 | 调用方给的 `cwd` | 身份自己的 workspace |

两个字段在历史会话上缺席，在较旧 host 的帧里也缺席。`kind` 缺席按 `coding` 读；`owner` 缺席按该行 `cwd` 的项目归属读。不做迁移：读侧永远给得出答案，写侧只写真实值。

## bot 的身份

一个 bot 是 agent 数据目录下的一个目录：

```
<agentDir>/bots/<id>/
  bot.json        机器字段
  IDENTITY.md     名字、自称、语气
  SOUL.md         边界与风格
  USER.md         用户画像
```

`<agentDir>` 是 agent 数据目录（`~/<PI_CONFIG_DIR 或 .musepi>/agent`，`PI_CODING_AGENT_DIR` 整体覆盖它）。目录名就是身份——每次读写都以调用方给的 id 为准，`bot.json` 里的 `id` 只是副本。id 是单段路径字符 `A-Za-z0-9._-` 且不许以点开头，所以 id 指不到 `bots/` 之外。

`bot.json` 里有 `id`、`name`，以及可选的 `avatar`、`color`、`preset`、`model`、`memoryBank`、`workspace`。`model` 与会话自己的模型字段同一套 `provider/id:effort` 拼写。三份 markdown 逐份读，缺哪份哪份是空串，所以改一份不会牵动另外两份。

`preset` 是身份的 agent 预设，在创建会话时应用；`workspace` 是身份的工作目录（见下）。其余可选字段随身份保存，并由 `bot.list`/`bot.get` 列出；三个人格 markdown **确实会被装配**：bot 会话把三份文件合成一个 section 追加到 system prompt，顺序是 `SOUL`、`USER`、`IDENTITY`，排在桌面界面说明之后。空文件不产生标题，读不出来的人格整段省略而不是让会话失败。

### 写身份

`bot.upsert` **整份替换身份**。它只写这次给到的字段，所以省略 `preset`、`model` 或 `workspace` 的调用会把它们清掉。没有字段级 patch：patch 表达不了「清掉这一个」，而每个省略字段都需要一个默认值，那就多了一处知道身份形状的地方。只改一个字段的调用方先用 `bot.get` 读回身份，再整份写回。

服务在写入前校验：id、非空白的 `name`、与 store 读回名单一致的仅字符串可选字段，以及创建路径会接受的 `workspace`——一个永远起不了会话的 bot 不会被造出来。

`bot.delete` 删除身份目录与该 bot 自己的会话，然后停下。工作目录**不动**：它可能指向真实的项目目录，而默认的 `<botWorkspaceRoot>/<id>` 里正是该 bot 被要求保留的文件。正在跑的一轮不会被拆掉——宿主的拆除本身拒绝流式会话，所以轮次进行中的删除不删任何东西。删除一个不存在的 id 返回 `{ ok: false }` 而不是报错。

## bot 的工作目录

工作目录与身份目录分开。在自己的身份目录里干活的 bot 能改写 `bot.json`、自己的预设和工具权限。

- **根目录**：`MUSEPI_BOT_WORKSPACE` 非空白时用它，否则 `<agentDir>/workspace`。
- **默认目录**：`<根>/<id>`，由创建会话的一方建立；只解析不会创建它。
- **显式目录**：`bot.json.workspace` 可以指向任何地方，包括某个项目目录。它必须是绝对路径且必须已经存在；相对路径或不存在的目录是请求错误，不会回退到默认值。
- **拒绝**：`<agentDir>/bots` 内的路径，以及落在 `<agentDir>` 内但不在工作目录根下的路径。两者都被拒绝并报出那个路径——身份树是 bot 唯一绝不能写的地方，而 agent 数据目录里另有它运行时用的预设与工具配置。

`bot.upsert` 在写入时走同一个解析器，所以创建路径会拒绝的工作目录也存不进去。

## 一个 bot 一条连续对话

`session.create { botId }` 对一个 bot 是幂等的：已有会话带有 `owner: { kind: "bot", id }` 时，调用返回该会话的 id 而不是再建一条。判据只有 owner 标记——恰好跑在同一目录里的项目会话不是这个 bot 的。

身份拥有调用方本来可以覆盖的一切：

- 未知的 `botId` 在创建任何东西之前就失败；
- `cwd` 被拒绝，因为它可能把 bot 放进自己的身份目录；
- `additionalDirectories` 被拒绝而不是静默丢弃，因为它会给身份拥有的工作目录加一个根；
- 与身份 `preset` 不一致的 `agentPreset` 被拒绝；空的 bot 预设算作未设，调用方的预设生效。

同一 bot 的两个并发创建共享同一个进行中的 promise，所以双击不会造出两条会话。会话被关掉之后再调 `session.create { botId }` 返回那条已持久化的会话，不是新的。

## 列举与分组

`session.list` 的行带 `kind`、`owner` 与 `agentRole`。bot 的可读名由 **daemon 在列举时**从 `bot.json` 得出，带 3 秒名字缓存，所以客户端从不自己读 store，改名的 bot 在缓存窗口加一次列表刷新内显示新名。读不到名字的行保留通道，只丢名字。

只有 `kind` 与 `owner.kind` 一致的行才算 bot 行。只标了一半的行（两者之一说 `bot`）按 coding 行与 `coder` 角色报出，不做猜测。

`owner.kind` 为 `bot` 的行不参与项目分组，也不参与把已知会话目录变成项目的隐式回填。所以被指到某个项目目录的 bot 不会出现在那个项目里，它的工作目录也不会自成一个项目。

## transcript 的通道

`Transcript` 接受 `lane?: "workbench" | "bot"`（默认 `workbench`）；宿主按正在渲染的行传 `toolLaneOf(agentRole)`。两条通道对「要不要显示工具活动」的答案不同，因为 coding 会话的工具调用就是它的内容，而 bot 的工具调用只是过程：

- bot 通道默认隐藏工具调用卡，即使工作台显示它们；
- 该通道读自己的偏好 `hideBotToolActivity`，而它在所有已发布配置里都未设：设置界面还没有入口暴露它，所以默认值生效，bot 的 transcript 隐藏工具卡；
- 失败的调用永远不隐藏——隐藏它会把一个坏掉的步骤变成沉默；
- 卡片隐藏时不折叠摘要行，因为摘要会变成唯一留下的痕迹，读起来像一张丢失的卡。

## bot RPC

| 方法 | 参数 | 结果 |
| --- | --- | --- |
| `bot.list` | `{}` | `BotIdentity[]`，按 id 排序 |
| `bot.get` | `{ id }` | `BotIdentity \| null` |
| `bot.upsert` | 一个 `BotIdentity` 形状的对象 | `{ ok: true }` |
| `bot.pin` | `{ id, pinned }` | `{ ok: true, pinned }` |
| `bot.main` | `{ id, main }` | `{ ok: true, main }` |
| `bot.persona` | `{ id }` | `{ identity, soul, user }` |
| `bot.personaWrite` | `{ id, part, text }` | `{ ok: true }` |
| `bot.delete` | `{ id }` | `{ ok: boolean }` |

`bot.pin` 与 `bot.main` 是独立路由而不是 `bot.upsert` 上的字段，因为 upsert 是整份替换：一次没有重发旗标的重命名会把它悄悄清掉。upsert 反过来会把盘上已有的旗标带过去，两个手势因此互不牵连。

`bot.persona` / `bot.personaWrite` 是 bot 自己的声音：三份 markdown（`SOUL`、`USER`、`IDENTITY`），会话开始时由 `renderBotPersona` 合成一段提示词。它们是**逐份**写入的，理由和 `bot.pin` 是独立路由一样——改 `SOUL` 不该被要求重发 `IDENTITY`，而整份人格写入会让一次编辑有机会弄丢另外两份。从未写过的文件读成空串，对提示词没有任何贡献。

`bot.main` 标记面板默认进入的那个 bot。全库至多一个：设置它会在同一次写入里清掉其它 bot 的标记，任何客户端都观察不到两个主 bot。清一个不存在的 id 会成功（面板可能清掉另一个窗口已经删掉的标记），设一个不存在的 id 会失败。

该服务不广播任何东西。需要展示 bot 列表的表面自行轮询，而这条通道唯一横切其它面的读取——`session.list` 行上的名字——按自己的缓存读取 store。

## 消息排版

设置 → 外观 → 消息里有四项，与参考一致：**布局**（气泡或平铺）、**气泡宽度**、平铺时的**正文宽度**、**显示思考过程**。bot 与房间对话默认气泡——一条时间线里几个人的声音需要各自的形状才分得清——workbench 保持平铺，它一直是这样画的。

布局以 `data-message-layout` 属性加 `--message-w` 自定义属性落在 transcript 根节点上，而不是逐行传 prop：行是 memo 化且虚拟化的，一次宽度变化应该重排这一列，而不是重挂每条消息体。宽度上限加在**消息本身**，所以两种布局下头像轨道宽度都不受影响。

## 群聊

群聊是一组 bot 共享一条时间线，不是一个带额外成员的 bot。每个成员在自己的会话里跑，人格、模型、工作目录都还是它自己的；房间持有的是大家一起看的那一段对话。

`SessionKind` 增加 `"group"`，`owner` 指向房间，于是房间的时间线与 bot 的用同一条 owner 规则查找（`bots/session-lookup.ts` 里一个实现服务两者——它们问的是同一个问题）。房间有自己的工作目录 `<agentDir>/workspace/<id>`；把共享 transcript 放进某个成员的目录会让它被归到那个成员名下。

### 在房间里说话

`group.send` 跑一轮：先把人的话写进房间时间线，再由路由选中的成员（们）**在自己的会话里**跑一轮，把它说的话写回房间。这正是这个设计的全部意义——成员用自己的声音、自己的模型、工具和目录回答，房间持有大家一起看的那段。

成员逐个跑，不并发：房间是一条时间线，两条回复同时写会互相穿插，读起来像两个人在抢话。一个成员失败不会让房间失去其他人的回答；失败被报出来，这一轮继续。跑完没有任何文字（只有工具调用）的成员不留一行，而不是留一个空气泡。

### 私聊

私聊不是一个新实体：它是成员恰好两个、且标了 `dm: true` 的房间。`group.upsert` 拒绝在其它成员数量上标 `dm`，因为三个人的「一对一」是标错的分组。私聊里的路由是固定的——对方回答，@ 或规则只会成为弄错的方式——所以私聊既不需要规则也不需要决策服务。

**从哪里进入。** 私聊在 bot 自己的对话里发起，不在左栏：左栏列的是舰队，两个人的对话不是舰队成员。入口是身份胶囊旁边的一个按钮，列出其它 bot；选中一个就找到或建立这一对的房间并打开它的时间线。房间 id 由两个 bot id 排序拼成（`dm-<a>-<b>`），所以无论从哪一边发起，同一对人都落在同一条时间线上——会分成两条的私聊就不是私聊了。

左栏因此列出房间但过滤掉 `dm` 的。这是唯一一处刻意不显示的房室：它属于那一对 bot 的对话，而入口也在那里。

### 谁回答

`group.route` 按这个顺序决定：

1. **文本里的 @** —— 一个名字就那个人答；多个名字、或 `@所有人`/`@everyone`，整个房间答。
2. **房间的规则** —— `member`（指定一个）、`everyone`、`mentions`（只有被叫到才答）、`auto`。

`auto` 是唯一需要决策服务的规则：它问「这条消息该谁答」，拿回一个成员 id。其余三条都是纯函数，所以没有配置决策服务时房间依然完整可用。`auto` 拿不到可用答案时——没有服务、超时、抛错、或返回的不是成员——回落到 `fallbackBotId`，再回落到第一个成员。房间不会为了等一个判断而停摆。

存下来的应答规则如果指向一个后来离开房间的 bot，会在读取时被重新解析（`responderOf`），所以移除成员不会留下一个由「不在房间里的人」统治的房间。

### 决策服务

网关可以在设置里配（`groups.deciderEndpoint`），也可以在环境变量里配（`MUSEPI_DECIDER_URL`）；设置里的优先，因为在那里设过的人期望这台机器用它，而不是 shell 恰好导出的值。密钥两种情况下都由 `MUSEPI_DECIDER_KEY` 提供——凭证不该写进纯文本的设置文件——`MUSEPI_DECIDER_API` 选 `systemone`（JEV 自有格式）或 `decisions`（OpenAI Decisions）。密钥永远不会以明文 `http` 发给远端主机；回环地址的 `http` 允许，因为密钥没有离开这台机器。

普通模型也能做决策，而且这是多数房间实际走的路径：`groups.deciderModel` 指定一个，留空则用房间自己的模型。那是一次受约束的 `completeSimple` 调用——「只回一个成员 id」——不额外花钱，因为它走应用已经在用的 provider 栈。任何读得懂房间语言的模型都能路由，所以 `auto` 在全新安装、没有配置网关时就能用。

配了网关就用网关，因为它更快、返回的是校准过的概率；模型是让 `auto` 开箱可用的那一层。两者都不进入 `KnownApi`：那个列表里每一项都是产出消息的流式对话协议，而决策模型回答的是一个问题。当成对话模型接进去，会在模型选择器里多出一个根本不能对话的条目。

### 群聊 RPC

| 方法 | 参数 | 结果 |
| --- | --- | --- |
| `group.list` | `{}` | `GroupListView[]`（身份 + 解析出的成员 + 会话 + 活动） |
| `group.get` | `{ id }` | `GroupIdentity` 或 `null` |
| `group.upsert` | 一个 `GroupIdentity` 形状的对象 | `{ ok: true }` |
| `group.delete` | `{ id }` | `{ ok: boolean }` |
| `group.route` | `{ id, text, picked? }` | `RouteResult` |
| `group.send` | `{ id, text, picked? }` | `{ spoke, failed, skipped? }` |

`group.upsert` 与 `bot.upsert` 一样是整份替换。它拒绝不是 bot 的成员（指向幽灵的房间永远路由不出去）、没有成员的房间、以及指向非成员的应答规则。

## 桌面通道

内置 `bot-lane` 插件贡献 `bot` 目的地（`panelId: "bot"`，标签键 `rail bots`）与 `sidebar.panel.bot` 槽位。它的面板列出 bot、保持一个选中、打开 bot 的对话（`session.create { botId }`）、重命名（先 `bot.get` 再带整份身份 `bot.upsert`）、置顶，以及设为主 bot。列表每 15 秒轮询一次，因为 daemon 什么都不广播。插件如何贡献目的地本身见 `docs/extensions-dev.md`。

列表按参考客户端的画法呈现：

- **列表上方的磁贴装的是会去点的 bot。** 主 bot 在最前，头像上带皇冠徽标；置顶的随后，角上有星标。既是主 bot 又置顶的只出现一次，作为主磁贴。
- **磁贴区就是置顶区。** 把行拖进去即置顶；把磁贴拖出来、落到列表上即取消置顶。这样的一次投放进行中，被拖的 bot 会在磁贴区里预览自己将要占的那一格。
- **一行只有一个 `…` 触发器，不是一排按钮。** 置顶、设为主 bot、重命名、删除都在宿主的浮动菜单里，右键也能打开同一个菜单。参考客户端都让 bot 行不带按钮；四个行内动词会把两行的行读成一个工具栏。
- **菜单是拖拽之外到达同两个状态的键盘通路**，所以没有任何操作只能靠手势完成。
- **磁贴是列网格，常规宽度下一行三个。** 换行 flex 每行各自居中，短的第二行会从上一行下方错开；`auto-fill` 配 76px 下限让每个磁贴落在同一列上，头像也跟着列宽缩放而不是溢出格子。
- **选中即打开。** 一个 bot 只有一条对话，点击行或磁贴就启动（或续上）它；没有单独的「开始对话」控件。
- **面板首次有行时落在主 bot 上**：那个 bot 被选中而不被打开，因为要这条通道不等于要一次对话。

**bot 的设置**是一个对话框，不在一行里：列表回答的是「哪个 bot」，所以它只带头像、名字和一行近况；身份里其余的字段——它跑哪个模型、用哪个预设、在哪个目录工作——在 260px 的列里没有位置。没有这个对话框时，这些字段能通过 `bot.upsert` 写入，却从应用里够不着。

其中模型还必须一路走到运行时：bot 的 `model` 覆盖调用方传的任何 pattern，并写进会话头，所以重新激活的会话保持创建时的模型，而不是落回应用默认。名字、模型、预设、工作目录在同一份整身份写入里保存，因为部分 upsert 会删掉它没提到的每个字段。

**删除**是行内第四个动词，并且会先问一遍：确认框写明删掉的是什么（对话与人格说明）、留下的是什么（工作目录，它可能指向用户自己的文件夹）。主 bot 完全不提供删除——这条通道默认进入的那个 bot 不该被顺手删掉，参考实现是直接隐藏这一项，而不是点完再拒绝。宿主拒绝的删除（正在流式输出的轮次）会保留行并说明原因；只有 daemon 应答之后行才消失。

**创建**会预填一个空闲名字（`Bot`、`Bot 2`……），所以一次回车就够，建完之后直接打开它的对话——建了却没打开会让人不确定是否成功。空通道里的第一个 bot 会自动成为主 bot。

**首次运行**是这条通道唯一能解释自己的机会，所以空态不只是「没有 bot」：它说明 bot 是什么、不参与项目的会话分组、第一个会成为默认的那个，然后给出创建动作。参考客户端在这之前铺了一整套多屏引导；那属于应用首次启动的流程，不属于一条通道。

这条目的地没有内建回退：停用插件或编译失败时那一行随之消失。已选中的插件目的地仍保持选中，于是外壳继续认为存在二级面板，而插槽回退到首页 pane，直到用户另选一个目的地。已经打开的 bot 会话是普通会话，仍可从「首页」目的地的会话列表进入。

## 访客端

移动端与网页端访客不读 `session.list`；它们渲染宿主推送的 `workspace` 帧，行类型是 `WorkspaceSessionInfo`。该类型带同样的可选 `kind` 与 `owner`，宿主用喂给 `session.list` 的同一批列填充它们。早于该字段的访客、或早于该字段的宿主，都只是看不到这两项，照旧按 `cwd` 分组。
