# Cordis 插件（创造模式的默认机制）

Cordis 插件是 MusePi 的插件形态：它扩展宿主或会话的能力，用 `apply(ctx)` 消费服务、监听事件、注册模型工具。用户说「给我做个插件」时，默认就是这一种。

插件是**可安装的包**：`package.json` 声明清单，入口具名导出 `name` / `inject` / `provide` / `apply`。装到 `~/.musepi/plugins/node_modules/<name>`（项目级在项目插件根），由 `plugin_manager` 管理。改入口文件后 watcher 重载，不必重启 daemon。

## 查事实

1. `cordis_inspect`：省略 `provider + method` 返回只读 API 目录（`runtime` / `package` / `slots` / `tools`），两者都给即精确查询。挂 UI 时用 `{ provider: "slots", method: "catalog" }`，它给出每个座位的容量、作用域、注册选项、宿主注入的 props、声明者、替换风险与当前占据者；`{ input: { slot } }` 只看一个座位。
2. `plugin_manager` 的 `list_plugins` / `list_bundles`：看组合条目与状态。

全部只读：不调用业务方法、不修改运行时。写代码前先查真实契约，不要凭记忆写方法名。

## 交付

1. **最小可用版本**先装上。安装前不要做预览 HTML、mock 外壳、设计变体或截图脚本——装上的插件就是第一份预览。
2. `plugin_manager`：`list_bundles` → `install_bundle`（`target` 传包目录绝对路径）→ `set_bundle` 管组合；`list_plugins` → `set_plugin` 切换条目。`plugin_market` 用来查市场包的 `install.target`。`list_version_exemptions` / `set_version_exemption` 处理精确版本兼容豁免。
3. 读安装结果判断是否真的生效——看能力报告（runnable / partial / blocked）与插件详情，不看日志或进程列表。让用户在新会话里确认，并如实报告未验到的部分。
4. 装好之后再打磨视觉与文案。

非自动批准会话里安装/卸载会被拒绝，让用户在插件页完成。

## 代码契约

入口拿到的是宿主 `Context`（`PluginAPI` 是它的类型别名）。能力通过服务命名空间注册：

| 命名空间 | 注册什么 |
| --- | --- |
| `ctx.tools` | 模型可调用的工具 |
| `ctx.commands` | 斜杠命令、快捷键 |
| `ctx.settings` | 需要用户配置的字段 |
| `ctx.systemPrompt` | 系统提示词区块 |
| `ctx.slots` | 界面座位与 widget |
| `ctx.rpc` | 宿主 RPC 方法与 web 路由 |
| `ctx.subagents` / `ctx.memory` | 子代理与记忆后端提供者 |
| `ctx.ui` | 消息/思考渲染器、composer 形状、通知通道、主题 token、状态栏段 |

每个 `register` 返回 disposer；`ctx.effect(() => disposer)` 的清理在卸载时反向执行。插件上下文**没有**平铺的 `pi.register*`：那是 foreign 扩展经兼容层拿到的适配面，不会出现在插件里。

## 作用域

- 默认（会话）作用域：每个会话装载一次。工具、座位、提示词区块放这里。
- `musepi.scope: "host"`：进程启动时装一次。记忆后端、全局服务放这里。

把会话级能力放进 host 作用域，它会脱离会话生命周期，卸载时收不回来。

## 边界

- 插件与 agent 同权限运行（非沙箱）——破坏性操作走工具审批链。
- 没有额外上下文时，「创建插件」= 交付一个可安装的插件包。不要因为讨论到 Cordis 就认定请求是插件任务；只有当成果应作为插件交付时才用它。实现机制由你选择，不要让用户选择内部概念。
