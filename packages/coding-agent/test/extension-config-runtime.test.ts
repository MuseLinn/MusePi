/**
 * Manifest config reaches a native plugin as `apply(ctx, config)`.
 *
 * 1. The declared defaults ← stored values merge is the same coercion the
 *    extension-center form and `setConfig` writes use.
 * 2. Undeclared keys are absent; a corrupt stored value falls back to the
 *    declared default.
 * 3. A manifest without `config` yields an empty table.
 * Failure mode: the author changes the form, but the plugin reads a stale or
 * raw value.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { resetPluginConfigStoreCache } from "../src/extensibility/extensions-center/plugin-config-store";
import { loadSessionPlugins } from "../src/extensibility/plugins/runtime/session-loader";
import { EventBus } from "../src/utils/event-bus";
import { isolateAgentDirForTest, restoreAgentDirForTest } from "./helpers/isolate-agent-dir";

let probeOut = "";

async function writeFixture(agentDir: string, name: string, manifest: Record<string, unknown> | null): Promise<string> {
	const dir = path.join(agentDir, "extensions", name);
	await fs.mkdir(dir, { recursive: true });
	await Bun.write(
		path.join(dir, "index.ts"),
		`export const name = ${JSON.stringify(name)};
export const inject = [] as const;

export function apply(_ctx, config) {
	return Bun.write(process.env.PROBE_OUT!, JSON.stringify({
		threshold: config.threshold,
		model: config.model,
		ghost: config.ghost,
		all: config,
	}));
}
`,
	);
	if (manifest) {
		await Bun.write(path.join(dir, "package.json"), JSON.stringify({ name, musepi: manifest }));
	}
	return path.join(dir, "index.ts");
}

async function loadAndRead(entry: string, cwd: string): Promise<Record<string, unknown>> {
	const result = await loadSessionPlugins([entry], cwd, new EventBus());
	expect(result.errors).toEqual([]);
	const raw = await Bun.file(probeOut).text();
	return JSON.parse(raw) as Record<string, unknown>;
}

describe("manifest config reaches apply", () => {
	let agentDir: string;
	let cwd: string;

	beforeAll(async () => {
		agentDir = await isolateAgentDirForTest("omp-config-runtime-");
	}, 30000);

	afterAll(async () => {
		resetPluginConfigStoreCache();
		await restoreAgentDirForTest(agentDir);
	}, 30000);

	beforeEach(async () => {
		resetPluginConfigStoreCache();
		cwd = await fs.mkdtemp(path.join(os.tmpdir(), "omp-config-runtime-cwd-"));
		probeOut = path.join(cwd, "probe.json");
		process.env.PROBE_OUT = probeOut;
		// Each case starts from an empty store and a fresh probe.
		await fs.rm(path.join(agentDir, "extensions", "plugin-config.json"), { force: true });
	});

	const CONFIG_MANIFEST = {
		extensions: ["index.ts"],
		config: [
			{ key: "enabled", type: "boolean", default: true },
			{ key: "threshold", type: "number", default: 0.5, min: 0, max: 1 },
			{ key: "model", type: "select", default: "base", options: ["base", "large"] },
		],
	};

	test("declared defaults, no undeclared keys", async () => {
		const entry = await writeFixture(agentDir, "voice-input", CONFIG_MANIFEST);
		const probe = await loadAndRead(entry, cwd);
		expect(probe.threshold).toBe(0.5);
		expect(probe.model).toBe("base");
		expect(probe.ghost).toBeUndefined();
		expect(probe.all).toEqual({ enabled: true, threshold: 0.5, model: "base" });
	});

	test("stored values override defaults; corrupt values fall back", async () => {
		const entry = await writeFixture(agentDir, "voice-input", CONFIG_MANIFEST);
		const storePath = path.join(agentDir, "extensions", "plugin-config.json");
		await Bun.write(
			storePath,
			JSON.stringify({
				"voice-input": { threshold: 0.8, model: "turbo", rogue: "x" },
			}),
		);
		resetPluginConfigStoreCache();
		const probe = await loadAndRead(entry, cwd);
		expect(probe.threshold).toBe(0.8);
		expect(probe.model).toBe("base"); // undeclared select option → default
		expect(probe.all).toEqual({ enabled: true, threshold: 0.8, model: "base" }); // rogue filtered
	});

	test("a manifest without config yields an empty table", async () => {
		const entry = await writeFixture(agentDir, "plain-ext", { extensions: ["index.ts"] });
		const probe = await loadAndRead(entry, cwd);
		expect(probe.ghost).toBeUndefined();
		expect(probe.all).toEqual({});
	});

	test("restart=none: a write is visible on the next load", async () => {
		const entry = await writeFixture(agentDir, "voice-input", CONFIG_MANIFEST);
		await loadAndRead(entry, cwd);
		// Simulate the GUI form write (`setConfig`'s landing point).
		const { writePluginConfigValue } = await import("../src/extensibility/extensions-center/plugin-config-store");
		await writePluginConfigValue("voice-input", "threshold", 0.3);
		const probe = await loadAndRead(entry, cwd);
		expect(probe.threshold).toBe(0.3);
	});
});
