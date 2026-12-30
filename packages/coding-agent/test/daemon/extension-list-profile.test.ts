/**
 * `extensions.list` orchestration: the light poll must not import the
 * compiler or touch any collector, the full form runs all ten collectors
 * concurrently and reports per-collector + cache diagnostics in its profile
 * event.
 */
import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { Settings } from "@musepi/pi-coding-agent/config/settings";
import { extensionArtifactStats, resetExtensionArtifactStats } from "../../src/daemon/extension-artifact-compiler";
import { ExtensionService } from "../../src/daemon/services/extension-service";
import { isolateAgentDirForTest, restoreAgentDirForTest } from "../helpers/isolate-agent-dir";

describe("extensions.list orchestration and profiling", () => {
	let agentDir: string;
	let cwd: string;
	let emptyBundledRoots: string;
	let modesDir: string;
	let service: ExtensionService;
	const originalProfile = process.env.MUSEPI_EXTENSIONS_PROFILE;
	const originalArtifacts = process.env.MUSEPI_PLUGIN_ARTIFACTS;
	const originalBundled = process.env.MUSEPI_BUNDLED_PLUGIN_ROOTS;
	const originalCache = process.env.MUSEPI_EXTENSION_ARTIFACT_CACHE;
	let cacheDir: string;
	const events: Array<{ message: string; context?: unknown }> = [];
	let logger: typeof import("@musepi/pi-utils").logger;
	let disposeSink: (() => void) | undefined;

	beforeAll(async () => {
		agentDir = await isolateAgentDirForTest("ext-list-profile-");
		cwd = await fs.mkdtemp(path.join(os.tmpdir(), "ext-list-profile-cwd-"));
		emptyBundledRoots = await fs.mkdtemp(path.join(os.tmpdir(), "ext-list-profile-bundled-"));
		modesDir = await fs.mkdtemp(path.join(os.tmpdir(), "ext-list-profile-modes-"));
		cacheDir = await fs.mkdtemp(path.join(os.tmpdir(), "ext-list-profile-cache-"));
		process.env.MUSEPI_BUNDLED_PLUGIN_ROOTS = emptyBundledRoots;
		delete process.env.MUSEPI_PLUGIN_ARTIFACTS;
		process.env.MUSEPI_EXTENSION_ARTIFACT_CACHE = cacheDir;
		process.env.MUSEPI_EXTENSIONS_PROFILE = "1";
		const utils = await import("@musepi/pi-utils");
		logger = utils.logger;
		disposeSink = logger.registerLogSink(event => {
			if (event.message === "extensions.list phases")
				events.push({ message: event.message, context: event.context });
		});
		service = new ExtensionService({
			settings: () => Settings.isolated({} as never),
			ensureRegistry: async () => ({}),
			cwd: () => cwd,
			webUrl: () => null,
			webPortFile: () => path.join(agentDir, "web.port"),
			onChanged: () => {},
			modesDir: () => modesDir,
			home: () => os.homedir(),
			defaultPresetId: async () => "",
		});
	}, 30_000);

	afterAll(async () => {
		disposeSink?.();
		if (originalProfile === undefined) delete process.env.MUSEPI_EXTENSIONS_PROFILE;
		else process.env.MUSEPI_EXTENSIONS_PROFILE = originalProfile;
		if (originalArtifacts === undefined) delete process.env.MUSEPI_PLUGIN_ARTIFACTS;
		else process.env.MUSEPI_PLUGIN_ARTIFACTS = originalArtifacts;
		if (originalBundled === undefined) delete process.env.MUSEPI_BUNDLED_PLUGIN_ROOTS;
		else process.env.MUSEPI_BUNDLED_PLUGIN_ROOTS = originalBundled;
		if (originalCache === undefined) delete process.env.MUSEPI_EXTENSION_ARTIFACT_CACHE;
		else process.env.MUSEPI_EXTENSION_ARTIFACT_CACHE = originalCache;
		await Promise.all([
			fs.rm(cwd, { recursive: true, force: true }),
			fs.rm(emptyBundledRoots, { recursive: true, force: true }),
			fs.rm(modesDir, { recursive: true, force: true }),
			fs.rm(cacheDir, { recursive: true, force: true }),
		]);
		await restoreAgentDirForTest(agentDir);
	}, 30_000);

	it("components:false returns the light shape without running any collector", async () => {
		events.length = 0;
		resetExtensionArtifactStats();
		const light = (await service.list({ components: false })) as Record<string, unknown>;
		expect(Array.isArray(light.extensions)).toBe(true);
		expect("components" in light).toBe(false);
		expect("toolViews" in light).toBe(false);
		const stats = extensionArtifactStats();
		expect(stats.compileDiskMisses + stats.builds + stats.loadMisses + stats.declarationCacheMisses).toBe(0);
		const event = events.at(-1);
		expect(event?.context).toMatchObject({ light: true, collects: {} });
		expect(Array.isArray((event?.context as { marks?: unknown[][] })?.marks)).toBe(true);
	}, 30_000);

	it("the full form runs all collectors and reports timings, cache counters and delivery", async () => {
		events.length = 0;
		resetExtensionArtifactStats();
		const full = (await service.list()) as Record<string, unknown>;
		expect(Array.isArray(full.components)).toBe(true);
		expect(Array.isArray(full.toolViews)).toBe(true);
		expect(Array.isArray(full.widgets)).toBe(true);
		expect(full.markdownBlocks === undefined || Array.isArray(full.markdownBlocks)).toBe(true);
		expect(Array.isArray(full.statusBarSegments)).toBe(true);
		expect(Array.isArray(full.scrollbarSkins)).toBe(true);
		expect(Array.isArray(full.destinations)).toBe(true);
		const event = events.at(-1);
		const context = event?.context as {
			light?: boolean;
			collects?: Record<string, number>;
			cache?: Record<string, number>;
			delivery?: string;
			marks?: Array<[string, number]>;
		};
		expect(context?.light).toBe(false);
		expect(Object.keys(context?.collects ?? {}).sort()).toEqual([
			"destinations",
			"markdownBlocks",
			"motionCurves",
			"motionEffects",
			"skins",
			"slots",
			"statusBar",
			"toolViews",
			"uiThemes",
			"widgets",
		]);
		expect(typeof context?.cache?.compileDiskMisses).toBe("number");
		expect(typeof context?.cache?.declarationCacheHits).toBe("number");
		expect(context?.delivery).toBe("inline");
		expect(context?.marks?.some(([label]) => label === "publish")).toBe(true);
		expect(context?.marks?.some(([label]) => label === "total")).toBe(true);
	}, 30_000);
});
