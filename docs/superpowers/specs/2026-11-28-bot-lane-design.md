# Bot 通道设计

## 意图

MusePi 目前只有一条通道：工作台。每个会话都是编码代理的一次工作，工具调用就是它的内容，用户按项目与时间来理解它们。

参考实现把第二种东西做成了一等公民——一个常驻的、有名字的 bot，用一条永不切换的对话与你相处，工具调用是过程而不是内容：

- **DS Bot** 写成十条核心要求：一个 bot 一条连续对话，没有会话列表，没有手动新建会话，上下文满了自动分段；推进靠多个 bot 与后台任务，不靠拆会话。
- **OpenMausBot** 做成界面：侧栏分「Bots」与「Tools」，bot 有固定颜色、置顶磁贴、独立的 bot 面板。
- **KiroCrew** 做成入口：bot 是一个 root，左侧栏直达，二级面板列成员并能 steer / approve。

仓库里已有四处独立预埋，这是「应该做」而不是「可以想想」的信号：

| 位置 | 预埋 |
| --- | --- |
| `packages/client-core/src/components/transcript/tool-activity-policy.ts:25` | `ToolLane = "workbench" \| "bot"`，bot 通道默认隐藏工具卡，失败仍显示 |
| `packages/coding-agent/src/session/agent-role.ts:11` | 注释写明「以后的通道（比如 bot）在这里加 id」 |
| `docs/approval-mode.md:38` | 审批的 `identity` 层举例「bot lane 的 bot」 |
| `packages/collab-proto/src/extension-slots.ts` | `rail.` 与 `sidebar.panel.` 两个前缀族已经存在 |

缺口同样明确：`session.list` 的 `kind` 仍硬编码 `"session"`（`daemon/server.ts:2653`、`:2845`），`SessionHeader` 没有 `kind` / `owner`，左侧栏目的地是 `app.tsx:5381` 写死的数组，插件只能占右缘图标条。

所以这次同时补两块：**daemon 的事实**与**插件的席位**。bot 通道以 Cordis 插件包交付，它需要的席位先由宿主声明。

## 目标

- 一个 bot 是具名身份：`id`、可读名、头像、颜色、模型与思考档、人格文件。
- 一个 bot 只有一条连续对话。没有「新会话」，上下文满了由既有压缩接管，历史始终可读。
- bot 是会话的一种类型：`session.list` 说出真相，三端自动继承。
- bot 通道默认不画工具卡；失败与待审批永远画。
- 左侧栏一个 bot 目的地，形态与 首页 / 任务中心 / 能力中心 一致：目的地 → 二级面板；对话本身复用既有会话页。
- bot 通道以 Cordis 插件包交付，停用或编译失败时目的地消失，不留下坏入口。
- 移动端与网页端不改 bot 协议即可读到 bot 会话。

## 非目标

- 群聊、bot 互相调用、主 bot 权限层级（DS Bot 第 4/5 条）。属于编排层，不是本次通道的边界。
- 每个 bot 独立的浏览器分区。
- bot 之间的记忆共享与「主 bot 可改他人记忆」。
- 把本地 CLI（Claude Code、Codex CLI 等）接成 bot。
- 无人值守的后台推进（`modes/interactive-mode.ts` 里绑定 UI 定时器的那条路径）。
- 审批的 `identity` 层接线（见「阶段」一节的显式排除）。

## 反目标

- 第二套「哪些会话是 bot」的事实源。侧栏若靠本地存储或预设 id 猜，移动端与网页端就永远看不见。
- 为 bot 再造一个会话页与第二个会话 store。参考实现的 bot 聊天与普通聊天是同一个表面，只是 chrome 与工具卡策略不同；再造一页会让两边都妥协，并重复宿主已有的 snapshot / send / 审批所有权。
- 给 bot 通道加一批用户设置。默认就是对的答案。

## 约束

- 模型身份仍是 `provider/id`，bot 的模型走既有模型角色解析。
- 旧会话没有 `kind` 与 `owner`，必须读成 `coding`，不写迁移。
- `docs/mobile-design.md` 的信息架构不因 bot 重排；bot 只是多一个分组来源。
- 左侧栏三条带对齐（`docs/gui/components.md:187`：一个容器内距、一个行内距、行只改宽度）对 bot 行同样成立。
- 工作区里有另一会话未提交的玻璃材质改动，本次不碰。
- bot 的工作目录与身份目录分开；显式工作目录必须是绝对路径，且不得落在 agent 数据目录内（`<botWorkspaceRoot>/` 除外）。

