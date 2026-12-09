/**
 * `ctx.settings.register` is the settings service's call, not the façade's.
 *
 * Two properties are worth locking, because both fail silently: a row must land on the calling
 * plugin's own record (otherwise the config surface belongs to someone else), and one row may
 * not be claimed by two plugins (the second claim is refused and logged, never shadowing the
 * winner).
 */
import { describe, expect, test } from "bun:test";
import { Context } from "@deepseek-ai/cordis";
import "../../src/extensibility/plugins/services/context-services";
import { settingsRegistry } from "../../src/config/settings-registry";
import type { Extension } from "../../src/extensibility/extensions/types";
import { PLUGIN_KEY } from "../../src/extensibility/plugins/services/plugin-carrier";
import { SettingsService } from "../../src/extensibility/plugins/services/settings-service";

function pluginRecord(path: string): Extension {
	return {
		path,
		resolvedPath: `/abs/${path}`,
		settings: new Map(),
		settingDisposers: [],
	} as unknown as Extension;
}

async function mountAs(app: Context, plugin: Extension, body: (ctx: Context) => void): Promise<void> {
	const fiber = app.inject({}, async scope => {
		const tagged = (scope as Context).extend({ [PLUGIN_KEY]: plugin });
		body(tagged);
	});
	await fiber;
}

function disposeAll(plugin: Extension): void {
	for (const dispose of plugin.settingDisposers ?? []) dispose();
	plugin.settingDisposers = [];
}

describe("the settings service", () => {
	test("a plugin registers a row on its own record", async () => {
		const app = new Context();
		new SettingsService(app);
		const plugin = pluginRecord("settings-one");
		const key = `test.settings.one.${process.pid}`;
		await mountAs(app, plugin, ctx => ctx.settings.register({ key, type: "boolean", default: false } as never));
		expect(plugin.settings.get(key)).toBeDefined();
		expect(settingsRegistry.has(key)).toBe(true);
		disposeAll(plugin);
		expect(settingsRegistry.has(key)).toBe(false);
	});

	test("two plugins keep their own rows", async () => {
		const app = new Context();
		new SettingsService(app);
		const one = pluginRecord("settings-a");
		const two = pluginRecord("settings-b");
		const keyOne = `test.settings.a.${process.pid}`;
		const keyTwo = `test.settings.b.${process.pid}`;
		await mountAs(app, one, ctx => ctx.settings.register({ key: keyOne, type: "boolean", default: true } as never));
		await mountAs(app, two, ctx => ctx.settings.register({ key: keyTwo, type: "boolean", default: false } as never));
		expect(one.settings.has(keyOne)).toBe(true);
		expect(one.settings.has(keyTwo)).toBe(false);
		expect(two.settings.has(keyTwo)).toBe(true);
		disposeAll(one);
		disposeAll(two);
	});

	test("a second plugin cannot claim a key another plugin owns", async () => {
		const app = new Context();
		new SettingsService(app);
		const first = pluginRecord("settings-owner");
		const second = pluginRecord("settings-thief");
		const key = `test.settings.claimed.${process.pid}`;
		await mountAs(app, first, ctx => ctx.settings.register({ key, type: "boolean", default: true } as never));
		await mountAs(app, second, ctx => ctx.settings.register({ key, type: "boolean", default: false } as never));
		// The winner keeps the row; the loser keeps its own map entry (its config surface may
		// still read it) but never shadows the descriptor.
		expect(settingsRegistry.source(key)).toBe(`extension:${first.path}`);
		disposeAll(first);
		disposeAll(second);
	});
});
