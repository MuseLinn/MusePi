# musepi-memory-musemem

MusePi 宿主侧适配插件：把 MuseMem 汇总记忆后端注册为记忆提供者（`ctx.memory.registerBackendProvider`），并提供 `musemem.globalScope` 设置。

## 安装

在 MusePi 中从 npm 安装：

```sh
musepi plugin install musepi-memory-musemem
```

也可以把 `musepi plugin pack` 生成的 `.tgz` 拖进能力中心安装。

包声明对 `@musepi/pi-coding-agent` 同版本锁步的 peer 依赖，并导入宿主的 `memory-backend/musemem-backend` 模块，因此需要同一发布版本的 MusePi 宿主。

## 提供什么

- `memory.backend = "musemem"` 提供者：项目摘要加跨项目经验，不含结构化检索。
- `musemem.globalScope` 布尔设置：选中 MuseMem 后端时显示在记忆设置页。
