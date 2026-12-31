---
layout: default
title: 连接器目录
status: living
summary: 目录来源、启用状态、MCP 投影、OAuth 复用，以及面向 agent 的只读连接器工具。
scope:
  - packages/coding-agent/src/connectors
  - packages/coding-agent/src/discovery/connector-catalog.ts
  - packages/coding-agent/src/daemon/services/connector-catalog-service.ts
  - packages/coding-agent/src/tools/connector-catalog.ts
---

# 连接器目录

[English](connectors.md) | 中文

连接器是一个可发现的 MCP 服务器——远端端点，或一条固定版本的本地命令——外加客户端渲染所需的展示与认证元数据。目录只负责发现与启用；连接、健康态与 OAuth 仍由 MCP manager 负责。这一层不保存任何 token。

## 来源

加载器按优先级读取四类来源：

1. `MUSEPI_CONNECTOR_CATALOG` — 绝对 JSON 文件路径、相对 agent 目录的路径、`http(s)` URL，或两个词之一：
   - `auto` 检查本应用发布的索引：`https://raw.githubusercontent.com/MuseLinn/MusePi/main/connectors/catalog.json`。
   - `off` 让目录保持本地，即使存在默认地址。
   远端索引有 10 秒超时，失败不会阻塞其他来源。
2. `<agentDir>/connectors/catalog.json` — 默认本地索引。
3. `<agentDir>/connectors/marketplace/<id>/` — 兼容 WorkBuddy 的包：`plugin.json` 加 `mcp.json`。
4. 随产品分发的目录 — `packages/coding-agent/src/connectors/bundled-catalog.ts`，每个 profile 开箱即有的那一份清单。它写成代码而不是 JSON，因为它随 CLI 一起打包；优先级最低，因此用户索引或包能替换同名条目。

条目按 id 去重，更强的来源胜出；只有同一层级里声明了不同服务器的两条才会产生警告。正是因为这一层，连接器页面在任何人写索引之前就能列出真实服务。目录接受远端 `http`/`sse` 端点、本地 `stdio` 命令与托管 CLI 包。stdio 条目只有在用户批准该命令指纹后才会挂载；目录不安装包，命令必须已经可用（`npx`/`uvx` 或已安装的二进制）。

### 自动检查

自动检查是**默认关闭、主动开启**的（`MUSEPI_CONNECTOR_CATALOG=auto`）。它是在设置页发起的一次网络请求：那个地址并非处处可达，在连不上的机器上，首次打开会先卡住一个请求超时才回落到本来就在本地的目录。编译进应用的目录即时打开、离线可用，所以它是默认值；需要的人或部署再主动打开。

配置了远端索引时，索引正文连同 `ETag` 与抓取时间缓存在 `<agentDir>/connectors/index-cache/<hash>.json`：

| 情况 | 行为 |
| --- | --- |
| 缓存不到六小时 | 直接用缓存，不发请求。 |
| 超过六小时 | 用 `If-None-Match` 重新校验；`304` 只刷新抓取时间，条目保留。 |
| 请求失败且存在缓存 | 用缓存里的条目，并给一条警告说明失败原因与缓存的年龄。断网不会让某个连接器凭空消失。 |
| 请求失败且没有缓存 | 这一个来源没有条目，其余来源照常加载。 |

`connectors.catalog.refresh`（「刷新目录」按钮）无视缓存窗口强制重新校验，所以用户按下它拿到的是当前索引。

索引只覆盖应用自带的内容：同 id 的条目替换内置行，新 id 增加一行。启用仍是用户动作，stdio 条目仍需批准命令，加载器仍会拒绝静态凭据头——远端索引能改变**提供什么**，改变不了**已经信任什么**。

发布改动的方式：改默认分支上的 `connectors/catalog.json`。改错的最坏结果是一条连不上的行，下面那层内置目录不受影响。

### 索引结构

本地 MCP 进程使用同样的条目结构，用命令替代 URL：

