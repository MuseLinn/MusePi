# `@musepi/client-ui-settings-form`

按 schema 驱动的设置表单与它的控件，每个设置页共用。

## 这个包拥有什么

- `schema.tsx` —— `SchemaTabSection`：为若干标签页取设置 schema、渲染、写回。设置页 import 的就是它。
- `SchemaSettings.tsx` —— 表单本身：每条 schema 一行，从开关到有序列表编辑器。
- `LadderSlider.tsx`、`RollingNumber.tsx`、`ValueLists.tsx` —— 控件。
- `LadderSliderBase.tsx` —— **思考档位**滑块，与设置用的梯级滑块是两个不同组件。两个都导出，名字说明各自是谁
  （`ThinkingLadderSlider` / `SettingsLadderSlider`），因为它们曾经都叫 `LadderSlider`，而页面选错过。
- `thinking-selector-shared.ts` —— 档位表与它的标签。
- `dnd-axis.ts`、`ordered-options.ts`、`settings-events.ts`、`approval-rule-sample.ts` —— 表单与外壳都会调用的小工具。

## 为什么它是一个包

十个文件、约 1,700 行、一个功能：渲染设置 schema。九个插件页 import `SchemaTabSection`，
树里没有一处是桌面端业务逻辑——它是通用的表单渲染。

决定性的细节是 `settings-events.ts`。它是一个**模块级事件总线**：页面写一项设置，外壳要听到。
两份副本就是两条总线，插件页的写入永远到不了外壳的监听者。这使它属于共享身份而不是工具函数，
整个表单跟着它走。

`thinking-selector-shared.ts` 用另一种方式证明了同一条规则：当 app 副本与包副本同时存在时，
桌面端选择器把一份定义的类型传进另一份定义类型的控件，TypeScript 直接拒绝。一份定义，一个类型。

## 它遵循的规则

**插件不得 import `apps/desktop`。** 当多个插件需要同一张表单时，表单就是一个包。dsh 用声明式
的 share（`PropsRuntime` + `PropsRenderSlots`）组合等价 props，而不是把宿主整个接口交给页面；
这里的包边界给出同样的保证——页面依赖表单，而不是依赖渲染它的 app。

## 验证

`apps/desktop` 与本包类型检查均为零错误；`build:plugins` 43 个产物；`plugin-locale-coverage` +
`ui-seat-contracts` 6/6。每个设置页能渲染它的行，写入能到达外壳（共享总线），两个梯级滑块是
不同的导出，页面不会因为同名而选错。
