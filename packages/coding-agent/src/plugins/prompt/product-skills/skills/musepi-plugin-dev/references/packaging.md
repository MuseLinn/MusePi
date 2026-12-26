# 打包与分发

## 打包

`musepi plugin pack [path] [-o dir] [--json]` 生成可分发的 `.tgz`。

它要求包有 `name`、`version` 和 `musepi` 清单，检查声明的入口存在，然后调用 `bun pm pack`。不访问 registry，也不执行 publish。

`bun pm pack` 会把 `workspace:*` 依赖解析成具体版本，因此本地 workspace 包打出来的 tarball 是可安装的。

包体积只应有源码与构建产物：编译器的增量状态放在 `node_modules/.cache/`，不要落进 `lib/`。

## 公开发布

要让别人按包名安装，走包 registry 的发布流程（版本、依赖与 `engines` 由包管理器校验）：

- 建议在 GitHub Actions 配置 **npm OIDC Trusted Publishing**，用 `npm publish --provenance --access public` 发布，无需长期 token。
- `package.json` 的 `keywords` 建议包含 `musepi-plugin`，GitHub 仓库建议添加 topic `musepi-plugin` 以便索引发现。
- `plugin pack` 只打包——**不要把「打包成功」报告成「已发布」**。

## 进市场与官方收录

目前**没有自动提交到中心官方商店的表单**；发现路径分为两类：

1. **市场 catalog**：仓库根放 `.omp-plugin/marketplace.json`（Claude Code 兼容用 `.claude-plugin/marketplace.json`），`plugins[]` 每项写 `name` / `description` / `version` / `source`（相对路径、npm 包名或 git 地址）。
2. **`musepi-plugin-index` 索引**（详见仓库 `docs/marketplace.md`）：
   - 官方命名：`@musepi/plugin-<name>`（`official` 状态只认 `@musepi/` scope，不认作者自述）。
   - 社区命名：`musepi-plugin-<name>` 或 `@author/musepi-plugin-<name>`。
   - 索引不含自由安装命令：npm 条目固定解析为 `name@exactVersion`，Git 条目固定解析为 `git+<url>.git#<commit>`（可选 `&path:/<subdir>`）。
   - `musepi-plugin` npm keyword 与 GitHub topic 仅作为候选发现信号，不会自动变成官方认证。

## 分发来源与更新

用户执行 `/marketplace add <owner/repo>`（或桌面端能力中心 → 市场添加来源）后即可发现与安装。

未进市场的包也可直接安装：
- `musepi plugin install <npm-pkg>`（推荐，支持后续按 registry 检查更新与一键升级）
- `musepi plugin install github:<owner>/<repo>[#ref]`（支持按远端 commit 检查更新；注意若与 npm 同名，仍以 Git 仓库为准，不会混查 npm）
- `musepi plugin install <https://.../*.tgz>`
- `musepi plugin install <local-dir>`：MusePi ≥ 0.8.5 为**复制**安装（含原子替换）；开发热重载请使用 `musepi plugin link <local-dir>`。

## 自检

安装完成后看能力报告（runnable / partial / blocked）与插件详情。槽位没有挂载点的组件显示为 partial，不会静默消失。

发布结果以 registry 与 catalog 的实际内容为准，不要把本地路径或未发布的 tarball 报告为已发布。