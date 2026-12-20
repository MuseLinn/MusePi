---
description: Create, customize, inspect, or package a MusePi GUI theme and wallpapers
---

Read and follow `skill://theme/SKILL.md` to handle this theme request:

$ARGUMENTS

If no request details were provided above, briefly ask the user for:
1. Visual vibe / palette inspiration
2. Mode (`dark`, `light`, or paired dark + light)
3. Preferred accent color (optional)
4. Whether to include Home/Chat wallpapers (ambient SVG, raster, or none)

Then generate the theme (and optional assets), run the bundled validator script from the `theme` skill directory, fix any validation errors, and tell the user where to select it in **Settings → Appearance** (without auto-switching their active theme unless asked).
