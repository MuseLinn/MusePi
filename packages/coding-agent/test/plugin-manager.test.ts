import { describe, expect, test } from "bun:test";
import { createPluginManagerTools, type PluginManagementHandle } from "@musepi/pi-coding-agent/tools/plugin-manager";

const calls: string[] = [];
const handle: PluginManagementHandle = {
	listPlugins: async () => [
		{
			id: "persona",
			name: "@demo/plugin",
			state: "enabled",
			group: false,
			layers: ["profile"],
			pluginPath: "/plugins/demo",
			mountable: true,
			track: "cordis",
		},
		{
			id: "superpowers",
			name: "superpowers",
			state: "enabled",
			group: false,
			layers: [],
			pluginPath: "/plugins/superpowers",
			mountable: true,
			track: "extension",
		},
	],
	setPlugin: async (id, enabled) => {
		calls.push(`row:${id}:${String(enabled)}`);
		return { ok: true, id, application: "applied" };
	},
	listBundles: async () => [{ name: "@demo/bundle", version: "1.0.0", enabled: true, readable: true }],
	setBundle: async (name, enabled) => {
		calls.push(`bundle:${name}:${String(enabled)}`);
		return { ok: true, name };
	},
	installBundle: async spec => {
		calls.push(`install:${spec}`);
		return { ok: true, name: "@demo/bundle", version: "1.0.1", application: "applied" };
	},
	removeBundle: async name => {
		calls.push(`remove:${name}`);
		return { ok: true, name, application: "applied" };
	},
	listVersionExemptions: async () => ({
		runtimeVersion: "1.0.0",
		exemptions: { "@demo/plugin@2.0.0": ["1.0.0"] },
		warnings: [],
	}),
	setVersionExemption: async (target, _runtimeVersion, _enabled) => {
		calls.push(`exempt:${target}`);
		return { ok: true, name: target };
	},
	presets: {
		list: async () => [
			{ id: "work", label: "Work", isBuiltin: true, pluginCount: 3, source: "builtin" },
			{ id: "review", label: "Review", isBuiltin: false, pluginCount: 2, source: "profile" },
		],
		save: async definition => {
			calls.push(`preset-save:${definition.id}`);
			return { ok: true, id: definition.id, application: "applied" };
		},
		remove: async id => {
			calls.push(`preset-remove:${id}`);
			return { ok: true, id };
		},
		validate: async id => ({ valid: id !== "broken", errors: id === "broken" ? ["dangling extends"] : [] }),
	},
};

const tool = createPluginManagerTools(() => handle)[0]!;

const context = (autoApprove: boolean) => ({ autoApprove }) as never;

async function run(args: Record<string, unknown>, autoApprove = false): Promise<Record<string, unknown>> {
	const result = (await tool.execute("call", args as never, undefined, context(autoApprove), undefined)) as {
		content: Array<{ text: string }>;
	};
	return JSON.parse(result.content[0]!.text) as Record<string, unknown>;
}

