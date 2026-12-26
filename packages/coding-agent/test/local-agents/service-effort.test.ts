import { describe, expect, it } from "bun:test";
import type { LocalAgentsSettingsPort } from "../../src/local-agents/service";
import { DETECT_CACHE_MS, LocalAgentsService } from "../../src/local-agents/service";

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

describe("LocalAgentsService SWR and warmUp", () => {
	it("serves stale rows immediately after TTL while revalidating in background, and refresh awaits fresh rows", async () => {
		let clock = 1_000;
		let version = "1.0.0";
		let probeCalls = 0;
		let blockNextProbe = false;
		const started: { resolve?: () => void } = {};
		const blocked: { resolve?: () => void } = {};

		const service = new LocalAgentsService({
			settings: memorySettings(),
			configRoot: "/cfg-root",
			now: () => clock,
			detectDeps: {
				platform: "win32",
				homeDir: "C:\\home\\tester",
				pathEnv: "C:\\tools",
				fileExists: candidate => candidate === "C:\\tools\\opencode.cmd",
				runVersion: async argv => {
					if (argv.includes("models")) return { stdout: "", stderr: "", ok: true };
					probeCalls += 1;
					if (blockNextProbe) {
						blockNextProbe = false;
						started.resolve?.();
						await new Promise<void>(resolve => {
							blocked.resolve = resolve;
						});
					}
					return { stdout: `opencode v${version}`, stderr: "", ok: true };
				},
			},
		});

		const first = await service.list();
		expect(first.find(row => row.id === "opencode")?.version).toBe("1.0.0");
		const initialCalls = probeCalls;
		expect(initialCalls).toBe(1);

		// Advance past TTL and block the background revalidation probe.
		clock += DETECT_CACHE_MS + 1;
		version = "2.0.0";
		blockNextProbe = true;
		const bgStarted = new Promise<void>(resolve => {
			started.resolve = resolve;
		});

		const staleRows = await service.list();
		// Returned immediately with stale version without waiting for probe completion.
		expect(staleRows.find(row => row.id === "opencode")?.version).toBe("1.0.0");
		await bgStarted;
		expect(probeCalls).toBe(initialCalls + 1);

		// Release the background revalidation and verify cache updates to 2.0.0.
		blocked.resolve?.();
		await Bun.sleep(25);
		const updated = await service.list();
		expect(updated.find(row => row.id === "opencode")?.version).toBe("2.0.0");

		// Explicit refresh bypasses cache and awaits the fresh result.
		version = "3.0.0";
		const refreshed = await service.refresh();
		expect(refreshed.find(row => row.id === "opencode")?.version).toBe("3.0.0");
	});

	it("warmUp triggers non-blocking detection only when cold", async () => {
		let probeCalls = 0;
		const service = new LocalAgentsService({
			settings: memorySettings(),
			configRoot: "/cfg-root",
			detectDeps: {
				platform: "win32",
				homeDir: "C:\\home\\tester",
				pathEnv: "C:\\tools",
				fileExists: candidate => candidate === "C:\\tools\\opencode.cmd",
				runVersion: async argv => {
					if (argv.includes("models")) return { stdout: "", stderr: "", ok: true };
					probeCalls += 1;
					return { stdout: "opencode v1.2.3", stderr: "", ok: true };
				},
			},
		});

		service.warmUp();
		await Bun.sleep(25);
		expect(probeCalls).toBe(1);
		const rows = await service.list();
		expect(rows.find(row => row.id === "opencode")?.version).toBe("1.2.3");
		service.warmUp();
		await Bun.sleep(10);
		expect(probeCalls).toBe(1);
	});
});
