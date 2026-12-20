# `@musepi/client-ui-theme`

渲染侧主题包：滚动条皮肤目录、它的 CSS 配方，以及外观设置卡。

## 这个包拥有什么

- `index.ts` —— Cordis 插件；注册外观卡。
- `skins.ts` —— 滚动条皮肤目录，以及浮层读取的注册表。它是宿主模块契约的
  `scrollbar-skins` 条目，所以编译器会把插件的导入解析到**这一个**实例，而不是打包一份副本。
- `skins.css` —— 皮肤配方。app 外壳会 import 这份样式表，所以在包内加一个皮肤不需要
  第二条注册路径就能到浮层。
- `settings.tsx` —— 外观卡。
- `skills/theme/` —— 内置 `theme` 技能（`SKILL.md` + 独立校验脚本 `scripts/validate-theme.ts`）。
- `commands/theme.md` —— 由 `musepi-plugins` provider 自动发现的 `/theme` 斜杠指令。
- `locale/{zh-CN,en-US}.json` —— 插件列表里的显示名与说明。

## 为什么它是一个包

`skins.ts` 是共享的可变状态：外观选择器写入目录，每个滚动浮层读取它。两份副本就是两个
目录——在设置里选了皮肤，浮层却永远不应用。这就是它进入宿主契约的原因，也是这个包（而
不是 app）应该拥有它的原因。

`skins.css` 跟着它走，原因和组件自带模块一样：配方与目录是同一个功能，把它们分到一个包
边界的两侧，正是「皮肤列出来了却没有样式」的来路。

## 它遵循的规则

**插件不得 import `apps/desktop`。** 身份必须共享的模块进 `EXTENSION_HOST_MODULES`；
拥有它的包负责发布它，而契约条目使用裸包名（`@musepi/client-ui-theme/skins`）而不是
app 相对路径。

## 验证

`bun run --cwd=apps/desktop build:plugins` 的清单里列出 `packages/client/ui-theme/index.ts`
（43 个产物），外观卡能渲染皮肤选择器，选中一个皮肤会通过那一个共享注册表到达浮层。
