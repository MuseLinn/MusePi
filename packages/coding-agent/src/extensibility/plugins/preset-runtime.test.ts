import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { EventBus } from "../../utils/event-bus";
import { PluginRuntime } from "../plugin-runtime/plugin-api";
import { CordisPresetRuntime } from "./preset-runtime";

declare global {
	var __presetCleanup: number | undefined;
}

let cwd: string;
let cleanupCount: number;

beforeEach(() => {
	cwd = fs.mkdtempSync(path.join(os.tmpdir(), "musepi-preset-runtime-"));
	cleanupCount = 0;
});

afterEach(() => {
	fs.rmSync(cwd, { recursive: true, force: true });
});

function plugin(name: string, source: string): string {
	const file = path.join(cwd, `${name}.js`);
	fs.writeFileSync(file, source, "utf8");
	return file;
}

function runtime(entries: Record<string, string>): CordisPresetRuntime {
	return new CordisPresetRuntime({
		cwd,
		eventBus: new EventBus(),
		runtime: new PluginRuntime(),
		entryResolver: {
			resolveEntries: async () => new Map(Object.entries(entries).map(([name, entry]) => [name, [entry]])),
		},
		readConfig: async () => ({ fields: [], values: {} }),
	});
}

async function rpc(
	record: { extension: { rpcs: Map<string, (params: unknown, ctx: { cwd: string }) => unknown> } },
	name: string,
) {
	return await record.extension.rpcs.get(name)!({}, { cwd });
}

describe("CordisPresetRuntime", () => {
	it("shares providers in the default realm and isolates duplicate names in another realm", async () => {
		const provider = (value: string) =>
			plugin(
				`provider-${value}.js`,
				`
				export const provide = ["dual"];
				export function apply() { return { dual: ${JSON.stringify(value)} }; }
			`,
			);
		const consumer = plugin(
			"consumer.js",
			`
			export const inject = ["dual", "rpc"];
			export function apply(ctx) { ctx.rpc.register("value", () => ctx.get("dual")); }
		`,
		);
		const owner = runtime({ provider: provider("default"), isolated: provider("isolated"), consumer });
		const result = await owner.mount([
			{ name: "provider" },
			{ name: "consumer" },
			{
				name: "cordis:group",
				group: true,
				isolate: { dual: true },
				config: [{ name: "isolated" }, { name: "consumer", id: "isolated-consumer" }],
			},
		]);
		expect(result.errors).toEqual([]);
		expect(await rpc(result.records[1]!, "value")).toBe("default");
		expect(await rpc(result.records[3]!, "value")).toBe("isolated");
		await owner.dispose();
	});

	it("refuses an isolated consumer whose provider exists only in the parent realm", async () => {
		const provider = plugin(
			"provider.js",
			`export const provide = ["dual"]; export function apply() { return { dual: 1 }; }`,
		);
		const consumer = plugin("consumer.js", `export const inject = ["dual"]; export function apply() {}`);
		const owner = runtime({ provider, consumer });
		const result = await owner.mount([{ name: "provider" }, { name: "consumer", isolate: { dual: true } }]);
		expect(result.errors[0]?.error).toContain("dual");
		await owner.dispose();
	});

	it("applies group isolation, passes row config, and disposes real plugin effects", async () => {
		const entry = plugin(
			"configured.js",
			`
			export const Config = { "~standard": { version: 1, vendor: "test", validate: value => ({ value }) } };
			export const inject = ["rpc"];
			export function apply(ctx, config) {
				ctx.rpc.register("config", () => config);
				ctx.effect(() => { globalThis.__presetCleanup = (globalThis.__presetCleanup ?? 0) + 1; });
			}
		`,
		);
		const owner = runtime({ configured: entry });
		const result = await owner.mount([
			{
				name: "cordis:group",
				group: true,
				isolate: { dual: true },
				config: [{ name: "configured", config: { answer: 42 } }],
			},
		]);
		expect(result.errors).toEqual([]);
		expect(await rpc(result.records[0]!, "config")).toEqual({ answer: 42 });
		await owner.dispose();
		expect(globalThis.__presetCleanup).toBe(1);
		delete globalThis.__presetCleanup;
	});

	it("mounts a persona row like any other row and reports it when the package is absent", async () => {
		const entry = plugin(
			"persona.js",
			`export const inject = ["rpc"]; export function apply(ctx) { ctx.rpc.register("persona", () => "composed"); }`,
		);
		const owner = runtime({ persona: entry });
		const mounted = await owner.mount([{ id: "persona", name: "persona" }]);
		expect(mounted.errors).toEqual([]);
		expect(await rpc(mounted.records[0]!, "persona")).toBe("composed");
		await owner.dispose();

		// The old host branch dropped this exact row silently; dsh's rule is that
		// a declared row either mounts or reports why it could not.
		const missing = await runtime({}).mount([{ id: "persona", name: "@musepi/persona" }]);
		expect(missing.records).toHaveLength(0);
		expect(missing.errors).toEqual([{ path: "@musepi/persona", error: "plugin package is not installed" }]);
	});

	it("keeps disabled rows unmounted and exposes their registration records as tools", async () => {
		const entry = plugin(
			"tool.js",
			`
			export const inject = ["tools"];
			export function apply(ctx) {
				ctx.tools.register({ name: "preset_tool", description: "preset", parameters: {}, execute: async () => ({ content: [] }) });
			}
		`,
		);
		const owner = runtime({ tool: entry });
		const result = await owner.mount([{ name: "tool", enabled: false }]);
		expect(result.records).toHaveLength(0);
		const mounted = await owner.mount([{ name: "tool" }]);
		expect([...mounted.records[0]!.extension.tools.keys()]).toEqual(["preset_tool"]);
		await owner.dispose();
	});
});
