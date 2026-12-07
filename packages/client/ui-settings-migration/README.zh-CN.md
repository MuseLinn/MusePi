# `@musepi/client-ui-settings-migration`

数据迁移设置页：导出归档提示词、从另一个安装导入。

## 这个包拥有什么

- `index.ts` —— Cordis 插件；注册设置页。
- `page.tsx` —— 页面本身。把归档提示词与恢复提示词复制到会话里就是整个流程：
  daemon 的 agent 有文件工具，所以打包与解包是「提示后执行」的一步，而不是一个
  看不见的后台任务。
- `locale/{zh-CN,en-US}.json` —— 插件列表里的显示名与说明。

## 为什么它是一个包

它是第一个**完全不需要宿主导入**的插件，所以它是依赖倒置策略的证明，而不是运气：

1. props 从宿主的 `SlotComponentProps`（22 个成员）收窄成它真正读的 `rpc` 一个字段；
2. 那个字段的类型 `RpcClient` 下沉到 `@musepi/client-core`，插件不再为拿一个类型而
   伸手进 `apps/desktop`；
3. 两件事做完后，它的导入清单只剩 `react` 和 `@musepi/client-core`。

## 它遵循的规则

**插件不得 import `apps/desktop`。** 当它需要宿主模块时，先看这个模块有几个消费者：
多于一个就移进共享包、插件依赖那个包；只有一个才吸收进插件。**纯类型的依赖也算**——
为了一个成员去拿整个宿主接口，就会把整个接口一起拖进来。

## 验证

`bun run --cwd=apps/desktop build:plugins` 的清单里列出
`packages/client/ui-settings-migration/index.ts`（43 个产物，是移动而不是新增），
且设置页能渲染、复制按钮可用。
