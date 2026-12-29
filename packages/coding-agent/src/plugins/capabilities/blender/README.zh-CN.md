# Blender

通过实时 Blender Lab MCP 或无头 CLI 将 MusePi 连接到 Blender，支持检查 `.blend` 场景、渲染预览图以及运行受控的 `bpy` 脚本。

## 核心能力

- **Agent 工具**（`blender`）：检查 `.blend` 文件、渲染视口/缩略图预览、查询 Blender 状态，以及执行受控的 `bpy` Python 脚本。
- **侧边栏面板**（`panel.tab.blender`）：交互式查看与预览 Blender 场景。
- **文件关联**：使用 `panel.tab.blender` 打开 `.blend` 文件。
- **内置技能**：`blender`。

## 配置

所有配置项均为可选：

- `blenderPath`：用于无头 CLI 执行的 `blender` 可执行文件路径。
- `mcpEndpoint`：运行中的 Blender Lab MCP 服务地址。
- `defaultRenderEngine`：预览时默认使用的渲染引擎。
