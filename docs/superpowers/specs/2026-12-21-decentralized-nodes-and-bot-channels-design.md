# MusePi 去中心化多设备节点网络与 Bot 渠道整合设计方案

- **日期**：2026-12-21
- **状态**：Draft / RFC
- **目标范围**：桌面端（`apps/desktop`）、移动端/鸿蒙壳（`apps/mobile`、`apps/harmony`）、连接与 UI 包（`packages/client-core`、`packages/client/ui-connection`、`packages/client/ui-agents`）、守护进程与渠道层（`packages/coding-agent`）

---

## 1. 背景与现状问题诊断

当前 MusePi 中与“远程”相关的入口分散在 4 处，功能既部分独立又高度重合，给用户带来明显的心智负担：

| 当前入口 | 代码位置 | 实际底层机制 | 体验与架构问题 |
| :--- | :--- | :--- | :--- |
| **1. 左上角 `本地 ▾`（远程实例）** | `packages/client/ui-connection/src/client/InstanceButton.tsx`<br>`InstanceManagerDialog.tsx`<br>`packages/client-core/src/lib/connection/targets.ts` | **出站连接**：将整个客户端切换连向某台机器上的 Daemon（WS RPC），支持 `local / ssh / docker / wsl / manual`。 | 仅支持“单活切换”（切到远程即丢失本机视图）；且与“入站共享”完全割裂。 |
| **2. 左下角头像菜单 → `远程访问`** | `packages/client/ui-connection/src/client/RemoteAccessDialog.tsx` | **入站暴露 + IM 网关混合**：左栏通过 LAN / Cloudflare Tunnel / ngrok / Tailscale 共享本机工作台；右栏挂载飞书、Lark、Discord、Telegram、WeChat、Huawei Today。 | 强行把“网络穿透”与“聊天渠道”混在一张弹窗里；IM 渠道绑定在“整个工作台”上，缺乏 Bot 角色、记忆与权限边界。 |
| **3. 会话列表 → `+ 添加项目或远程连接`** | `packages/client/ui-connection/src/client/ConnectDialog.tsx`<br>`packages/coding-agent/src/daemon/remote.ts` | **SSHFS 目录挂载**：Daemon 仍跑在本机，通过 `sshfs` 将远程目录挂到 `~/.musepi/remote/<name>/`。 | 与入口 1 的 SSH 实例高度混淆；强依赖用户手动安装 `sshfs-win/WinFsp` 或 `macFUSE`。 |
| **4. 添加项目 → `远程主机`** | `apps/desktop/src/lib/connection/project-instance.ts` (`projectDaemonChoice`) | **按项目反查实例**：选 `remote + system/container` 后反查已存 `ConnectionTarget`，查不到则报不可达。 | 与入口 1、入口 3 形成三角断层，用户需要先在别处建实例才能在这里加项目。 |

### 核心症结
1. **出站与入站割裂**：两台电脑或电脑与 VPS 互通需要在一端开“远程访问”、另一端配“远程实例”，缺少对等的“设备配对”模型。
2. **内部技术轴直接暴露给用户**：`targets.ts` 区分了“算力在哪（Instance）”和“文件在哪（SSHFS Workspace）”，但用户只关心“我要在哪台设备上操作哪个项目”。
3. **全局单活而非多节点联邦**：无法像 OpenMausBot 一样让多台电脑、VPS 和手机作为平级节点并存，也无法在 Workbench 空态输入框按会话直接指定运行设备（对标 Antigravity 的 `[ 🖥 此电脑 ▾ ]` + `[ 📁 项目 ▾ ]`）。
4. **IM 渠道层级错位**：飞书、Telegram 等 IM 的本质是 **与具体 Bot 角色对话的通道**，而非“远程操作桌面工作台”。

---

## 2. 核心架构原则（对标 OpenMausBot 去中心化体验）

