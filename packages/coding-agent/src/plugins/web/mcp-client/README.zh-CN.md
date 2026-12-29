# MCP 服务

以预设行的方式声明单个 stdio 或 HTTP/SSE MCP 服务；其工具随预设加入当前会话，并在预设卸载时断开连接。

## 核心能力

- **预设作用域挂载**：将单个 MCP 服务（`stdio` 或 HTTP/SSE）绑定到预设 fiber 生命周期，而不污染全局 `mcp.json`。
- **空行安全**：未设置 `serverName` 时保持惰性，避免环境默认挂载误创服务。

## 配置

- `serverName`：当前行的 MCP 服务唯一标识。
- `transport`：传输协议（`stdio` 或 HTTP/SSE）。
- `command`、`args`、`env`、`cwd`：`stdio` 模式的进程启动参数。
- `url`、`headers`：HTTP/SSE 模式的端点与请求头配置。
- `timeout`：请求超时设置。
- `enabled`：控制该服务行是否启用连接。
