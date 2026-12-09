/**
 * One `tools` / `commands` service instance serves every plugin, and knows whose registration
 * it handles; `settings` is the DAEMON's service, extended with `register`.
 *
 * This is the property that lets the facade go away. The facade gave each plugin its own
 * object with `bind(this)`, so a registration knew its owner by closure. A shared service has
 * no closure — instead Cordis binds `this.ctx` to the RESOLVING fiber, so the service reads
 * the plugin record off that context.
 *
 * Tested because getting it wrong is silent: registrations would land on the WRONG plugin and
 * every surface would still render, just attributing tools to the wrong owner — which only
 * shows up when one of them unloads.
 */
import { describe, expect, test } from "bun:test";
import { Context } from "@deepseek-ai/cordis";
import "../../src/extensibility/plugins/services/context-services";
import type { Extension } from "../../src/extensibility/extensions/types";
import { PluginCommandsService } from "../../src/extensibility/plugins/services/commands-service";
import { PLUGIN_KEY } from "../../src/extensibility/plugins/services/plugin-carrier";
import { SubagentsService } from "../../src/extensibility/plugins/services/subagents-service";
import { PluginToolsService } from "../../src/extensibility/plugins/services/tools-service";

/** A bare plugin record: the fields the services touch. */
function pluginRecord(path: string): Extension {
	return {
		path,
		resolvedPath: `/abs/${path}`,
		tools: new Map(),
		toolRegistrationListeners: new Set(),
		toolViews: [],
		commands: new Map(),
		settings: new Map(),
		subagents: new Map(),
	} as unknown as Extension;
}

/** Mount a plugin the way the host does: tag the fiber, then run the entry. */
async function mountAs(app: Context, plugin: Extension, body: (ctx: Context) => void): Promise<void> {
	const fiber = app.inject({}, async scope => {
		const tagged = (scope as Context).extend({ [PLUGIN_KEY]: plugin });
		body(tagged);
	});
	await fiber;
}

describe("the plugin services", () => {
	test("one instance attributes registrations to the calling plugin", async () => {
		const app = new Context();
		new PluginToolsService(app);
		new PluginCommandsService(app);

		const first = pluginRecord("first-plugin");
		const second = pluginRecord("second-plugin");

		await mountAs(app, first, ctx => {
			ctx.tools.register({ name: "tool-a" } as never);
			ctx.commands.register("cmd-a", { handler: () => {} } as never);
		});
		await mountAs(app, second, ctx => {
			ctx.tools.register({ name: "tool-b" } as never);
		});

		// Each record holds exactly its own registrations, with no leakage either way.
		expect([...first.tools.keys()]).toEqual(["tool-a"]);
		expect([...second.tools.keys()]).toEqual(["tool-b"]);
		expect([...first.commands.keys()]).toEqual(["cmd-a"]);
		expect(second.commands.size).toBe(0);
	});

	test("a registration outside a plugin mount is refused, not silently lost", () => {
		// The failure mode this guards: a service used outside a fiber tags nothing, so the
		// registration would land nowhere and the tool would simply not exist.
		const app = new Context();
		new PluginToolsService(app);
		expect(() => (app.get("tools") as PluginToolsService).register({ name: "orphan" } as never)).toThrow(
			/outside a plugin mount/,
		);
	});

	test("the tool view keeps the plugin's own module URL", async () => {
		const app = new Context();
		new PluginToolsService(app);
		const plugin = pluginRecord("view-plugin");
		await mountAs(app, plugin, ctx => {
			ctx.tools.registerView("some-tool", { moduleUrl: "blob:abc", label: "Some" });
		});
		expect(plugin.toolViews).toEqual([{ tool: "some-tool", moduleUrl: "blob:abc", label: "Some" }]);
	});

	test("a subagent definition is registered against the plugin that contributed it", async () => {
		const app = new Context();
		new SubagentsService(app);
		const first = pluginRecord("kimi-plugin");
		const second = pluginRecord("codex-plugin");

		await mountAs(app, first, ctx => {
			ctx.subagents.register({ name: "kimi-code", description: "Kimi", systemPrompt: "s" } as never);
		});
		await mountAs(app, second, ctx => {
			ctx.subagents.register({ name: "codex", description: "Codex", systemPrompt: "s" } as never);
		});

		// Unloading one plugin must not take the other's provider with it, so each record owns
		// exactly its own definition.
		expect([...first.subagents.keys()]).toEqual(["kimi-code"]);
		expect([...second.subagents.keys()]).toEqual(["codex"]);
	});
});
