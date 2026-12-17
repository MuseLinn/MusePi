# @musepi/library

MusePi 统一资料库的共享契约与运行时原语：归一化的目录条目（应用、工作台产物、看板、文件、技能）、应用版本元数据，以及 `library.*` RPC 的参数/结果类型。

- `src/types.ts` —— 类型、分类词表与 `libraryCategoryOf` 的唯一来源，浏览器安全。
- `src/files.ts` —— 文件扩展名 / MIME 辅助、文本预览分类与内联预览字节上限；分类委托 `libraryCategoryOf`，浏览器安全。
- `src/store.ts`（`@musepi/library/store`）—— `<agentDir>/library/apps/<appId>/` 下的应用持久化（`app.json` 元数据 + `revs/<rev>.json` 文档）、版本裁剪与钉选、原子写以及按来源+owner 查找。仅 Node/Bun 可用，无进程缓存。

RPC 路由由 daemon 的 `LibraryService` 实现。