```json
{
  "id": "local-demo",
  "name": "Local demo",
  "server": { "type": "stdio", "command": "npx", "args": ["-y", "demo-mcp"] },
  "auth": { "mode": "none" }
}
```

托管 CLI 包声明安装/版本/认证/状态命令：

```json
{
  "id": "meeting-cli",
  "name": "Meeting CLI",
  "cli": {
    "init": { "win32": "npm install -g @scope/meeting-cli", "linux": "npm install -g @scope/meeting-cli" },
    "versionCheck": { "command": { "win32": "meeting-cli --version" }, "minVersion": "1.1.0" },
    "auth": { "win32": "meeting-cli auth login --no-browser" },
    "status": { "win32": "meeting-cli auth status" },
    "unAuth": { "win32": "meeting-cli auth logout" },
    "statusMatch": "Logged in"
  }
}
```

安装进入 `<agentDir>/cli-connectors/packages`，使用独立 npm cache；安装器只允许 `npm`/`pnpm`/`yarn`/`bun`/`uv`。`connect` 先返回 `needsApproval` 与安装/认证命令；`approve: true` 后在需要时安装、检查 `minVersion`、启动 `auth`，并返回 `flowId` 与解析出的 URL/设备码。客户端轮询 `connectors.cli.status` 直到出现 `statusMatch`，连接器随后启用；`connectors.cli.cancel` 停止认证进程。

远端索引结构：

```json
{
  "version": 1,
  "connectors": [
    {
      "id": "example",
      "name": "Example",
      "description": "卡片上显示的一句话。",
      "category": "productivity",
      "icon": "https://example.com/icon.png",
      "docsUrl": "https://example.com/docs",
      "examples": ["总结我未读的内容"],
      "server": { "type": "http", "url": "https://example.com/mcp" },
      "auth": { "mode": "oauth" }
    }
  ]
}
```

`auth.mode` 为 `oauth`（默认）、`none` 或 `token`。`descriptionZh` 为中文界面提供一句中文说明，`featured: true` 让条目进入页面顶部的推荐区。可选的 `oauth` 提示（`clientId`、`authorizationUrl`、`tokenUrl`、`scopes`、`callbackPort`、`callbackPath`、`deviceAuthorizationUrl`）映射到现有 MCP OAuth 配置；省略时回退到运行时发现。`deviceAuthorizationUrl` 是给「跑设备码但不发布授权服务器元数据」的厂商用的（例如 GitHub 的 `/login/device/code`），因为约定的回退路径并不是它们提供的。`token` 条目必须声明表单 schema；值存入加密的连接器密钥库，绝不写进目录：

```json
{
  "auth": { "mode": "token" },
  "tokenSchema": {
    "title": "连接示例",
    "fields": [{ "key": "API_KEY", "label": "API 密钥", "type": "password", "required": true }],
    "header": { "name": "Authorization", "template": "Bearer ${value}" }
  }
}
```

`header` 可选；默认 `Authorization: Bearer ${value}`，`${value}` 指第一个字段，`${KEY}` 指命名字段。注入前会去掉换行。

### 包结构

包使用插件市场布局：

```
marketplace/<dir>/
  plugin.json      # name、description、version、extensions["musepi.connector"].display
  mcp.json         # mcpServers.<name>.url / .type / .headers
  ai.workbuddy/token-schema.json  # 可选；存在即选择 token 认证
  assets/icon.png  # 可选
```

`extensions["musepi.connector"].display` 可携带 `name`、`description`、`examples`、`examplesZh`、`icon`、`docsUrl`；`auth.mode` 与 `oauth` 与之并列。同时接受旧的 `extensions["ai.workbuddy"]` 键，已有包无需修改即可使用。`ai.workbuddy/` 或 `musepi.connector/` 下的 `token-schema.json` 提供表单 schema；除非 `auth.mode` 另有声明，存在该文件即按 token 认证处理。

## 启用与投影

启用状态是每个连接器一个布尔值，保存在 `<agentDir>/connectors/state.json`，原子写入且仅属主可读。这是本层唯一持有的状态。连接状态不落盘：MCP manager 是唯一能观察活动连接的组件，复制一份会让过期的 `connected` 标记比死掉的 socket 活得更久。

