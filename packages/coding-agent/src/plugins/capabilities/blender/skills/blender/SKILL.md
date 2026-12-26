---
name: blender
description: Connect to Blender via the official Blender Lab MCP server or headless Blender CLI to inspect .blend scenes, render preview PNGs, and execute controlled bpy scripts.
---

# Blender

Use the `blender` tool to check connectivity, inspect `.blend` scene structure, render preview images, and run controlled `bpy` scripts inside the current workspace.

## Disconnected behavior

If `status` returns `state: "not_connected"`:

- Stop immediately. Do not probe arbitrary filesystem paths, download Blender, or install PyPI `blender-mcp` (an unrelated third-party package).
- Tell the user concisely to open **Blender** (or install it from https://www.blender.org/download/) and enable/start the official **Blender Lab MCP** add-on (https://www.blender.org/lab/mcp-server/), or configure `blenderPath` in the plugin settings, then try again.

## Workflow

1. Call `status` to verify whether headless Blender CLI and/or a live Blender Lab MCP endpoint is available.
2. Call `inspect_blend` with a workspace-relative `.blend` path to read real datablock counts, objects, materials, missing external files, and linked libraries.
3. Call `render_preview` with a workspace-relative `.blend` path (optional `engine`: `BLENDER_EEVEE_NEXT` or `CYCLES`, `width`, `height`, `samples`, `frame`) and visually inspect the returned PNG before reporting success.
4. Use `execute_python` for controlled `bpy` edits or queries only when necessary. Prefer reading state before mutating it and verify visible changes with `render_preview`.

## Actions

| Goal | Action | Required input |
| --- | --- | --- |
| Check Blender CLI and MCP health | `status` | none |
| Inspect datablocks, objects, materials, missing files, linked libraries | `inspect_blend` | `blendPath` |
| Render a preview PNG | `render_preview` | `blendPath`; optional `engine`, `width`, `height`, `samples`, `frame` |
| Execute controlled `bpy` Python | `execute_python` | `code`; optional `blendPath` |

## Safety rules

- Never call `read_factory_settings()` or `bpy.ops.wm.read_factory_settings(...)` — it wipes the active Blender session and unloads installed add-ons, including Blender Lab MCP. The tool enforces this guard before execution.
- All `.blend` paths must stay inside the current workspace. Symlink escapes and absolute paths outside the workspace are rejected.
- Do not fabricate scene contents when Blender is unavailable or an inspection fails; preserve the real error message.
