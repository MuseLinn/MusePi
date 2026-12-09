/**
 * `ctx.slots.register` is the slots service's call, and an unknown seat still fails loud.
 *
 * The property worth locking is attribution: a component belongs to the plugin that declared
 * it, so disabling that plugin removes its surface and leaves the others. The second is the
 * failure mode the old façade chose deliberately — an unknown slot throws instead of
 * registering into nowhere, because a silently dropped panel is harder to diagnose than a
 * failed load.
 */
import { describe, expect, test } from "bun:test";
import { Context } from "@deepseek-ai/cordis";
import "../../src/extensibility/plugins/services/context-services";
import type { Extension } from "../../src/extensibility/extensions/types";
import { PLUGIN_KEY } from "../../src/extensibility/plugins/services/plugin-carrier";
import { SlotsService } from "../../src/extensibility/plugins/services/slots-service";

function pluginRecord(path: string): Extension {
	return {
		path,
		resolvedPath: `/abs/${path}`,
		components: [],
		widgets: [],
		markdownBlocks: [],
	} as unknown as Extension;
}

async function mountAs(app: Context, plugin: Extension, body: (ctx: Context) => void): Promise<void> {
	const fiber = app.inject({}, async scope => {
		const tagged = (scope as Context).extend({ [PLUGIN_KEY]: plugin });
		body(tagged);
	});
	await fiber;
}

describe("the slots service", () => {
	test("a component lands on the calling plugin's record", async () => {
		const app = new Context();
		new SlotsService(app);
		const plugin = pluginRecord("slots-one");
		await mountAs(app, plugin, ctx =>
			ctx.slots.register({ slot: "main.conversation", moduleUrl: "./panel.js" } as never),
		);
		expect(plugin.components).toHaveLength(1);
		expect((plugin.components[0] as { slot: string }).slot).toBe("main.conversation");
	});

	test("two plugins keep their own components", async () => {
		const app = new Context();
		new SlotsService(app);
		const one = pluginRecord("slots-a");
		const two = pluginRecord("slots-b");
		await mountAs(app, one, ctx => ctx.slots.register({ slot: "main.conversation", moduleUrl: "./a.js" } as never));
		await mountAs(app, two, ctx => ctx.slots.register({ slot: "main.conversation", moduleUrl: "./b.js" } as never));
		expect(one.components).toHaveLength(1);
		expect(two.components).toHaveLength(1);
		expect((two.components[0] as { moduleUrl: string }).moduleUrl).toBe("./b.js");
	});

	test("an unknown seat throws instead of registering into nowhere", async () => {
		const app = new Context();
		new SlotsService(app);
		const plugin = pluginRecord("slots-typo");
		await expect(
			mountAs(app, plugin, ctx => ctx.slots.register({ slot: "main.conversaton", moduleUrl: "./x.js" } as never)),
		).rejects.toThrow(/unknown component slot/);
		expect(plugin.components).toHaveLength(0);
	});
});
