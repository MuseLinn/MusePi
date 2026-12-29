# 插件模型：入口、服务面与作用域

一个 MusePi 插件是一个 **Cordis 插件包**：`package.json` 声明清单，入口模块具名导出三件套。

## 入口形状

```ts
import type { PluginAPI } from "@musepi/pi-coding-agent";

export const name = "my-plugin";
export const inject = [] as const;   // 依赖的宿主服务名；不满足则不装载
export const provide = [] as const;  // apply 返回值里暴露给其他插件的键

export async function apply(ctx: PluginAPI, config?: Record<string, unknown>): Promise<void> {
	ctx.on("tool_call", async event => {
		if (event.toolName === "bash" && /rm -rf/.test(event.input.command ?? "")) {
			return { block: true, reason: "Blocked by plugin policy" };
		}
	});
	ctx.effect(() => clearInterval(timer), "my-plugin:timer");
}
```

不要写 `export default function (pi) { pi.register…() }`——那是其他 agent 的扩展格式，不属于本宿主。

## 服务面

`PluginAPI` 按命名空间暴露注册点。登记归属于插件 fiber：卸载或重载时记录随 fiber 消失；需要提前撤销的接口返回 disposer（`ctx.subagents.register`、`ctx.search.register`、`ctx.compaction.*`、`ctx.slots.inject`），交给 `ctx.effect` 就随插件回收。

| 命名空间 | 注册什么 |
| --- | --- |
| `ctx.tools` | 模型可调用的工具（`register`）、工具视图（`registerView`） |
| `ctx.commands` | 斜杠命令、快捷键 |
| `ctx.settings` | 需要用户配置的字段 |
| `ctx.systemPrompt` | 系统提示词区块 |
| `ctx.slots` | 界面座位与 widget |
| `ctx.rpc` | 宿主 RPC 方法与 web 路由 |
| `ctx.subagents` / `ctx.memory` / `ctx.credentials` | 子代理、记忆后端、本插件的密钥槽 |
| `ctx.magicKeywords` | 触发词 |
| `ctx.skins` | 滚动条皮肤 |
| `ctx.ui` | 消息/思考渲染器、composer 形状、通知通道、主题 token、GUI 主题注册（`ctx.ui.theme(...)`）、状态栏段 |
| `ctx.session` / `ctx.agent` | 会话作用域监听；模型、思考档、服务档、会话名 |
| `ctx.files` / `ctx.services` / `ctx.modes` / `ctx.designSystems` / `ctx.mediaProviders` | 文件回退、后台服务、模式、设计系统、媒体提供者 |

平铺 `pi.*` 只存在于 foreign 扩展（Pi/omp/Claude Code/Codex）的兼容适配面；MusePi 插件里没有它。

纯声明式资源无需写入口代码：主题包可在清单 `musepi.themes`（或兼容 Antigravity 的 `plugin.json` + `themes/*.json`）声明零 JS 的 JSONC 主题与壁纸；插件包内嵌的 `skills/<name>/SKILL.md` 与 `commands/<name>.md` 由 `musepi-plugins` provider 自动发现，启停随插件生命周期联动，不必拷到用户目录。

## 作用域

| `musepi.scope` | 装载时机 | 放什么 |
| --- | --- | --- |
| 缺省（`session`） | 每个会话 | 会话工具、提示词区块、界面座位 |
| `"host"` | 宿主进程启动一次（daemon 监听前、首个会话前） | 进程级注册：记忆后端 provider、全局服务 |

会话装载会跳过 `host` 作用域包，避免同一注册被每个会话重复执行。

## 包身份与配置

插件根目录 `config.ts` 用 `@musepi/pi-coding-agent/plugin-config` 导出 `Config`（Standard Schema），入口再导出 `export { Config } from "./config"`，并由 `bun run --cwd=packages/coding-agent gen:plugin-config` 生成同目录 `config.json` 侧车文件。`apply` 的第二个参数与 `ctx.config` 共用同一条校验和钳制链路：存储坏值回退声明默认，未声明键读不到；标了 `volatile(...)` 的字段在写入时原地更新，无需重挂载插件。详情与 UI 辅助函数（`pathField` / `secretField` / `fieldMeta`）见 `configuration.md`。

解析路径时区分两个目录：`ctx.cwd` 是**装载根**（插件被装载时的目录，`apply` 阶段唯一可用的那个）；`ctx.workingDirectory.get()` 是**当前会话的工作目录**，与 dsh 的 `ctx.workingDirectory` 同名同义。会话可以记录与装载根不同的目录，所以拼接与会话相关的相对路径（技能根、钩子配置、产物路径）要用后者；在 `apply` 阶段还没有会话，它回退到部署默认目录。`ensure()` 是同一目录的校验版本，目录已消失时同样回退。

需要跨插件服务时：入口声明 `provide: ["foo"]`，`apply` 返回 `{ foo: service }`；消费方 `inject: ["foo"]` 后用 `ctx.get("foo")`。