同一条记录还带第二个独立决定：`readOnly`。它不是展示提示——发现 provider 把它写成投影服务器上的 `readOnlyTools`，MCP 工具桥在模型看到工具之前就丢掉所有 `tools/list` 里没有 `readOnlyHint` 的条目。只读模式下，一个什么都没标注的服务器一个工具也不挂，因为未标注的工具可能就是写操作。这个开关刻意跨过禁用与重新启用保留：只读是关于"会话能碰这个服务的多少"的长期决定，不属于某一次连接。对已启用的连接器拨动它会重挂服务器，工具面在同一回合内改变；对未启用的行只记录。

Token 值保存在 `<agentDir>/connectors/secrets.json`：每个连接器一个 AES-256-GCM 信封，密钥由 `<agentDir>/connectors/.master.key` 的 32 字节主密钥经 HKDF-SHA256 派生（托管部署可用 `MUSEPI_CONNECTOR_MASTER_KEY`）。文件不含明文；解密失败时保持文件不变并把连接器视为未配置；`disconnect` 会删除对应条目。

这把密钥是整个 profile 唯一的主密钥，与保险库、MCP OAuth 授权共用。它由 `packages/utils/src/unified-master-key.ts` 持有在 `<agentDir>/.master.key`；每个存储保留自己的信封格式和目录，只向这里索取那 32 字节的派生材料。合并**不重写任何密文**：已经有密钥的存储会在首次使用时把自己的字节收养进共享槽位，所以既有密文照常解密。

在「设置 → 保险库」设口令就是包裹这一把密钥（`<agentDir>/.master.key.wrapped`）、删除明文文件，此后连接器 token、保险库条目与 OAuth 刷新令牌在本进程解锁之前都不可读。移除口令恢复明文密钥；修改口令只重新包裹同一把密钥，不重写任何值。锁定状态下每个目录行报告 `locked` 而不是「未配置」，因为让用户重输一个其实已经保存的 token 是错的。

OAuth 授权仍落在 AuthStorage。MCP 客户端拥有的行（`mcp_oauth:` 与旧前缀 `mcp_oauth_`）在 `agent.db` 中加密：`data` 列保留标记与明文哈希供 compare-and-swap 刷新使用，密文放在 `secret` 列。这套加密同样从 profile 主密钥派生，所以同一个口令也覆盖它们；`MUSEPI_MCP_OAUTH_KEY` 与数据库旁的旧 `mcp-oauth.key` 仍会被读取，后者在首次使用时被收养进共享槽位。其他供应商在各自迁移设计完成前保持原有存储路径。

`connector-catalog` 发现 provider（priority 40）把每个已启用条目投影为名为 `connector:<id>` 的规范 MCP 服务器。该命名空间避免目录条目遮蔽手写的 `mcp.json` 服务器，也让 `/mcp` 输出能区分两者。声明了静态 header 时标记为 `origin-locked`；凭据由 auth storage 按服务器 URL 解析。

GUI 如实反映这层包含关系：设置里只有一个入口「连接器」，手写的 `mcp.json` 服务器作为该页底部的「已配置服务器」分区渲染（`apps/desktop/src/components/settings-sections/mcp.tsx`，由 `connectors.tsx` 挂载）。此前目录旁边还有一个独立的「MCP 服务器」页，而它显示得更少——只有开关，没有 transport、URL 与 OAuth 登录。退役的 `mcp` 设置 id 保留在 `SECTION_ALIAS`（`apps/desktop/src/lib/settings-nav.ts`）中，存量深链继续落在连接器页。

