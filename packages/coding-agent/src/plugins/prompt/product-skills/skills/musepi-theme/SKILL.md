---
name: musepi-theme
version: 1.0.0
description: Comprehensive guide for MusePi declarative UI Theme Plugins and wallpapers (100% Antigravity /theme-compatible) — bundle layouts, JSONC schema, contrast & SVG/raster security limits, surface rendering parity, validation, import (themes.import), and cross-platform packaging.
---

# MusePi UI Theme Plugins Guide

Use this skill to design, validate, import, or package declarative MusePi GUI themes and wallpapers. MusePi's `UiThemeService` and renderer (`ThemeWallpaperLayer`) are **100% compatible with Antigravity `/theme` packs** while also supporting native MusePi package manifests and Cordis runtime themes.

> Scope note: Only write theme files when the user asks. Never forcibly switch the user's active theme unless they explicitly request it.

---

## 1. Supported Bundle Layouts (`UiThemeService`)

`<agentDir>` defaults to `~/.musepi/agent/` (profile-scoped under `~/.musepi/profiles/<name>/agent/` when using profiles); `<pluginsDir>` defaults to `~/.musepi/plugins/`.

| Layout | Path | Manifest / Discovery Rule | Resulting Theme ID |
| --- | --- | --- | --- |
| **Antigravity Plugin Pack** (zero JS) | `<pluginsDir>/<plugin-id>/` | `plugin.json` + `themes/*.json` or `themes/*.jsonc` + `assets/*` (auto-scanned when plugin is enabled) | `plugin:<pluginId>:<rawId>` |
| **MusePi Package Layout** (local or npm/bun) | `<pluginsDir>/<plugin-id>/` or `<pluginsDir>/node_modules/<pkg>/` (including `@scope/<pkg>`) | `package.json` with `"musepi": { "themes": "themes" }` (accepts relative dir, single `.json`/`.jsonc` path, or array of paths; optional `"label"`). Packages in `node_modules/` **must** declare `musepi.themes` (or `plugin.json`). | `plugin:<pluginId>:<rawId>` |
| **Standalone User GUI Themes** | `<agentDir>/themes/gui/<id>.json\|.jsonc` or `<agentDir>/themes/gui/<bundle>/themes/*.json\|.jsonc` | Top-level JSONC files or nested bundle folders with `themes/` + `assets/` (separate from TUI themes in `<agentDir>/themes/`). | `user:<rawId>` |
| **Cordis Runtime Theme** | Cordis plugin (`inject = ["ui"]`) | Calls `ctx.ui.theme({ id, label, mode, seeds, syntax, wallpapers })`; auto-reclaimed on dispose/disable/reload. | `plugin:<pluginId>:<rawId>` |

Discovery & pairing behavior:
- **Light + Dark Pairing**: Two themes with the same `label` (case-insensitive) and opposite `mode` (`"light"` + `"dark"`) pair automatically into one unified picker entry (`pair:<labelKey>`).
- **Precedence**: Cordis plugin themes load first; later declarative plugin packs and standalone user themes with the same `(mode, label.toLowerCase())` replace earlier ones.
- **Enablement**: Disabling a plugin in `disabledExtensions` or `installed_plugins.json` excludes its themes.
- **Symlinks Rejected**: Symlinked plugin roots, theme files, or escaping asset paths are skipped/reported as load errors.

---

## 2. Exact JSONC Theme Schema

Documents support JSONC (`//` line comments, `/* */` block comments, trailing commas, optional UTF-8 BOM).

