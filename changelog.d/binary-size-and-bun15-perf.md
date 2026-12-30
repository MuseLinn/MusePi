---
category: 改进
---

- **二进制瘦身、启动提速与 Bun 1.5 原生能力升级**：通过打破 UI 原语循环引用将内置工具视图包缩小 30.5%，并启用安全 CLI 裁剪、完整压缩与 ESM 零深度字节码，Windows 独立可执行文件体积下降 18.4%、冷启动与冒烟测试提速 4 倍以上；同时以 Bun 1.5 原生 diff、YAML 解析、ANSI 清理、流式模型下载与孤儿进程防泄漏替代外部依赖。
  - EN: Smaller binaries, faster startup, and Bun 1.5 native upgrades: breaking a UI-primitives barrel cycle cut the bundled tool-views bundle by 30.5%, and enabling safe CLI trim, full minification, and ESM depth-0 bytecode reduced the Windows standalone executable by 18.4% with over 4x faster startup and smoke times; diffing, YAML config I/O, ANSI stripping, streaming model downloads, and orphan-safe worker spawning now use native Bun 1.5 primitives.