## 方案

### 方案一：会话类型先行（选中）

wire 上加 `SessionKind` 与 `SessionOwner`，daemon 在创建与列出时说真话；一个 bot 是一份身份文件加一条 `kind: "bot"` 的会话。GUI 以 Cordis 插件交付，占新声明的席位。对话页不重造，按 lane 复用。

代价：要动 wire、daemon 与三端，最晚看见画面。好处：一个事实一个归属，移动端与网页端零成本继承，且与 `docs/review/personal-agent-assistant-session-design.md` 的 Phase A 对齐。

### 方案二：bot 即工作区

不加会话类型，用 `WorkspaceKind.Bot` 加 persona 文件加主 bot 指针，复用现有导航（bitfun 做法）。

代价：左侧栏独立 bot 标签与项目分组天然混在一起；`ToolLane`、`agentRole`、审批 `identity` 三处预埋白留；「哪些会话是 bot」变成工作区字段的间接推论。

### 方案三：只做插件、先出画面

左侧栏标签与面板全走插件，bot 靠本地收藏标记普通会话。

代价：第二个事实源，移动端与网页端看不见。反目标。

选中方案一，并按方案三的打包方式交付 GUI：daemon 立事实，界面以 Cordis 插件落地。

## 设计

### 一、会话类型与归属

`packages/wire/src/index.ts` 的 `SessionHeader` 增加两个字段：

```ts
export type SessionKind = "coding" | "bot";

/** 会话归属：项目会话按目录反查，bot 会话按 bot id 直达。 */
export type SessionOwner = { kind: "project"; id: string } | { kind: "bot"; id: string };

export interface SessionHeader {
	// …既有字段
	/** 缺失 = `coding`：改名之前写下的会话头不必迁移。 */
	kind?: SessionKind;
	/** 缺失 = 按 `cwd` 反查的 `{ kind: "project" }`。 */
	owner?: SessionOwner;
}
```

规则：

- **缺失即默认，不写迁移。** 读侧 `sessionKindOf(header)` 与 `sessionOwnerOf(header, cwd)` 给出答案，写侧只写真实值。
- **`session.create` 接受 `botId`。** 传了就落 `kind: "bot"` 与 `owner: { kind: "bot", id }`，走既有 `persistHeaderPatch`（`session-host.ts:1702`）——它已是「先 upsert 再补写会话头」的正确顺序。
- **`session.list` 两处硬编码改为真实 kind**，行上带 `owner`。现有消费者读不到 `kind` 时按旧行为处理，不破坏。
- **`agentRole` 增加 `bot`。** `AgentRoleId` 变成 `"coder" | "subagent" | "advisor" | "bot"`，`name` 承载可读名。客户端「未知 id 回退到 name/id」的逻辑不需要改。

**同名事实也要铺到 guest 端（这是审阅更正的一条）。** 移动端与网页端**不读 `session.list`**：`packages/client-core/src/lib/host-client.ts:262` 只在启动时用 `session.list` 挑一个 id，列表来自 host 推送的 `{ t: "workspace", sessions }` 帧，行类型是 `WorkspaceSessionInfo`（`packages/wire/src/index.ts:1105`，`packages/coding-agent/src/collab/protocol.ts:65` 有一份重复定义），字段只有 `id/title/cwd/messageCount/working/paused/live/updatedAt`。

所以 `WorkspaceSessionInfo` 同步增加 `kind` 与 `owner`，两处定义一起改，`listWorkspaceSessions()`（`session-host.ts:2578`）填充。这条必须在阶段一做完，否则阶段三的并行不成立。

### 二、bot 身份

位置：`~/.musepi/agent/bots/<botId>/`，与 `~/.musepi/presets`（`presets/locations.ts:18`）、`~/.musepi/agent/` 下的 `agents/`、`channels/` 并列。**不新建预设体系。**

```
~/.musepi/agent/bots/<botId>/
  bot.json       机器字段
  IDENTITY.md    名字、自称、语气
  SOUL.md        边界与风格
  USER.md        用户画像
  memory/        本地笔记（可选）
```