describe("plugin_manager tool", () => {
	test("lists composed plugin rows with their exact ids", async () => {
		const result = await run({ action: "list_plugins" });
		expect(result.ok).toBe(true);
		expect((result.entries as Array<{ id: string }>)[0]?.id).toBe("persona");
	});

	test("lists rows from both tracks with the track that owns each one", async () => {
		const result = await run({ action: "list_plugins" });
		expect((result.entries as Array<{ name: string; track: string }>).map(e => [e.name, e.track])).toEqual([
			["@demo/plugin", "cordis"],
			["superpowers", "extension"],
		]);
	});

	test("lists stackable bundles separately from their rows", async () => {
		const result = await run({ action: "list_bundles" });
		expect((result.bundles as Array<{ name: string }>)[0]?.name).toBe("@demo/bundle");
	});

	test("refuses toggling a row or bundle outside an auto-approved session", async () => {
		const before = calls.length;
		const row = await run({ action: "set_plugin", target: "persona", enabled: false });
		expect(row.ok).toBe(false);
		expect(row.status).toBe("needs_user");
		expect(row.deepLink).toBe("app://plugin/persona");
		const bundle = await run({ action: "set_bundle", target: "@demo/bundle", enabled: true });
		expect(bundle.ok).toBe(false);
		expect(bundle.status).toBe("needs_user");
		expect(bundle.deepLink).toBe("app://plugin/@demo/bundle");
		expect(calls.length).toBe(before);
	});

	test("toggles a row by id and a bundle by name when auto-approved", async () => {
		expect((await run({ action: "set_plugin", target: "persona", enabled: false }, true)).ok).toBe(true);
		expect((await run({ action: "set_bundle", target: "@demo/bundle", enabled: true }, true)).ok).toBe(true);
		expect(calls).toContain("row:persona:false");
		expect(calls).toContain("bundle:@demo/bundle:true");
	});

	test("refuses an install outside an auto-approved session", async () => {
		const before = calls.length;
		const result = await run({ action: "install_bundle", target: "./local/bundle" });
		expect(result.ok).toBe(false);
		expect(result.nextStep).toBeDefined();
		expect(calls.length).toBe(before);
	});

	test("runs an install when the session is auto-approved", async () => {
		const result = await run({ action: "install_bundle", target: "./local/bundle" }, true);
		expect(result.version).toBe("1.0.1");
		expect(calls).toContain("install:./local/bundle");
	});

	test("exposes exact version exemptions", async () => {
		const listed = await run({ action: "list_version_exemptions" });
		expect(listed.runtimeVersion).toBe("1.0.0");
		expect((listed.exemptions as Record<string, string[]>)["@demo/plugin@2.0.0"]).toEqual(["1.0.0"]);
	});

	test("refuses to grant an exemption without explicit risk acceptance", async () => {
		const before = calls.length;
		const result = await run({
			action: "set_version_exemption",
			target: "@demo/plugin@2.0.0",
			runtimeVersion: "1.0.0",
			enabled: true,
		});
		expect(result.ok).toBe(false);
		expect(calls.length).toBe(before);
	});

	test("grants with acceptRisk in an auto-approved session and revokes freely", async () => {
		const granted = await run(
			{
				action: "set_version_exemption",
				target: "@demo/plugin@2.0.0",
				runtimeVersion: "1.0.0",
				enabled: true,
				acceptRisk: true,
			},
			true,
		);
		expect(granted.ok).toBe(true);
		const revoked = await run({
			action: "set_version_exemption",
			target: "@demo/plugin@2.0.0",
			runtimeVersion: "1.0.0",
			enabled: false,
		});
		expect(revoked.ok).toBe(true);
		expect(calls).toContain("exempt:@demo/plugin@2.0.0");
	});

	test("reports a missing daemon handle instead of pretending", async () => {
		const orphan = createPluginManagerTools(() => null)[0]!;
		const result = (await orphan.execute(
			"call",
			{ action: "list_plugins" } as never,
			undefined,
			context(false),
			undefined,
		)) as { content: Array<{ text: string }> };
		expect(JSON.parse(result.content[0]!.text)).toMatchObject({ ok: false });
	});

	test("rejects an unknown action", async () => {
		expect((await run({ action: "bundle" })).ok).toBe(false);
	});

	test("lists agent presets with their origin so a built-in is never overwritten", async () => {
		const result = await run({ action: "list_presets" });
		expect(result.ok).toBe(true);
		const presets = result.presets as Array<{ id: string; source: string; isBuiltin: boolean }>;
		expect(presets.map(p => [p.id, p.source])).toEqual([
			["work", "builtin"],
			["review", "profile"],
		]);
	});

	test("writes a preset through the same declaration path the settings page uses", async () => {
		const result = await run({
			action: "save_preset",
			definition: { id: "review", label: "Review", extends: ["work"], settings: { "tools.x": true } },
		});
		expect(result.ok).toBe(true);
		expect(calls).toContain("preset-save:review");
	});

	test("refuses a preset definition without an id", async () => {
		const result = await run({ action: "save_preset", definition: { label: "No id" } });
		expect(result.ok).toBe(false);
		expect(result.error).toContain("non-empty id");
	});

	test("requires a definition rather than defaulting one", async () => {
		const result = await run({ action: "save_preset" });
		expect(result.ok).toBe(false);
		expect(result.error).toContain("needs definition");
	});

	test("removes and validates a preset by id", async () => {
		expect((await run({ action: "remove_preset", target: "review" })).ok).toBe(true);
		expect(calls).toContain("preset-remove:review");
		expect((await run({ action: "validate_preset", target: "broken" })).ok).toBe(false);
		expect((await run({ action: "validate_preset", target: "review" })).ok).toBe(true);
	});

	test("reports a host without preset writing instead of failing the whole handle", async () => {
		const withoutPresets = createPluginManagerTools(() => ({ ...handle, presets: undefined }))[0]!;
		const result = (await withoutPresets.execute(
			"call",
			{ action: "save_preset", definition: { id: "x" } } as never,
			undefined,
			context(true),
			undefined,
		)) as { content: Array<{ text: string }> };
		expect(JSON.parse(result.content[0]!.text)).toMatchObject({ ok: false });
	});
});
