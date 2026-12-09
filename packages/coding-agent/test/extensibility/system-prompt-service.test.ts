/**
 * `ctx.systemPrompt.section()` contributes to the calling plugin's prompt, dsh's name for it.
 *
 * The capability is small, but two things about it are easy to get wrong and silent:
 *
 *  - a section could land on the wrong plugin (the prompt would still assemble, just with
 *    another plugin's words under this one's name);
 *  - a section registered outside a mount could vanish, and the prompt would simply be short
 *    by one paragraph — a failure nobody notices until they look for text that is not there.
 */
import { describe, expect, test } from "bun:test";
import { Context } from "@deepseek-ai/cordis";
import "../../src/extensibility/plugins/services/context-services";
import type { Extension } from "../../src/extensibility/extensions/types";
import { PLUGIN_KEY } from "../../src/extensibility/plugins/services/plugin-carrier";
import { SystemPromptService } from "../../src/extensibility/plugins/services/system-prompt-service";

function pluginRecord(path: string): Extension {
	return {
		path,
		resolvedPath: `/abs/${path}`,
		tools: new Map(),
		toolRegistrationListeners: new Set(),
		toolViews: [],
		commands: new Map(),
		settings: new Map(),
		promptSections: [],
	} as unknown as Extension;
}

async function mountAs(app: Context, plugin: Extension, body: (ctx: Context) => void): Promise<void> {
	const fiber = app.inject({}, async scope => {
		const tagged = (scope as Context).extend({ [PLUGIN_KEY]: plugin });
		body(tagged);
	});
	await fiber;
}

describe("the systemPrompt service", () => {
	test("a plugin contributes a section through the context", async () => {
		const app = new Context();
		new SystemPromptService(app);
		const plugin = pluginRecord("prompt-plugin");
		await mountAs(app, plugin, ctx => {
			ctx.systemPrompt.section({ name: "mine", order: 100, text: "hello" } as never);
		});
		expect(plugin.promptSections).toHaveLength(1);
		expect((plugin.promptSections[0] as { name: string }).name).toBe("mine");
	});

	test("two plugins keep their own sections", async () => {
		// The attribution property: one service instance, sections on the caller's record.
		const app = new Context();
		new SystemPromptService(app);
		const one = pluginRecord("one");
		const two = pluginRecord("two");
		await mountAs(app, one, ctx => ctx.systemPrompt.section({ name: "one", order: 1 } as never));
		await mountAs(app, two, ctx => ctx.systemPrompt.section({ name: "two", order: 2 } as never));
		expect(one.promptSections).toHaveLength(1);
		expect(two.promptSections).toHaveLength(1);
		expect((one.promptSections[0] as { name: string }).name).toBe("one");
		expect((two.promptSections[0] as { name: string }).name).toBe("two");
	});

	test("a section outside a mount is refused rather than silently dropped", () => {
		const app = new Context();
		new SystemPromptService(app);
		expect(() => (app.get("systemPrompt") as SystemPromptService).section({ name: "orphan" } as never)).toThrow(
			/outside a plugin mount/,
		);
	});
});