```jsonc
{
  // Optional: <= 64 chars, /^[a-z0-9][a-z0-9._-]{0,63}$/i (falls back to filename stem).
  // Must not be a reserved built-in ID or Windows device name (con/prn/aux/nul/com1-9/lpt1-9).
  "id": "aurora-pine",
  // Display label (<= 64 chars). Matching dark + light labels pair automatically.
  "label": "Aurora Pine",
  "mode": "dark", // "light" (case-insensitive) or "dark" (default)
  "description": "Deep forest slate with soft mint accents", // optional, <= 240 chars

  "seeds": {
    // Core opaque hex seeds (#rgb or #rrggbb only; drive OKLCH derivation + WCAG AA clamping)
    "background": "#0f1715",
    "foreground": "#e4f0ec",
    "primary": "#5eead4",
    "primaryForeground": "#06201c",
    "codeForeground": "#b7e4d8",

    // Optional overrides: accept #rgb/#rgba/#rrggbb/#rrggbbaa or safe oklch()/oklab()/rgb()/rgba()/hsl()/hsla()
    "sidebar": "#0b1210",
    "card": "#16211e",
    "inset": "#0a100e",
    "overlay": "#1b2825",
    "homeGlow": "#5eead424",
    "border": "#263833",
    "cardBorder": "#2c403a",
    "link": "#7dd3fc",
    "success": "#6ee7b7",
    "warning": "#fcd34d",
    "error": "#fda4af",
    // Strong Contrast ([data-contrast="strong"]) overrides
    "sidebarStrong": "#090f0d",
    "cardStrong": "#1d2b27",
    "borderStrong": "#3f5c54",
    "cardBorderStrong": "#48685f"
  },

  // Optional opaque hex (#rgb/#rrggbb) tree-sitter roles + code block surface
  "syntax": {
    "comment": "#6d8880",
    "keyword": "#a78bfa",
    "function": "#5eead4",
    "variable": "#e4f0ec",
    "string": "#86efac",
    "number": "#fdba74",
    "type": "#7dd3fc",
    "operator": "#94a3b8",
    "punctuation": "#a3b8b2",
    "codeBg": "#0a110f",
    "codeFg": "#d7eae4"
  },

  // Optional relative POSIX asset paths contained inside the theme/plugin root
  "wallpapers": {
    "home": {
      "src": "assets/home.svg",
      "rendering": "auto",
      "opacity": 0.9,
      // Optional event-driven (zero-rAF) interaction effects on the Home surface
      "interaction": {
        "parallax": 10,
        "spotlight": true,
        "asciiField": true,
        "rippleOnClick": true
      }
    },
    "chat": { "src": "assets/chat.webp", "rendering": "auto", "opacity": 0.25 },
    "chatColumn": { "src": "assets/column.svg", "rendering": "auto", "opacity": 0.85 }
  }
}
```

### Prism / Antigravity Syntax Alias Mapping

Native MusePi keys win whenever both are provided. When omitted, Antigravity/Prism keys map automatically:

| Prism / Antigravity Key | Maps to MusePi Tree-Sitter Role |
| --- | --- |
| `className` | `type` |
| `constant` | `number` |
| `builtin` | `function` |
| `property`, `attrName` | `variable` |
| `tag` | `keyword` |
| `attrValue`, `regex` | `string` |

### Reserved Built-in IDs & Labels (Rejected by Loader)

- **Reserved IDs**: `default`, `default-animated`, `warm`, `cool`, `midnight`, `graphite`, `anthro`, `openchamber`, `catppuccin`, `nord`, `tokyonight`, `aura`, `ayu`, `dracula`, `gruvbox`, `kanagawa`, `monokai`, `solarized`, `vesper`, `plugin`.
- **Reserved Labels** (case-insensitive): `Default`, `Default Dark`, `Default Light`, `Legacy Dark`, `Legacy Light`, `Warm`, `Cool`, `Midnight`, `Graphite`, `Anthropic`, `OpenChamber`, `Catppuccin`, `Everforest`, `Gruvbox Material`, `Nord`, `Tokyo Night`, `Aura`, `Ayu`, `Dracula`, `Gruvbox`, `Kanagawa`, `Monokai`, `One Dark Pro`, `One Light`, `Solarized`, `Solarized Dark`, `Solarized Light`, `Vesper`, `默认`, `暖阳`, `冷灰`, `午夜蓝`, `石墨`, `神奈川`.

---

## 3. Size & Security Limits

`UiThemeService` enforces every limit below and isolates failures into `errors[]` so one bad file or surface never breaks other themes:

