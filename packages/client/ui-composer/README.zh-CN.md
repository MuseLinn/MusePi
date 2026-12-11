# `@musepi/client-ui-composer`

输入卡槽位契约：整个输入卡（`conversation.composer.bar`）及其周边位置（`conversation.input.*`、`conversation.composer.dock`）。`src/client/contract/slots.ts` 声明槽位；桌面宿主挂载贡献，Cordis 贡献按槽位 id 进入。由 `client-ui-conversation` 按 dsh 包粒度拆出（hero、chat 节点与 session-info 槽仍归该包）。
