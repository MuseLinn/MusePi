---
layout: default
title: GitHub Actions runner
status: living
summary: Run @musepi inside GitHub Issues and Pull Requests — setup, stable release selection, authorization, quota isolation, and optional OIDC GitHub App broker.
scope:
  - packages/coding-agent/src/github
  - packages/coding-agent/src/commands/github.ts
  - .github/workflows/musepi.yml
  - docs/github-runner.md
---

# GitHub Actions runner

English | [中文](github-runner.zh-CN.md)

`musepi github` runs MusePi inside GitHub Actions when an authorized user mentions `@musepi` or `/musepi` in an Issue or Pull Request comment, or dispatches the workflow manually. Implementation lives in `packages/coding-agent/src/github/` and `packages/coding-agent/src/commands/github.ts`.

## Quick setup for any repository

1. Generate `.github/workflows/musepi.yml`:

   ```bash
   # Interactive wizard (TTY, prompts with Enter-to-accept defaults)
   musepi github install

   # Non-interactive / CI / agent-driven
   musepi github install --model opencode-go/muse-ember-1.1 --yes
   ```

   You can also configure a repository inside MusePi via `/github install`, `/github status`, or `/github pr <number>`, in **Project Settings → GitHub @musepi Runner** (supports `gh secret set` via stdin and creating a setup PR on protected branches), or from the **PR Board** (`@musepi` filter, quick dispatch presets, and one-click checkout into a local linked worktree).

   Both interactive and non-interactive `musepi github install` invocations default to the hosted **MusePiBot** OIDC broker (`id-token: write`). Pass `--use-github-token` (or `--token-url none`) to opt into built-in `GITHUB_TOKEN` instead.

   By default, the generated workflow downloads the latest **stable** standalone binary (`musepi-linux-x64`) from `https://github.com/MuseLinn/MusePi/releases/latest/download/` and verifies it against `SHA256SUMS.txt` before execution. Pass `--cli-command "bunx @musepi/pi-coding-agent"` only if you explicitly want to run through Bun/npm instead.

2. Add the provider API key inferred from `--model` (for example `OPENCODE_API_KEY`, `ANTHROPIC_API_KEY`, or `OPENAI_API_KEY`) under **Settings → Secrets and variables → Actions** in that repository.

3. Commit `.github/workflows/musepi.yml` to the default branch. Authorized users can then comment `@musepi <task>` on Issues and Pull Requests.

## Release channel policy

- Production triggers always follow `/releases/latest/`, which GitHub automatically resolves to the latest non-prerelease tag (never a `beta` pre-release).
- For manual testing of a pre-release CLI without changing production triggers, supply the optional `tag` input when running `workflow_dispatch` (validated against `^v[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.-]+)?$`).

## Supported events and authorization

`parseGithubEvent` accepts `issue_comment`, `pull_request_review_comment`, `issues`, `pull_request`, `workflow_dispatch`, and `schedule`. The default workflow enables `issue_comment`, `pull_request_review_comment`, and `workflow_dispatch`.

You can also opt into automated `pull_request` code reviews (comment-only — never auto-approve or auto-merge) via `--review-trigger pr_open` (`opened`, `ready_for_review`) or `--review-trigger every_push` (adds `synchronize`), paired with `--severity-threshold` (`critical` / `high` / `medium` / `low`), `--path-severity-rules` (`prefix:severity,...`), and `--review-instructions` (passed through `MUSEPI_REVIEW_INSTRUCTIONS`). Personal defaults live in **Settings → Git → Code review defaults** (`codeReview.*`) and are inherited by **Project Settings → GitHub @musepi Runner** unless overridden per repository. Fork PRs are blocked from receiving repository secrets (`head.repo.full_name == github.repository`).

Each run bills the API key configured in the target repository's Actions Secrets—not the commenting user's personal subscription. Unauthorized users are blocked at two layers:

1. The workflow `if:` condition skips the job before the runner starts or receives secrets unless `author_association` is in `OWNER`, `MEMBER`, or `COLLABORATOR` (or `github.actor` matches `--allowed-users`).
2. `checkEventAuthorization` enforces the same allowlist inside the CLI and rejects bot actors (`*[bot]`, `github-actions`) to prevent reply loops.

## Permissions and optional GitHub App identity

The default workflow requests:

- `contents: write` — edit files and push branches (protected `main` still requires a PR).
- `issues: write` — read thread context, add an eyes reaction, and post replies.
- `pull-requests: write` — reply on PRs and review comments.

Without an OIDC token broker, replies and commits use `GITHUB_TOKEN` (authored as `github-actions[bot]`), and GitHub will not trigger follow-up CI workflows from PRs opened by `GITHUB_TOKEN`.

To use the official public **MusePiBot** identity (`musepibot[bot]`) so bot-opened PRs can trigger CI:

1. Install [MusePiBot](https://github.com/apps/musepibot) on the target repository.
2. Run `musepi github install` (the interactive wizard defaults to the hosted OIDC broker `https://musepi-github-broker.universe-yuan.workers.dev/exchange_github_app_token` and `--app-slug musepibot`, adding `id-token: write`).

To self-host your own GitHub App identity instead:

1. Create a GitHub App with `Contents`, `Issues`, and `Pull requests` read/write permissions, switch it to **Public** under **Advanced**, and install it on the target repositories.
2. Deploy the stateless Web Crypto broker from `tools/github-broker/` (`worker.ts` + `wrangler.toml`) to Cloudflare Workers (or run `musepi github broker`):

   ```bash
   cd tools/github-broker
   npx wrangler secret put GITHUB_APP_ID
   npx wrangler secret put GITHUB_APP_PRIVATE_KEY
   npx wrangler deploy
   ```

3. Re-generate the workflow with `--token-url <broker-url>/exchange_github_app_token --app-slug <slug>`, which adds `id-token: write`. Temporary installation tokens are revoked in `finally` after the run finishes. The token URL must be `https:`, or `http:` on localhost; other schemes are rejected before the workflow is written. GitHub Actions secret names must match `[A-Za-z_][A-Za-z0-9_]*`.

## Comparison with OpenCode, Claude Code, and Codex

- Like OpenCode 2.x, MusePi installs the standalone CLI directly in the runner rather than maintaining a separate wrapper Action; like Claude Code Action and Codex Action, default usage tracks the stable release channel and requires each repository to supply its own model API key secret.
- Unlike hosted-app-only bots, MusePi works immediately with built-in `GITHUB_TOKEN` and treats the OIDC GitHub App broker as an optional upgrade.
