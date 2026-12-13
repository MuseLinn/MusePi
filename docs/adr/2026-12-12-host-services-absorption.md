# ADR: Host services ship as first-party plugin packages

- Status: accepted
- Extracted from `docs/extensions-dev.md` §21 (dated-decision ratchet: living docs stay present-tense; the decision text moves here verbatim).

## English

## 21. Host services from the dsh 0.3.0 absorption: session terminals, DeepSeek chat import, collab devices (2026-12-12)

Four first-party capabilities absorbed from dsh 0.3.0-alpha.1 ship as host-scope plugin packages plus client UI packages; the cores stay in the coding-agent package and the plugins own registration. The capability-seams index rows are the authority for each seam's six-field declaration.

- **`sessionTerminals`** — provided by the `session-terminals` component of `musepi-terminal` (`src/plugins/shell/terminal/session-terminals.ts`). It constructs the `SessionTerminals` core (`src/daemon/session-terminals.ts`) with the shared `createTerminalPtyLauncher` factory (provider resolution via the daemon-published `terminal:deps`; outside the daemon it reads the global settings file) and installs it as the process default the `terminal_*` tools read. The daemon's `TerminalService` resolves this service after `prepare` mounts host plugins and wires its envelope sink into it; when the plugin is not mounted it falls back to its own core built from the same factory, so behavior is unchanged either way. Unloading the plugin disposes every terminal.
- **`musepi-tool-terminal`** — registers the eight terminal tools (`terminal_open/send/read/list/close/signal`, `user_terminal_list/read`) through `registerToolProvider` + `activateCapability`, following the `musepi-tool-web` precedent: the tool classes stay in core (`src/tools/terminal.ts`) and the core factory table remains the global fallback layer.
- **`deepseekChatImport`** — provided by `musepi-deepseek-chat-import` (`src/plugins/session/deepseek-chat-import/`). It wraps the `DeepseekChatImportService` core (ZIP extraction, account export polling, session writes); the daemon's registered service delegates to the hosted core when one is mounted and runs its own otherwise. The website account token comes only from the `MUSEPI_DEEPSEEK_CHAT_TOKEN` environment variable — an API key does not authorize the chat-history endpoints.
- **`collabDevices`** — provided by `musepi-collab-devices` (`src/plugins/runtime/collab-devices/`). It publishes one `CollabDeviceDirectory`: peers bind claimed device profiles at hello, the daemon lists them (`remote-access.devices`, also embedded in `remote-access.status`) and revokes by device (`remote-access.revokeDevice` — refused at hello, later frames dropped). Records are in-memory; a daemon restart forgets devices and revocations. The daemon resolves the hosted directory per share with its own instance as fallback.
- **Client slots** — `import.deepseek` (`musepi-ui-deepseek-import`) owns the DeepSeek import section in the import dialog, and `remoteAccess.devices` (`musepi-ui-collab-devices`) owns the connected-devices list in the remote-access dialog. Both are `single` root slots declared in `packages/collab-proto/src/extension-slots.ts`; the host components render only the slot, with no built-in fallback — disabling the client package removes the section. The terminal dock itself stays host-owned (the settings-shell precedent): agent tabs, typed takeover, and the hand-back chip are dock rendering, not a plugin contribution.

**Anchors**: `packages/coding-agent/src/daemon/session-terminals.ts`, `packages/coding-agent/src/plugins/shell/terminal/session-terminals.ts`, `packages/coding-agent/src/plugins/shell/tool-terminal/index.ts`, `packages/coding-agent/src/plugins/session/deepseek-chat-import/index.ts`, `packages/coding-agent/src/plugins/runtime/collab-devices/index.ts`, `apps/desktop/src/plugins/ui-deepseek-import/`, `apps/desktop/src/plugins/ui-collab-devices/`, `packages/coding-agent/src/daemon/session-terminals.test.ts`, `packages/coding-agent/test/tools/terminal-tools.test.ts`, `packages/coding-agent/test/collab/device-revoke.test.ts`.

## 中文

## 21. dsh 0.3.0 吸收的宿主服务：会话终端、DeepSeek 会话导入、远程设备目录（2026-12-12）

从 dsh 0.3.0-alpha.1 吸收的四项能力以 host 作用域插件包 + client UI 插件包的形式落地；核心实现仍在 coding-agent 包里，插件负责注册与所有权。六字段声明的权威索引见 `docs/capability-seams.md`。

- **`sessionTerminals`** —— 由 `musepi-terminal` 的 `session-terminals` 组件提供（`src/plugins/shell/terminal/session-terminals.ts`）。它以共享工厂 `createTerminalPtyLauncher` 构造 `SessionTerminals` 核心（provider 解析经 daemon 发布的 `terminal:deps`；daemon 外读全局设置文件），并安装为工具读取的进程默认单例。daemon 的 `TerminalService` 在 `prepare` 挂载 host 插件后解析该服务并接入其 envelope sink；插件未挂载时回退自有同型核心，行为不变。卸载插件会销毁全部终端。
- **`musepi-tool-terminal`** —— 经 `registerToolProvider` + `activateCapability` 注册八个终端工具（`terminal_open/send/read/list/close/signal`、`user_terminal_list/read`），沿用 `musepi-tool-web` 先例：工具类留在核心（`src/tools/terminal.ts`），核心工厂表仍是全局回退层。
- **`deepseekChatImport`** —— 由 `musepi-deepseek-chat-import` 提供（`src/plugins/session/deepseek-chat-import/`），包装 `DeepseekChatImportService` 核心（ZIP 流式解压、账号导出轮询、会话落盘）；daemon 注册的同型服务在插件核心存在时委托给它，否则自建运行。官网账号令牌只从环境变量 `MUSEPI_DEEPSEEK_CHAT_TOKEN` 读，API key 不能调聊天历史端点。
- **`collabDevices`** —— 由 `musepi-collab-devices` 提供（`src/plugins/runtime/collab-devices/`），发布唯一的 `CollabDeviceDirectory`：peer 在 hello 时绑定自报设备，daemon 经 `remote-access.devices` 列表（含在 `remote-access.status` 里）、经 `remote-access.revokeDevice` 按设备吊销（hello 被拒、后续帧丢弃）。记录是内存态，daemon 重启遗忘（含吊销）；插件缺席时 daemon 自有目录回退。
- **client 槽位** —— `import.deepseek`（`musepi-ui-deepseek-import`）占导入对话框顶部的 DeepSeek 官网会话区块，`remoteAccess.devices`（`musepi-ui-collab-devices`）占远程访问对话框的已连接设备列表；两者都是 `extension-slots.ts` 声明的 `single` root 槽位，宿主只渲染槽位、无内建副本，停用 client 包即去掉该区块。终端 dock 本体按设置壳的宿主先例保留在宿主组件里：Agent 标签、typed 接管判定与「交还给 Agent」按钮是 dock 的渲染，不是插件贡献。

**回归锚点**：`packages/coding-agent/src/daemon/session-terminals.ts`、`packages/coding-agent/src/plugins/shell/terminal/session-terminals.ts`、`packages/coding-agent/src/plugins/shell/tool-terminal/index.ts`、`packages/coding-agent/src/plugins/session/deepseek-chat-import/index.ts`、`packages/coding-agent/src/plugins/runtime/collab-devices/index.ts`、`apps/desktop/src/plugins/ui-deepseek-import/`、`apps/desktop/src/plugins/ui-collab-devices/`、`packages/coding-agent/src/daemon/session-terminals.test.ts`、`packages/coding-agent/test/tools/terminal-tools.test.ts`、`packages/coding-agent/test/collab/device-revoke.test.ts`。