`bot.json` 只放机器字段：

```jsonc
{
  "id": "…",
  "name": "…",
  "avatar": "…",
  "color": "…",           // 现有主题令牌之一，不新增色板
  "preset": "chat",       // 复用既有 agentPreset：提示骨架与工具面由它给出
  "model": "provider/id:effort",
  "memoryBank": "…",      // 缺席 = 沿用会话默认
  "workspace": "/abs/path" // 缺席 = `<botWorkspaceRoot>/<botId>`（见下节）
}
```

一个事实一个归属：**`preset` 决定提示骨架与工具面，bot 目录只决定身份与人格。** `bot.json` 不重复预设已有字段。提示装配是 base → 预设 → `SOUL` → `USER` → `IDENTITY`，走既有 `PromptHost` 的 lane 机制。

**一条连续对话**：`session.create` 带 `botId` 时幂等——该 bot 已有会话就返回它。这是 bot 通道唯一真正新的行为规则。

**bot 的工作目录与会话归属。** 身份目录与工作目录分开——两份参考都这么做（DS Bot `host/folders.js` 的 `guarded()` 明确拒绝把 DSH 数据根当工作目录；KiroCrew 把每个成员放在 `<data home>/workspace-member-<slug>` 而不是它的配置目录）。所以：

- `botWorkspaceRoot()`：`MUSEPI_BOT_WORKSPACE` 环境变量（与 `MUSEPI_MODES_DIR` 同款覆盖）→ `<agentDir>/workspace`。
- 一个 bot 的默认工作目录是 `<root>/<botId>`；`bot.json` 可选 `workspace` 让用户像 DS Bot 的 `workDir` 一样指到别处（包括某个项目）。
- **守卫**：工作目录落在 `getAgentDir()` 内且不在 `<root>/` 下时拒绝——否则 bot 能改写自己的 `bot.json`、预设与工具权限。
- 目录在会话创建时固定；bot 只有一条连续对话，所以「换目录」在本次范围外（DS Bot 的做法是换到新的一段对话，MusePi 没有段的概念）。

同时定下契约：**`owner.kind === "bot"` 的行不参与按 `cwd` 的项目分组与隐式项目回填**。理由是三处既有消费者都按 cwd 反查——`WorkspaceRegistry.list` 从 `knownSessionCwds()` 回填隐式项目（`workspace-registry.ts:644`）、侧栏用 `sessionMeta` 的 cwd 分组（`SessionSidebar.tsx:752`）、`sessionHiddenByWorkspace` 按 cwd 判隐藏（`workspace-registry.ts:99`）。若只靠「不存在的目录」排除，删除扫描会误判；而按 owner 排除时，即使用户把 bot 指到某个项目目录，它也不会混进项目分组。所以排除按 owner 判定，写在协议里，三端各自不必再猜。

**行上的名字归属（审阅要求定下的一条）。** bot 的可读名由 **daemon 在列举时**从 `bot.json` 得出并写在 `agentRole.name`，用一个带缓存的 bot 注册表。理由：`session.list` 既被侧栏轮询也被 `useAgentRole` 每会话调一次（`lib/surfaces/agent-role.ts:97`），让客户端各取一次会与「改名后行不更新」冲突；把事实留在 daemon 一处，两端零成本。

### 三、两条通道

| | 工作台 | bot |
| --- | --- | --- |
| 会话 `kind` | `coding` | `bot` |
| 工具卡 | 按 `display.hideToolActivity`（默认显示） | 默认隐藏，失败与待审批永远显示 |
| 会话列表 | 按项目与时间分组 | 那个 bot 自己 |
| 新建会话 | 一等动作 | 不存在；有会话就续上 |
| 角色 id | `coder` | `bot` |
| 审批层级 | `session` / `turn` | 后续阶段接 `identity`；本阶段仍走 session/global |

`ToolActivityPreferences.hideBotToolActivity` 是可选字段，缺席即隐藏（`tool-activity-policy.ts:55`）。**本阶段不新增设置项**：schema 不动，行为已对。

