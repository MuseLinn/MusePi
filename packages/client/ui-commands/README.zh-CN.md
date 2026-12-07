# `@musepi/client-ui-commands`

斜杠命令目录：所有 `/` 命令与技能，按类别分组。

## 这个包拥有什么

- `index.ts` —— Cordis 插件；注册设置页。
- `page.tsx` —— 目录页。通过 `rpc` 读 daemon 的内置注册表与技能列表，分组并提供搜索框。
- `locale/{zh-CN,en-US}.json` —— 插件列表里的显示名与说明。

## 为什么它是一个包

它的导入清单只有 `react` 和 `@musepi/client-core`，没有一样来自 `apps/desktop`。
收窄 props 之前并非如此：这个页面为了拿一个字段 `rpc` 而接收宿主的
`SlotComponentProps`（22 个成员），而那个字段的类型住在 app 里。收窄 props 并把
`RpcClient` 下沉进 `client-core` 之后，插件留在 app 里的最后一个理由也消失了。

## 它遵循的规则

**插件不得 import `apps/desktop`。** 纯类型的导入也算：为了一个成员去拿整个宿主接口，
就会把整个接口一起拖进来——这正是 29 个插件留在 app 树里的原因。

## 验证

`bun run --cwd=apps/desktop build:plugins` 的清单里列出
`packages/client/ui-commands/index.ts`（43 个产物，是移动而不是新增），
且页面能渲染分类与搜索。
