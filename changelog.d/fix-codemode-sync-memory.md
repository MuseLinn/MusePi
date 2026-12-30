---
category: 修复
---

- **代码模式、同步与记忆落盘更稳**：后台脚本使用独立沙箱会话，关闭代码模式会中止后台脚本，同步在远端冲突时不再先改本地，记忆整理会先写入主题文件再移出常驻列表，空闲复核不会丢掉进行中的新改动。
  - EN: Code Mode, sync, and memory writes are more durable: background scripts get isolated sandbox sessions, turning Code Mode off aborts background scripts, sync no longer mutates local stores before a remote conflict retry, memory tidy writes the topic file before dropping resident lessons, and an in-flight memory review re-runs when new changes arrive.