**但接线缺一环（审阅更正）。** `Transcript.tsx:1560` 调用 `toolActivityPolicy({ hideToolActivity, hideBotToolActivity, toolCallSummary })` **没有 lane 参数**，`Transcript` 也没有 `lane` 入参——`hideBotToolActivity` 目前是死参数。所以要给 `Transcript` 加 `lane` 并改三个调用方：`ChatView.tsx:3812`、`SideSessionView.tsx:313`、`SubagentPanel.tsx:309`。组件已有的那条测试（`tool-activity-policy.test.ts`）覆盖策略分支，补一条「宿主按 kind 传 lane」的接线测试。

### 四、席位与目的地

**对话页不新增席位。** `main.conversation` 是 single 且已被 `chat-view` 插件占据，它的页只是转发宿主拥有的 `chatView` props（`plugins/chat-view/page.tsx` 全文七行），snapshot / send / 审批的所有权都在宿主。bot 聊天与普通聊天共用这个表面——这正是 DS Bot 与 OpenMausBot 的形态，也避免了再造第二个会话 store。

bot 通道需要的是两样东西：

| 席位 / 能力 | 形态 | 说明 |
| --- | --- | --- |
| `sidebar.panel.bot` | 前缀席位（已存在） | bot 列表、身份、新建；与 `scheduled`、`capability` 同构 |
| 目的地描述符 | 新插件能力 | 不占槽位，理由见下 |

**目的地为什么不是槽位。** 目的地在类型上是数据（`RailItem`：label 翻译键、图标、morph 图标对、`panelId`），不是组件（`AppRail.tsx:32`）。做成槽位等于让插件自己画按钮，重复宿主的三条带对齐与 hover-peek 逻辑。

**目的地走哪条传输（审阅要求定下的一条）。** 现有 `apps/desktop/src/plugins/*/index.ts` 的 `apply(ctx)` 由 **daemon 的扩展装载器**调用，`ctx.slots.register` 是 daemon 的 `ExtensionAPI.slots.register`（`extensibility/extensions/types.ts:1926`），并由 `gen-slot-catalog.ts` 扫进 `slot-catalog.generated.ts`、受 `scripts/verify-generated.ts:40` 新鲜度门禁。所以目的地描述符也走同一条路：`ExtensionAPI` 增加 `destinations.register`，载荷经 `extensions.list` 下发，生成器同步收录。**不新开第二条 GUI 注册通道**——那会让「插件贡献」有两个入口。

```ts
interface BotLanePluginApi {
	readonly destinations: {
		register(destination: {
			id: string;
			label: string;      // 翻译键
			icon: string;
			morphIcon?: { idle: string; current: string };
			panelId?: string;   // 拥有 sidebar.panel.<id>
			order?: number;
		}): void;
	};
	readonly slots: {
		register(component: { slot: string; moduleUrl: string; label: string }): void;
	};
}
```

宿主把内建数组与插件贡献合并后交给 `AppRail`，`railDestinations` 从常量变成派生值。描述符只命名它拥有的席位，不描述内容。

**`SidebarPanelId` 要放宽。** `apps/desktop/src/lib/rail-peek.ts:19` 是 `"home" | "scheduled" | "capability"` 闭合联合，`resolveSidebarPanel` 逐名判断。改成：内建 id 保留，其余 id 由激活目的地的 `panelId` 决定；`isSidebarPanelId` 从白名单函数变成宿主传入的集合判断。

### 五、插件包

```
apps/desktop/src/plugins/bot-lane/
  index.ts   apply：注册目的地 + sidebar.panel.bot
  panel.tsx  bot 二级面板
```

与 `scheduled-panel`、`capability-panel` 同构。停用或编译失败时目的地消失（`capabilityAvailable = components.length > 0` 是现成先例），已打开的 bot 会话由「首页」目的地带回。bot 通道没有内建回退版本，所以**入口随插件消失**是正确行为，需写在目录头注释里。

### 六、移动端与网页端

- 两端读 `WorkspaceSessionInfo.kind/owner`（阶段一已铺好），把 bot 会话作为独立分组。
- `owner.kind === "bot"` 不参与按 cwd 的项目分组——协议已定，两端各实现一次即可。
- `Transcript` 的 `lane` 由宿主按 kind 传入；移动端与网页端共用一个 `Transcript`，同一处判定。

## 分阶段落地

### 阶段一：事实（主线）

