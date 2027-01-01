<p align="center">
  <img src="assets/readme-banner.gif" width="1200" alt="MusePi — your AI partner, more than writing code">
</p>

<p align="center">
  <strong>MusePi</strong> — your AI partner, more than writing code
</p>

<p align="center">
  <code>Desktop workbench</code> · <code>TUI / CLI</code> · <code>Android &amp; HarmonyOS</code> · <code>Multi-Host</code> · <code>Code Mode</code> · <code>External API &amp; MCP</code>
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/@musepi/pi-coding-agent"><img src="https://img.shields.io/npm/v/@musepi/pi-coding-agent?style=flat&colorA=222222&colorB=CB3837" alt="npm version"></a>
  <a href="https://github.com/MuseLinn/MusePi/blob/main/packages/coding-agent/CHANGELOG.musepi.md"><img src="https://img.shields.io/badge/changelog-keep-E05735?style=flat&colorA=222222" alt="Changelog"></a>
  <a href="https://github.com/MuseLinn/MusePi/actions"><img src="https://img.shields.io/github/actions/workflow/status/MuseLinn/MusePi/ci.yml?style=flat&colorA=222222&colorB=3FB950" alt="CI"></a>
  <a href="https://github.com/MuseLinn/MusePi/blob/main/LICENSE"><img src="https://img.shields.io/github/license/MuseLinn/MusePi?style=flat&colorA=222222&colorB=58A6FF" alt="License"></a>
  <a href="https://bun.sh"><img src="https://img.shields.io/badge/runtime-Bun-f472b6?style=flat&colorA=222222" alt="Bun"></a>
</p>

<p align="center">
  <em>English | <a href="README.zh-CN.md">中文</a></em>
</p>

<p align="center">
  <a href="https://muselinn.github.io/MusePi/">Website</a> ·
  <a href="https://muselinn.github.io/MusePi/#companions">Companions</a> ·
  <a href="https://muselinn.github.io/MusePi/docs/">Docs</a> ·
  <a href="https://muselinn.github.io/MusePi/changelog.html">Changelog</a> ·
  <a href="https://github.com/MuseLinn/MusePi/releases">Releases</a>
</p>

---

MusePi is a local-first AI workbench spanning desktop, terminal UI, Android, and HarmonyOS (with on-device Linux runtimes). It unifies multi-host remote deployments (WSL / Docker / SSH), managed local agents (Claude Code, Codex, OpenCode, Grok), editable files and review tools, a managed browser subagent, a Cordis capability center, isolated Code Mode execution, and a default-off External API / OpenAI / dual-stack MCP gateway. MusePi is independently versioned; reference projects are absorption sources only, never version-alignment targets.

## Install

### Desktop, mobile, and terminal downloads