1. **Local-First 对等节点（Node）**：每台电脑、VPS 都是自治的 MusePi 节点，会话、记忆、密钥与工具默认留在各自设备上，不强制依赖中心化云存储。
2. **一次配对，多路自动漫游**：通过一次性配对码或二维码建立设备互信后，直接复用 `ConnectionTarget.candidates[]` 的多候选端点探测能力，按 **`局域网直连 → Tailscale 私有网 → E2E 加密中继 / Tunnel`** 自动择优连接与无感切换。
3. **会话级节点绑定（Per-Session Node）**：Workbench 中每个会话绑定自己的 `nodeId` 与 `projectPath`，侧栏可同时并发展示与操作本机与远端设备上的任务，告别“切走实例就看不见本机”。
4. **Bot 拥有 IM 渠道，且可跨节点迁移**：IM 渠道（飞书/Lark/Telegram/Discord/微信等）归属具体 Bot 实体；当 Bot 从本机迁移到 24/7 在线的 VPS 时，渠道监听与记忆随 Bot 一起迁移，本地关机也不掉线。
5. **默认受限 + 显式授权（Confined by Default, Explicit Lending）**：跨节点委派任务默认隔离在目标目录内；若需让 VPS 上的 Bot 调用本机终端或浏览器，需由本机显式开启能力借用开关。

---

## 3. 目标信息架构（IA）与 UI/UX 交互设计

将原有 4 个混乱入口收敛为 **3 条职责单一、互不重叠的主轴**：

| 位置 | 改造前 | 改造后 |
| :--- | :--- | :--- |
| **左上角顶栏** | `本地 ▾`（全局切实例） | **设备网络胶囊（`NodeStatusPill`）**：查看节点网络状态、开关本机可连、管理已配对设备与扫码/配对码加设备 |
| **左下角头像菜单** | `远程访问`（Tunnel + 飞书等 IM） | **移除**（网络入站并入设备网络，IM 渠道迁入 Bot 面板） |
| **Workbench 空态输入框** | `[ 📁 Projects ▾ ]` `[ ⚙ 工作模式 ▾ ]` `[ 常规 ▾ ]` | 新增 **`[ 🖥 此电脑 ▾ ]`** 放在项目左侧，形成 **运行设备 → 项目** 级联选择 |
| **会话列表顶部** | `+ 添加项目或远程连接` | **`+ 添加项目`**（第一步选设备，第二步选该设备上的目录；纯 SSHFS 退居“添加设备”兜底项） |
| **Bot 详情面板** | 无 IM 渠道配置 | 新增 **「渠道（Channels）」Tab（`BotChannelsPane`）**，为该 Bot 绑定飞书/Lark/Telegram/Discord/微信等 |

### 3.1 左上角「设备网络胶囊」与「设备管理弹窗（`NodeManagerDialog`）」

* **顶栏胶囊文案**：
  * 仅本机：`● 本机`
  * 已配对多设备：`● 本机 · 2 台在线`（点击展开轻量弹层，不再占据全局“切环境”的高频负担）
* **弹层结构（克制、一眼看清）**：
  1. **本机节点**：显示本机名、Daemon 状态、快捷开关 **「允许其他设备连接本机」**（开启后后台自动探测并启用 LAN / Tailscale / E2E Relay / Tunnel，无需用户手动选协议栈；点击“连接详情”才展开底层链路诊断与重启 Daemon）。
  2. **我的设备（已配对节点）**：平铺其他电脑、VPS、手机以及已启用的本机 WSL/Docker，每行显示设备图标、名称、在线状态与当前链路徽标（如 `LAN` / `Tailscale` / `Relay` / `SSH`）。
  3. **底部操作**：`+ 添加设备`、`管理设备与权限…`
* **统一「+ 添加设备」弹窗（按设备形态分流，而非按协议分流）**：
  * **Tab 1：配对手机** — 展示一次性配对二维码（自动确保本机可连已开启），手机端/鸿蒙端扫码即完成配对与多路地址写入。
  * **Tab 2：连接电脑 / VPS** — 支持两种零门槛方式：
    1. *粘贴配对链接 / 12 位配对码*（另一台已跑 MusePi 的电脑或 VPS）；
    2. *通过 SSH 快速接入*（选择 `~/.ssh/config` 主机或输入 `user@host`，自动探测并拉起远端 `musepi serve` 完成配对；仅当目标机无法安装 Daemon 时，提供折叠选项 **「以纯 SSHFS 文件挂载模式接入」** 作为兜底）。
  * **Tab 3：本机容器 / WSL** — 自动发现本地 Docker 容器与 WSL 发行版，一键加入设备列表。

