# @musepi/desktop-app

MusePi desktop GUI — an Electron shell around a React SPA that speaks the
musepi daemon's JSON-RPC protocol (`@musepi/sdk`). The shell manages windows,
tray, daemon lifecycle and the managed in-app browser; the renderer is the
MusePi chat/board experience you see on desktop.

## Layout

```
apps/desktop/
  electron/          Electron main process (main.cjs, preload, tray, updater, …)
  *.html + *-main.tsx Renderer entries — one SPA per window type
  src/plugins/       Official Cordis GUI modules and shared lifecycle wiring
  src/styles/        Tailwind CSS source (build:tailwind emits tailwind.out.css)
  installer/         Windows WebView2 wizard and native host
  release/           NSIS integration and platform packaging hooks
```

On Windows, the wizard owns language, install-location, shortcut choices and the running-client check. After it writes the answers, NSIS owns the visible extraction progress and completion page; the wizard does not simulate installation progress.

### Renderer entries

| Entry | Window |
| --- | --- |
| `index.html` → `main.tsx` | Main chat window |
| `pet.html` → `pet-main.tsx` | Desktop pet window |
| `bubble.html` → `bubble-main.tsx` | Content bubble (permission/status overlay) |
| `pin.html` → `pin-main.tsx` | Pinned board card window |
| `tray-menu.html` → `tray-menu-main.tsx` | Tray menu renderer |

### Electron main process (`electron/`)

| File | Purpose |
| --- | --- |
| `main.cjs` | Window management — hiddenInset title bar keeps native traffic lights, full-bleed window, spawns the highlight worker |
| `preload.cjs` | Exposes the daemon lifecycle bridge as `window.electronAPI` (renderer detects the desktop shell by its presence) |
| `daemon.cjs` | Daemon probe/spawn lifecycle — reads the `ws.port` file next to `daemon.sock`, resolves `musepi serve`, polls until ready |
| `tray.cjs` | Menu-bar/tray controller with a live activity indicator (idle / busy / unseen) — openchamber tray parity |
| `updater.cjs` | OTA updater — checks a version manifest and hands the renderer the download URL |
| `managed-browser.cjs` | Managed in-app browser — the SAME instance the agent drives (persistent partition, login state survives) |
| `highlight-worker.cjs` | Tree-sitter syntax highlighting in a forked process (keeps the main loop responsive on large code blocks) |
| `glow-preload.cjs` | Minimal preload for the computer-use glow overlay (isolated from main-window controls) |

## Commands

| Command | What it does |
| --- | --- |
| `bun run dev` | Vite dev server (port 5173, strict) |
| `bun run build` | Tailwind → bundle all entries → pdf worker / dist fixes / haptics |
| `bun run desktop` | Build + relaunch GUI + `electron .` |
| `bun run desktop:dev` | Dev-mode desktop (watched build + Electron) |
| `bun run pack` | `electron-builder --mac dir` + codesign (unsigned ad-hoc) |

### Dev restart modes: full relaunch vs in-place

Pick by what changed — don't pay for a window restart when only the daemon moved:

| Mode | Command | GUI window | Daemon |
| --- | --- | --- | --- |
| Full relaunch | `bun run desktop` | Closed and reopened (fresh bundle) | Swept + respawned from current sources |
| In-place dev | `bun run desktop:dev` | Stays open (Vite HMR for the renderer) | Auto-restarts when daemon sources change (watcher kills it; the GUI respawns it) |
| Manual | Instance menu → 重启 daemon | Stays open | Killed + respawned on the same port |

Why the sweep exists: the daemon is a detached process this GUI may merely
adopt, and the version gate cannot see code changes in dev (same package
version, no new RPCs to probe) — an adopted daemon otherwise serves old code
across relaunches indefinitely. Packaged installs are unaffected: their
daemon spawns from the app bundle and the version gate works as designed.

## Docs

The GUI follows its own living specs — keep them in sync with every GUI
behavior change:

- `docs/gui/design.md` — design/interaction standards (dialogs, keyboard,
  model identity `provider/id`, i18n, CSS-only interactions)
- `docs/gui/implementation.md` — daemon RPC contracts, gotchas, verification
  workflow

## Powered by Aora Bot

The experimental Aora avatar provider is built on [Aora Bot](https://github.com/sam70361/aora-bot) (`@aora-bot/react`, bundled locally with the app). Aora Bot and its character designs are licensed under the Aora Bot License 1.1, which requires this attribution; the full terms are in the [Aora Bot repository](https://github.com/sam70361/aora-bot).
