# `@musepi/client-ui-brand`

品牌表面作为插件贡献：点阵欢迎页背景。

## 这个包拥有什么

- `index.ts` —— Cordis 插件。它向 `conversation.hero.frame` 座位注册一个贡献，并声明自己要编译哪些表面。
- `hero-frame.tsx` —— 座位占用者。它绘制背景并原样渲染宿主的 children，所以这个贡献不额外加盒子，hero 保留自己的 flex 布局。丢掉 `children` 会让整个欢迎页空白。
- `welcome-backdrop.tsx` —— 背景本身：点阵标记，加上设置切换时重绘它的偏好读取与变更订阅。

## 背景为什么在这里

它原本在 `apps/desktop/src/lib/`。一个 import app 内部代码的插件离不开 app：它无法被单独版本化、测试，也无法被别的宿主复用。这个模块只 import `@musepi/client-core` 与 React，所以它跟着拥有它的插件一起走。

这就是把插件从 `apps/desktop/src/plugins/` 提升出来的规则——**吸收它需要的宿主模块，或先把它们移到共享包；绝不允许包反向 import `apps/desktop`**。

## 座位

| Slot | 占用者 | 契约 |
| --- | --- | --- |
| `conversation.hero.frame` | 一个（hoc 包裹） | 拥有 hero 内容背后的图层；必须渲染 `children` |

## 回退

禁用这个插件，或编译失败，都会保留宿主自己的欢迎页背景，所以欢迎页永远不会丢失背景。

## 验证

插件构建通过 `package.json` 里的 `musepi` 块发现这个包——与 app 内树内插件用的是同一套声明。`bun run --cwd=apps/desktop build:plugins` 必须列出它的产物，欢迎页必须画出点阵。
