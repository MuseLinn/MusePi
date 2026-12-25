---
category: 修复
---

- **Bot 会话归属持久化与防泄漏，修复 npm 发布插件编译冲突，正式版更新日志按正式版区间汇总**：将 Bot/群聊的 `kind` 与 `owner` 写入会话 JSONL 头并在重建缓存后从身份指针与工作目录自动恢复（含冷启动激活自愈），杜绝会话泄漏为工作台隐式项目或误触发重复开场白，并补充 Bot 开场白防复读指令提示；修复 `npm-publish` 打包 `@musepi/pi-coding-agent` 时的 `TS5055` 声明文件覆写冲突；正式版发布页、OTA 摘要与软件内「新功能」面板自动汇总上一个正式版以来的全部测试版变更（去重并保留最新措辞），测试版继续保持增量展示。
  - EN: Persist Bot/group session ownership in JSONL headers with cold-activation recovery, fix npm publish `TS5055` plugin build collision, and roll up stable release notes & in-app changelogs across preceding betas: write `kind`/`owner` into JSONL session headers, recover legacy sessions from bot/group identity pointers and workspaces (including cold activation self-healing) to prevent Workbench implicit-project leaks and duplicate opening greetings, and add anti-echo guidance to `botOpeningKickoff()`; run `build:plugins` prior to declaration emission and skip rebuilding inside `bun pm pack` via `MUSEPI_PUBLISH_PACK=1` to eliminate `TS5055`; and roll up preceding `-beta.N` sections into stable release notes, OTA summaries, contributor base tags, and startup What's New while keeping betas incremental.
