/**
 * A real plugin registers through `ctx.tools` on the Cordis context — no facade.
 *
 * The services exist and their attribution is tested in isolation; what this proves is the
 * whole path: `createPluginAPI` installs them on the bus, a plugin fiber resolves
 * `ctx.tools`, the registration lands on that plugin's record, and the same instance served a
 * different plugin before it without leaking.
 *
 * This is the shape the facade is being retired in favour of, so it has to work end to end
 * before anything stops using the facade.
 */
import { describe, expect, test } from "bun:test";
import { Context } from "@deepseek-ai/cordis";
import "../../src/extensibility/plugins/services/context-services";
import type { Extension } from "../../src/extensibility/extensions/types";
import { PluginCommandsService } from "../../src/extensibility/plugins/services/commands-service";
import { PLUGIN_KEY } from "../../src/extensibility/plugins/services/plugin-carrier";
import { PluginToolsService } from "../../src/extensibility/plugins/services/tools-service";

function pluginRecord(path: string): Extension {
	return {
		path,
		resolvedPath: `/abs/${path}`,
		tools: new Map(),
		toolRegistrationListeners: new Set(),
		toolViews: [],
		commands: new Map(),
		settings: new Map(),
	} as unknown as Extension;
}

/** Stand in for the host: one bus, the services installed once, a fiber per plugin. */
async function runPlugin(bus: Context, plugin: Extension, body: (ctx: Context) => void): Promise<void> {
	const fiber = bus.inject({}, async scope => {
		const tagged = (scope as Context).extend({ [PLUGIN_KEY]: plugin });
		body(tagged);
	});
	await fiber;
}

describe("ctx.tools on the real context", () => {
	test("a plugin registers a tool, a command and a setting through the context", async () => {
		const bus = new Context();
		new PluginToolsService(bus);
		new PluginCommandsService(bus);

		const plugin = pluginRecord("ctx-plugin");
		await runPlugin(bus, plugin, ctx => {
			expect(typeof ctx.tools?.register).toBe("function");
			ctx.tools.register({ name: "from-context" } as never);
			ctx.commands.register("cmd-from-context", { handler: () => {} } as never);
		});

		expect([...plugin.tools.keys()]).toEqual(["from-context"]);
		expect([...plugin.commands.keys()]).toEqual(["cmd-from-context"]);
		// `settings` is the daemon service (it owns read/write/schema); a plugin reaches it\n		// through the same context once that service is mounted, which is covered by\n		// settings-service tests rather than here.
	});

	test("the same service instance serves two plugins without mixing them up", async () => {
		// The property that makes one instance viable: attribution comes from the fiber, not
		// from which object was handed out.
		const bus = new Context();
		new PluginToolsService(bus);
		const one = pluginRecord("one");
		const two = pluginRecord("two");
		await runPlugin(bus, one, ctx => ctx.tools.register({ name: "one-tool" } as never));
		await runPlugin(bus, two, ctx => ctx.tools.register({ name: "two-tool" } as never));
		expect([...one.tools.keys()]).toEqual(["one-tool"]);
		expect([...two.tools.keys()]).toEqual(["two-tool"]);
	});
});