页面分两层。列表是索引——图标、名称、一句话、一个动作——按「已连接」「推荐」「分类」分组，每个分类先显示六条，直到用户主动收窄。更长的一切（完整说明、示例、文档、凭据表单、CLI 授权、本地进程批准、探测结果）都在行打开的详情弹窗里。从列表连接时如果确实需要授权、凭据或批准，弹窗会自动打开，流程不会停在用户看不见的行后面。设备码面板留在页面上而不是弹窗里：它的轮询在组件本地，关闭弹窗不能中断一个已经在浏览器里输入的登录。验证码本身可复制：出现即写入剪贴板，点击可再次复制（CLI 授权码同款），不需要照着屏幕手输。示例跟随界面语言（有 `examplesZh` 时用它），每条都可以复制，或交给输入框——那会关闭设置页并把这句话追加到草稿里。

目录之外的服务器——`mcp.json` 与其他智能体声明的内容——放在目录下方一个独立分区里，用一条分隔线隔开：一行一个服务器，带传输方式、来源、鉴权与实时状态，一个开关决定会话能否使用它；同一个服务器不会再以「开关列表」和「配置清单」两份出现。

登录只有一个动作。目录条目固定了 client id、没有 client secret **且**声明了 `deviceAuthorizationUrl` 的行会报告 `deviceAuth`，`connectors.connect` 返回 `needsDeviceAuth`，点「连接」直接开始设备码及其轮询，而不是打开一个注定完不成的授权页；未声明 `deviceAuthorizationUrl` 的行（包括 Google Drive 这类 `needs-app` 非 DCR 服务，由用户通过 `tokenSchema.oauthClient` 加密保存自己的 OAuth 客户端凭据）走浏览器 loopback PKCE 流程；personal access token 之类的替代方式收在「其他登录方式」里。桌面端不再请求自定义协议回调——daemon 拒绝非 http(s) 的 redirect URI，浏览器 OAuth 由它的 loopback 监听完成。启用是有事务性的：`connect` 不动未授权的行，授权落地后客户端用 `setEnabled` 启用，所以失败或放弃的流程不会留下一个看起来已连上的行。设备码有自己的弹窗，关闭即取消待完成的流程。

## RPC 面

| 路由 | 行为 |
| --- | --- |
| `connectors.catalog.list` | 目录行，带启用状态与实时 `connected` / `connecting` / `disconnected`；可选 `query`。 |
| `connectors.catalog.detail` | 单行及其 OAuth 提示。 |
| `connectors.catalog.refresh` | 丢弃 5 秒目录缓存并重新扫描所有来源。 |
| `connectors.resources` | 汇总已连接 MCP 服务器的资源与 URI 模板（供 Composer `@` 补全插入 `mcp://` URI）；可选 `sessionId`、`cwd`、`query`。 |
| `connectors.complete` | 向已连接 MCP 服务器转发标准 `completion/complete` 请求（支持 `ref/resource` 与 `ref/prompt`）。 |
| `connectors.connect` | 回答这个连接器能否启用。OAuth 条目没有已存授权时返回 `{ needsAuth }`（或 `{ needsDeviceAuth }`）且不改变任何状态；无授权条目直接启用、重载 manager 并返回 `{ serverName, needsAuth: false, status }`；stdio 条目在带 `approve: true` 调用前返回 `{ needsApproval, command, args, envKeys }`。 |
| `connectors.disconnect` | 禁用一个连接器并重载。 |
| `connectors.setEnabled` | 对上述两个操作的显式开关。登录成功后客户端用 `enabled: true` 调用它：授权已存在，同一条 `connect` 路径完成启用，所以失败的授权不会留下一个启用态。 |
| `connectors.setReadOnly` | 记录某个目录行的只读开关。已启用的行会重挂，工具面立刻改变；未启用的行只保留设置，等下次连接生效。 |
| `connectors.token.save` | 按 schema 校验 Token 表单值，合并进加密库，并要求所有必填字段。空值保留已存值。 |
| `connectors.cli.status` | 为待授权流程运行 CLI `status` 命令；`success` 时启用连接器。 |
| `connectors.cli.cancel` | 停止认证进程并忘记该流程。 |
| `connector.request.answer` | 落定一张停在会话里的 `connector_catalog` 请求卡：`decision` 为 `connect` 或 `decline`。卡片只做决定；真正执行 `connectors.connect` 的是那次被停住的工具调用本身。 |
| `mcp.servers.probe` | 握手后立即释放，不进入任何会话、不缓存。带 `url`/`command` 时按 `add` 的同一套输入校验；只给 `name`（可带 `cwd`/`sessionId`）时，先解析用户 `mcp.json`、再读该工作区 live manager 的配置，经 `prepareConfig` 注入已存凭据后连接。返回 `{ ok, serverInfo?, toolNames?, resourceCount?, promptCount?, error? }`；缺少 live manager 时返回明确的失败原因，绝不降级成无凭据重试。 |

