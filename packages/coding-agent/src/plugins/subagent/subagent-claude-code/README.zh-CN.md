# Claude Code 子智能体

通过现有的 `task` 工具调用本地原生 Claude Code CLI 执行子任务。

## 核心能力

- **子智能体提供者**（默认 `claude-code`）：通过 `ctx.subagents.register` 注册，底层执行 `claude -p --output-format stream-json --verbose`。
- **可执行文件探测**：注册 RPC 探测方法用于检测本地 `claude` CLI 可用性。

## 配置

- `providerName`：注册的子智能体名称（默认为 `claude-code`）。
- `executable`：可选的 `claude` 可执行文件路径覆盖。
- `model`：可选模型标识（通过 `--model` 传入）。
- `permissionMode`：CLI `--permission-mode` 参数（默认为 `dontAsk`）。
- `env`：传递给子进程的额外环境变量。
- `disposeGraceMs`：退出时的优雅停止超时时间（毫秒）。