Download version-matched desktop installers and Android packages from the [releases page](https://github.com/MuseLinn/MusePi/releases). The [MusePi website](https://muselinn.github.io/MusePi/) provides bilingual download guides.

- **Desktop:** macOS `.dmg`, Windows per-user `setup.exe`, Linux `.AppImage` / `.deb`. An AppImage needs `libfuse.so.2` (FUSE 2) to mount. On a system with only FUSE 3, run `APPIMAGE_EXTRACT_AND_RUN=1 ./MusePi-*.AppImage`, or install the `.deb`.
- **Android:** install the signed arm64 APK from the `mobile-v*` release with a built-in PRoot Ubuntu 24.04 local Linux runtime, LAN proximity-radar push-to-approve pairing, Live Updates lock-screen approvals, and encrypted Sync.
- **HarmonyOS:** ArkTS NEXT shell in `apps/harmony` with a built-in Linux VM runtime, Live View breathing island, fold-half approval dock, and native proximity-radar push pairing (build with DevEco Studio or install the unsigned universal HAP from `harmony-v*` releases).
- **Terminal:** install and update `musepi` from the npm channel using `bun install -g` or the one-line auto-installer (which installs Bun if missing and falls back to the standalone GitHub binary only when needed).

Recommended (npm channel):

```sh
# Directly with Bun (recommended when Bun >= 1.5.0 is already installed)
bun install -g @musepi/pi-coding-agent
```

Or use the one-line auto-installer (sets up Bun automatically, installs from npm first, and falls back to the standalone GitHub binary when npm is unavailable or unsupported):

macOS, Linux, and WSL:

```sh
curl -fsSL https://raw.githubusercontent.com/MuseLinn/MusePi/main/scripts/install.sh | sh
```

Windows PowerShell:

```powershell
irm https://raw.githubusercontent.com/MuseLinn/MusePi/main/scripts/install.ps1 | iex
```

Alternative package manager (`npm`; requires Bun 1.5.0 or newer on `PATH`):

```sh
npm install -g @musepi/pi-coding-agent
```

Fallback standalone binary (no Bun runtime required / Linux musl): download the prebuilt `musepi-<os>-<arch>` asset from the [releases page](https://github.com/MuseLinn/MusePi/releases), or force binary mode via `install.sh --binary` / `$env:PI_BINARY=1` with `install.ps1`.

`musepi update` also prioritizes npm for stable releases (override the registry with `PI_NPM_REGISTRY`). Install the first publishable host plugin with `musepi plugin install musepi-memory-musemem`. Pre-releases and beta channel builds never go to npm, and a publish run skips every version already on the registry.

From source (developers; requires Bun 1.5.0 or newer):

```sh
git clone https://github.com/MuseLinn/MusePi.git
cd MusePi
bun run setup
bun run musepi
```

The `sh` installer accepts `--npm` (require npm without binary fallback), `--binary` (force the standalone GitHub binary), `--ref <tag|commit|branch>`, and `--source`. The PowerShell installer runs through `irm | iex`, which passes no arguments: set `$env:PI_NPM=1`, `$env:PI_BINARY=1`, `$env:PI_REF`, `$env:PI_SOURCE=1`, or `$env:PI_NPM_REGISTRY` before running it.

Prebuilt standalone binaries carry their own runtime; npm/Bun and from-source installs need Bun 1.5.0 or newer.

### GitHub `@musepi` Runner & local worktree handoff

1. Install [MusePiBot](https://github.com/apps/musepibot) on your repository.
2. Run `musepi github install` (or `/github install` in-session, or open **Project Settings → GitHub @musepi Runner**).
3. Add your own model API key secret (for example `OPENCODE_API_KEY`) and commit `.github/workflows/musepi.yml`. Comment `@musepi <task>` on any Issue or PR, then hand off any PR back to a local linked worktree with `musepi github pr <number>`, `/github pr <number>`, or the PR board button.

See [docs/github-runner.md](docs/github-runner.md) for security, authorization, and self-hosted broker details.

## What is included

### Desktop workbench

- **Agent workspace & orchestrator:** session history and branching, `history://current` recovery, `provider/id` model routing, dual-model orchestrator (planner / executor / reviewer), slash and shell commands, structured file and session quotes, interactive widgets with preflight auto-repair and revision folding, approvals, context compaction, and task tracking.
- **Multi-host & remote deployment:** unified local and remote instance sidebar, cross-host split panes and Bot transfers, one-click offline WSL / Docker / SSH deployment, LAN proximity-radar push-to-approve pairing, encrypted Sync, and live remote terminal streaming.
- **Local agents & unified quotas:** managed one-click CLI install, version checks, and turn-gated updates for external runtimes (Claude Code, Codex, OpenCode, Grok) inside workbench and Bot lanes, paired with unified built-in and local-agent subscription dual-ring quota cards and grouped model, Bot, and project leaderboards.
- **Editable files & review:** tabs, a non-modal file tree, Monaco and Markdown editing, PDF, Office, and media viewers, hover quick actions and single-edit diff review with line-anchored file reveal, Git changes, issues, and pull requests.
- **Customizable shell & motion:** theme, accent, density, liquid-glass surfaces, compositor scroll-edge progressive blur, Knowledge Work / Software Engineering interface layouts, shared pointer-light 1px edge glow, smooth CodeMirror typing caret, GPU energy thinking slider with brand tinting, classic micro-effects and welcome composer morph, command palette, configurable shortcuts, right-side surfaces, terminal tabs, and a managed browser subagent.
- **Desktop companion:** complete 3-mode system — the champagne-gold MusePi brand spritesheet (8×9 RGBA grid), 6 built-in minimal pixel pets (starting with **Miu / 缪灵**, plus custom pixel editor and JSON import/export), and 20+ accent-tinted vector body contours — with non-persistent typing/workflow micro-reactions, caret-anchored seasonal snow shedding, status bubbles, tray controls, and cross-window activity updates.
- **Voice, IM channels & storage:** offline and cloud speech (Qwen3-ASR, Kokoro-82M / Matcha-TTS, Edge Neural TTS, Gemini Transcribe 1), two-layer live voice calls, hold-to-talk dictation, per-session persistent/incognito/temporary memory modes, multi-account IM channels (Feishu/Lark, Slack, Telegram, Discord, WeCom, DingTalk, QQ, WeChat) with live streaming cards and clickable cross-device approvals, plus transparent Zstd session cold compression, media normalization, and automatic storage GC.
- **Capability center & plugins:** Cordis plugin lifecycle, marketplace and same-source one-click upgrades, capability inspectors (full README, clickable starter prompts, skills, agents, hooks, MCP health alerts, MCP App sidebars, one-click theme swatches), and path/secret/preset config inputs.
- **Bot lane & automations:** bot teams with a main bot, pinned sections, direct messages and group rooms, cross-host work surfaces, routines with schedule and watch triggers, per-bot computer-operation tiers, and graduated preset templates.

### Agent engine & gateway

- **Code Mode isolated execution:** `run_code` runs with QuickJS-ng WASM sandboxing, dry-run validation, OS-level confinement, background execution, session hot-switching (`setCodeMode`), code-only orchestrator parity, and unified desktop/TUI renderers.
- **External API & dual-stack MCP gateway:** default-off local HTTP gateway exposing REST + SSE, OpenAPI 3.1, OpenAI-compatible chat, and dual-stack MCP (`2026-07-28` + legacy) with salted scoped tokens, private-bot isolation, metadata-only audit logs, idempotent run ledgers, and per-tool MCP token budget eviction.
- **Core runtime:** multiple model providers and routing controls, LSP and DAP integration, parallel subagents, built-in browser subagent, session memory (with Gemini embeddings), ACP, presets (locked after the first turn), and Bun 1.5 native runtime optimizations.

Detailed behavior belongs to the living documents under `docs/`, not to a feature inventory in this README.

## Architecture: User-side & Model-side

MusePi separates user-facing entry surfaces from model-facing execution primitives across four layers so Workbench and Bot lanes share one runtime base without duplicating logic:

```mermaid
flowchart TB
  L3["L3 User-side Entry — Modes (/plan, /vibe, /goal, /loop), Orchestration (/run-workflow [/wf, /workflowz], /boost, /swarm, /teamwork), magic keywords"]
  L2["L2 Model-side Tools & Lane Policy — BUILTIN_TOOLS (task, list_workflows, run_workflow, eval, IRC peer verbs) | Bot Lane policy (BOT_DENIED_TOOL_NAMES + BOT_TOOL_NAMES)"]
  L1["L1 Orchestration Engine — Dynamic Workflows (workflow/: phase/parallel/pipeline/agent/gate/handoff/verify), Eval REPL Bridges (eval/), Bot Delegation & Rooms (bots/)"]
  L0["L0 Execution Primitives — runStructuredSubagent (task/structured-subagent.ts), BudgetGuard (task/budget-guard.ts), Fail-Closed Confinement, Worktree Isolation, IrcBus + SharedBoard"]
  L3 --> L2 --> L1 --> L0
```

- **Audit & capability map:** [docs/review/orchestration-capability-audit.md](docs/review/orchestration-capability-audit.md)
- **Registry parity check:** `bun run scripts/check-capability-map.ts`

## Architecture

```mermaid
flowchart LR
    subgraph CLIENTS["Clients"]
        DESKTOP["desktop-app<br/>Electron workbench and satellite windows"]
        WEB["client-core<br/>shared React rendering and collab web UI"]
        MOBILE["mobile / harmony<br/>Android and HarmonyOS shells"]
    end

    subgraph HOST["coding-agent"]
        RPC["daemon services<br/>JSON-RPC and event streams"]
        CORDIS["Cordis runtime<br/>first-party and external plugins"]
        SESSION["AgentSession<br/>journal and materialized view"]
    end

    subgraph ENGINE["Agent engine"]
        CORE["agent · ai · catalog · wire · sdk"]
        TOOLS["tools · TUI · LSP/DAP · collab"]
        NATIVE["natives and Rust crates"]
    end

    DESKTOP <-- "JSON-RPC / WebSocket" --> RPC
    WEB <-- "collab link / WebSocket" --> RPC
    MOBILE --> WEB
    RPC --> CORDIS --> SESSION --> CORE
    CORE --> TOOLS --> NATIVE
```

| Area | Responsibility |
| --- | --- |
| `apps/desktop` | Electron shell, desktop renderer, official GUI plugins, installer and updater |
| `packages/client-core` | Shared React components, transcript, widgets, i18n, and collab web UI |
| `packages/client/*` | Modular UI primitives, motion kernel, themes, charts, slots, plugin market, and locale packages |
| `packages/coding-agent` | CLI, daemon (L2 host services over one RPC dispatcher), sessions, tools, bundled Cordis plugins, and extension runtime |
| `apps/mobile`, `apps/harmony` | Android and HarmonyOS shells |
| `packages/collab-proto`, `packages/wire`, `packages/sdk` | Transport, persisted contracts, and client SDK |
| `packages/agent`, `packages/ai`, `packages/catalog` | Agent loop, provider client, and model catalog |
| `packages/tui` | Terminal UI |
| `packages/utils`, `packages/natives`, `crates/` | Shared utilities and native implementations |
| `tools/` | Benchmark and harness workspaces (metaharness, TypeScript edit benchmark) |
| Other packages | Hashline edits, compaction, memory, tool selection, and statistics |

Contracts and extension boundaries: [`docs/capability-seams.md`](docs/capability-seams.md), [`docs/extensions-dev.md`](docs/extensions-dev.md), [`docs/gui/design.md`](docs/gui/design.md), and [`docs/gui/implementation.md`](docs/gui/implementation.md).

## Development

Use **Bun 1.5.0 or newer within the project compatibility policy**. Package scripts are the command source of truth.

```sh
bun run setup            # install dependencies, build natives, link the CLI
bun run build            # build workspaces that define a build script
bun run check            # TypeScript/tooling and Rust checks
bun run test             # repository test runner
bun run lint             # Bun lint and Rust lint
```

Bun 1.5 ships built-in `bun check`, `bun lint`, and `bun fmt`. Because this repository defines scripts with those names, the bare commands keep running the package scripts, which delegate to `bun check --no-script`, `bun lint --no-script`, and `bun fmt --no-script` (configured in `bunfig.toml`). Keep using the package scripts above for repository gates: `bun run check` also runs tool checks and Rust fmt/clippy when Rust inputs changed (or under CI). `tsgo` (pinned TypeScript 7.0 native preview) remains only for `.d.ts` declaration emit (`packages/coding-agent/tsconfig.plugin-host.json` and `scripts/npm-publish.ts`). Default release binaries use Bun 1.5 safe CLI trim, full minification, and ESM depth-0 bytecode (keeping `BUN_BE_BUN=1` intact with automatic host-Bun fallback), while experimental `--aot` (`bun compile`) remains opt-in.

Useful entry points:

```sh
bun run musepi
bun --cwd=packages/coding-agent src/cli.ts serve --port 8300
bun run --cwd=apps/desktop desktop
```

Do not edit `packages/catalog/src/models.json` directly; update its generator and regenerate. Tests and smoke runs must use isolated configuration and daemon directories. See `AGENTS.md` and `.agents/rules/` for engineering and verification rules.

## Packaging and releases

`ci.yml` publishes standalone terminal binaries and `SHA256SUMS.txt` after its release gate. `gui-release.yml` builds desktop artifacts and the Android package for version tags, including OTA manifests. `npm-publish.yml` publishes stable workspace packages (including cross-family dependencies such as `@musepi/pi-tui`) to npm and verifies registry availability after publish. `mobile-release.yml` builds the Android APK for `mobile-v*` tags into its own release. When a version tag points to a commit already on `main` but the original main-push run did not publish terminal assets, `tui-release-recover.yml` waits for the in-flight CI run to settle and then adds them without replacing the release notes. A run that publishes a release always runs every change surface, whatever the pushed diff contained. Moving a release tag onto an already-pushed commit goes through `bun scripts/release.ts tag <tag> [<sha>]`, which refuses unless that commit's main-push CI run passed. `release-reconcile.yml` checks the latest published release against its assets, update manifest, notes, changelog section and website version weekly, and re-dispatches the TUI upload when that is the only gap. macOS distribution requires the signing and notarization process in [`docs/macos-signing-notarization.md`](docs/macos-signing-notarization.md).

The Windows installer collects language and install options in its WebView2 wizard, checks for a running MusePi client, and then shows the real NSIS extraction progress and completion page. It does not hide a background installation behind simulated progress.

Run the release workflow only for an explicit release request. Version and changelog rules live in `.agents/rules/release.md`.

## Documentation and lineage

- [`docs/`](docs/): product and implementation documentation, with bilingual pairs where required.
- [`packages/coding-agent/CHANGELOG.musepi.md`](packages/coding-agent/CHANGELOG.musepi.md): release notes.

## Acknowledgements

MusePi's architecture and interface draw on ideas from several open-source projects. We are grateful to their authors for publishing their designs openly:

- [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) — the all-plugin Cordis composition model, capability seams, and generated-document gates that MusePi's extension system is built to align with.
- [pi](https://github.com/badlogic/pi-mono) — the upstream this project forked from.
- The Cordis framework and the Superpowers and Modern Web Guidance plugin ecosystems, which MusePi consumes directly.
- [obsidian-prism](https://github.com/RMvdesi/obsidian-prism) (`GPL-3.0-only`, by `RMvdesi`) — design reference only (clean-room Apache-2.0 implementation; zero code, stylesheets, or assets copied) for interactive ideas including pointer-tracking edge lighting, welcome usage equivalents, composer bottom prism rim, context-menu quick-action rails, and the multi-pet composer stage. MusePi is independent and not affiliated with or endorsed by obsidian-prism or RMvdesi.
- [claudenoshujin/claude-web](https://github.com/claudenoshujin/claude-web) (by `lulu`) — design reference for companion stacking interaction concepts.
- [wp3171216237/dsh-TUI](https://github.com/wp3171216237/dsh-TUI) (`MIT`, Copyright (c) 2026 chimney / `@wp3171216237`) — visual concept inspiration (cobalt-blue, white-belly pixel whale with water spout) for the `pixel:deepy` companion.

These are design references (unless marked as direct upstream or consumed dependencies). MusePi versions independently, and the code, documentation, and defaults in this repository are its own.

## License & custom work

MusePi is released under the [Apache License 2.0](LICENSE). It is a fork of the MIT-licensed pi project, so the upstream notice is retained in [NOTICE](NOTICE) and [LICENSES/MIT-pi.txt](LICENSES/MIT-pi.txt). The MusePi name and logo are not licensed under Apache-2.0.

All core capabilities are free and open source now; any future commercial plans are TBD. For custom workflows, plugin integrations, or private deployments, email [universe_yuan@icloud.com](mailto:universe_yuan@icloud.com).