### 3.2 Workbench 空态输入框：「运行设备 + 项目」级联选择器

在 Workbench 空态输入框上方工具条最左侧新增 **`DevicePicker`**，与项目选择器形成直观的级联关系：

```text
[ 🖥 此电脑 ▾ ]  [ 📁 MusePi ▾ ]  [ ⚙ 工作模式 ▾ ]  [ 常规 ▾ ]
```

* **`DevicePicker` 下拉三段式分组**：
  1. **本机**：`此电脑`（默认勾选）；若本机存在已添加的 WSL / Docker 环境，紧随其后展示。
  2. **我的设备（已配对节点）**：直接平铺在线/离线的电脑与 VPS（如 `rog`、`Home-VPS`），点击即选中，无需二级菜单。
  3. **底部动作**：`+ 连接新设备 / SSH 主机…`（唤起 `NodeManagerDialog` 添加流程，完成后自动选中新设备）。
* **级联与防错规则**：
  * 切换设备时，右侧 `[ 📁 项目 ▾ ]` 自动切换为该设备 Daemon 管理的项目列表，并默认选中该设备上最近活跃的项目（若该设备暂无项目，显示 `选择目录…` 引导直接浏览远端目录）。
  * 从左侧会话列表的某个项目点击 `+ 新建对话` 时，自动继承该项目所属的 `nodeId` 与 `cwd`。
  * **侧栏多节点呈现**：会话列表保持按项目分组，非本机项目在项目标题右侧显示低调的设备胶囊徽标（如 `rog`、`VPS`），点击任意会话直接路由至其绑定的节点执行，不触发整页重载。

### 3.3 会话列表：「+ 添加项目」收口

* 将 `+ 添加项目或远程连接` 更名为 **`+ 添加项目`**。
* 弹窗流程统一为两步：
  1. **所在设备**：下拉选择已配对节点（默认 `此电脑`，底部提供 `+ 添加新设备`）。
  2. **项目目录**：本机调用系统目录选择器；远端节点直接调用该节点的目录浏览 RPC（或纯 SSHFS 挂载点的目录浏览）。
* 原 `projectDaemonChoice` 中“用户手填了远程主机但未配实例导致报 `unreachable`”的断层路径彻底消失。

### 3.4 Bot 模式：「渠道接入（`BotChannelsPane`）」收编 IM 网关

* 在 `packages/client/ui-agents/src/client/BotManagePane.tsx` 中新增与 `BotComputerPane`、`BotPermissionPane`、`BotLibraryPane` 平级的 **「渠道（Channels）」面板**。
* **交互体验**：
  * 选中某个 Bot（如“小紫”）→ 打开右侧管理面板 → 切换至「渠道」Tab。
  * 列出可接入的 IM 平台（飞书、Lark、Telegram、Discord、微信、Huawei Today），点击「连接」填写该 Bot 专属的 App ID / Secret / Token 或扫码登录。
  * 明确展示：**当前运行节点**（例如“运行在 本机”或“运行在 Home-VPS · 24/7 在线”）以及权限摘要（该渠道消息仅能访问此 Bot 的记忆、工作目录与已授权工具）。
  * 若用户在本地电脑上给 Bot 绑定了飞书，顶部给出轻提示：“电脑休眠时飞书将离线；可随时将此 Bot 迁移至 VPS 持续在线”。
* **全局设置收敛**：「设置 → 渠道与集成」只作为所有 Bot 渠道连接状态的只读总览与全局凭据管理页，不再作为工作台级远程访问入口。

---

## 4. 核心数据模型与协议设计

### 4.1 统一节点模型（兼容扩展 `ConnectionTarget`）

保留 `packages/client-core/src/lib/connection/targets.ts` 作为单一存储源，向后兼容现有 `ConnectionTarget`，扩展为 `NodeRecord`：

