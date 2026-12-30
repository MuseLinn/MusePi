---
name: musepi-plugin-dev
version: 3.0.0
description: 为 MusePi（TUI/CLI + 桌面 GUI）创建、修改或修复插件——交付可安装的 Cordis 插件包（具名导出 name/inject/provide/apply、ctx.* 注册能力），用 cordis_inspect 查真实契约、plugin_manager 安装启用。也覆盖 custom tools、hooks、slash commands、skills、agent 预设与插件市场。触发："创建插件/工具/命令/hook"、"给 musepi 加 X 支持"、修改插件加载机制、写 MCP 相关集成、升级插件到新版本。
---

# MusePi 插件开发

本文件是索引。细节在 `references/`，按需读，不要一次全读。

装载本技能**不授予**改动文件的权限。只有用户要求改动 MusePi 或其配置时才写插件、运行安装类动作或改预设；提问、设计、评审场景只做只读查询并报告结论。

成功装载本技能后，宿主会为当前会话按需激活创作工具环（`cordis_inspect`、`extensions_list`、`plugin_manager`、`plugin_market`），无需切换到专用模式。快捷创建场景下，用户消息只包含需求本身——不要把宿主操作说明当作用户要求，也不要要求用户补发已有上下文。

## 创建预设

1. 根据需求设计 `plugins`、`prompt`、`settings` 与可选的 `extends`。内置预设不可覆盖；新预设必须使用新的预设 id。
2. 用 `plugin_manager` 的 `save_preset` 提交完整定义（写盘前会校验结构、继承环与扩展存在性）。
3. 保存后用 `validate_preset` 按 id 自检；未通过时修正后重存并重新校验。
4. 用 `list_presets` 确认已落地，然后报告预设 id 与校验结果。

## 查事实的顺序

1. **运行时检视**（只读）：`cordis_inspect`——省略参数得到 API 目录（platform / provider / method），给 `provider` + `method` 取该条目的签名与输入契约（Service 方法、事件模式、座位目录、工具词表）；`plugin_manager` 的 `list_plugins` 看组合条目与状态。
2. **本技能的 references**：见下方路由表。
3. 两处都答不了时，明确说明哪一点未经验证。不要为了拿到工具去改预设或配置。

## 路由表

| 要做的事 | 读这个 |
| --- | --- |
| 写一个插件入口、选服务面命名空间、决定作用域 | `references/plugin-model.md` |
| 让插件被装载、安装、启用，或排查装载失败 | `references/loading.md` |
| 往界面里加座位或组件 | `references/ui-plugin.md` |
| 让模型也能操作插件的界面功能 | `references/user-actions.md` |
| 写插件页显示的标题、描述、配置表单与图标 | `references/plugin-details.md` |
| 画图标与详情图（光学尺寸、令牌、明暗两套） | `references/artwork.md` |
| 声明组件、处理兼容性预检与版本豁免 | `references/components-and-compatibility.md` |
| 注册进程级服务或记忆后端 | `references/host-plugins.md` |
| 读配置、或考虑要不要持久化自己的配置 | `references/configuration.md` |
| 接一个 MCP server | `references/mcp-connection.md` |
| 写或改 agent 预设（`save_preset` / `validate_preset`），判断放宿主还是预设 | `references/compositions.md` |
| 打包、发布、进市场 | `references/packaging.md` |
| 升级插件或 profile 到更新的 MusePi 版本 | `references/upgrading.md` |
| 查文档路径与代码位置 | `references/locate-docs.md` |
| 挑工具设计、写工具描述 | `references/tool-design.md` |
| 工程实践 | `references/practices.md` |
| 交付前的验收闭环与界面验收 | `references/verification.md` |

## 默认形态

用户说「创建插件」时，交付 **Cordis 插件包**：

- **入口**：具名导出 `name` / `inject` / `provide` / `apply`，能力通过 `ctx.*` 注册。
- **交付**：写成包放到工作区或 `~/.musepi/plugins/<name>/`，用 `plugin_manager` 安装启用；非自动批准会话里让用户从插件页完成。安装树在 `~/.musepi/plugins/node_modules/<name>`（项目级在项目插件根）。
- **预设**：agent 预设是同一类声明行，用 `list_presets` / `save_preset` / `validate_preset` 写入与自检，细节见 `references/compositions.md`。
- **迭代**：改入口文件后 watcher 会重载，不必重启 daemon；改发现/加载机制本身才需要重启。

## 交付顺序

按 `references/verification.md` 的五步走，不要跳：

1. 先做**最小可用版本**并安装。安装前不要做预览 HTML、mock 外壳、设计变体、截图脚本——装上的插件就是第一份预览。
2. 读安装结果判断是否真的生效（能力报告与插件详情），不靠日志或进程列表推断。
3. 让用户在新会话里确认；能驱动界面的就自己验。
4. 装好之后再打磨视觉（`references/artwork.md`）。
5. 如实报告未验到的部分。槽位没挂上的组件显示 partial，不会静默消失。

## 硬约束

- **类型**：从 `@musepi/pi-coding-agent` 导入 `PluginAPI` / `CustomToolAPI`；不要用 `any` 绕过
- **ESM**：无 `require`；`verbatimModuleSyntax` 下类型导入用 `import type`
- **错误**：工具执行抛错会被包装成工具错误——message 要能让人看懂
- **权限**：插件与 agent 同权限（非沙箱）——破坏性操作走工具审批链
- **测试**：逻辑抽纯函数可单测；端到端用真实会话跑一次工具调用验证
