---
layout: default
title: GitHub Actions Runner
status: living
lang: zh-CN
summary: 在 GitHub Issue 与 PR 中运行 @musepi——接入步骤、正式版策略、权限与额度隔离、可选 OIDC GitHub App 代理。
scope:
  - packages/coding-agent/src/github
  - packages/coding-agent/src/commands/github.ts
  - .github/workflows/musepi.yml
  - docs/github-runner.md
---

# GitHub Actions Runner

[English](github-runner.md) | 中文

`musepi github` 让 MusePi 在 GitHub Actions 中响应授权用户的 `@musepi` / `/musepi` 评论或手动派发任务。实现位于 `packages/coding-agent/src/github/` 与 `packages/coding-agent/src/commands/github.ts`。

## 任意仓库快速接入

1. 生成 `.github/workflows/musepi.yml`：

   ```bash
   # 交互向导（TTY 环境，回车接受默认值）
   musepi github install

   # 非交互 / CI / 会话内自动执行
   musepi github install --model opencode-go/muse-ember-1.1 --yes
   ```

   也可以直接在 MusePi 内通过 `/github install`、`/github status`、`/github pr <number>`，或在桌面端 **项目设置 → GitHub @musepi Runner**（支持通过 stdin 调 `gh secret set` 同步 Secret，以及在受保护分支上自动创建接入 PR），或在 **PR 看板**（`@musepi` 筛选、快捷派发芯片与一键检出到本地 Worktree 接力）完成配置与协作。

   交互与非交互 `musepi github install` 现已统一默认启用托管 **MusePiBot** OIDC broker（含 `id-token: write`）；仅在显式传 `--use-github-token` 或 `--token-url none` 时切换为内置 `GITHUB_TOKEN`。

   默认模板会从 `https://github.com/MuseLinn/MusePi/releases/latest/download/` 下载最新**正式版**单文件二进制 `musepi-linux-x64`，并在运行前用 `SHA256SUMS.txt` 做 SHA-256 校验。仅在明确希望通过 Bun/npm 运行时才传 `--cli-command "bunx @musepi/pi-coding-agent"`。

2. 在目标仓库的 **Settings → Secrets and variables → Actions** 中填入对应模型供应商的 API Key（例如 `OPENCODE_API_KEY`、`ANTHROPIC_API_KEY`、`OPENAI_API_KEY`）。

3. 将 `.github/workflows/musepi.yml` 提交到默认分支。之后授权用户在 Issue 或 PR 下评论 `@musepi <任务>` 即可触发。

## 版本通道策略

- 常规评论触发始终跟随 `/releases/latest/`，GitHub 会自动跳过 `prerelease`（不会拉取 `beta` 预发布版）。
- 手动验证预发布 CLI 时，可在 `workflow_dispatch` 中填写可选的 `tag` 参数（会先做严格 semver 正则校验 `^v[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.-]+)?$`），不影响常规触发。

## 支持事件与额度隔离

`parseGithubEvent` 支持 `issue_comment`、`pull_request_review_comment`、`issues`、`pull_request`、`workflow_dispatch` 与 `schedule`。默认模板启用 `issue_comment`、`pull_request_review_comment` 与 `workflow_dispatch`。

也可通过 `--review-trigger pr_open`（`opened` / `ready_for_review`）或 `--review-trigger every_push`（额外包含 `synchronize`）开启 `pull_request` 自动代码审查（**仅评论，不自动审批/合并**），并搭配 `--severity-threshold`（`critical` / `high` / `medium` / `low`）、`--path-severity-rules`（`prefix:severity,...`）与 `--review-instructions`（经 `MUSEPI_REVIEW_INSTRUCTIONS` 环境变量注入）。全局默认值位于 **设置 → Git → 代码审查默认偏好**（`codeReview.*`），单仓库在 **项目设置 → GitHub @musepi Runner** 中默认继承并支持逐项覆写。来自 fork 的 PR 已被阻断（`head.repo.full_name == github.repository`），不会接触仓库 Secrets。

每次运行消耗的是目标仓库 Secrets 里配置的 API Key，而不是评论者个人的本地订阅。未授权用户会被两层门禁拦截：

1. Workflow 的 `if:` 条件要求评论者 `author_association` 属于 `OWNER`、`MEMBER` 或 `COLLABORATOR`（或 `github.actor` 在 `--allowed-users` 白名单内），否则 job 根本不会启动，也不会接触任何 secret。
2. CLI 内部的 `checkEventAuthorization` 会做二次校验，并忽略所有 `[bot]` / `github-actions` 账号以防回复死循环。

## 权限与可选 GitHub App 身份

默认模板申请以下权限：

- `contents: write`：修改文件并推送分支（受保护的 `main` 仍需走 PR）。
- `issues: write`：读取上下文、添加 👀 反应并回复评论。
- `pull-requests: write`：回复 PR 与行内评审评论。

未接 OIDC token broker 时，评论与提交使用内置 `GITHUB_TOKEN`（身份为 `github-actions[bot]`），且受 GitHub 防死循环规则限制，由 `GITHUB_TOKEN` 创建/推送的 PR 不会自动触发后续 CI。

如需使用官方公开的 **MusePiBot** 身份（`musepibot[bot]`）并让 bot 提的 PR 自动触发 CI：

1. 将 [MusePiBot](https://github.com/apps/musepibot) 安装到目标仓库。
2. 运行 `musepi github install`（交互向导默认使用托管 OIDC broker `https://musepi-github-broker.universe-yuan.workers.dev/exchange_github_app_token` 与 `--app-slug musepibot`，并自动开启 `id-token: write`）。

如需自行托管私有 GitHub App 身份：

1. 创建具备 `Contents`、`Issues`、`Pull requests` 读写权限的 GitHub App，在 **Advanced** 中切换为 **Public**，并安装到目标仓库。
2. 在 `tools/github-broker/`（`worker.ts` + `wrangler.toml`）将无状态 Web Crypto broker 部署到 Cloudflare Workers（或自行运行 `musepi github broker`）：

   ```bash
   cd tools/github-broker
   npx wrangler secret put GITHUB_APP_ID
   npx wrangler secret put GITHUB_APP_PRIVATE_KEY
   npx wrangler deploy
   ```

3. 重新生成 workflow 时传 `--token-url <broker-url>/exchange_github_app_token --app-slug <slug>`，模板会自动加上 `id-token: write`。临时 installation token 在任务结束后的 `finally` 中自动吊销。token URL 必须是 `https:`，或 localhost 上的 `http:`；其他 scheme 会在写入 workflow 之前被拒绝。GitHub Actions secret 名称必须匹配 `[A-Za-z_][A-Za-z0-9_]*`。

## 与 OpenCode、Claude Code、Codex 的对比

- 与 OpenCode 2.x 一致，直接在 runner 中拉取独立 CLI 运行，不依赖额外的包装 Action；与 Claude Code Action / Codex Action 一致，默认跟随稳定通道，并由各仓库自行提供模型 Key secret。
- 不强绑定托管 App：开箱即用内置 `GITHUB_TOKEN`，OIDC GitHub App broker 作为可选升级。
