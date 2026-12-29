# Blender

Connects MusePi to Blender via a live Blender Lab MCP endpoint or headless CLI to inspect `.blend` scenes, render previews, and execute controlled `bpy` scripts.

## Key Capabilities

- **Agent Tool** (`blender`): inspect `.blend` files, render viewport/thumbnail previews, check Blender status, and run controlled `bpy` Python scripts.
- **Side Panel** (`panel.tab.blender`): browse and preview Blender scenes interactively.
- **File Viewer**: opens `.blend` files in `panel.tab.blender`.
- **Bundled Skill**: `blender`.

## Configuration

All configuration fields are optional:

- `blenderPath`: path to the `blender` executable for headless CLI execution.
- `mcpEndpoint`: URL of a running Blender Lab MCP server.
- `defaultRenderEngine`: default render engine selected for previews.
