# `@musepi/client-ui-seasonal-touches`

季节氛围皮肤：交互式飘雪、春樱、夏萤与秋枫。

## 这个包拥有什么

- `index.ts` —— Cordis 插件。把季节设置卡注册进 `settings.item.appearance.seasonal`。
- `settings.tsx` —— 那张卡：一个启用开关，开启时再加季节选择。
- `locale/{zh-CN,en-US}.json` —— 插件列表里显示的名称与说明。

## 行为本身在哪里

不在这里。状态、季节解析与订阅在 `@musepi/client-ui-primitives` 的
`seasonalTouches` 里，因为这个模块有五个消费者——包括输入卡框与预览——
共享模块不属于某一个插件。本包只贡献那张设置卡，其余都依赖那个包。

## 为什么它是一个包

它原本是 `apps/desktop/src/plugins/` 下的一个目录。搬出来之前必须先把
`lib/seasonal-touches.ts` 移进 primitives 包：插件还在从 app 里导入它，
插件就离不开。

## 它遵循的规则

**插件不得 import `apps/desktop`。** 当插件需要宿主模块时，先看这个模块有几个
消费者——多于一个就移进共享包，插件依赖那个包。

## 验证

`bun run --cwd=apps/desktop build:plugins` 的清单里必须列出
`packages/client/ui-seasonal-touches/index.ts`，且设置开启时输入卡要显示当季装饰。
