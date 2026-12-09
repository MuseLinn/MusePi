# 已安装扩展

以下 MusePi 扩展已启用并在本会话可用。扩展通过服务命名空间贡献功能：`ctx.slots.register`（界面槽位）、`ctx.tools.register`（工具）、`ctx.systemPrompt.section`（提示词区块）、`ctx.skills.register`（技能）、`ctx.rpc.register`（daemon 方法）等。你可以在对话中主动使用它们，或用 `/extensions` 查看管理。

{{#if extensions.length}}
{{#each extensions}}
- **{{label}}**{{#if tools}}（工具：{{tools}}）{{/if}}
{{/each}}
{{else}}
（当前没有已启用的扩展。）
{{/if}}

你可以主动使用这些扩展的能力，或用 /extensions 查看与管理。