`connect` 不启动 OAuth。当 `needsAuth` 为真时，客户端用返回的服务器名调用现有的 `mcp.oauth.start`；授权经 daemon 的 loopback 回调监听器落在 auth storage，manager 随后重连。对于声明了 `tokenSchema.oauthClient` 的目录条目，`mcp.oauth.start` 会从加密的连接器密钥库读取 client ID/secret；当 `oauth.authorizationUrl` 与 `oauth.tokenUrl` 同时固定（例如 Google Drive）时，直接使用这两个端点，不再合成 RFC 8707 `resource` 参数。当 `needsTokenConfig` 为真时，连接器不会被启用，客户端显示 Token 表单，经 `connectors.token.save` 保存后再次调用 `connect`。这样手写服务器与目录连接器共用一套 OAuth 实现和一套凭据存储。

## 从其他智能体导入

发现层本来就会读取每个智能体的 MCP 配置——Cursor、VS Code、Claude、Codex、Kimi Code 等——那些服务在会话里已经可用。`connectors.import.scan` 提供的正是这一份集合，`connectors.import.apply` 把选中的复制进 `<agentDir>/connectors/custom.json`，在那里它们以用户自有条目的身份加入目录。

导入是复制，不是链接：其他智能体的文件不会被写入，之后移除导入的连接器也不会动它。扫描会带上每个服务的实时 MCP 状态（可用、停用、被覆盖）以及同一端点是否已经在用户目录里，弹窗据此显示徽章并把重复项置灰。真正写入发生在第二次明确确认：确认页列出选中的服务与三条后果——条目写入 `connectors/custom.json`、凭据移入加密存储、连接器在批准前保持停用。

其他智能体以明文保存的凭据——`Authorization` 请求头，或名字里就写着 token 的环境变量——会移进加密的连接器密钥存储，目录里只留字段名。把它留在原处，等于让它继续被本机上的每个工具读到。而名字像配置的环境变量（`CODEX_HOME`、`JAVA_HOME`、一份可信路径列表）留在条目里：它不是密钥，服务端也是当配置读的。

导入进来的本地命令与目录里声明的命令一样，仍需用户批准才会在此运行。

## 验证

`scripts/probe-connectors.ts` 走完每一行真实会走的登录路径：匿名 `initialize`、受保护资源与授权服务器元数据，然后是用 loopback redirect 的动态客户端注册，停在授权页，不产生任何授权。每一行的结论记在目录条目的 `verified` 字段里。

这个探测之所以存在，是因为厂商文档不是答案。Figma 拒绝路径不以 `/callback` 结尾的 redirect URI，也拒绝名单外的 client name，而它的文档承诺注册可用。Asana 声明的授权服务器不提供注册，资源自身却有一个能注册的。只有真的去注册一次，这些才会显形。

### 品牌图标

每个内置连接器的图标是仓库里的数据，位于
`apps/desktop/src/components/settings-sections/connector-brand-icons.generated.ts`，
由 `scripts/generate-connector-brand-icons.ts` 生成。若在渲染时向厂商索取，每张卡片都会发一次请求，也等于告诉每家厂商这台机器打开了设置页，所以图标随应用一起发。

生成器按此顺序取源：已安装的 `simple-icons` 包（版本由 lockfile 固定，不联网）、`logos` 集合、以及厂商自己页面声明的图标。`apps/desktop/test/connector-brand-icons.test.ts` 会在某个内置连接器没有图标、且不在已记录例外里时失败，因此「加了连接器却忘了重新生成」在发布前就会被抓到。

