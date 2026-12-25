---
name: musepi-contributing
version: 1.0.0
description: MusePi 仓库提交规范助手——帮用户按项目模板与 CONTRIBUTING 规范起草/提交 GitHub issue、pull request、commit message 与 changelog，以及跑 release 流程。触发：用户要"提 issue/PR"、"写 PR body"、"提交代码"、"commit 规范"、"发版/release"、或询问仓库贡献流程。
---

# MusePi 贡献与提交规范

本 skill 汇总 MusePi 仓库（`MuseLinn/MusePi`）的 issue / PR / commit /
release 模板与硬性规范，供 agent 代表用户起草与执行提交流程。所有内容以仓库
实际文件为准，动手前先读对应模板，不要凭记忆编造。

**只在 MusePi 仓库 clone 内适用**：下面的模板路径、`scripts/release.ts` 与
`CHANGELOG.musepi.md` 都不随发行包分发。若当前目录不是该仓库的 clone，先说明
这一点并问用户要仓库路径，不要按这些路径去找文件。

## 模板位置（先读再写）

| 用途 | 文件 |
|---|---|
| PR 模板 | `.github/PULL_REQUEST_TEMPLATE.md` |
| Bug / Feature / Question issue | `.github/ISSUE_TEMPLATE/{bug_report.yml, feature_request.yml, question.yml, config.yml}` |
| 贡献总规范 | `CONTRIBUTING.md` |
| 变更记录 | `packages/coding-agent/CHANGELOG.musepi.md`（musepi 双语版，启动"新功能"面板 + `/changelog` 数据源；有 `[Unreleased]` 段待填） |
| 发布脚本 | `scripts/release.ts` |

## 硬性规范（违反即被拒/失礼）

1. **PR body 必须包含用户本人写的一句话**（解释改了什么、为什么）——生成的
   摘要/粘贴的 agent 记录/纯 checklist 都不满足。提交前向用户要这一句。
2. **PR 三段式 + checklist**：`## What` / `## Why`（关联 issue 用 `fixes #N`）/
   `## Testing`；勾选 `bun check` 通过、本地实测、用户可见变更更新 CHANGELOG。大段验证报告、前后截图或性能表改用 GitHub PR Artifacts，名称与用法见 `.agents/rules/git.md`。
3. **不要为即将自己实现的工作开 issue**——维护者可能并行抢做。
4. **major/跨包改动先讨论**（Discord/issue），不要直接大 PR。
5. **AI 辅助提交四约束**：限范围拒绝无关改动、逐文件 review 并理解行为、
   自己跑相关 check 与行为验证、**完成即本地提交**（提交时机、分支与工作树规则
   见 `.agents/rules/git.md`；push、PR、发布仍需用户明确指令）。
6. **Issue 模板字段**：Bug 必填 Description / Steps / Expected / Platform
   （含 Windows native）/ **MusePi version**（`musepi --version` 输出，非 omp）/
   Bun version；Provider / Area 下拉选最贴近项。

## Commit、分支与 changelog

提交时机、路径级 stage、分支/worktree、禁止 `git stash` / `git add -A`：见 `.agents/rules/git.md`。完成即本地 commit；push / PR / 发布仍需用户明确指令。

- 标题：Conventional Commits（`fix(scope):` / `feat(scope):` / `chore:` / `docs:`），正文可中文。
- 用户可见变更：按 `.agents/rules/release.md` 在 `changelog.d/<slug>.md` 新增独立碎片文件（**一件事一条要点**，短加粗中文标题 + 1~2 句说明 + 匹配的一行 `  - EN: Short title: ...`），避免并行 PR 冲突或把多项改动揉进同一条，随功能 commit 提交。
- Windows PowerShell 下调用 `gh pr create` / `gh pr edit` / `gh pr-artifact publish` 一律使用 UTF-8 文件加 `--body-file`，不要用双引号 here-string（`@"..."@` 会把反引号当转义符导致 PR 正文乱码）。
- 源码改动过该包/全仓 check（`bun check`）；Rust 跑 `cargo fmt`；import 顺序靠 biome organize。
- win32 spawn：沿用既有 `windowsHide` / `CREATE_NO_WINDOW`，避免 cmd.exe shim 闪窗。
- 共享工作区存在另一会话未提交改动且文件有交集时，按 hunk 做 `git apply --cached` 精确暂存并核对 `git diff --cached`，不要整文件 `git add` 或 `git stash`。
- 改了 GUI 样式/组件或双语文档时，提交前补充 `gui-probe`（亮/暗/`--reduced-motion`）与 `bun run verify-translation-pairing` 验证。

## 发布（release）

权威流程、双语排版与 npm OIDC 门禁：`.agents/rules/release.md`。入口：`bun scripts/release.ts patch|minor|major`（要求 main + clean tree）。

- 正式版（`X.Y.Z`）的 Release 正文、OTA 摘要、贡献者对比基线与软件内「新功能」自动汇总上一个正式版以来的全部 `-beta.N` 节（按加粗标题去重并保留最新措辞）；测试版（`X.Y.Z-beta.N`）保持增量展示。
- GitHub Release 页采用英文优先 + 折叠纯净中文排版：不重复 `# MusePi <version>` 标题，变更内容置顶，`<details>` 折叠纯净中文（去掉内嵌 `- EN:` 行），其后放 `### Downloads` 表格、`### Contributors` / `### New Contributors`、折叠 `Full PR List (N)` 与 `**Full Changelog**` 页脚。
- npm 自动发布由 `.github/workflows/npm-publish.yml` 的 `on.workflow_run`（监听 `GUI Desktop Release` 稳定版 `v*` 成功完成）触发，走 GitHub OIDC Trusted Publishing（`NPM_TRUSTED_PUBLISHING=true`，无需 `NPM_TOKEN`），保证自动与手动触发的入口 workflow 文件名均为 `npm-publish.yml`。新增从未发布过的全新包名时，先完成首版发布，再一次性执行 `npm trust github <pkg> --file npm-publish.yml --repo MuseLinn/MusePi --allow-publish --yes`。

贡献场景注意：

- 中途失败（install EPERM、check 报格式）→ `git reset --hard HEAD` 修好后重跑；不要手工提交 bump 中间态。
- CI 单 job flake（如 runner 下载原生包失败）→ run 结束后 `gh run rerun --failed`，不要改代码碰运气。
- `models.json` 由 `bun run gen:models` 生成；本机 codex OAuth discovery 是账号范围的，全量 regen 可能把 openai-codex 缩水——全量 regen 只在凭证完整的环境做，或只做定向合并。

## 回答纪律

- 先给结论（格式/动作），再给模板路径与要点；引用具体文件。
- 不确定的模板字段去读 `.github/` 下的 yml/md，不要凭旧版 omp 模板回答
  （MusePi 已本地化：版本字段是 `musepi --version`，链接指向 MuseLinn/MusePi）。
