# DeepSeek Harness 子智能体

通过现有的 `task` 工具以 headless JSON 模式调用本地 DeepSeek Harness（`dsh`）CLI，且不放宽非交互式权限限制。

## 核心能力

- **子智能体提供者**（默认 `dsh`）：通过 `ctx.subagents.register` 注册，底层执行 `dsh --profile headless --json --approval-policy never`。
- **可执行文件探测**：注册 RPC 探测方法用于检测本地 `dsh` CLI 可用性。

## 配置

- `providerName`：注册的子智能体名称（默认为 `dsh`）。
- `executable`：可选的 `dsh` 可执行文件路径覆盖。
- `permissionMode`：可选的权限预设（通过 `--permission-mode` 传入）。
- `env`：传递给子进程的额外环境变量。
- `disposeGraceMs`：退出时的优雅停止超时时间（毫秒）。
