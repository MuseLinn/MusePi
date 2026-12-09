# Plugin Examples

Example MusePi plugins. Every file here is a **native Cordis plugin**: a named
entry (`name` / `inject` / `apply(ctx)`) that receives the real `Context`, so
capabilities come from services (`ctx.tools`, `ctx.commands`, `ctx.ui`, …).

## Usage

```bash
# Load one file for a single run
musepi --extension examples/extensions/hello.ts

# Or copy it into the user (or project) extension directory for auto-discovery
cp hello.ts ~/.musepi/agent/extensions/
mkdir -p .musepi/extensions && cp hello.ts .musepi/extensions/
```

A legacy `export default function (pi)` file still loads (Track B compatibility),
but new plugins use the shape below; see `docs/plugin-tracks.md` for the split.

## Writing a plugin

```typescript
import { z } from "@musepi/pi-coding-agent";
import type { PluginAPI } from "@musepi/pi-coding-agent/extensibility/extensions/types";

export const name = "safety-utils";
export const inject = [] as const;

export function apply(ctx: PluginAPI): void {
	// Subscribe to lifecycle events (Cordis bus)
	ctx.on("tool_call", async (event, handler) => {
		if (event.toolName === "bash" && event.input.command?.includes("rm -rf")) {
			const ok = await handler.ui.confirm("Dangerous!", "Allow rm -rf?");
			if (!ok) return { block: true, reason: "Blocked by user" };
		}
	});

	// Register a tool through the tools service
	ctx.tools.register({
		name: "greet",
		label: "Greeting",
		description: "Return a greeting",
		parameters: z.object({ name: z.string() }),
		async execute(_toolCallId, params) {
			return {
				content: [{ type: "text", text: `Hello, ${params.name}` }],
				details: { greeted: params.name },
			};
		},
	});
}
```

The second argument a handler receives is the **handler context**
(`ExtensionContext`) — session manager, UI, notifications, per-turn actions.
The `ctx` in `apply` is the plugin context: it owns the registrations and lives
until the plugin unloads.

## Examples

### Custom tools

| File | Description |
| --- | --- |
| `hello.ts` | Minimal tool, the smallest complete plugin |
| `api-demo.ts` | Logger, schema builder, handler context, bus events |
| `tools.ts` | Interactive `/tools` command to enable/disable tools, persisted per branch |
| `with-deps/` | A plugin package with its own `package.json` and npm dependency |

### Commands & UI

| File | Description |
| --- | --- |
| `plan-mode.ts` | Claude Code-style plan mode (`/plan`) with a read-only tool set |
| `pirate.ts` | `systemPromptAppend` from a command toggled at runtime |
| `thinking-note.ts` | Display-only `ctx.ui.assistantThinking` renderer |
| `reload-runtime.ts` | `/reload-runtime` plus an LLM tool that queues the command |
| `extension-component/` | Renderer-side component in the `settings.extensions` slot |
| `extension-transcript-node/` | Renderer-side node in the `conversation.chat.node` seat |

### Diagnostics

| File | Description |
| --- | --- |
| `chalk-logger.ts` | Prints lifecycle events with chalk (npm resolution from the entry's package) |

## Plugin packages

`plugin-magic-keyword/` (one level up) is a full **plugin package**: a
`package.json` with a `musepi` block, a named entry, a magic keyword, a settings
panel in `ctx.slots`, and an RPC method the panel calls back into. This is the
shape a marketplace package ships.

## Hooks example

`docs/hooks.md` covers command hooks (`HookAPI`), which are a separate contract
from plugins and still use the legacy `export default function (pi)` shape.
