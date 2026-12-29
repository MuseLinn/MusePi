# Codex 子智能体

通过现有的 `task` 工具与官方 `codex app-server --stdio` 协议运行 Codex 子任务。

## 核心能力

- **子智能体提供者**（默认 `codex`）：通过 `ctx.subagents.register` 注册，基于 `codex app-server --stdio` 执行一次性编码任务。
- **可执行文件探测**：注册 RPC 探测方法用于检测本地 `codex` CLI 可用性。

## 配置

- `providerName`：注册的子智能体名称（默认为 `codex`）。
- `executable`：可选的 `codex` 可执行文件路径覆盖。
- `model`：可选模型标识。
- `permissionMode`：传递给 app-server 的权限模式（默认为 `never`）。
- `env`：传递给子进程的额外环境变量。
- `disposeGraceMs`：退出时的优雅停止超时时间（毫秒）。
