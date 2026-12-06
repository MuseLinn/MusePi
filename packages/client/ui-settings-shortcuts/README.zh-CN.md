# `@musepi/client-ui-settings-shortcuts`

键盘快捷键编辑器：重新绑定、冲突提示、重置。

## 这个包拥有什么

- `index.ts` —— Cordis 插件。注册它的设置页并声明要编译哪些表面。
- `page.tsx` —— 编辑器。每个动作一行，捕获下一次按键来重新绑定，冲突提示会点名已经占用该键的动作。
- `locale/{zh-CN,en-US}.json` —— 插件列表里显示的名称与说明。

## 为什么它是一个包

它原本是 `apps/desktop/src/plugins/` 下的一个目录。目录没法单独版本化、测试或复用，而且它的导入会伸回应用内部——所以插件没法先搬，必须先搬它依赖的东西：

1. `lib/shortcuts.ts`（平台相关的标签）→ `@musepi/client-ui-primitives`，平台改成**注入**而不是从 Electron 桥读取。
2. `lib/shortcut-registry.ts`（动作注册表与持久化覆盖）→ 同一个包，因为它有八个消费者，插件并不是它的正当归属。

两个模块进包之后，这个插件没有任何宿主相对导入，才能住到这里。

## 它遵循的规则

**插件不得 import `apps/desktop`。** 当某个入口需要宿主模块时，先问还有谁在用：答案多于一个消费者，模块就属于共享包、插件依赖它；答案确实只有这个插件，才吸收进插件。绝不让包反向伸手回 app。

## 验证

`bun run --cwd=apps/desktop build:plugins` 的清单里必须列出
`packages/client/ui-settings-shortcuts/index.ts`，且设置页要能渲染出每个快捷键，
标签按宿主平台正确显示。