改动目录后重新跑一遍：

```sh
bun scripts/probe-connectors.ts            # 全部
bun scripts/probe-connectors.ts github figma
bun scripts/probe-connectors.ts --json
```

## 安全边界

- 线上目录行不包含 `headers`；不返回 token、client secret 或凭据 id。
- 携带凭据的静态 header（`Authorization`、`Cookie`、`X-Api-Key` 等）会被丢弃并告警；目录无法通过包元数据偷带 token。
- Token 值加密落盘且从不返回；`connectors.catalog.list` 只暴露 schema 与 `tokenSet` 布尔值。
- 本地命令绝不会仅凭元数据挂载：`connect` 返回 `needsApproval` 与确切命令/参数及环境变量名（CLI 连接器展示安装/认证命令），只有 `connect { approve: true }` 才写入已批准指纹。命令变化会使批准失效。若目录命令在卡片展示后发生变化，批准会被拒绝。
- `disconnect` 会删除已存 token；对 HTTP/SSE OAuth 行还会移除按 URL 存放的 MCP OAuth 授权，避免下次连接静默复用。
- CLI 安装器限制为已知包管理器并在隔离 prefix 中运行。命令先分词再以 argv 启动；Windows 上裸命令名按 `PATH`/`PATHEXT` 解析，`.cmd`/`.bat` 垫片（npm 及其安装的 CLI 就是这种形态）经 `cmd.exe` 以 verbatim 命令行执行，因为批处理文件无法被直接 spawn。
- 静态 header 锁定到配置的 URL 源。
- 损坏的来源降级为其余来源并给出警告，不会让全部 MCP 发现失败。
- 启用连接器是用户动作。agent 工具只读，不能写状态。

## Agent 面

`connector_catalog` 提供四个动作：`list`、`search`、`detail`、`request`。前三个是只读发现，绝不返回端点 header 或凭据。`detail` 还会带上条目的 `details` 文本——连接器页面显示的那段按服务写的操作指引——所以会话能拿到该连接器自己的使用要点，不必再单独放一份 skill 文件。其模型侧提示词（`packages/coding-agent/src/prompts/tools/connector-catalog.md`）要求模型只从真实行推荐、不臆造 id，并把启用与 OAuth 留给用户。

`request` 是会话在任务中途索要某个服务的方式。它只给一个 id 和一句用途，daemon 把这次调用停在会话卡片上（`connector-request`，与审批、提问、密钥同一槽位）。卡片只带 id、名称和 agent 的理由，从不带 URL 或凭据。用户的回答落定等待，之后这次调用才执行 `connectors.connect`——与设置页完全同一条路径，所以一次请求不可能到达 UI 到达不了的状态。

回来四种结果，模型据此继续而不是重试：

| 结果 | 含义 |
| --- | --- |
| `connected` | 该行已启用，工具在下一步挂载。 |
| `declined` | 用户拒绝，或十分钟窗口关闭。什么都没改。 |
| `needs-user` | 点击无法完成——浏览器登录、token 或本地命令审批要在「设置 → 连接器」里做。原因会说明是哪一种。 |
| `error` | `connect` 抛错，消息来自 daemon。 |

没有卡片面的宿主（TUI、无头 SDK）在 UI 上下文里没有 `requestConnector`，所以 `request` 会以「请到设置页连接」失败，而不是静默什么都不做。

## 不在范围内

企业注册表、连接器间 token 注入不在范围内。

## 实现

- `packages/coding-agent/src/connectors/types.ts`
- `packages/coding-agent/src/connectors/bundled-catalog.ts`
- `packages/coding-agent/src/connectors/catalog.ts`
- `packages/coding-agent/src/connectors/state.ts`
- `packages/coding-agent/src/connectors/runtime.ts`
- `packages/coding-agent/src/connectors/secrets.ts`
- `packages/coding-agent/src/discovery/connector-catalog.ts`
- `packages/coding-agent/src/daemon/services/connector-catalog-service.ts`
- `packages/coding-agent/src/tools/connector-catalog.ts`