| Boundary | Hard Limit / Rule |
| --- | --- |
| JSONC theme file | **`<= 64 KiB`** (`65,536` bytes), regular non-symlink file inside bundle root |
| Themes per plugin/bundle | **`<= 32`** themes (sorted by `rawId`; excess entries fail with cap error) |
| SVG wallpaper | **`<= 512 KiB`**, dimensions `1..4096` (`width`/`height`/`viewBox`), `<= 5,000` elements, `<= 200,000` path commands, XML depth `<= 64` |
| Raster wallpaper | `.png`, `.jpg`/`.jpeg`, `.webp` **`<= 4 MiB`**, magic bytes must match file extension; **`.gif` is rejected** |
| Asset `src` path | Relative POSIX path only — no leading `/`, no `\`, no `://`, no drive letters (`C:`), no `.` or `..` segments; `realpath` must remain inside bundle root |
| Extra seed CSS values | Rejects `url()`, `@import`, `expression()`, `image-set()`, `javascript:`, `vbscript:`, `data:`, `;`, `{`, `}` |
| Wallpaper `opacity` | Finite number in `(0, 1]` (defaults to `1`); `rendering`: `"auto"` (default) or `"pixelated"` |
| `wallpapers.home.interaction` | Optional object: `parallax` (finite number clamped to `[0, 24]`, omitted when `<= 0`), `spotlight` / `asciiField` / `rippleOnClick` (strict `true` only); event-driven (zero-rAF), Home-only, honors `prefers-reduced-motion` and `.gui-motion-off` |

### SVG Sanitizer Contract (`sanitizeWallpaperSvg`)

- Parses with a strict XML allowlist parser and re-serializes clean UTF-8 SVG encoded as `data:image/svg+xml;base64,...`.
- **Forbidden**: `<script>`, `<foreignObject>`, `<iframe>`, `<object>`, `<embed>`, `<image>`, `<link>`, `<meta>`, `<base>`, `<audio>`, `<video>`, `<canvas>`, `<animate*>`, `<set>`, `<handler>`, `<listener>`, any `on*` event attribute, `<!DOCTYPE>`, `<!ENTITY>`, processing instructions, external URLs (`http://`, `https://`, `file://`, `//...`), `javascript:` / `vbscript:` / `data:` URIs, and `url()` / `@import` / `expression()` / `behavior:` inside `<style>` or `style=""`.
- **Allowed**: Standard vector geometry, gradients, `<defs>`, `<clipPath>`, `<mask>`, `<pattern>`, `<filter>` (`feGaussianBlur`, `feDropShadow`, etc.), local `#id` references (`href="#id"`, `fill="url(#id)"`), and `<style>` blocks containing CSS `@keyframes` and `@media (prefers-reduced-motion: reduce)`.
- **Contrast Guidance**: Keep `seeds.foreground` vs `seeds.background` `>= 4.5:1` and `seeds.foreground` vs `seeds.card` (when set) `>= 4.5:1` (WCAG AA).

---

## 4. Surface Rendering Rules (Antigravity `/theme` Parity)

Every wallpaper renders strictly inside `<img src="data:..." />` (never `dangerouslySetInnerHTML` and never CSS `url(...)`), so browser secure image mode executes CSS `@keyframes` and `@media (prefers-reduced-motion: reduce)` inside SVGs while blocking scripts and network access.

1. **`home` (Welcome / Home Surface)**:
   - Draws a radial ambient halo from `--theme-home-glow` behind the `home` `<img>`.
   - Uses `object-fit: cover; object-position: center` with a vertical bottom fade mask (`100%` through `82%`, `45%` at `92%`, `0%` at `98%`) into `--bg`.
   - When loaded (`data-home-wallpaper="1"`), hides the default brand watermark/lockup and turns the greeting into a frosted glass pill (`backdrop-filter: blur(12px)`).
2. **`chat` (Full Chat Pane)**:
   - Renders full-pane `<img>` with `object-fit: cover; object-position: center` at the exact declared `opacity` (`--gui-wallpaper-scale-opacity: 1`).
3. **`chatColumn` (Reading-Column-Anchored Layer)**:
   - Centered behind the transcript (`left: 50%; transform: translateX(-50%)`) with width anchored to the reading column plus **`3rem` per side**: `width: min(100%, calc(var(--gui-chat-max-w, 820px) + 6rem))` (expands to `100%` when `data-chat-width="full"`).
   - **SVG assets** render with **`object-fit: fill`** (ideal for responsive column frames, side pillars, or vertical trim); **raster assets** render with `object-fit: cover; object-position: center`.
4. **Pixel Art & Motion**:
   - `"rendering": "pixelated"` applies `image-rendering: pixelated` on any surface.
   - Always include `@media (prefers-reduced-motion: reduce)` inside animated SVG `<style>` blocks to halt animations cleanly.
