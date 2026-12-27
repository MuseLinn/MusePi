# ADR 0004: 输入卡收敛为单一 Composer + variant

- 状态：已实施。统一 `Composer` 入口持有草稿、附件 intake 与发送面；`HeroComposer` / `SessionComposer` 是入口内按 `mode` 选择的两个 skin，不再是两个独立挂载入口。
- 决策：欢迎页与会话页共用一个输入卡入口，`variant`（`hero` / `composer`）只决定皮肤与状态分支；席位仍是 `conversation.composer.bar`（single），其默认占据者是 `chat-view` 插件注册的 Composer 条目，其余插件只向 `conversation.input.*` 子席位与 `conversation.composer.dock` 贡献，不拥有卡本身。
- 状态所有权：ChatView 从会话 store 构建并传入 props 契约；草稿文本、carry 与附件 intake 由统一 Composer 入口持有，skin 只消费 `initialDraft` 并回报变更。草稿持久化必须尊重入口持有的 carry：会话无存盘草稿时采用 carry，否则欢迎页文本会在切换时被空存档覆盖。
- 共享编辑器实例（step 3）：`SharedComposerEditorHost` 在 `Composer` 内持有单一 detached `div.gui-ta-stack` portal 与单一 CodeMirror `EditorView`，切换 `hero ⇄ session` 时优先使用原子 `moveBefore`（不支持或未连接时回退 `insertBefore` + 同步恢复焦点）把同一节点迁入新 skin 的 hidden anchor 旁，不卸载重建编辑器，保留焦点、IME 组合态、选区、撤销栈以及 `.gui-composer-frame--pill > .gui-ta-stack` 直接子代选择器。
- 不变量：场景切换前后 `.gui-composer-host`、`.gui-composer-wrap`、`.gui-ta-stack` 与 `.cm-editor` 必须是同一 DOM 节点且各只有一个（`chat-view-composer-host.test.tsx`、`shared-composer-editor.test.tsx` 钉死）。不逐控件拆插件 entry；不再恢复双入口并行实现。
- 验证：`apps/desktop` 相关测试全绿、biome + tsgo 通过，隔离档案实机覆盖欢迎⇄会话切换、附件拖放与插件席位替换。