1. wire：`SessionKind`、`SessionOwner`、`SessionHeader.kind/owner`；`sessionKindOf` / `sessionOwnerOf` 两个纯函数 + 测试。
2. collab：`WorkspaceSessionInfo` 加 `kind/owner`（两处定义），`listWorkspaceSessions()` 填充。**这是阶段三能并行的前提。**
3. daemon：`session.create` 接受 `botId` 且幂等；`session.list` 两处硬编码改真实 kind 并带 `owner`；bot 会话的 cwd 与「不参与项目分组」规则。
4. identity：`~/.musepi/agent/bots/<id>/` 读写（`bot.json` + 三份 markdown），带缓存的 bot 注册表（供行上 name），一个列表 RPC。
5. `agentRole` 增加 `bot`，客户端补本地化名，`data-agent-role` 钩子自动可用。

### 阶段二：入口（主线）

6. `ExtensionAPI.destinations.register` + `extensions.list` 载荷 + `gen-slot-catalog` 收录 + 生成物门禁。
7. `rail-peek` 的 id 放宽；宿主合并内建与插件目的地。
8. `bot-lane` 插件包：目的地 + 面板。
9. `Transcript` 加 `lane`；三个调用方接线；`ChatView` 按会话 kind 传 `bot`。

### 阶段三：两端（并行）

10. 移动端（`apps/mobile`、`apps/harmony`）：读 kind/owner，bot 独立分组；同时推进与 bot 无关的既有缺口（设置信息架构、安全区、返回键分层）。
11. 网页端（`packages/client-core` transcript 之外）：读 kind/owner，bot 独立分组。

文件边界：

| 工作流 | 拥有 | 不得触碰 |
| --- | --- | --- |
| 主线 | `packages/wire`、`packages/collab-proto`、`packages/coding-agent`、`packages/client-core/src/components/transcript`、`apps/desktop` | `apps/mobile`、`apps/harmony`、`packages/client-core` 其余部分 |
| 移动端 | `apps/mobile`、`apps/harmony`、`docs/mobile*` | `packages/client-core`（只消费构建产物） |
| 网页端 | `packages/client-core`（transcript 之外）、`docs/collab*` | `apps/mobile`、`apps/harmony`、`apps/desktop` |

移动端只改壳层、网页端才改 `client-core`，这是两者能真并行的原因。

## 验证

- **契约测试**：`sessionKindOf` / `sessionOwnerOf` 三分支；`session.list` 行在旧头与新头下的 kind；`session.create` 带 `botId` 的幂等（第二次返回同一 id）；`WorkspaceSessionInfo` 两条读取路径（`workspace` 帧）。
- **通道测试**：`toolActivityPolicy` 在 `lane: "bot"` 下的隐藏与失败保留已有覆盖，补一条宿主按 kind 传 lane 的接线测试。
- **席位测试**：目的地合并（内建 + 插件、顺序、缺 `panelId` 不 peek）；`resolveSidebarPanel` 对未知 id；插件停用后目的地消失。
- **生成物**：`gen-slot-catalog` 输出与源码一致（`verify-generated`）。
- **几何证据**：bot 行与既有三条带同 x 对齐（沿用 `shell-top-geometry` 手法）。
- **端到端**：创建 bot → 发一条消息 → 工具卡不出现但失败卡出现 → 切回首页再切回仍是同一条对话 → 移动端与网页端能看到该 bot 会话且不混进项目分组。
- **仓库检查**：`bun check`、相关 `bun test:desktop` 与 `packages/client-core` 测试；三端 smoke 分别记录。

## 留给实现者的判断

- `bot.json` 字段与 `presets/resolve.ts` 实际形状的映射细节。
- bot 列表 RPC 的形状（单开 `bot.list`，或并入 `session.list` 的 owner 维度）。
- `morphIcon` 在插件侧的表达：插件上下文若拿不到 morphicons 的节点类型，允许只给字符串名，由宿主解析成图标对。
- bot 面板的信息层级（KiroCrew 的成员面板 vs OpenMausBot 的 bot 面板），按 `docs/gui/design.md` 的克制原则定。

## 假设

- **「双模式」= 两条通道**：工作台与 bot。入口是左侧栏目的地，形态同 KiroCrew，而聊天表面与 DS Bot 一样是同一个。
- bot 的模型与思考档沿用既有模型角色解析。
- 阶段一的 markdown 只作为提示区块拼接，不引入模板引擎。
- 移动端与网页端在阶段三才接 bot；阶段一二不受影响。
