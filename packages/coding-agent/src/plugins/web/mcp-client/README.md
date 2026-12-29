# MCP Servers

Declares an MCP server as a preset row over stdio or HTTP/SSE; its tools join the active session and disconnect when the preset unloads.

## Key Capabilities

- **Preset-Scoped MCP Mounting**: binds one MCP server (`stdio` or HTTP/SSE) to the preset fiber lifecycle instead of widening global `mcp.json`.
- **Safe Empty Row**: remains inert when `serverName` is unset so ambient mounts cannot invent servers.

## Configuration

- `serverName`: unique MCP server identifier for this row.
- `transport`: transport protocol (`stdio` or HTTP/SSE).
- `command`, `args`, `env`, `cwd`: process launch options for `stdio` transport.
- `url`, `headers`: endpoint options for HTTP/SSE transport.
- `timeout`: request timeout setting.
- `enabled`: toggle whether this server row connects.
