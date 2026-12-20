---
name: theme
description: Create, customize, inspect, or package MusePi GUI themes and wallpapers (JSONC bundles or Cordis plugins) with contrast and SVG/raster validation.
---

# MusePi GUI Theme Skill

Use this skill when the user wants to create, modify, inspect, or package a MusePi desktop/client theme (including `/theme <request>`).

## 1. Clarify the brief (keep it concise)

If the user did not specify enough to start, ask briefly for:
- **Vibe / inspiration** (e.g., warm paper, midnight slate, cyberpunk neon, Nordic frost)
- **Mode**: `dark`, `light`, or **paired** (one dark + one light sharing the exact same `label`)
- **Primary accent** color (optional)
- **Wallpapers**: none, ambient SVG, or raster image (`.png` / `.jpg` / `.jpeg` / `.webp`) for `home`, `chat`, and/or `chatColumn`

## 2. Choose the output format

1. **Standalone JSONC theme (recommended for quick user themes)**
   - Path: `~/.musepi/agent/themes/gui/<id>.json` (or `.jsonc`; keep separate from TUI themes under `~/.musepi/agent/themes/`).
   - For themes with local wallpaper assets, use a bundle folder:
     `~/.musepi/agent/themes/gui/<id>/themes/<id>.jsonc` + `assets/...`
2. **Declarative theme plugin pack (zero JS)**
   - Path: `~/.musepi/plugins/<plugin-id>/`
   - Supports MusePi `package.json` (`"musepi": { "themes": "themes" }`) or Antigravity `plugin.json` + `themes/*.json` + `assets/*`.
3. **Cordis plugin theme**
   - Inside a Cordis plugin declaring `export const inject = ["ui"] as const;`, call:
     `ctx.ui.theme({ id, label, mode, seeds, syntax, wallpapers })`.
   - The theme is reclaimed automatically when the plugin fiber disposes, disables, or reloads.

## 3. Exact MusePi JSONC schema

```jsonc
{
  // Required: kebab-case id (<= 64 chars, must not collide with built-in ids)
  "id": "aurora-pine",
  // Display name; dark + light files sharing the same label pair automatically
  "label": "Aurora Pine",
  "mode": "dark", // "dark" | "light"
  "description": "Deep forest slate with soft mint accents",

  // Core opaque #rrggbb seeds drive OKLCH derivation + WCAG AA contrast clamping
  "seeds": {
    "background": "#0f1715",
    "foreground": "#e4f0ec",
    "primary": "#5eead4",
    "primaryForeground": "#06201c",
    "codeForeground": "#b7e4d8",

    // Optional surface, glow, semantic, and Strong Contrast overrides (alpha allowed)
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
    "sidebarStrong": "#090f0d",
    "cardStrong": "#1d2b27",
    "borderStrong": "#3f5c54",
    "cardBorderStrong": "#48685f"
  },

  // Optional 9 tree-sitter roles (+ codeBg / codeFg); Prism aliases are accepted as fallback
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

  // Optional wallpapers (relative paths contained inside the theme/plugin folder)
  "wallpapers": {
    "home": { "src": "assets/home.svg", "rendering": "auto", "opacity": 0.9 },
    "chat": { "src": "assets/chat.webp", "rendering": "auto", "opacity": 0.25 },
    "chatColumn": { "src": "assets/column.png", "rendering": "pixelated", "opacity": 0.18 }
  }
}
```

### Reserved built-in IDs (do not reuse)

`default`, `warm`, `cool`, `midnight`, `graphite`, `anthro`, `openchamber`, `catppuccin`, `nord`, `tokyonight`, `aura`, `ayu`, `dracula`, `gruvbox`, `kanagawa`, `monokai`, `solarized`, `vesper`, `plugin`.

Also avoid built-in display labels (`Default`, `Warm`, `Cool`, `Midnight`, `Graphite`, `Anthropic`, `OpenChamber`, `Catppuccin`, `Nord`, `Tokyo Night`, `Aura`, `Ayu`, `Dracula`, `Gruvbox`, `Kanagawa`, `Monokai`, `Solarized`, `Vesper`, `默认`, `暖阳`, `冷灰`, `午夜蓝`, `石墨`, `神奈川`, etc.).

## 4. Contrast & wallpaper safety rules

- **WCAG AA contrast**: keep `seeds.foreground` vs `seeds.background` `>= 4.5:1` and `seeds.foreground` vs `seeds.card` (when set) `>= 4.5:1`.
- **Strong Contrast mode** (`[data-contrast="strong"]`): optionally provide `sidebarStrong`, `cardStrong`, `borderStrong`, and `cardBorderStrong` for crisper separation.
- **File limits**: JSONC theme file `<= 64 KiB`, SVG wallpaper `<= 512 KiB`, raster wallpaper (`.png`, `.jpg`, `.jpeg`, `.webp`) `<= 4 MiB`. `.gif` wallpapers are rejected.
- **Path containment**: wallpaper `src` must be a relative POSIX path inside the theme/plugin directory (no absolute paths, backslashes, or `..`).
- **SVG hygiene**: wallpapers render through `<img src="data:..." />`. Safe inline `<style>` with `@keyframes` and `@media (prefers-reduced-motion: reduce)` is allowed. Never include `<script>`, `<foreignObject>`, `on*` event handlers, `url(...)`, `@import`, `expression(...)`, `javascript:`, `data:`, `<!DOCTYPE>`, or `<!ENTITY>`.
- **Motion**: whenever animating an SVG wallpaper, include a `@media (prefers-reduced-motion: reduce)` rule that stops animation cleanly.

## 5. Validate before handing off

Run the bundled standalone validator (works with zero workspace dependencies):

```bash
bun run <skill-dir>/scripts/validate-theme.ts <path/to/theme.jsonc>
```

Fix every reported error before finishing. Review warnings (e.g., low accent contrast or missing `prefers-reduced-motion`) and tighten colors where helpful.

## 6. Non-intrusive handoff

- Changes under `~/.musepi/agent/themes/gui/` and `~/.musepi/plugins/` trigger `themes.changed` hot reload automatically.
- **Do not forcibly switch the user's active theme** unless they explicitly asked you to apply it.
- Tell the user the exact file path(s) created, the validation summary, and that they can select the theme in **Settings → Appearance**.