```ts
export type NodeKind = "local" | "peer-desktop" | "peer-vps" | "ssh" | "sshfs" | "docker" | "wsl" | "manual";

export interface NodeTrust {
  /** 配对建立的设备唯一标识与会话 ID，支持在宿主侧单设备吊销 */
  deviceId: string;
  sessionId: string;
  pairedAt: number;
  /** 端到端加密公钥指纹（Relay 链路使用） */
  e2ePublicKey?: string;
}

export interface NodeRecord extends ConnectionTarget {
  nodeKind: NodeKind;
  /** 节点在线与链路探测缓存（不持久化） */
  runtimeStatus?: "online" | "reconnecting" | "offline";
  activeRoute?: "local" | "lan" | "tailscale" | "relay" | "tunnel" | "ssh-forward";
  /** 互信与配对信息 */
  trust?: NodeTrust;
  /** 跨节点能力授权策略（默认全关） */
  lending?: {
    allowTerminal: boolean;
    allowBrowser: boolean;
    allowedPaths: string[];
  };
}
```

### 4.2 统一配对协议（Pairing Protocol）

取代手动复制 `ws://ip:8300` + `--remote-token`，在 Daemon 新增配对 RPC：

* `node.inbound.setEnabled({ enabled: boolean })`：一键开启/关闭本机可被其他设备连接，自动管理 LAN 监听、Tailscale Serve（若已安装并登录）及 E2E Relay / Tunnel。
* `node.pair.create({ targetType: "phone" | "computer", ttlSec?: number })`：生成一次性 12 位配对码与 URI：
  ```text
  musepi://pair?v=1&id=<nodeId>&name=<hostName>&code=<oneTimeCode>&c=<encodedCandidates>&k=<e2ePubKey>
  ```
  其中 `c` 包含按优先级排序的多路候选地址 `[lanWs, tailscaleWs, relayOrTunnelWs]`。
* `node.pair.accept({ uriOrCode })`：客户端顺序探测 `candidates[]`，用一次性配对码换取独立的 `deviceToken`（写入 `NodeRecord.token` 与 `NodeRecord.trust`）。
* `node.devices.list()` / `node.devices.revoke({ deviceId })`：查看所有已连入本机的手机/电脑，并支持随时单独踢出。

### 4.3 多节点连接池与会话级路由（`NodeConnectionPool`）

* **会话元数据扩展**：每个会话记录新增 `nodeId: string`（缺省为 `"local"`）。
* **前端连接层升级**（`packages/client-core/src/lib/connection/`）：
  * 由单一 `RpcClient` 升级为 `NodeConnectionPool`，维护 `Map<nodeId, RpcClient>`。
  * 本机节点始终保持连接；已配对的在线远端节点按需懒连接或保持轻量心跳连接，拉取项目列表、会话摘要与 Bot 列表用于侧栏联邦聚合。
  * Workbench 发送消息或切换会话时，通过 `pool.getClient(session.nodeId)` 定向派发 RPC，不中断其他节点的流式输出。

### 4.4 IM 渠道归属 Bot（`packages/coding-agent/src/channels/`）

当前 `ChannelRegistry` 按 `ChannelKind` 单例管理（一种平台全局只能配一个），且 `ChannelHost` 将消息直接路由到全局会话。改造如下：

1. **多实例渠道配置（`ChannelInstanceConfig`）**：
   ```ts
   export interface ChannelInstanceConfig {
     /** 唯一实例 ID，允许不同 Bot 各自绑定独立的飞书/Telegram 应用 */
     id: string;
     kind: ChannelKind;
     /** 归属的 Bot 实体 ID */
     botId: string;
     enabled: boolean;
     config: Record<string, unknown>;
   }
   ```
2. **消息路由与隔离**：
   * `ChannelAdapter` 收到消息后携带 `instanceId` 与 `botId` 交给 `ChannelHost`。
   * `ChannelHost` 将该 IM 对话绑定到 **该 `botId` 对应的 Bot Session**（继承其 System Prompt、Memory、Skills、MCP Connector 过滤 `bot-filter.ts` 及权限边界），不再暴露整个工作台的任意会话。
   * 群聊/私聊命令（如 `/new`、`/stop`、`/status`）作用域严格限制在当前 Bot 内。
3. **存量配置无损迁移**：
   * 启动时检测到旧版 `channels.json`（按 `kind` 扁平存储）时，自动迁移为 `ChannelInstanceConfig[]`，并将 `botId` 默认绑定至当前主 Bot（或自动创建一个默认 Bot），确保老用户零配置中断。

---

## 5. 分阶段推进路线与验收标准

