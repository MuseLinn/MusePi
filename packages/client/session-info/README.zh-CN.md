# `@musepi/client-session-info`

会话信息卡的三个分区——插件、子代理、资源——各自是可独立启停的组件。

## 这个包拥有什么

- `index.ts` —— Cordis 插件。
- `plugins/`、`agents/`、`resources/` —— 每个分区一份，各有自己的 `entry.ts`。清单把它们
  列为 `components[]`，所以每个是独立的挂载单元：一个分区可以单独启停或重载，不影响其他。
- `resources/ui/` —— 资源读数的渲染与它的样式表。
- `locale/` —— 展示文案。

## 为什么它是一个包

其中两个分区渲染宿主的会话信息投影，而那个投影现在是 `@musepi/client-ui-slots` 里的
`SessionInfoSlotData`——属于契约，不是实现。在这个类型搬走之前，每个分区都要 import
桌面端的 slot host 才能命名它所渲染的数据，这正是把 29 个插件留在 app 里的那种耦合。

`resources/ui/resource-rows.ts` 留在这里：它是这个分区对自己收到的样本的渲染方式，
不是共享契约。

## 它遵循的规则

**插件不得 import `apps/desktop`**——纯类型也不行。跨槽位边界的数据形状属于槽位契约包；
插件因此依赖契约，而不是依赖恰好产出它的那个 app。

## 验证

`build:plugins` 编译三个组件入口，每个分区在卡里能独立启停，资源读数能渲染样本。
