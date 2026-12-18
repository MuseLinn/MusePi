import { describe, expect, it } from "bun:test";
import type { LocalAgentsSettingsPort } from "../../src/local-agents/service";
import { LocalAgentsService } from "../../src/local-agents/service";

/**
 * W522: local engine model/effort discovery. The effort ladder is read lazily
 * from a bounded ACP session probe (cached per engine+model), and an engine
 * without an effort-capable protocol returns null so the picker hides the row.
 */

function memorySettings(seed: Record<string, unknown> = {}): LocalAgentsSettingsPort {
	const store = new Map<string, unknown>(Object.entries(seed));
	return {
		get: async key => store.get(key),
		set: async (key, value) => {
			store.set(key, value);
		},
	};
}

describe("LocalAgentsService.modelEfforts (W522)", () => {
	it("probes the ACP session with the model segment, forwards sorted efforts, and caches them", async () => {
		const calls: Array<{ spec: Record<string, unknown>; timeoutMs: number }> = [];
		let clock = 10_000;
		const service = new LocalAgentsService({
			settings: memorySettings(),
			configRoot: "/cfg-root",
			now: () => clock,
			detectDeps: {
				platform: "linux",
				modelProbeTimeoutMs: 40,
				acpCatalogProbe: async (spec, opts) => {
					calls.push({ spec: spec as unknown as Record<string, unknown>, timeoutMs: opts.timeoutMs });
					return {
						models: [{ id: "m-fast", label: "Fast" }],
						efforts: ["low", "medium", "high", "xhigh", "max"],
					};
				},
			},
		});
		const first = await service.modelEfforts("local:opencode/magpie/group/model:max");
		expect(first).toEqual(["low", "medium", "high", "xhigh", "max"]);
		expect(calls).toHaveLength(1);
		expect(calls[0]?.spec).toEqual({
			id: "opencode",
			command: "opencode",
			args: ["acp"],
			model: "magpie/group/model:max",
		});
		// Bounded budget follows the injected model probe timeout.
		expect(calls[0]?.timeoutMs).toBe(40);

		// Cached within the window — reopening the picker does not spawn again.
		expect(await service.modelEfforts("local:opencode/magpie/group/model:max")).toEqual(first);
		expect(calls).toHaveLength(1);
		// Per-model key: the CLI default (no model segment) probes separately.
		await service.modelEfforts("local:opencode");
		expect(calls).toHaveLength(2);
		expect(calls[1]?.spec.model).toBeUndefined();
		// Expiry re-probes.
		clock += 61_000;
		await service.modelEfforts("local:opencode/magpie/group/model:max");
		expect(calls).toHaveLength(3);
	});

	it("returns null for non-ACP engines, unknown engines and failed probes", async () => {
		let probed = 0;
		const service = new LocalAgentsService({
			settings: memorySettings(),
			configRoot: "/cfg-root",
			detectDeps: {
				platform: "linux",
				acpCatalogProbe: async () => {
					probed++;
					return null;
				},
			},
		});
		// Codex uses the native app-server driver; no generic ACP effort option.
		expect(await service.modelEfforts("local:codex/gpt-5")).toBeNull();
		expect(probed).toBe(0);
		// Unknown engine never reaches the probe.
		expect(await service.modelEfforts("local:not-an-engine")).toBeNull();
		// Known ACP engine with an unavailable/failed probe reads unsupported.
		expect(await service.modelEfforts("local:opencode/m1")).toBeNull();
		expect(probed).toBe(1);
		// Non-local selectors are ignored.
		expect(await service.modelEfforts("magpie/group/deepseek")).toBeNull();
	});

	it("resolves a custom ACP agent spec from settings", async () => {
		let seen: Record<string, unknown> | undefined;
		const service = new LocalAgentsService({
			settings: memorySettings({
				"localAgents.custom": [
					{
						id: "custom-acp",
						name: "Custom ACP",
						command: "bun",
						args: ["run", "agent.ts"],
						kind: "acp",
						env: { FOO: "bar" },
					},
				],
			}),
			configRoot: "/cfg-root",
			detectDeps: {
				platform: "linux",
				acpCatalogProbe: async spec => {
					seen = spec as unknown as Record<string, unknown>;
					return { models: [], efforts: ["low", "high"] };
				},
			},
		});
		expect(await service.modelEfforts("local:custom-acp/m-x")).toEqual(["low", "high"]);
		expect(seen).toEqual({
			id: "custom-acp",
			command: "bun",
			args: ["run", "agent.ts"],
			env: { FOO: "bar" },
			model: "m-x",
		});
	});
});

describe("LocalAgentsService.list marks model-capable engines (W522)", () => {
	it("reports modelsCapable on detected engines that declare a listing source", async () => {
		const service = new LocalAgentsService({
			settings: memorySettings(),
			configRoot: "/cfg-root",
			detectDeps: {
				platform: "win32",
				homeDir: "C:\\home\\tester",
				pathEnv: "C:\\tools",
				fileExists: candidate => candidate === "C:\\tools\\opencode.cmd",
				runVersion: async argv => {
					if (argv.includes("models")) {
						return {
							stdout: "magpie/group/a-1\nmagpie/group/b-2\n",
							stderr: "",
							ok: true,
						};
					}
					return { stdout: "opencode v2.4.6", stderr: "", ok: true };
				},
			},
		});
		const rows = await service.list();
		const opencode = rows.find(row => row.id === "opencode");
		expect(opencode?.detected).toBe(true);
		expect(opencode?.modelsCapable).toBe(true);
		expect(opencode?.modelsSource).toBe("command");
		expect(opencode?.models).toEqual([
			{ id: "magpie/group/a-1", label: "magpie/group/a-1" },
			{ id: "magpie/group/b-2", label: "magpie/group/b-2" },
		]);
		const undetected = rows.find(row => row.id === "codex");
		expect(undetected?.detected).toBe(false);
		expect(undetected?.modelsCapable).toBeUndefined();
	});
});
