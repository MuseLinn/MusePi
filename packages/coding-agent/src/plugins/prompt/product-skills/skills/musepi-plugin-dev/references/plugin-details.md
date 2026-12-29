# 插件详情页与本地化文案

插件页弹窗展示的标题、描述、概览文档、建议提示词、配置表单、上下文用量与底部元信息都来自包清单、Markdown 文档与静态资源，不是硬编码代码。

## 清单字段

`package.json` 的 `musepi` 块：

| 字段 | 用途 |
| --- | --- |
| `label` | 插件页标题 |
| `description` | 一句话说明它做什么、怎么用 |
| `icon` | 单个 emoji、`brand:<id>`（如 `claude-code`、`codex`、`android`、`blender`）、`lucide:<name>`，或包内的相对图标文件 |
| `suggestedPrompts` | 建议提示词字符串数组（详情页与连接器同款，点击填入输入框） |
| `fileViewers` | 文件关联数组：`{ extensions, label, panelSlot }`，关联文件树双击与右键「用 `{label}` 打开」 |
| `resources` | 资源卡：`disk` / `memory` / `setupMinutes` / `models` |
| `components` | 子组件声明（见 `components-and-compatibility.md`） |

`package.json` 顶层元信息字段（展示在详情页底部页脚）：

| 字段 | 用途 |
| --- | --- |
| `author` | 作者或团队名（字符串或 `{ name }`） |
| `license` | 许可证标识（如 `Apache-2.0`、`MIT`） |
| `homepage` | 项目主页链接 |
| `repository` | 仓库地址（支持 `{ url }`） |

## 概览文档（`README.md` / `README.zh-CN.md`）

插件根目录提供 `README.md`（中文界面优先读取 `README.zh-CN.md`），详情页「概览」标签会直接渲染为 Markdown：

- 保持精简（约 20–35 行），只写实测存在的工具、插槽、技能、文件关联与配置键。
- 推荐结构：标题 + 一句话简介、`## Key Capabilities` / `## 核心能力`、`## Configuration` / `## 配置` 或 `## Usage` / `## 使用说明`。
- 确认 `package.json` 的 `files` 字段包含 `"*.md"`（避免打包后丢失说明文档）。

## 技能、规则与工具说明

- `skills/<name>/SKILL.md` 的 YAML frontmatter `description` 会展示在概览与技能展开行中，同时参与 `StackedMeter` 的索引 token 与全文 token 统计，描述应简明准确、避免冗长堆砌。
- 运行时注册的工具与插槽描述同样直接呈现给用户和模型，只陈述真实行为与边界。

## 描述写什么

说明它做什么，以及**怎么用**——在界面上点哪里、触发词是什么，用界面上真实出现的标签。

把限制写进描述或配置项说明：会额外发起的模型请求、会读到或发送出去的数据、风险、关闭后哪些行为消失。用户是靠这段文字决定要不要开它的。

## 配置字段（`config.ts`）

配置表单由插件根目录 `config.ts` 导出的 `Config`（Standard Schema）派生，并通过 `bun run --cwd=packages/coding-agent gen:plugin-config` 生成同目录 `config.json` 侧车文件；不再在 `package.json` 手写平行的 `musepi.config` 字段表。

- **自动检测优先**：能从 `PATH`、环境变量或标准安装目录自动探测的可执行文件与默认值，优先在运行时自动检测，不要把裸空输入框作为首屏必填项。
- **合理使用元数据**：用 `pathField`（`kind: "executable" | "file" | "directory"`）、`secretField`、`fieldMeta`（`placeholder`、`presets`、`advanced`）替代裸 `z.string()`。
- **折叠高级覆盖项**：兜底二进制路径、调试端点等覆盖项标 `advanced: true`，默认收入「高级选项」`Disclosure` 折叠区，仅当用户需要覆写时展开。
- **字段说明**：用用户能判断的话——「超时多少秒后放弃」好过「timeout 参数」。

详细写法见 `configuration.md`。

## 本地化

`locale/<tag>.json` 提供各语言的 `label` / `description`。文件名就是语言标签（`zh-CN.json`、`en.json`）。

缺某个语言时按语言链回退；只翻译标题、不翻译描述会让详情页半本地化。新加语言就加一个文件，不需要改代码。

## 图标

单个 emoji 最快，适合内部插件；品牌/子智能体插件用 `brand:<id>`（接入 `@lobehub/icons` 与 `simple-icons`，自动跟随单色/彩色偏好）；工具类插件用 `lucide:<name>`，界面按同一套矢量图标集渲染。让插件自带图片时用包内相对路径（自动解析为 `file://`），避免外链——外链在离线环境里会变成空白方块。