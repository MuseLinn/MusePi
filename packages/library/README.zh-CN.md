# @musepi/library

MusePi 统一资料库的共享契约：规范化目录条目（应用、工作台产物、看板、文件、技能）、应用版本元数据，以及 `library.*` RPC 的参数/返回结构。

`src/types.ts` 是单一事实来源。运行时存储与 RPC 路由由 daemon 的资料库服务实现。