### Phase 1：入口收敛 + Workbench 设备选择器 + IM 归属 Bot（优先落地）
**目标**：彻底消除 4 入口混乱，让 Workbench 与 Bot 模式的交互模型一步到位。

1. **UI 入口合并**（`packages/client/ui-connection/`、`apps/desktop/`）：
   * 合并 `InstanceManagerDialog.tsx` 与 `RemoteAccessDialog.tsx` 左栏为 `NodeManagerDialog.tsx`，挂载到左上角 `NodeStatusPill`。
   * 从左下角用户头像菜单移除 `远程访问` 菜单项。
   * 会话列表 `+ 添加项目或远程连接` 改名为 `+ 添加项目`，合并 `ConnectDialog.tsx` 的 SSHFS 流程至“添加设备 → 纯 SSH 挂载兜底”，消除 `projectDaemonChoice` 断层。
2. **Workbench 空态设备选择器**（`apps/desktop/src/`、`packages/client/`）：
   * 在空态输入框上方新增 `DevicePicker`，位于 `[ 📁 项目 ▾ ]` 左侧，实现“选设备 → 刷新该项目列表 → 发起会话”。
   * 阶段一即使底层仍复用单连接切换，也可在用户选中远端设备时平滑建连并在切换项目后直接创建会话，后续无缝切入 Phase 3 的 `NodeConnectionPool`。
3. **IM 渠道迁入 Bot**（`packages/coding-agent/src/channels/`、`packages/client/ui-agents/`）：
   * `ChannelRegistry` 与 `bindings.ts` 支持 `ChannelInstanceConfig`（带 `id` 与 `botId`），完成旧配置自动迁移。
   * 在 `BotManagePane.tsx` 新增 `BotChannelsPane.tsx`，移除原 `RemoteAccessDialog` 右栏。

**Phase 1 验收标准**：
- 左下角菜单不再出现 `远程访问`；全局仅左上角一处设备网络入口。
- Workbench 空态可通过 `[ 🖥 设备 ▾ ]` + `[ 📁 项目 ▾ ]` 两步直接在本地或远端节点发起任务。
- 飞书/Telegram 等渠道在“小紫”等具体 Bot 面板中完成绑定，收到消息后路由到对应 Bot 会话并遵守该 Bot 的权限与记忆隔离。

---

### Phase 2：统一配对协议与多路自动漫游（去中心化互联）
**目标**：消除手动配 URL / Token / Tunnel 的门槛，实现电脑、VPS、手机一键配对与无感漫游。

1. Daemon 实现 `node.inbound.setEnabled`、`node.pair.create/accept`、`node.devices.list/revoke`。
2. 串联 `candidates[]` 自动探测（LAN → Tailscale → E2E Relay / Cloudflare Tunnel），连接断开时自动切换可用路由。
3. `apps/mobile` 与 `apps/harmony` 接入 `musepi://pair` 扫码配对，共享同一套多路漫游逻辑。

**Phase 2 验收标准**：
- 同一局域网下手机扫码配对本机，切到 4G/5G 蜂窝网络后自动切至 Tailscale/Relay，会话不断连。
- 两台电脑或电脑与 VPS 仅凭 12 位配对码即可完成互信连接，无需手动粘贴 WebSocket URL 与 Token。
- 在宿主设备列表中吊销某台手机/电脑后，其 Session Token 立即失效。

---

### Phase 3：多节点联邦（`NodeConnectionPool`）与 Bot 跨节点迁移
**目标**：达成真正的去中心化多设备协同体验。

1. 前端从单 `RpcClient` 升级为 `NodeConnectionPool`，侧栏支持同时展示与并发运行本机 + 多台远端节点的会话与 Bot。
2. 实现 `bot.migrate`（打包 Bot 配置、记忆、Skills 与 IM 渠道凭据迁移至 VPS 节点，原节点自动暂停对应定时任务与渠道监听以防双跑）。
3. 实现跨节点任务委派（Handoff）与受限沙箱（Confined）+ 显式本地能力借用（Lending）。

**Phase 3 验收标准**：
- 侧栏可同时观察本机任务与 VPS 任务的实时流式输出，切换会话无需重连 Daemon。
- 将本机“小紫”一键迁移至 VPS 后，关闭本机电脑，在飞书里向“小紫”发消息仍正常响应；本机重新上线后可按授权访问本机文件。
