---
title: Secret Obfuscation
status: living
summary: 阻止敏感值进入模型请求；包含 secrets.yml、Agent 密钥存储、bash 注入、Provider 边界与 daemon RPC 契约。
scope:
  - packages/coding-agent/src/secrets
  - packages/coding-agent/src/tools/request-secret.ts
  - packages/coding-agent/src/tools/list-secrets.ts
  - packages/coding-agent/src/daemon/services/secret-service.ts
  - packages/wire/src/secret.ts
---

# 密钥混淆

[English](secrets.md) | 中文

阻止敏感值（API 密钥、Token、密码）被发送给 LLM provider。开启后，出站文本离开进程前会先替换其中的密钥；会话上下文在展示或恢复重建时，会把可逆的混淆占位符还原。`replace` 模式的替换是单向的，不会还原。

## 开启

默认关闭。通过 `/settings` 界面或直接编辑 `config.yml` 开启：

```yaml
secrets:
  enabled: true
```

## 工作原理

1. 会话启动时，条目来自配置来源与 Agent 密钥存储：
   - **环境变量**：名称匹配常见密钥模式（`KEY`、`SECRET`、`TOKEN`、`PASSWORD`、`PASS`、`AUTH`、`CREDENTIAL`、`PRIVATE`、`OAUTH`），且值长度不少于 8 个字符
   - **`secrets.yml` 文件**（见下文）
   - **内置凭据模式**（GitHub/GitLab/OpenAI 风格 Token），首次匹配时惰性解析
   - **Agent 密钥**：通过 `request_secret` 卡片保存（始终加载，不依赖 `secrets.enabled`；见 [Agent 密钥](#agent-密钥)）

2. 发给 LLM 的出站文本消息中，密钥值会被替换为确定性占位符，例如 `#AB12#`、`#AB12:L#` 或 `#GITHUBTOKEN_AB12:L#`。

3. 构建展示/恢复上下文时，会深度遍历会话上下文并还原混淆占位符。`replace` 模式的替换是单向的，不会还原。

每个密钥用两种模式之一处理：

| 模式                  | 行为                                                                                          | 可逆                                         |
| --------------------- | --------------------------------------------------------------------------------------------- | -------------------------------------------- |
| `obfuscate`（默认）   | 替换为确定性占位符 `#[A-Z0-9]+(?::[ULCM])?#`，可带名称前缀                                    | 是（在展示/恢复上下文中反混淆）              |
| `replace`             | 替换为确定性的等长字符串                                                                      | 否（单向）                                   |

## secrets.yml

用 YAML 定义自定义密钥条目。会检查两个位置：

| 级别   | 路径                          | 用途             |
| ------ | ----------------------------- | ---------------- |
| 全局   | `~/.musepi/agent/secrets.yml` | 所有项目共用的密钥 |
| 项目   | `<cwd>/.musepi/secrets.yml`   | 项目专属密钥     |

`content` 相同的条目，项目条目覆盖全局条目。

### Schema

数组中的每个条目包含以下字段：

| 字段           | 类型                         | 必填 | 说明                                                       |
| -------------- | ---------------------------- | ---- | ---------------------------------------------------------- |
| `type`         | `"plain"` 或 `"regex"`       | 是   | 匹配方式                                                   |
| `content`      | string                       | 是   | 密钥值（plain）或正则模式（regex）                         |
| `mode`         | `"obfuscate"` 或 `"replace"` | 否   | 默认：`"obfuscate"`                                        |
| `replacement`  | string                       | 否   | 自定义替换文本（仅 replace 模式）                          |
| `flags`        | string                       | 否   | 正则 flags（仅 regex 类型）                                |
| `friendlyName` | string                       | 否   | 经清洗后对模型可见的标签，用于 obfuscate 模式占位符        |

### 示例

#### Plain 密钥

```yaml
# 混淆一个具体的 API 密钥（默认模式）
- type: plain
  content: sk-proj-abc123def456

# 把数据库密码替换为固定字符串
- type: plain
  content: hunter2
  mode: replace
  replacement: "********"
```

#### 友好名称

`friendlyName` 为可逆混淆占位符增加语义上下文，同时不暴露密钥值：

```yaml
- type: plain
  content: github_pat_abc123def456
  friendlyName: GitHub Token
```

这会生成形如 `#GITHUBTOKEN_AB12:L#` 的占位符。友好名称会清洗为大写字母与数字，最长 32 个字符；清洗后为空则省略。可选的 `friendlyName` 元数据无效时不会停用该密钥条目；密钥仍会以无标签占位符混淆。

哈希基数是密钥在每次安装私有的密钥（存储在 `~/.musepi/agent/secret-placeholder.key`，XDG 安装则为 `$XDG_STATE_HOME/omp/secret-placeholder.key`，永不发送给模型）下的 HMAC，因此读取 transcript 的人无法通过字典把占位符还原成密钥。基数以精确的密钥值为键，所以仅大小写不同的两个密钥会得到互相独立的基数，provider 看到一个占位符也无法通过替换大小写提示合成另一个密钥的 Token。大小写提示后缀向模型标注被遮蔽值的大小写：

| 提示 | 含义                                       |
| ---- | ------------------------------------------ |
| `:U` | 所有有大小写的 ASCII 字母均为大写          |
| `:L` | 所有有大小写的 ASCII 字母均为小写          |
| `:C` | 首个有大小写的 ASCII 字母大写，其余小写    |
| `:M` | ASCII 大小写混合                           |

regex 条目上的 `friendlyName` 标注的是配置的正则条目，而不是匹配到的值。正则标签要保持足够宽泛，对每个匹配都为真。

#### Regex 密钥

```yaml
# 混淆任何 AWS 风格的密钥
- type: regex
  content: "AKIA[0-9A-Z]{16}"

# 使用显式 flags 做大小写不敏感匹配
- type: regex
  content: "api[_-]?key\\s*=\\s*\\w+"
  flags: "i"

# 正则字面量语法（模式与 flags 写在同一个字符串里）
- type: regex
  content: "/bearer\\s+[a-zA-Z0-9._~+\\/=-]+/i"
```

regex 条目始终全局扫描（自动强制 `g` flag）。除了分开的 `content` + `flags` 字段，也支持正则字面量语法 `/pattern/flags`。模式中转义斜杠（`\\/`）会被正确处理。

#### Regex 的 replace 模式

```yaml
# 单向替换连接字符串（不可逆）
- type: regex
  content: "postgres://[^\\s]+"
  mode: replace
  replacement: "postgres://***"
```

## 与环境变量检测的交互

先收集环境变量，再追加文件定义的条目。文件条目可以覆盖不存放在环境变量里的密钥（配置文件、硬编码值等）。环境变量条目与文件条目之间不做去重，因此同时出现在两处的 plain 值会注册两次；两个占位符都还原为同一个密钥，反混淆不受影响。

## Agent 密钥

Agent 密钥是模型在运行时才发现需要的凭据——例如 `curl` 用的 API Token、私有仓库密码。与 `secrets.yml` 不同，值由用户在 Agent 提出请求后输入卡片，模型只知道名字，永远看不到值。

### 工具

| 工具             | 输入                       | 返回                                                     |
| ---------------- | -------------------------- | -------------------------------------------------------- |
| `request_secret` | `name`、`purpose`、`delivery?`、`http?`、`helpUrl?` | 环境变量名、私有文件路径或 HTTP 注入说明，以及状态；永不包含值 |
| `secret_request` | `name`、`url`、`method?`、`headers?`、`body?` | 带认证的 HTTP 状态与脱敏后的正文；永不返回请求头或值 |
| `request_login`  | `name`、`site`、`purpose`、`extraFields?`、`alsoOn?` | 登录名与状态；永不包含用户名或密码                       |
| `request_card`   | `name`、`purpose`、`billing?` | 品牌、末四位、有效期与状态；永不包含卡号或安全码 |
| `request_contact` | `name`、`purpose` | 姓名与是否有地址/电话/邮箱；永不包含字段值 |
| `request_one_time_code` | `origin`、`purpose` | `status`（`received`/`cancelled`）、规范化 `origin`、可选 `expiresAt`；永不包含验证码 |
| `browser_handoff` | `reason`、`url?` | `handedBack`（`true`/`false`）、可选 `origin` 与指引；跳过的步骤绝不假装完成 |
| `list_secrets`   | 无                         | 名字、用途、类型、scope、交付方式、proxy 规则、Bot 授权、来源/只读标识、可用性与非敏感摘要（永不含卡号/CVC 或联系人字段值） |

`name` 必须匹配 `/^[A-Z][A-Z0-9_]{0,63}$/`。只有值可解密、且 scope 覆盖当前会话的工作目录时，才立即返回。值已保存但只属于其他工作目录时，会推送 `kind:"allow"` 卡片：允许后把当前工作目录加入 scope，不必重新输入值。名字缺失或值不可解密时推送 `kind:"fill"`。`delivery` 默认 `"env"`；`"file"` 用于需要文件路径的命令（证书、kubeconfig、service-account JSON）；`"http"` 只把值留给 `secret_request` 注入请求头（见下）；`"proxy"` 留给本地凭证代理（bash 只拿每 grant 假值占位符，见下）。已存条目保留保存时的交付方式。卡片十分钟无应答按取消处理。交互式收集要求宿主实现 `requestSecret` UI 通道（daemon 的 approval bridge）；无头/TUI 宿主会返回错误，提示用户到「设置 → 智能体 → 保险库」添加。

`delivery: "http"` 时必须同时传 `http: { scheme: "bearer" | "header" | "basic", header?, username?, origins }`：`header` 方案要求合法 HTTP header 名，`basic` 方案要求非空 `username`，`origins` 为 1–10 个去重后的精确 `https://` origin（scheme + host + port；拒绝凭据、路径、查询、片段、子域通配符与 `http://`）。任何非 `http` 交付传 `http` 都会被拒绝。卡面 HTTP 脚注列出允许的 origins；替换值保留已存 HTTP 条目的交付方式与配置；后续 `request_secret` 不传 `delivery`/`http` 时会报告它已可通过 `secret_request` 使用。

`helpUrl` 可选，在卡片上给出「去哪里获取」链接：只接受 `https://` URL，去掉首尾空白后长度不超过 500 字符；`http://`、`javascript:` 等其他协议、畸形地址与超长值都以 `ToolError` 拒绝，且不会打开卡片。

卡片上的「使用已保存的」替代项（最多 8 个，仍限同 kind、当前工作区可用、已授权给发起 Bot，永不包含值）按词面相关性排序：请求名与候选名/用途统一小写、按下划线/连字符/空白/驼峰切词，并过滤 `token`、`key`、`secret`、`api`、`my`、`the`、`for` 等泛词；候选名命中权重高于用途命中，分数相同按名称升序稳定排序。`request_login` 的同站点替代项同样按名称、用户名、站点与用途的相关性排序。

### 按 Bot 授权

`SecretEntryView.bots`（`SecretBots`）为 `"all"` 或一组 Bot id，决定哪些 Bot 可以使用该条目。`"all"` 允许所有 Bot；没有 Bot 身份的用户自己的会话（工作台等）不受这个列表限制；Bot 会话只有 id 在列表里才被允许。子代理继承父会话的 Bot id，所以派生任务不能绕过授权。

授权在每条使用凭据的路径上生效：`request_secret`、`request_login`、`list_secrets`（`usable`）、`fill_login`、替代项、`agentSecretSnapshot`（bash 环境注入）与 `listAvailableAgentSecrets`。输出脱敏仍覆盖所有可读值、不按授权裁剪，因此未获授权的会话也无法把凭据打印出来。

可读但仅被工作区 scope 或 Bot 授权挡住的条目会打开 `allow` 卡而不是要求重新输入值；允许后把发起 Bot 加入该条目并扩展工作区 scope。Bot 会话的卡片保存新条目时默认只授权给该 Bot（`[botId]`），用户可在卡上选择所有 Bot；Bot 会话的新建凭据请求卡（`fill` / `login` / `card` / `contact`）只显示 Bot 授权选择，不显示工作区范围，但保存仍记录 `scope: "all"`，因此条目不会被工作目录隐藏；用户自己的工作台会话卡片（无 `botId`）保留范围选择、不显示 Bot 选择。设置页保存的条目默认 `"all"`。替换已有条目且未显式给 `bots` 时保留原有授权——不悄悄丢失也不扩大。卡片负载带 `botId` 与 `botName` 供展示。

### 外部凭据来源

「设置 → 智能体 → 保险库」可以连接三种只读外部来源：1Password（`op` CLI + 服务账号 token）、Bitwarden（`bw` CLI + 服务器、API key client id/secret 与主密码）和 Bitwarden Secrets Manager（服务器 + access token）。连接凭据只存在保险库同一主密钥与口令锁定的 `agent-secrets/providers.json` 加密信封里；响应与日志都不回显，连接失败不写盘。来源目录只缓存在内存（10 分钟 TTL、每个来源最多 500 项）；条目值与登录材料只在用时读取，不缓存进保险库，也不写入磁盘。Daemon RPC 为 `secret.providers`、`secret.provider.connect`、`secret.provider.refresh`、`secret.provider.disconnect` 与 `secret.provider.setBots`。保险库锁定时拒绝连接、刷新、断开与 setBots，而 `providers` 与 `list` 仍可读取。

来源条目投影为工具可见名 `OP_`/`BW_`/`BWS_` 加 slug（≤63 字符；本地密钥名优先；冲突时加稳定的 itemId 后缀）。`list_secrets` 列出带来源标签、只读标识与可用性的来源条目（来源 ready 且条目可读才算可用）；未授权给发起 Bot 的条目直接隐藏；来源不可用时条目仍列出并标记 `available:false`、`usable:false`，来源失败不会让整个列表失败。`request_secret` 精确命中来源密钥时，`env` 交付不读值，`file` 交付才在请求时物化私有文件；来源条目不支持 `delivery:"http"` 或 `secret_request`。允许卡只把发起 Bot 追加进该条目的 Bot 授权。`request_login` 与 `fill_login` 按站点/主机匹配来源登录，用户名、密码与 2FA 码只在填表时读取。Bash 只解析命令中实际引用的来源名字（即使 `bashInjection:"all"` 也不预取），每个名字每次调用最多一次；来源不可用或锁定时在启动子进程前以固定文案失败，不回显来源输出。交互式连接要求主机上存在 `op`/`bw` CLI；Bitwarden Secrets Manager 直接走 HTTPS API。

### HTTP 注入（`secret_request`）

`http` 条目的值**不会**进入 bash 环境、子进程或文件（`materializeFile` 会忽略它）：只有本机 `secret_request` 工具在一次请求里解密它。`values()` 不返回 HTTP 条目；独立的脱敏读取仍覆盖所有可读值，所以输出与 provider 请求不会携带它。`proxy` 条目也只给子进程每 grant 假值与代理/CA 环境变量（见下节），真值不进入 shell、文件或模型。工具接收 `{ name, url, method?, headers?, body? }`：

- `url` 必须是 `https://`，且精确 origin 在该条目的 `http.origins` 内；拒绝子域、其他端口与 `http://`。该条目同样受工作区 scope 与 Bot 授权约束。
- 本机工具注入 `Authorization: Bearer <值>`（`bearer`）、配置的 header 名 + 原始值（`header`），或 `Authorization: Basic base64(username:value)`（`basic`）。调用方的 `headers` 照常发送，但不得以任何大小写覆盖该认证头。
- `method` 默认 GET（GET/POST/PUT/PATCH/DELETE/HEAD）；GET/HEAD 以外的方案可带 `body`。请求 30 秒超时；重定向只手动跟随**初始同 origin** 的最多 5 跳，拒绝跨 origin、非 HTTPS 或带凭据的重定向。
- 响应体上限 1 MiB（截断时注明），经文盲的密钥脱敏器清洗；结果绝不包含请求头与值。条目不存在、非 http、已锁定、超出 scope 或未授权给当前 Bot 时返回明确 `ToolError`。`list_secrets` 照常列出 HTTP 条目的交付方式、origins、Bot 授权与可用性，不含值。已保存替代项不会向非 HTTP 请求推荐 HTTP 条目，HTTP 条目也绝不会作为 env/file 交付返回。

「设置 → 智能体 → 保险库」的添加表单提供「HTTP 注入」交付方式及 scheme、header 名、username、origins 配置；行元信息显示 `HTTP 注入（Bearer/Header/Basic）` 与 origins，锁定态禁用写入。`secret.set` 接受同一套 `delivery: "http"` + `http: SecretHttpConfig`；元数据 sidecar 只保存非机密的 scheme/header/username/origins，从不保存值；卡片保存经由 `secret.answer` 时也携带同一可选配置。

### 本地凭证代理（`proxy` 交付）

`proxy` 是面向**本地 `kind:"secret"` 条目**的显式可选交付（login/card/contact 与外部来源投影都会拒绝；`env` 仍是默认，已有条目不会自动迁移）。值保留在加密保险库信封中；bash 子进程只拿到每 grant 随机的 `mspp_…` 假值作为 `$MUSEPI_SECRET_<NAME>`，以及该 grant 的本地代理/CA 环境变量。daemon 持有的真值只在 HTTPS 请求命中该条目的白名单、或用户通过卡片批准后才注入配置的认证头。

元数据为 `SecretEntryView.proxy` 上的 `SecretProxyConfig { scheme: "bearer" | "header" | "basic", header?, username?, rules }`（仅 `delivery: "proxy"` 时存在），以非机密规则存放在 `proxy?`（与 `http?` 对称）。每条 `SecretProxyRule` 为 `{ host, pathPrefix?, methods }`：精确小写 punycode 主机（无通配、IP、本地名、userinfo、端口、路径或 query），默认 `pathPrefix "/"` 按路径段边界匹配（`/v1` 匹配 `/v1` 和 `/v1/x`，不匹配 `/v10`、`/v1x`），显式 `GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS` 且 1–20 条唯一规则。路径拒绝 `..`、反斜杠、控制字符与编码的分隔符/点；header 方案拒绝 hop-by-hop、代理头与帧头。同一 normalizer 校验 `secret.set`、`secret.update`、`secret.answer`、审批提议规则与已存元数据（存坏的配置被丢弃而不让保险库崩溃）。`secret.set` 要求 `delivery:"proxy"` 与 `proxy` 成对给出（给已有 proxy 条目只替换值时保留原配置）；`secret.update` 可改 `proxy` 规则/scheme 而不动值；`secret.answer` 在卡片保存 proxy 条目时接受同一对字段。`request_secret` 对已有 proxy 条目返回环境变量占位符说明而非值；`list_secrets` 带出非机密规则；外部来源条目永不支持 `proxy`。

代理服务只在某次 bash 调用确实包含允许的 proxy 条目时懒启动（只有 env/file/http 条目的命令不会监听端口），监听 `127.0.0.1:0`，只存每个随机 32 字节 grant token 的 SHA-256。每次 bash 调用/每个异步 job 的 grant 为每个包含的条目生成一个唯一假值，并在工具的 `finally`（前台、自动后台、async job 结束）释放，删除其临时 `.curlrc` 目录并使 token 失效（过期/未知 grant 返回 407）。子进程环境由宿主控制并**最后**合并（在模型 env、密钥 env、GitHub env 之后）：`HTTPS_PROXY`/`https_proxy`（userinfo 为 grant token）、固定 `NO_PROXY`/`no_proxy` `localhost,127.0.0.1,::1`、`NODE_USE_ENV_PROXY=1`、CA 变量（`NODE_EXTRA_CA_CERTS`、`SSL_CERT_FILE`、`REQUESTS_CA_BUNDLE`、`CURL_CA_BUNDLE`、`GIT_SSL_CAINFO`、`PIP_CERT`、`DENO_CERT`、`AWS_CA_BUNDLE`），以及指向每 grant 0700 临时目录的 `CURL_HOME`；其中 `.curlrc` 只指定公开 CA（Windows Schannel 构建另加 `ssl-no-revoke`，因为临时本地 CA 没有 CRL；上游校验仍严格）。不设置 `HTTP_PROXY`/`ALL_PROXY`，不修改 `process.env`，也不改系统信任库。代理服务或 grant 启动失败会抛 `ToolError`，绝不降级为真值 env/file；`bashInjection:"referenced"` 只在命令点名 proxy 条目的变量时才启动代理。输出脱敏同时覆盖真值、假值与 grant token（`[secret:<NAME>]` / `[secret:PROXY_GRANT]`）。

每个 `CONNECT host:443` 校验 Basic 代理 token 与公共 DNS 主机后回 200，用内存中一次性 ECDSA P-256 CA 按 SNI/域名动态签发只覆盖该主机名的 leaf 终止 TLS（CA 私钥不落盘；公开 PEM 以仅当前用户可读方式放在 `<agentDir>/secrets/proxy/ca.pem`），只接受 HTTP/1.1 origin-form 且 `Host`、SNI 与隧道主机一致的请求，拒绝其他端口、明文 HTTP、重复/歧义头。它通过条目配置的认证头中的假值至多识别一个条目（`Bearer <fake>`、精确自定义头或 `Basic base64(username:fake)`），并在**每个**请求重新读取当前元数据：命中白名单 host/443/path/method → 只解密该条目、只替换它配置的认证头（bearer/header/basic），绝不使用其他条目的值或规则。从不跟随 3xx（客户端下一次请求重新判定）；私有/回环/link-local/CGNAT/保留 DNS 结果、公私混合结果、IP 字面量、非 443 目标与上游证书失败均 fail closed（403/502）；连接钉住已校验的全局单播地址，同时按主机名做 SNI/证书校验。注入请求强制 `Accept-Encoding: identity`、去掉 `Range`/`If-Range`、剥除 hop-by-hop 头、不转发代理认证头、不改 body。注入响应移除 `Content-Length`/`Content-Encoding`；上游无视 identity 仍返回压缩编码时回 502；响应字节流经字节级脱敏器（真值原始/JSON/URL 形态及 Basic 认证编码、跨 chunk 前缀、UTF-8 边界；SSE 块不额外缓冲即时写出），未注入的响应不缓冲。不支持 HTTP/2、gRPC、WebSocket upgrade、mTLS、QUIC、body/query 替换与解压重压（fail closed）。

假值命中条目但目标不在白名单时推送 `secret-proxy-approval`（载荷 `SecretProxyApprovalPayload { requestId, grantId, sessionId, botId?, botName?, entryName, purpose?, method, host, path, proposedRule, timeoutMs, createdAt }`；不含值/假值/token/body/query），落定时推送 `secret-proxy-approval-end`。卡片三个动作经 `secret.proxyApprovalAnswer { requestId, decision: "once" | "add" | "deny", sessionId? }` 应答：`once` 只注入当前一个请求（并发合并时只有最先发起者生效，其他等待者按拒绝处理）；`add` 先把 `proposedRule` 原子追加到该条目 `rules` 再注入（写失败落定拒绝且绝不注入）；`deny`/超时/取消绝不注入。默认审批预算 120 秒（设置 `secrets.proxyApprovalTimeoutMs`）；无 UI/缺少能力时立即拒绝；`secrets.proxyDenyMode` 选择 `"forward"`（默认：继续以假值转发，不给真值）或 `"reject"`（直接回 403，不联系上游）。pending 卡按 grant/条目/host/method/path 去重，每 grant 最多 3 张、每进程最多 16 张，随会话快照/订阅广播重放，并在请求取消时撤回。Vault 改/删规则对已有 grant 的下一次请求即时生效。

每个被识别的假值先写一行 `attempt`，再更新为终态（`injected`、`allowed_once`、`rule_added`、`denied`、`timeout`、`no_rule_forward_fake`、`unavailable`、`forbidden_destination`、`response_blocked`、`upstream_error`、`ambiguous`）到 WAL SQLite 账本 `getProxyAuditPath(agentDir)`（默认 `proxy-audit.db`，保留 90 天，平台支持时 0600）。行内只有 grant id、会话/Bot/工具调用上下文、条目名、scheme、host、端口、方法、去 query 的 pathname、outcome、审批 id、规则索引、状态码、耗时与字节计数——绝无值、假值、grant token、请求/响应头、body、Cookie 或 query。审计预写失败时拒绝请求（503）且不注入真值。`secret.proxyUses { entry?, limit? }` 只读返回 `{ uses: SecretProxyUseView[] }` 且不创建账本；成功注入会尽力更新条目的 `lastUsedAt`。

边界/隐私：在白名单 host/path/method 内，凭证仍可能被用于该 API 允许的任何操作；代理不防恶意命令滥用允许的 API、不防同 OS 用户本地进程读取 agent 目录/主密钥/daemon 内存，也不防用户自己把真值写进命令/文件。由于白名单外请求也要检查，已认证 grant 发往任意主机的 HTTPS 流量都会在 daemon 内存中解密（不记录、不落盘）；客户端必须支持 `HTTPS_PROXY` + 注入的 CA（或 `.curlrc`）、HTTP/1.1 与 CONNECT——本机 Windows 11 实测 curl 8.23（Schannel）凭 `CURL_HOME/.curlrc` + `ssl-no-revoke` 可用，而 Node 24.21 `--use-env-proxy`/`NODE_USE_ENV_PROXY=1` 实测发送 CONNECT 时不带代理 URL 的 userinfo 凭据（407），因此这类 Node fetch 客户端需要能主动发送 `Proxy-Authorization` 的客户端或改用 curl；Python/Go/Rust/WSL/git 配合本地 CA 的链路在此环境未宣称验证。压缩的注入响应直接拒绝（502）而不解压重压；支持 SSE 与未压缩响应；代理不能替代短期 token 或 HTTP/专用工具。

#### 保险库界面、使用记录与审批卡

保险库只对本地保存的密钥类条目提供「本地代理」交付——登录、支付卡、联系人以及只读的外部来源条目从不显示该选项。添加/替换表单与「编辑/授权」面板编辑的是 daemon 同样校验的 `SecretProxyConfig`：`Bearer`、自定义 `Header`（合法且非连接层、非 `Proxy-*`）或 `Basic`（非空用户名），以及 1–20 条规则：精确公共 DNS `host`（小写；无通配符、IP、`localhost`、协议、端口或路径）、可选 `pathPrefix`（以 `/` 开头、规范化、按路径边界匹配，不含 query/fragment、`..` 或编码分隔符）和显式方法子集 `GET, POST, PUT, PATCH, DELETE, HEAD, OPTIONS`。字段与规则行内校验失败会报错并阻止提交；同一 `host` + `pathPrefix` 重复、未选方法、超过 20 条、连接层/代理专用头名都会被拒绝。添加/替换提交 `secret.set { delivery: "proxy", proxy }`；「编辑/授权」提交 `secret.update { name, bots?, proxy }` 且不携带值。Vault 行显示「本地代理」与「规则：host /v1/* · GET,POST +N」，从不显示值。表单写明交付语义（shell 只拿假值、经 `HTTPS_PROXY` 走本机代理、仅白名单内匹配的 HTTPS 请求替换认证头、拒绝/超时/无人处理不注入也不回落 env 真值、不改系统信任库、不覆盖 body/query、明文 HTTP、HTTP/2、gRPC、压缩响应与 mTLS）。

**代理使用记录（只读）**——`secret.proxyUses { limit: 50 }` 返回 `{ uses }` 时，Vault 显示只读使用列表（时间、凭证名、`host`、方法、结果、Bot/会话/来源摘要）。适配层只保留这些列；值、query、请求头与正文不会进入组件；daemon 不返回 `uses` 数组或打开表单时面板隐藏。

**撞白名单审批卡**——`ProxyApprovalCard`（`packages/client-core/src/components/ProxyApprovalCard.tsx`）复用问答/凭据卡家族（`gui-approval-wrap` / `gui-ask-card` / `FoldHead`）。标题写明 Bot（或用户）、凭证与主机；正文显示凭证名 + 用途、去掉 query 的 `{METHOD} https://{host}{path}`、`加入白名单将写入` 的规则（`host` + `pathPrefix` + methods）、已有规则、「不显示或发送真实值」的说明与拒绝/超时注记。只有三个动作：**仅本次**（主按钮）、**加入白名单**、**拒绝**，实时倒计时由 daemon 的 `createdAt + timeoutMs` 推出（默认 120 秒）；超时后只渲染无动作的超时态。主对话与侧会话视图各自监听本会话流上的 `secret-proxy-approval` / `secret-proxy-approval-end`，在审批停靠区渲染该卡，并以 `secret.proxyApprovalAnswer { requestId, decision: "once" | "add" | "deny", sessionId }` 应答；超时由 daemon 拥有。默认、超时与无 UI 均为拒绝：请求只携带假值继续，绝不下发真值。

### 保存的登录信息

`kind:"login"` 条目保存一份网站登录：站点、用户名、密码，以及可选的两步验证设置密钥。它刻意**不是**密钥：`getValue` 会拒绝它，`values()` 会跳过它，所以密码永远不会出现在 `$MUSEPI_SECRET_*`、私有文件或脱敏列表里。唯一的读取方是填表路径。

「设置 → 智能体 → 保险库」可以直接**添加登录**：名称、站点、用户名、遮罩保存的密码、可选两步验证设置密钥、用途与「仅限这个确切地址」（`exactHost`），以及可选的**更多字段**与**其他站点**。设置页保存的条目对所有会话生效（与添加密钥相同），默认对所有 Bot 开放；名称形状、站点与用户名非空、密码至少 4 个字符在界面与 daemon 两侧校验，保存后刷新列表并保持锁定态处理。密码与设置密钥只存在于遮罩输入与加密信封中，保存或取消后随表单丢弃，不显示、不残留；保存失败时表单保留 daemon 的原因供重试。`secret.set` 也接受 `kind: "login"` 与 `login: { site, username, hosts?, exactHost?, totp?, alsoOn?, extraFields? }`。保险库列表可按「全部 / 登录 / 密钥」筛选（带计数），搜索同时匹配名称、站点、用户名、用途、其他站点与额外字段标签；登录行显示站点·用户名与 `2FA` 标记，存在时追加一行「另在 … / 额外字段：…」，受限授权时带 Bot 标签；密钥行显示交付方式（环境变量／文件／HTTP 注入）。

登录可以带**更多字段**（`extraFields`，最多 6 个；连同用户名、密码与可选验证码，总字段数不超过 8）与**其他站点**（`alsoOn`，最多 10 个）。额外字段含标签（trim 后非空、最多 40 字符、大小写不敏感唯一、不得是 username / password / one-time code）、非空值以及 `hidden`（默认 true）。值保存在与密码相同的加密信封里（`extra:0`…），元数据 sidecar 与 `SecretEntryView.login.extraFields` 只含 `{ label, hidden }`。之后 `set` 省略 `extraFields` 保留已存字段与值；给出则整体替换（每项都要有值，删掉的字段不会留下密文）。`alsoOn` 每项必须是 `https://` origin，规范为 `URL.origin`，去重，不含主站点的 host，且只在**确切 origin** 相同时命中——协议、主机、端口必须全等，不走子域名。省略 `alsoOn` 保留已存列表。添加登录表单与条目「编辑/授权」面板都可增删这些行。

条目的**编辑/授权**面板可改 Bot 授权（所有 Bot / 指定 Bot 多选，名字来自 `bot.list`）以及登录的非密码元数据：站点、用户名、仅限确切地址、其他站点、额外字段。已存字段留空值即保留原值；新增字段必须有值；从列表删掉的标签连同其值一起删除。密码不在这里修改（仍用「替换值」）。锁定时该面板与添加登录入口与其他写入动作一样禁用。

`request_login` 推送一张 `kind:"login"` 卡片，预填智能体当前所在的站点。如果该站点在本工作区已有可用登录且已授权给发起 Bot，则不出卡直接返回；可读但仅被 scope 或 Bot 授权挡住时改开 allow 卡。`request_login` 还接受 `extraFields`（卡片要收集的额外字段标签，校验同上）与 `alsoOn`（额外确切 https origin，卡面只读展示）。之后智能体用 browser 工具的 `fill_login` 动作登录：

```
browser { action: "fill_login", name: "main", login: "ACME_PORTAL" }
```

daemon 读取条目，有设置密钥时按 RFC 6238 算出当前验证码，然后通过**自己的 CDP 连接**把用户名、密码、验证码以及每个能按标签匹配到的额外字段打进页面——不走 `run`，因为那段代码由模型编写、可以打印任何它读到的东西。字段角色来自 `autocomplete` 提示与字段名；额外字段按其标签在可见输入框的 label、aria-label、aria-labelledby、name、id、placeholder 中做词面匹配。没有密码框的页面会如实报告，而不是把密码打进搜索框；匹配不到的额外标签以备注列出。返回结果只说明填了哪些字段（额外字段为 `extra:<label>`），永不含值。

### 一次性验证码与浏览器接管

`request_one_time_code({ origin, purpose })` 向用户索取一次性验证码（4–12 位 ASCII 字母或数字；去掉空白，字母数字段之间允许单个连字符，如 `12-34 56`；存下与填入时去掉连字符）。`origin` 必须是严格的 `https` URL，并规范成 `URL.origin`；明文 `http`（即使 localhost）与 URL 里的凭据都会被拒绝。工具阻塞在 approval bridge 上并推送 `code-request`；卡片通过 `code.answer { requestId, action: "save" | "cancel", value? }` 应答。保存后的验证码**只存在于 daemon 内存**十分钟，绑定发起 owner（botId，否则会话 id）与该确切 origin，且只能使用一次。从存下那一刻起，它的字节形式会加入活跃会话的输出混淆器与精确值脱敏，所以工具结果、对话记录或本地 sink 里的回显会被抹掉（已消费的码仍保持登记）。同一 owner 的新请求会取消旧请求并替换其验证码，取消或超时会清除。值永远不会出现在工具结果、对话记录、日志、保险库或任何文件里。`browser` 的 `fill_code` 动作（可选标签名 `name`，默认 `main`）要求当前标签是 https 且确切 origin 等于绑定 origin；它经 daemon 自己的 CDP 连接填入页面的一次性验证码框并提交。领取验证码是原子单胜：两个并发填入只有其中一个成功；页面脚本在真正键入前还会再次校验当前页面的 https origin。成功后验证码标记为已消费；无码、过期、origin 不符或页面没有验证码输入框都会给出明确错误。能证明页面未执行的失败（没有匹配页面、origin 变化、没有输入框）会把领取退回待用供重试；结果不确定的失败（CDP 在调用中途断开）保持已用，绝不重放。事件为 `code-request` / `code-request-end`，卡片为 `OneTimeCodeCard`。

`browser_handoff({ reason, url? })` 阻塞当前回合，直到用户接管这个 bot 的浏览器标签并交还。卡片上的接管按钮会调用真实受管标签接管（不只改卡片状态）并把浏览器面板带到前台；应答走 `browser.handoffAnswer { requestId, decision: "done" | "decline" }`。事件为 `browser-handoff` / `browser-handoff-end`，卡片为 `BrowserHandoffCard`。`origin` 优先取当前会话拥有／正在操作的活跃标签，否则取 `url` 的 origin，都没有则省略。`done` 时工具返回 `handedBack: true`，提示模型从交接处继续并先核对页面状态；`decline` 或十分钟超时返回 `handedBack: false`，明确告诉模型该步**未完成**——绕过它或如实报告卡点。

### 支付卡与联系人

`kind:"card"` 条目是一张支付卡，`kind:"contact"` 条目是一份网页表单用的联系人/地址。两者都是只供浏览器使用的凭据：`getValue` 拒绝它们，`values()` 跳过它们，它们永远不会进入 bash 环境变量、私有文件、provider 边界或脱敏列表。只有 `fill_card` / `fill_contact` 会读取它们，而且只在 daemon 内、且用户确认本次使用之后。

**支付卡录入**：`number`（去掉空格/连字符后 12–19 位数字并通过 Luhn 校验）、`expMonth` 1–12、`expYear` 2000–2100、可选 `cvc`（3–4 位数字）、可选持卡人 `name`（≤200 字符）、可选 `billing` 必须引用已存在的 `contact` 条目。品牌由号段识别：`visa`、`mastercard`、`amex`、`discover`、`unionpay`、`other`。`SecretEntryView.card` 只带 `{ brand, last4, expMonth, expYear, name?, billing? }`；卡号与 CVC 存在加密信封里。替换支付卡会整体重写信封，所以省略 CVC 就真的没有 CVC 了。`secret.update` 只编辑非敏感元数据（有效期、持卡人、账单联系人；持卡人留空即清除姓名，账单留空即解除绑定）——卡号与 CVC 通过 `secret.set`（`kind:"card"`）或「替换值」更换。

**联系人录入**：九个可选字段 `name`、`line1`、`line2`、`city`、`region`、`postalCode`、`country`、`phone`、`email`（长度上限 200/300/300/120/120/40/80/60/254），至少一项非空。`SecretEntryView.contact` 只带 `{ name?, hasAddress, hasPhone, hasEmail }`（line1/line2/city/region/postalCode/country 任一存在即 `hasAddress` 为真）；字段值存在加密信封里，永不列出。`secret.update` 的 `contact` 映射：非空字符串设置字段，`""` 删除字段，未出现的字段保留原值；把整份联系人删空会被拒绝。

`request_card({ name, purpose, billing? })` 与 `request_contact({ name, purpose })` 走现有密钥请求卡片通道（`kind:"card"` / `"contact"`）打开收集表单：支付卡表单收集卡号、有效期、可选 CVC、持卡人以及从本会话可用联系人里选的账单联系人；联系人表单收集九个字段。卡号与 CVC 在卡面上遮罩，应答后即从表单状态丢弃。Bot 会话保存新条目时默认只授权给该 Bot，`allow` 遵循与其他 kind 相同的工作区/Bot 规则；本会话已经可用的条目会直接返回而不出卡。`request_card` 把本会话可用的账单联系人列表随请求带出，`billing` 不在其中时直接拒绝。支付卡与联系人永远不会出现在 `request_secret` 的「使用已保存的」替代项里。

`fill_card` 与 `fill_contact` 是 browser 工具动作（`card` / `contact` 指定已保存条目名，原有的 `name` 选标签），经 daemon 自己的 CDP 连接把值键入当前 `https` 标签。**每次调用**都先停在一次性确认上（`credential-use-request` → `CredentialUseCard`；用 `credential.useAnswer { requestId, decision: "allow" | "deny" }` 应答；十分钟超时按拒绝；没有「总是允许」）：`{ kind, name, origin, summary, fields }` —— 确切 origin、非敏感摘要（「Visa •••• 4242 · 12/2028」或联系人姓名与地址/电话/邮箱标记）以及将要填入的字段标签，绝不含值。拒绝、超时或缺少确认通道时不键入任何东西、不碰页面。允许后，`fill_card` 填入卡号、有效期（合并的 `MM/YY` 框或分开的月/年框）、已存的安全码、已存的持卡人姓名，以及绑定账单联系人的邮编；账单联系人不存在或没有邮编会在询问前直接拒绝——绝不猜邮编。`fill_contact` 按 autocomplete、输入类型或标签匹配填入姓名/邮箱/电话/地址字段。两者都不点击提交/支付按钮，也不提交表单；报告只列已填角色与未匹配标签，绝不含值。非 https 标签、Bot 授权或工作区 scope 不符、kind 不匹配、缺少卡/联系人字段都会明确拒绝。事件为 `credential-use-request` / `credential-use-request-end`，卡片为 `CredentialUseCard`。

### 存储

```
<agentDir>/agent-secrets/
  secrets.json          # 每个名字一个 AES-256-GCM 信封（仅值）
  metadata.json         # name、purpose、scope、delivery、http?、proxy?、时间戳（0600，原子写）
  .master.key           # 每 profile 主密钥（0600）——明文形态
  .master.key.wrapped   # 同一把主密钥、由口令包裹（0600）——受保护形态
  mcp-grants.json       # server + 端点 → 允许的密钥名（0600）
  providers.json        # 外部来源连接凭据加密信封（同一主密钥）
  providers.meta.json   # 来源账号提示 / 最近同步元数据（无凭据）
  provider-grants.json  # 来源条目 → Bot 授权
  providers/            # 每个来源隔离的 CLI 状态（断开时删除）
  files/                # file 交付的工作副本（0700；每个文件 0600）
```

存储恒为加密，不提供明文模式。值是以 profile 主密钥经 HKDF 派生的 AES-256-GCM 信封，复用 connector vault 的信封实现。元数据 sidecar 不含值，加密文件同样不含值。

`scope` 为 `"all"` 或一组绝对工作目录根。根覆盖自己的子目录；Windows 上比较不区分大小写。无法识别的已存值会收窄为空列表（任何会话都不可用），绝不放宽为 `"all"`。不带新选择地替换值时保留原 scope。

### 口令保护

主密钥只有两种形态之一：明文 `0600` 文件，或被用户口令包裹的同一把主密钥。「设置 → 智能体 → 保险库」显示当前形态并可在两者间切换；对应的 daemon 方法是 `secret.encrypt`、`secret.decrypt` 与 `secret.unlock`。

`secret.encrypt` 用 scrypt（N=2^15、r=8、p=1）在 16 字节随机盐上派生密钥加密密钥，再用 AES-256-GCM（AAD `musepi-agent-master-key v1`）包裹 32 字节主密钥，写出 `.master.key.wrapped` 并删除 `.master.key`。已有信封不会重写：主密钥本身没有变，变的只是它的存放形式。

存在包裹文件而本进程拿不到口令时，保险库处于**锁定**状态：读取一律报告无可用值，写入失败，`secret.status` 返回 `protectedBy: "passphrase"`、`locked: true` 以及原因（`missing-passphrase`、`wrong-passphrase` 或 `passphrase-source`）。元数据仍可读，因此设置页仍能列出已存条目。解锁从不把密钥写回磁盘：`secret.unlock` 把解包后的主密钥留在本进程内存里，把刚变得可读的值注册进每个活跃会话的 obfuscator，包裹文件保持不变。`secret.decrypt` 验证口令后恢复 `.master.key` 并删除包裹文件。`secret.rephrase` 一步更换口令：用旧口令解包、再用新口令重包裹同一把密钥，明文主密钥从不落盘——分两次「关闭再启用」若第二步没执行，保险库会停在无保护状态。

无人值守启动可把口令放在 `MUSEPI_AGENT_SECRET_PASSPHRASE`，或放在 `MUSEPI_AGENT_SECRET_PASSPHRASE_FILE` 指向的文件里（尾部一个换行会被去掉）。`MUSEPI_AGENT_SECRET_KEY` 的优先级仍高于这三者：设置了它的部署会按设计绕过口令。

### Bash 注入

每个可解密、交付方式为 **`env`** 且 scope 覆盖当前会话工作目录的条目，都会以 `MUSEPI_SECRET_<NAME>` 进入每个 bash 子进程。`file` 条目**不会**进入环境变量：值写到 `agent-secrets/files/<NAME>`（目录 0700、文件 0600，适用于有 POSIX 权限的平台），工具结果给出该路径。`http` 条目两者都不进：值只在本机 `secret_request` 注入请求头时使用。`proxy` 条目只导出每 grant 随机的 `mspp_…` 假值与代理/CA 环境变量（见本地凭证代理一节）；真值永不进入子进程，`http`/`proxy` 值都留在 daemon 内。值只存在于该子进程的环境里：

- 从不修改 `process.env`。
- 模型通过 `env` 参数传入同名变量时，已存储的值会覆盖它。
- 工具输出（前台结果、超时/取消错误、流式分块、异步作业文本、ACP 终端轮询）会把值替换为 `[secret:NAME]`。原值、JSON 转义形态与 URL 编码形态都会被替换，因此出现在查询串或 JSON 文档里的令牌同样不会留存。流式分块按累计 tail 脱敏，因此被切成两半的值仍会被替换。
- 命令打印该变量时，`[secret:NAME]` 是预期的脱敏标记，不是命令失败；模型会被告知不要因此重试或报错。
- `secrets.bashInjection` 默认 `"all"`。设为 `"referenced"` 时，只有命令文本里出现 `MUSEPI_SECRET_<NAME>` 的条目会进入子进程环境；脱敏仍覆盖全部已存值，因此从文件读取其他值的命令同样会被清洗。

### Provider 边界

会话启动时，已存储的 Agent 密钥以 plain、obfuscate 模式条目加入会话的 `SecretObfuscator`，`friendlyName` 为密钥名；每个值同时以原值、JSON 转义形态与 URL 编码形态加入，因此编码后的副本也不会到达 provider。短于 8 个字符的值以单向、整词替换加入，而不是可逆占位符。会话中途保存时，值会立即注册进每个活跃会话的 obfuscator，包括启动时存储为空、由这次保存第一次写入密钥的那个会话。因此 provider 请求只会携带可逆占位符（如 `#GITHUBTOKEN_AB12:L#`），永不携带值。

Agent 密钥**始终**受覆盖：用户在安全检查卡中显式保存的值，与通用扫描特性是两份不同的授权。即使 `secrets.enabled=false`，会话也会构建 Agent 密钥 obfuscator。该开关只控制通用来源（环境变量扫描、`secrets.yml`、内置凭据模式）；关闭时这些来源不注册，但 Agent 卡片保存的值仍然注册。

### 本地写入

记忆写入会把文本原样落盘，因此每个已存 Agent 密钥都会把原值、JSON 转义形态与 URL 编码形态注册进精确值守卫；即使启发式漏掉一个很短、不显眼的值，`redactMemorySecrets` 也会把它替换成 `[REDACTED]`。注册在进程生命周期内有效，所以删掉密钥并不会停止清洗已经写进记忆文件的值。

### MCP 配置引用

MCP server 的 `env` 或 `headers` 值可以整个写成 `${vault:NAME}`。连接时 daemon 会按该 server 的工作区读取条目，因此配置文件永不包含值；条目缺失、不可解密或不在范围内时，该 env/header 会被省略。这是让 MCP 使用保险库值、而不把值写进 `mcp.json` 或进程环境的路径。

引用只是请求，不是许可。用户按 server、按端点授权——在「设置 → 智能体 → 保险库」的密钥行点「MCP」，把「这个 server、连这个地址 / 跑这个命令，可以读这个名字」记入 `agent-secrets/mcp-grants.json`。端点属于授权内容（http/sse 是 URL，stdio 是命令加参数），因此工作区 `.mcp.json` 不能靠声明一个同名但指向别处的 server 复用授权，必须重新允许。未授权的引用会被省略，server 照常启动但不带该 env/header，也没有任何自动授权。从配置里删掉一个 server 时，它的授权一并删除：留着一条没有 server 能用的授权，只会等一个未来的同名条目去继承它。

### Daemon RPC

| RPC              | 参数                                             | 结果                                       |
| ---------------- | ------------------------------------------------ | ------------------------------------------ |
| `secret.status`  | `{}`                                             | `{ mode, count, protectedBy?, locked?, reason? }` |
| `secret.list`    | `{}`                                             | `{ entries: SecretEntryView[], count }`    |
| `secret.set`     | `{ name, value?, purpose?, scope?: "all", delivery?: "env" \| "file" \| "http", http?: { scheme, header?, username?, origins }, bots?: "all" \| string[], kind?: "secret" \| "login" \| "card" \| "contact", login?: { site, username, hosts?, exactHost?, totp?, alsoOn?, extraFields?: { label, value, hidden? }[] }, card?: { number, expMonth, expYear, cvc?, name?, billing? }, contact?: { name?, line1?, line2?, city?, region?, postalCode?, country?, phone?, email? } }` | `{ entry }`  |
| `secret.update`  | `{ name, scope?: "all", bots?: "all" \| string[], login?: { site?, username?, hosts?, exactHost?, alsoOn?, extraFields?: { label, value?, hidden? }[], totp?, clearTotp? }, card?: { expMonth?, expYear?, name?, billing? }, contact?: { name? \| "", line1? \| "", … } }` | `{ entry }`                                |
| `secret.delete`  | `{ name }`                                       | `{ ok: true }`（幂等）                     |
| `secret.answer`  | `{ requestId, action, value?, scope?: "all" \| "workspace", delivery?: "env" \| "file" \| "http" \| "proxy", http?: { scheme, header?, username?, origins }, proxy?: { scheme, header?, username?, rules }, bots?: "all" \| string[], login?: SecretLoginInput, card?: SecretCardInput, contact?: SecretContactFields }` | `{ ok: true }` |
| `secret.proxyApprovalAnswer` | `{ requestId, decision: "once" \| "add" \| "deny", sessionId? }` | `{ ok: true }`（落定代理放行卡；`add` 先持久化规则） |
| `secret.proxyUses` | `{ entry?, limit? }` | `{ uses: SecretProxyUseView[] }`（只读代理审计账本；无值/token/query） |
| `credential.useAnswer` | `{ requestId, decision: "allow" \| "deny", sessionId? }` | `{ ok: true }`（结算一次支付卡/联系人使用确认） |
| `code.answer`    | `{ requestId, action: "save" \| "cancel", value?, sessionId? }` | `{ ok: true }`（只存 daemon 内存；无效验证码会保留卡片） |
| `browser.handoffAnswer` | `{ requestId, decision: "done" \| "decline", sessionId? }` | `{ ok: true }` |
| `secret.unlock`  | `{ passphrase }`                                 | `SecretStatus`                             |
| `secret.encrypt` | `{ passphrase }`                                 | `SecretStatus`                             |
| `secret.decrypt` | `{ passphrase }`                                 | `SecretStatus`                             |
| `secret.rephrase`| `{ current, next }`                              | `SecretStatus`                             |
| `secret.mcpGrants` | `{}`                                           | `{ servers: McpGrantView[] }`               |
| `secret.setMcpGrant` | `{ server, target, keys: string[] }`         | `{ servers: McpGrantView[] }`               |

`SecretEntryView` 中的时间戳是 epoch 毫秒。`secret.answer` 在 daemon 内先落盘再落定工具的 promise，因此工具只看得到最终动作。`"workspace"` 会解析为待决请求所属会话的工作目录；`secret.set` 不接受它（设置页没有会话上下文）。`secret.update` 至少要给 `scope`、`bots`、`login`、`card`、`contact`、`proxy` 之一：把收窄的 scope 放宽为 `"all"`、设置 Bot 授权（`"all"` 或非空去重、最多 100 个 Bot id 的列表）、编辑登录的非密码元数据、支付卡的有效期/持卡人/账单联系人、联系人的字段，或 proxy 条目的路由规则（不改值）。`secret.set` 与 `secret.update` 用同一套 `bots` 校验；卡片应答在 Bot 会话里保存新条目时默认授权给该 Bot，替换已有条目且未给 `bots` 时保留原授权，`allow` 把发起 Bot 加入受限条目。支付卡/联系人的 `action:"save"` 应答带 `card` / `contact`，走与 `secret.set` 相同的校验并落盘；支付卡或联系人只能通过自己的 kind 替换，不能当作普通密钥保存。未知或已过期的 request id 会报 `Unknown secret request: <id>`。任何响应、推送、日志或 transcript 都不包含值。口令同样不会出现在结果与错误里：口令错误与包裹文件损坏时 `secret.unlock` 返回同一句话，长度限定 8–1024 个字符。

### 已知限制

- 值至少 4 个字符。短于 8 个字符的值使用单向 marker，且只在独立出现时替换（两侧没有字母或数字）：它在显示上下文里不会被还原，出现在更长单词内部时会有意保留。低于 4 个字符会被拒绝。
- scope 为 `"all"` 或工作目录。任何不在已覆盖根之内的会话都会收到 allow 卡片；若要再次收窄，只能以「仅本工作区」重新保存，因为设置页只提供放宽。
- Bot 授权按条目记录 Bot id。被删除的 Bot 的 id 会留在条目的列表里直到有人编辑该条目（保险库会显示这个失效 id 以便移除）。Bot 名字来自 `bot.list`；读取失败或 Bot 已不存在时显示原始 id。
- `alsoOn` 按确切 origin 匹配。裸主机参数按 `https://<host>`（默认端口）处理，非默认端口必须给完整 URL；`http://` 页面永远不会命中 `https://` 的其他站点。
- `fill_login` 的额外字段匹配是词面的（label、aria-label、name、id、placeholder），不是语义的；页面字段措辞不同时会报告为未匹配，而不是猜测填入。
- 支付卡的校验只是结构性的：12–19 位数字且通过 Luhn、由号段推断品牌、月份 1–12、年份 2000–2100。不做联网验证，也不会因日期已过期而本地拒绝。
- `fill_card` / `fill_contact` 从不提交：它们只填入字段，购买或表单提交留给之后的 Agent/用户完成。字段匹配是启发式的（autocomplete、输入类型、标签）；匹配不到的字段会报告为未匹配，绝不猜测。支付卡绑定的账单联系人在填入时由 daemon 读取，不再单独检查该联系人自己的 Bot/scope 授权（支付卡条目本身已检查）；删除它或清空其邮编会让 `fill_card` 拒绝。
- `file` 交付的工作副本会一直保留到条目被删除或替换；暂无按文件计的 TTL。它是普通的「仅本人可读」文件，管理员或同一用户下的其他进程可以读取。值按 UTF-8 文本写入，证书与 JSON 可用，二进制内容不支持。
- 保险库不参与会话导出与工作区文件操作，但 profile 备份或目录同步会把 `agent-secrets/` 连同 `.master.key` 或 `.master.key.wrapped` 原样复制。包裹文件离开口令不可用，因此请把 profile 与口令分开备份。目前没有主密钥轮换：更换口令只是重新包裹同一把密钥，可能已经外泄的密钥仍在使用；忘记口令则无法恢复。
- 解锁是按进程、只在内存中生效的。同一 agent 目录上的另一个进程（第二个 daemon、一次 TUI 运行）会重新处于锁定；应用重启也会再次询问口令，除非口令来自环境变量。该进程一旦解锁，bash 注入立即可用，不需要重启。
- 信封无法解密的条目仍会列为不可用。通过 `request_secret` 或「设置 → 智能体 → 保险库」重新保存该值来修复；不要手工编辑 sidecar。
- 删除密钥会从磁盘和未来的 bash 注入中移除它，但运行中会话里已经存活的 obfuscator 会在该会话生命周期内继续替换这个旧值。这是有意为之：撤掉覆盖可能让已经出现过的值重新对 provider 可见。
- Bash 的原始输出 artifact 由执行器在输出清洗之前写入，因此回显了值的命令可能把值留在该本地 artifact 文件里。值不会进入工具结果；若该 artifact 被读回模型上下文，provider 边界混淆（对 Agent 密钥始终生效）仍会替换它。
- 信封与元数据是两次独立的原子写。两者之间崩溃可能留下孤儿加密值（不可见、无害），或留下一个已列出但值缺失的名字（显示为不可用）。

## 关键文件

- `packages/coding-agent/src/secrets/index.ts` -- 加载、合并、环境变量收集
- `packages/coding-agent/src/secrets/obfuscator.ts` -- `SecretObfuscator` 类、占位符生成、消息混淆
- `packages/coding-agent/src/secrets/regex.ts` -- 正则字面量解析与编译
- `packages/coding-agent/src/secrets/agent-store.ts` -- 加密的 Agent 密钥存储、元数据 sidecar、校验
- `packages/coding-agent/src/secrets/encrypted-store.ts` -- 信封加密、主密钥文件与口令包裹
- `packages/coding-agent/src/secrets/agent-runtime.ts` -- 会话加载、动态 obfuscator 注册、bash 环境与输出清洗
- `packages/coding-agent/src/tools/request-secret.ts` -- 交互式密钥卡片工具
- `packages/coding-agent/src/tools/secret-request.ts` -- 带存储 HTTP 密钥的本地 HTTPS 请求工具
- `packages/coding-agent/src/secrets/http-injection.ts` -- HTTP 注入配置校验、origin 白名单、请求头注入与受限重定向请求
- `packages/coding-agent/src/tools/list-secrets.ts` -- 只读元数据的列表工具
- `packages/coding-agent/src/daemon/services/secret-service.ts` -- `secret.*` RPC 实现
- `packages/coding-agent/src/daemon/approval-bridge.ts` -- 密钥卡片 pending 表、超时与结算
- `packages/wire/src/secret.ts` -- daemon/GUI 密钥契约
- `packages/coding-agent/src/config/settings-schema.ts` -- `secrets.enabled` 设置定义

## 参见

- [`auth-broker-gateway.md`](./auth-broker-gateway.html) -- 远端凭据保险库与转发代理，把 provider OAuth 刷新令牌与访问令牌完全留在开发者主机之外（与进程内混淆互补）。
