# 配置：声明、读取与持久化

Track A 插件的配置事实源是导出的 `Config`（Standard Schema）：校验、默认值与表单描述都在这一处。插件**不自己写配置文件**。

## 声明与读取

`config.ts` 写 schema，入口再导出，`apply` 的第二参拿到校验并填好默认值的配置：

```ts
// config.ts
import { z } from "@musepi/pi-coding-agent/plugin-config";

export const Config = z.object({
  threshold: z.number().min(0).max(1).default(0.5).describe("触发阈值"),
  model: z.enum(["base", "large"]).default("base").describe("模型档位"),
});
```

```ts
// index.ts
import type { PluginAPI } from "@musepi/pi-coding-agent";
import type { Config } from "./config";
export { Config } from "./config";

export function apply(ctx: PluginAPI, config: Config) {
  // config.threshold / config.model —— 唯一的配置读取面
}
```

`pi.config` / `ctx.config` 只存在于 Track B（`ExtensionAPI`）：`PluginAPI` 是 `Omit<ExtensionAPI, … | "config">`，没有这个成员。Track A 拿配置只有第二参一条路。

## 约束

- 插件不写宿主配置文件。那个文件属于用户，里面有别人的行、注释与表达式；不要去找、读、重写它，也不要从包目录向上猜位置。
- 未在 `Config` 声明过的键读不到。
- 取值与插件页表单、`extensions.setConfig` 写入共用同一条钳制链路：存储坏值回退 schema 默认，不抛错。
- 管理页表单由 `Config.toJsonSchema()` 生成到包内的 `config.json`（字段、默认、边界、枚举、描述），生成命令 `bun --cwd=packages/coding-agent run gen:plugin-config`。不要手改生成的表单 JSON，`verify-generated` 会拦下过期产物。
- 需要「运行时可变的状态」，用插件自己的存储（会话状态、自己的数据文件），不要伪装成配置。

## 写入口在宿主

插件改配置由用户在插件页操作，写入口在宿主手里。宿主写出后重载运行实例：进程级宿主包按有效配置批次重载，活动会话重挂载并重放 `session_start`；失败保留旧实例。字段用 `volatile(z.string())` 标成活引用时，写入原地更新而不重挂载，管理页标为 `restart: none`；普通字段在挂载时读取，管理页标为 `session`——改完要新会话才生效，写文档时如实说明。

## 旧写法：`musepi.config`

`musepi.config` 字段表（`boolean | number | string | select | path`，可带 `min/max/step`、`options`、`restart`）是遗留声明，供 Track B / 未迁移包回退，不是 Track A 的配置声明。新插件写 `Config`。

完整契约见 `docs/extensions-dev.md` §13。