5. **Strong Contrast Readability Veil (`[data-contrast="strong"]`)**:
   - `.gui-theme-wallpaper-veil` composites `color-mix(in oklab, var(--bg) var(--theme-wallpaper-veil, 0%), transparent)` above `chat` and `chatColumn`.
   - Default `--theme-wallpaper-veil` is `0%`; enabling **Strong Contrast** sets **`--theme-wallpaper-veil: 55%`** in both dark and light modes and applies `sidebarStrong` / `cardStrong` / `borderStrong` / `cardBorderStrong` when provided.

---

## 5. Validate, Import, Preview & Cross-Platform Packaging

### Validate

1. Verify JSONC syntax, reserved IDs/labels, WCAG AA contrast (`>= 4.5:1`), byte caps (`64 KiB` JSONC, `512 KiB` SVG, `4 MiB` raster), POSIX path containment, and SVG sanitizer rules (including `prefers-reduced-motion` if animated).
2. When the `theme` skill's standalone validator is available (e.g. inside the MusePi repo or the `@musepi/client-ui-theme` plugin at `skills/theme/scripts/validate-theme.ts`), run:
   ```bash
   bun run <theme-skill-dir>/scripts/validate-theme.ts <path/to/theme.jsonc>
   ```
3. Verify live loading against the daemon via RPC `themes.list` (`{ force: true }`) and confirm `errors` is empty.

### Import & Remove

- **GUI Import**: **设置 → 外观 → 导入主题 / 包** (**Settings → Appearance → Import theme / ZIP**).
  - **`.zip` theme bundle** (`<= 16 MiB` zip / `<= 32 MiB` uncompressed / `<= 128` entries): invokes RPC `themes.importBundle` (`{ filename, zipBase64, overwrite: true }`), strips an optional single common root directory prefix (e.g. GitHub archive folders), sanitizes `assets/*.svg` and verifies raster magic bytes (`png`/`jpg`/`webp`), and installs atomically into `<agentDir>/themes/gui/<bundleId>/`. Matching `label` (case-insensitive) Light + Dark files automatically pair into one row with auto-follow switching.
  - **Standalone `.json`/`.jsonc`**: invokes RPC `themes.import` (`{ filename, content, overwrite: true }`), validates the document, and saves canonical JSON to `<agentDir>/themes/gui/<id>.json`. Returns a `warning` if `wallpapers` are declared, since local assets require `.zip` bundle import.
- **Remove User Theme**: Click delete in **Settings → Appearance**, or call RPC `themes.remove` (`{ id?: "user:<rawId>", ids?: string[], bundleId?: string }`). Removing all theme files inside a user bundle directory removes the bundle directory automatically.
- **Live Discovery & Preview**: The daemon watches `<agentDir>/themes/gui/` with `chokidar` (250ms debounce, ignoring dotfiles and `.import-*` staging directories). Writing or editing `.json`, `.jsonc`, `.svg`, `.png`, `.jpg`, `.jpeg`, or `.webp` files directly in `<agentDir>/themes/gui/` (or changes under `<pluginsDir>/`) automatically invalidates the cache and broadcasts `themes.changed` with no manual refresh or daemon restart required. Paired client appearance preferences persist in `<agentDir>/themes/gui/.preference.json` (dotfile ignored by both scanner and watcher) via `themes.getPreference` / `themes.setPreference` (`themes.preferenceChanged`).

### Cross-Platform MusePi + Antigravity Theme Pack

Include both `plugin.json` and `package.json` (`musepi.themes`) so one folder works unchanged in both **MusePi** and **Antigravity `/theme`**:

```text
my-theme-pack/
├── plugin.json                 # Antigravity manifest: { "name": "my-theme-pack", "version": "1.0.0" }
├── package.json                # MusePi / npm manifest: { "name": "my-theme-pack", "musepi": { "label": "My Theme Pack", "themes": "themes" } }
├── themes/
│   ├── aurora-dark.jsonc       # "id": "aurora-dark", "label": "Aurora", "mode": "dark"
│   └── aurora-light.jsonc      # "id": "aurora-light", "label": "Aurora", "mode": "light"
└── assets/
    ├── home-dark.svg           # <= 512 KiB, @keyframes + prefers-reduced-motion
    ├── chat-dark.webp          # <= 4 MiB, valid WebP header
    └── column-frame.svg        # <= 512 KiB, rendered with object-fit: fill in chatColumn
```

For interactive `/theme <request>` creation workflows, see `skill://theme`. For broader MusePi extension points, see `skill://musepi-customizations`.
