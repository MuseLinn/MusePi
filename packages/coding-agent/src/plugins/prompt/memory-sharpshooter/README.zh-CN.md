# Sharpshooter 记忆后端

宿主侧适配插件，在每个宿主进程启动时将 Sharpshooter 记忆引擎注册为后端提供者。

## 核心能力

- **宿主作用域提供者**（`musepi.scope: "host"`）：通过 `ctx.memory.registerBackendProvider` 注册 `sharpshooter`，使 `memory.status` 与设置页在无会话时也能解析记忆后端。
- **决策文件记忆**：维护经过摩擦门控并在后台整合的项目决策文件。

## 使用说明

本插件无独立配置项。启用后可在记忆设置中选择 `sharpshooter` 作为记忆后端。
