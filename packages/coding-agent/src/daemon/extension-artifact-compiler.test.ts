import { afterEach, describe, expect, it } from "bun:test";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { pathToFileURL } from "node:url";
import { PLUGIN_MODULE_KIND } from "../capability/extension-module";
import {
	collectDestinations,
	collectMarkdownBlockViews,
	collectSlotComponents,
	compileComponentModule,
	EXTENSION_BUILD_CONCURRENCY,
	EXTENSION_LOAD_CONCURRENCY,
	extensionArtifactStats,
	invalidateExtensionCaches,
	resetExtensionArtifactStats,
	sourceStamp,
} from "./extension-artifact-compiler";

/**
 * Every table entry in `EXTENSION_HOST_MODULES` is an identity the host shares
 * with compiled plugins: the import must become `window.MusePiHostModules[key]`
 * instead of a second bundled copy. Everything else stays in the bundle.
 */
describe("extension artifact compiler host modules", () => {
	let dir: string | undefined;

	afterEach(async () => {
		if (dir) await fs.rm(dir, { recursive: true, force: true });
		dir = undefined;
	});

	async function fixture(files: Record<string, string>): Promise<string> {
		dir = await fs.mkdtemp(path.join(os.tmpdir(), "musepi-artifact-"));
		for (const [relative, contents] of Object.entries(files)) {
			const target = path.join(dir, relative);
			await fs.mkdir(path.dirname(target), { recursive: true });
			await fs.writeFile(target, contents);
		}
		return dir;
	}

	it("resolves table entries to MusePiHostModules and bundles other imports", async () => {
		const root = await fixture({
			"lib/action-toast.ts": [
				'export const ACTION_TOAST_MARKER = "bundled-action-toast-copy";',
				"export function showActionToast(message: string): string {",
				"	return `${ACTION_TOAST_MARKER}:${message}`;",
				"}",
			].join("\n"),
			"lib/prompt-dialog.ts": [
				'export const PROMPT_DIALOG_MARKER = "bundled-prompt-dialog-copy";',
				"export function useConfirm(): { confirm(message: string): Promise<boolean> } {",
				"	return { confirm: async () => PROMPT_DIALOG_MARKER.length > 0 };",
				"}",
			].join("\n"),
			"lib/bridge.ts": 'export { showActionToast } from "./action-toast";',
			"lib/leaf-walk.ts": [
				'export const LEAF_WALK_MARKER = "bundled-leaf-walk-copy";',
				"export function leafWalk(): string {",
				"	return LEAF_WALK_MARKER;",
				"}",
			].join("\n"),
			"ext/component.tsx": [
				'import { showActionToast } from "../lib/bridge";',
				'import { useConfirm } from "../lib/prompt-dialog";',
				'import { leafWalk } from "../lib/leaf-walk";',
				"",
				"export default function Component() {",
				"	const { confirm } = useConfirm();",
				"	return <button onClick={() => void confirm(showActionToast(leafWalk()))} />;",
				"}",
			].join("\n"),
		});

		const { code } = await compileComponentModule(path.join(root, "ext", "component.tsx"));

		expect(code).toContain("MusePiHostModules");
		expect(code).toContain("MusePiReact.createElement");
		expect(code).not.toContain("bundled-action-toast-copy");
		expect(code).not.toContain("bundled-prompt-dialog-copy");
		expect(code).toContain("bundled-leaf-walk-copy");
	});

	it("shares the client-core namespace and its i18n module", async () => {
		const root = await fixture({
			"ext/component.ts": [
				'import { t } from "@musepi/client-core";',
				'import { t as deepT } from "@musepi/client-core/src/i18n";',
				"",
				"export const labels = [t, deepT];",
			].join("\n"),
		});

		const { code } = await compileComponentModule(path.join(root, "ext", "component.ts"));

		expect(code).toContain("MusePiHostModules");
		expect(code).toContain('MusePiHostModules is missing "client-core"');
		expect(code).toContain('MusePiHostModules is missing "i18n"');
		// The i18n source owns the locale registry; its presence would mean the
		// import fell back to a bundled copy with its own locale state.
		expect(code).not.toContain("omp.collab.locale");
	});

	it("externalizes client-core's own relative i18n import and bundles another package's", async () => {
		const root = await fixture({
			"client-core/src/i18n/index.ts": [
				'export const I18N_MARKER = "bundled-client-core-i18n-copy";',
				"export function t(key: string): string {",
				"	return `${I18N_MARKER}:${key}`;",
				"}",
			].join("\n"),
			"client-core/src/components/demo.tsx": [
				'import { t } from "../i18n/index.js";',
				"",
				"export default function Demo() {",
				'	return <span>{t("hello")}</span>;',
				"}",
			].join("\n"),
			"other/src/i18n/index.ts": [
				'export const I18N_MARKER = "bundled-other-i18n-copy";',
				"export function t(key: string): string {",
				"	return `${I18N_MARKER}:${key}`;",
				"}",
			].join("\n"),
			"other/src/components/demo.tsx": [
				'import { t } from "../i18n/index.js";',
				"",
				"export default function Demo() {",
				'	return <span>{t("hello")}</span>;',
				"}",
			].join("\n"),
		});

		const shared = await compileComponentModule(path.join(root, "client-core", "src", "components", "demo.tsx"));
		expect(shared.code).toContain('MusePiHostModules is missing "i18n"');
		expect(shared.code).not.toContain("bundled-client-core-i18n-copy");

		const bundled = await compileComponentModule(path.join(root, "other", "src", "components", "demo.tsx"));
		expect(bundled.code).not.toContain('MusePiHostModules is missing "i18n"');
		expect(bundled.code).toContain("bundled-other-i18n-copy");
	});

	it("throws a keyed error when the host table lacks the entry", async () => {
		const root = await fixture({
			"lib/file-workspace.ts": [
				'export const FILE_WORKSPACE_MARKER = "bundled-file-workspace-copy";',
				"export function useFileWorkspace(): string {",
				"	return FILE_WORKSPACE_MARKER;",
				"}",
			].join("\n"),
			"ext/component.ts": [
				'import { useFileWorkspace } from "../lib/file-workspace";',
				"",
				"export const workspace = useFileWorkspace();",
			].join("\n"),
		});
		const { code } = await compileComponentModule(path.join(root, "ext", "component.ts"));
		const bundle = path.join(root, "bundle.mjs");
		await fs.writeFile(bundle, code);

		const host = globalThis as unknown as { window?: unknown };
		const previous = host.window;
		host.window = { MusePiHostModules: {} };
		try {
			await expect(import(pathToFileURL(bundle).href)).rejects.toThrow(
				'MusePiHostModules is missing "file-workspace"',
			);
		} finally {
			host.window = previous;
		}
	});
});

/**
 * A cold daemon used to rebuild the whole plugin composition before its first
 * `extensions.list` could answer. The artifact must survive the process that
 * compiled it, and must still be replaced when its inputs move.
 */
describe("extension artifact disk cache", () => {
	let fixtureDir: string | undefined;
	let cacheDir: string | undefined;

	afterEach(async () => {
		delete process.env.MUSEPI_EXTENSION_ARTIFACT_CACHE;
		invalidateExtensionCaches();
		resetExtensionArtifactStats();
		if (fixtureDir) await fs.rm(fixtureDir, { recursive: true, force: true });
		if (cacheDir) await fs.rm(cacheDir, { recursive: true, force: true });
		fixtureDir = undefined;
		cacheDir = undefined;
	});

	it("serves the stored artifact and rebuilds once a source moves", async () => {
		cacheDir = await fs.mkdtemp(path.join(os.tmpdir(), "musepi-artifact-cache-"));
		process.env.MUSEPI_EXTENSION_ARTIFACT_CACHE = cacheDir;
		fixtureDir = await fs.mkdtemp(path.join(os.tmpdir(), "musepi-artifact-src-"));
		const entry = path.join(fixtureDir, "component.ts");
		await fs.writeFile(entry, 'export const MARK = "compiled";');

		const first = await compileComponentModule(entry);
		expect(first.code).toContain("compiled");

		const records = await fs.readdir(cacheDir);
		expect(records).toHaveLength(1);
		const recordPath = path.join(cacheDir, records[0]!);
		const record = JSON.parse(await fs.readFile(recordPath, "utf8")) as { code: string };
		record.code = 'export const MARK = "from-disk-cache";';
		await fs.writeFile(recordPath, JSON.stringify(record));

		// A fresh daemon has no in-process cache: it reads the stored artifact.
		invalidateExtensionCaches();
		const second = await compileComponentModule(entry);
		expect(second.code).toContain("from-disk-cache");

		// The entry moved, so the stored artifact no longer decides the output.
		await fs.writeFile(entry, 'export const MARK = "recompiled";');
		const third = await compileComponentModule(entry);
		expect(third.code).toContain("recompiled");
	});

	it("a restarted daemon hits the disk cache instead of rebuilding", async () => {
		cacheDir = await fs.mkdtemp(path.join(os.tmpdir(), "musepi-artifact-cache-"));
		process.env.MUSEPI_EXTENSION_ARTIFACT_CACHE = cacheDir;
		fixtureDir = await fs.mkdtemp(path.join(os.tmpdir(), "musepi-artifact-src-"));
		const entry = path.join(fixtureDir, "component.ts");
		await fs.writeFile(entry, 'export const MARK = "cold-restart";');
		resetExtensionArtifactStats();

		const first = await compileComponentModule(entry);
		expect(first.code).toContain("cold-restart");
		expect(extensionArtifactStats().builds).toBe(1);
		expect(extensionArtifactStats().cacheWriteSuccesses).toBe(1);

		// A fresh daemon has no in-process caches, only the on-disk artifact.
		invalidateExtensionCaches();
		resetExtensionArtifactStats();
		const second = await compileComponentModule(entry);
		expect(second.code).toContain("cold-restart");
		const stats = extensionArtifactStats();
		expect(stats.compileDiskHits).toBe(1);
		expect(stats.builds).toBe(0);
		expect(stats.compileMemoryHits).toBe(0);
	});

	it("invalidates the disk cache when the host-module contract stamp is stale", async () => {
		cacheDir = await fs.mkdtemp(path.join(os.tmpdir(), "musepi-artifact-cache-"));
		process.env.MUSEPI_EXTENSION_ARTIFACT_CACHE = cacheDir;
		fixtureDir = await fs.mkdtemp(path.join(os.tmpdir(), "musepi-artifact-src-"));
		const entry = path.join(fixtureDir, "component.ts");
		await fs.writeFile(entry, 'export const MARK = "contract-v1";');
		await compileComponentModule(entry);

		const [recordName] = await fs.readdir(cacheDir);
		const recordPath = path.join(cacheDir, recordName!);
		const record = JSON.parse(await fs.readFile(recordPath, "utf8")) as { contract?: string };
		expect(typeof record.contract).toBe("string");
		record.contract = "stale-host-contract";
		await fs.writeFile(recordPath, JSON.stringify(record));

		invalidateExtensionCaches();
		resetExtensionArtifactStats();
		const rebuilt = await compileComponentModule(entry);
		expect(rebuilt.code).toContain("contract-v1");
		expect(extensionArtifactStats().compileDiskMisses).toBe(1);
		expect(extensionArtifactStats().builds).toBe(1);
		const rewritten = JSON.parse(await fs.readFile(recordPath, "utf8")) as { contract?: string };
		expect(rewritten.contract).not.toBe("stale-host-contract");
	});

	it("shares one in-flight build across concurrent requests", async () => {
		cacheDir = await fs.mkdtemp(path.join(os.tmpdir(), "musepi-artifact-cache-"));
		process.env.MUSEPI_EXTENSION_ARTIFACT_CACHE = cacheDir;
		fixtureDir = await fs.mkdtemp(path.join(os.tmpdir(), "musepi-artifact-src-"));
		const entry = path.join(fixtureDir, "component.ts");
		await fs.writeFile(entry, 'export const MARK = "dedup-build";');
		resetExtensionArtifactStats();

		const results = await Promise.all([
			compileComponentModule(entry),
			compileComponentModule(entry),
			compileComponentModule(entry),
		]);
		expect(results.every(result => result.code.includes("dedup-build"))).toBe(true);
		const stats = extensionArtifactStats();
		expect(stats.builds).toBe(1);
		expect(stats.compileJoins).toBe(2);
	});

	it("bounds concurrent Bun.build calls while still overlapping them", async () => {
		cacheDir = await fs.mkdtemp(path.join(os.tmpdir(), "musepi-artifact-cache-"));
		process.env.MUSEPI_EXTENSION_ARTIFACT_CACHE = cacheDir;
		fixtureDir = await fs.mkdtemp(path.join(os.tmpdir(), "musepi-artifact-src-"));
		const entries: string[] = [];
		for (let i = 0; i < 12; i++) {
			const file = path.join(fixtureDir, `component-${i}.tsx`);
			await fs.writeFile(file, `export default function C${i}() { return null; }`);
			entries.push(file);
		}
		resetExtensionArtifactStats();
		const results = await Promise.all(entries.map(entry => compileComponentModule(entry)));
		expect(results).toHaveLength(12);
		const stats = extensionArtifactStats();
		expect(stats.builds).toBe(12);
		expect(stats.buildPeak).toBeLessThanOrEqual(EXTENSION_BUILD_CONCURRENCY);
		expect(stats.buildPeak).toBeGreaterThan(1);
	});

	it("includes nested workspace packages in the source stamp", async () => {
		fixtureDir = await fs.mkdtemp(path.join(os.tmpdir(), "musepi-workspace-src-"));
		await fs.writeFile(
			path.join(fixtureDir, "package.json"),
			JSON.stringify({ name: "workspace-root", private: true, workspaces: ["packages/*", "packages/client/*"] }),
		);
		const clientSrc = path.join(fixtureDir, "packages", "client", "demo", "src");
		await fs.mkdir(clientSrc, { recursive: true });
		await fs.writeFile(
			path.join(fixtureDir, "packages", "client", "demo", "package.json"),
			JSON.stringify({ name: "@fixture/client-demo", version: "0.0.1", private: true }),
		);
		const component = path.join(clientSrc, "component.ts");
		await fs.writeFile(component, "export const A = 1;");
		const sibling = path.join(clientSrc, "other.ts");
		await fs.writeFile(sibling, "export const B = 1;");
		invalidateExtensionCaches();
		const before = sourceStamp(component);
		expect(before).toBeGreaterThan(0);
		const future = new Date(Date.now() + 5_000);
		await fs.utimes(sibling, future, future);
		invalidateExtensionCaches();
		expect(sourceStamp(component)).toBeGreaterThan(before);
	});
});

/**
 * Workspace plugins cache their declarations after a load; a fresh daemon
 * reads them from disk instead of importing every plugin graph. The cache is
 * still invalidated by entry moves and host-contract changes, and non-workspace
 * (installed third-party) entries always go through the real load path.
 */
describe("extension declaration disk cache", () => {
	let workspace: string | undefined;
	let cacheDir: string | undefined;
	const originalArtifactsDir = process.env.MUSEPI_PLUGIN_ARTIFACTS;

	afterEach(async () => {
		delete process.env.MUSEPI_EXTENSION_ARTIFACT_CACHE;
		if (originalArtifactsDir === undefined) delete process.env.MUSEPI_PLUGIN_ARTIFACTS;
		else process.env.MUSEPI_PLUGIN_ARTIFACTS = originalArtifactsDir;
		invalidateExtensionCaches();
		resetExtensionArtifactStats();
		if (workspace) await fs.rm(workspace, { recursive: true, force: true });
		if (cacheDir) await fs.rm(cacheDir, { recursive: true, force: true });
		workspace = undefined;
		cacheDir = undefined;
	});

	async function setupWorkspace(destinationId: string, entryBody?: string): Promise<string> {
		workspace = await fs.mkdtemp(path.join(os.tmpdir(), "musepi-workspace-"));
		cacheDir = await fs.mkdtemp(path.join(os.tmpdir(), "musepi-workspace-cache-"));
		process.env.MUSEPI_EXTENSION_ARTIFACT_CACHE = cacheDir;
		delete process.env.MUSEPI_PLUGIN_ARTIFACTS;
		await fs.writeFile(
			path.join(workspace, "package.json"),
			JSON.stringify({ name: "workspace-root", private: true, workspaces: ["packages/*"] }),
		);
		const dir = path.join(workspace, "packages", "demo");
		await fs.mkdir(dir, { recursive: true });
		await fs.writeFile(
			path.join(dir, "package.json"),
			JSON.stringify({ name: "@fixture/demo", version: "0.0.1", private: true }),
		);
		const entry = path.join(dir, "index.ts");
		await fs.writeFile(
			entry,
			entryBody ??
				`export const name = "demo";
				export const inject = ["destinations"] as const;
				export function apply(ctx) {
					ctx.destinations.register({ id: "${destinationId}", label: "Demo", icon: "circle" });
				}`,
		);
		return entry;
	}

	it("skips plugin loads on a cold restart and invalidates on entry, contract, or source changes", async () => {
		const entry = await setupWorkspace("one");
		const rows = [{ kind: PLUGIN_MODULE_KIND, state: "active", path: entry }];
		const cwd = workspace!;
		invalidateExtensionCaches();
		resetExtensionArtifactStats();
		expect((await collectDestinations(rows, cwd)).map(item => item.id)).toEqual(["one"]);
		let stats = extensionArtifactStats();
		expect(stats.declarationCacheMisses).toBe(1);
		expect(stats.declarationCacheWrites).toBe(1);
		expect(stats.loadMisses).toBe(1);

		// Simulate a fresh daemon: memory caches dropped, disk declaration kept.
		invalidateExtensionCaches();
		resetExtensionArtifactStats();
		expect((await collectDestinations(rows, cwd)).map(item => item.id)).toEqual(["one"]);
		stats = extensionArtifactStats();
		expect(stats.declarationCacheHits).toBe(1);
		expect(stats.declarationCacheMisses).toBe(0);
		expect(stats.loadMisses).toBe(0);
		expect(stats.loadMemoryHits).toBe(0);

		// Entry changed: its mtime/size and stamp invalidate the declaration.
		// (The same-process Bun module cache still holds the old module, so the
		// returned row is not the assertion here — the disk record must miss
		// and be rewritten with the new entry metadata; a fresh daemon import
		// evaluates the new source.)
		await fs.writeFile(
			entry,
			`export const name = "demo";
			export const inject = ["destinations"] as const;
			export function apply(ctx) {
				ctx.destinations.register({ id: "two", label: "Demo two", icon: "circle" });
			}`,
		);
		invalidateExtensionCaches();
		resetExtensionArtifactStats();
		await collectDestinations(rows, cwd);
		stats = extensionArtifactStats();
		expect(stats.declarationCacheHits).toBe(0);
		expect(stats.declarationCacheMisses).toBe(1);
		expect(stats.loadMisses).toBe(1);
		expect(stats.declarationCacheWrites).toBe(1);
		const declarations = (await fs.readdir(cacheDir!)).filter(name => name.startsWith("decl-"));
		expect(declarations).toHaveLength(1);
		const declarationPath = path.join(cacheDir!, declarations[0]!);
		const rewritten = JSON.parse(await fs.readFile(declarationPath, "utf8")) as {
			contract?: string;
			entrySize?: number;
			entryMtimeMs?: number;
		};
		const entryInfo = await fs.stat(entry);
		expect(rewritten.entrySize).toBe(entryInfo.size);
		expect(rewritten.entryMtimeMs).toBe(entryInfo.mtimeMs);

		// Host-module contract stamp changed inside the record: miss and rewrite.
		rewritten.contract = "stale-host-contract";
		await fs.writeFile(declarationPath, JSON.stringify(rewritten));
		invalidateExtensionCaches();
		resetExtensionArtifactStats();
		await collectDestinations(rows, cwd);
		stats = extensionArtifactStats();
		expect(stats.declarationCacheHits).toBe(0);
		expect(stats.declarationCacheMisses).toBe(1);
		expect(stats.loadMisses).toBe(1);
		expect(stats.declarationCacheWrites).toBe(1);
		const restored = JSON.parse(await fs.readFile(declarationPath, "utf8")) as { contract?: string };
		expect(restored.contract).not.toBe("stale-host-contract");
	});

	it("keeps the real load path for entries outside a workspace and shares in-flight loads", async () => {
		workspace = await fs.mkdtemp(path.join(os.tmpdir(), "musepi-external-"));
		cacheDir = await fs.mkdtemp(path.join(os.tmpdir(), "musepi-external-cache-"));
		process.env.MUSEPI_EXTENSION_ARTIFACT_CACHE = cacheDir;
		const pluginDir = path.join(workspace, "installed-plugin");
		await fs.mkdir(pluginDir, { recursive: true });
		const entry = path.join(pluginDir, "index.ts");
		await fs.writeFile(
			entry,
			`export const name = "external";
			export const inject = ["destinations"] as const;
			export function apply(ctx) {
				ctx.destinations.register({ id: "ext", label: "Ext", icon: "circle" });
			}`,
		);
		const rows = [{ kind: PLUGIN_MODULE_KIND, state: "active", path: entry }];
		invalidateExtensionCaches();
		resetExtensionArtifactStats();
		const results = await Promise.all([
			collectDestinations(rows, workspace),
			collectDestinations(rows, workspace),
			collectDestinations(rows, workspace),
		]);
		expect(results.map(result => result.map(item => item.id))).toEqual([["ext"], ["ext"], ["ext"]]);
		let stats = extensionArtifactStats();
		expect(stats.loadMisses).toBe(1);
		expect(stats.declarationCacheHits).toBe(0);
		expect((await fs.readdir(cacheDir)).filter(name => name.startsWith("decl-"))).toEqual([]);

		// Memory cache dropped: an outside-workspace entry loads again (never cached).
		invalidateExtensionCaches();
		resetExtensionArtifactStats();
		expect((await collectDestinations(rows, workspace)).map(item => item.id)).toEqual(["ext"]);
		stats = extensionArtifactStats();
		expect(stats.loadMisses).toBe(1);
		expect(stats.declarationCacheHits).toBe(0);
	});

	it("bounds concurrent plugin loads across entries", async () => {
		workspace = await fs.mkdtemp(path.join(os.tmpdir(), "musepi-concurrency-"));
		const rows: Array<{ kind: string; state: string; path: string }> = [];
		for (let i = 0; i < 10; i++) {
			const dir = path.join(workspace, `plugins`, `p${i}`);
			await fs.mkdir(dir, { recursive: true });
			const entry = path.join(dir, "index.ts");
			await fs.writeFile(
				entry,
				`export const name = "p${i}";
				export const inject = ["destinations"] as const;
				export async function apply(ctx) {
					await new Promise(resolve => setTimeout(resolve, 20));
					ctx.destinations.register({ id: "p${i}", label: "P${i}", icon: "circle" });
				}`,
			);
			rows.push({ kind: PLUGIN_MODULE_KIND, state: "active", path: entry });
		}
		invalidateExtensionCaches();
		resetExtensionArtifactStats();
		const items = await collectDestinations(rows, workspace);
		expect(items.map(item => item.id).sort()).toEqual(rows.map((_, i) => `p${i}`).sort());
		const stats = extensionArtifactStats();
		expect(stats.loadMisses).toBe(10);
		expect(stats.loadPeak).toBeLessThanOrEqual(EXTENSION_LOAD_CONCURRENCY);
		expect(stats.loadPeak).toBeGreaterThan(1);
	});
});

/**
 * A host that builds its own plugins publishes a manifest; the daemon must
 * serve that artifact without compiling, and must stop trusting it the moment
 * its inputs move. Both halves matter: a miss costs a recompile, a stale hit
 * ships code that no longer matches the source.
 */
describe("build-time plugin artifacts", () => {
	let fixtureDir: string | undefined;
	let artifactDir: string | undefined;

	afterEach(async () => {
		delete process.env.MUSEPI_PLUGIN_ARTIFACTS;
		invalidateExtensionCaches();
		if (fixtureDir) await fs.rm(fixtureDir, { recursive: true, force: true });
		if (artifactDir) await fs.rm(artifactDir, { recursive: true, force: true });
		fixtureDir = undefined;
		artifactDir = undefined;
	});

	it("serves the prebuilt artifact and ignores it once the entry moves", async () => {
		artifactDir = await fs.mkdtemp(path.join(os.tmpdir(), "musepi-prebuilt-"));
		fixtureDir = await fs.mkdtemp(path.join(os.tmpdir(), "musepi-prebuilt-src-"));
		const entry = path.join(fixtureDir, "page.tsx");
		await fs.writeFile(entry, 'export const MARK = "source";');
		const info = await fs.stat(entry);
		await fs.writeFile(path.join(artifactDir, "page.js"), 'export const MARK = "prebuilt";');
		await fs.writeFile(
			path.join(artifactDir, "manifest.json"),
			JSON.stringify({
				stamp: sourceStamp(entry),
				entries: {
					[entry.replaceAll("\\", "/")]: { file: "page.js", mtimeMs: info.mtimeMs, size: info.size },
				},
			}),
		);
		process.env.MUSEPI_PLUGIN_ARTIFACTS = artifactDir;

		const hit = await compileComponentModule(entry);
		expect(hit.code).toContain("prebuilt");

		// The entry changed after the build: the manifest no longer describes it.
		invalidateExtensionCaches();
		await fs.writeFile(entry, 'export const MARK = "source-two";');
		const rebuilt = await compileComponentModule(entry);
		expect(rebuilt.code).toContain("source-two");
	});
});

/**
 * Slot declarations lifted at build time are what keep the first registry call
 * from mounting every plugin. The proof is a plugin entry that cannot possibly
 * load — its `index.ts` exports nothing a plugin runtime accepts — yet the slot
 * still appears, because nothing tried to load it.
 */
describe("build-time slot declarations", () => {
	let pluginDir: string | undefined;
	let artifactDir: string | undefined;

	afterEach(async () => {
		delete process.env.MUSEPI_PLUGIN_ARTIFACTS;
		invalidateExtensionCaches();
		if (pluginDir) await fs.rm(pluginDir, { recursive: true, force: true });
		if (artifactDir) await fs.rm(artifactDir, { recursive: true, force: true });
		pluginDir = undefined;
		artifactDir = undefined;
	});

	it("assembles a slot without loading the plugin", async () => {
		pluginDir = await fs.mkdtemp(path.join(os.tmpdir(), "musepi-declared-plugin-"));
		artifactDir = await fs.mkdtemp(path.join(os.tmpdir(), "musepi-declared-artifacts-"));
		const entry = path.join(pluginDir, "index.ts");
		await fs.writeFile(entry, 'throw new Error("this module must not be loaded");');
		await fs.writeFile(path.join(artifactDir, "demo-page.js"), "export default () => null;");
		await fs.writeFile(
			path.join(artifactDir, "manifest.json"),
			JSON.stringify({
				stamp: 0,
				entries: {},
				declarations: {
					[entry.replaceAll("\\", "/")]: [
						{ slot: "main", key: "conversation", entryKinds: ["user"], file: "demo-page.js", label: "会话" },
					],
				},
			}),
		);
		process.env.MUSEPI_PLUGIN_ARTIFACTS = artifactDir;

		const components = await collectSlotComponents(
			[{ kind: "plugin-module", state: "active", path: entry }],
			process.cwd(),
		);
		expect(components).toHaveLength(1);
		expect(components[0]?.slot).toBe("main");
		expect(components[0]?.key).toBe("conversation");
		expect(components[0]?.entryKinds).toEqual(["user"]);
		expect(components[0]?.label).toBe("会话");
		expect(components[0]?.code).toBe("");
		expect(components[0]?.codeFile).toBe(path.join(artifactDir, "demo-page.js"));
	});
});

describe("build-time manifest skip decisions", () => {
	let pluginDir: string | undefined;
	let artifactDir: string | undefined;

	afterEach(async () => {
		delete process.env.MUSEPI_PLUGIN_ARTIFACTS;
		invalidateExtensionCaches();
		resetExtensionArtifactStats();
		if (pluginDir) await fs.rm(pluginDir, { recursive: true, force: true });
		if (artifactDir) await fs.rm(artifactDir, { recursive: true, force: true });
		pluginDir = undefined;
		artifactDir = undefined;
	});

	async function manifestFixture(surfaces: Record<string, boolean>, declarations: Record<string, unknown[]>) {
		pluginDir = await fs.mkdtemp(path.join(os.tmpdir(), "musepi-skip-plugin-"));
		artifactDir = await fs.mkdtemp(path.join(os.tmpdir(), "musepi-skip-artifacts-"));
		const entry = path.join(pluginDir, "index.ts");
		await fs.writeFile(entry, 'throw new Error("manifest-covered plugin must not be loaded");');
		const entryKey = entry.replaceAll("\\", "/");
		await fs.writeFile(
			path.join(artifactDir, "manifest.json"),
			JSON.stringify({
				stamp: 0,
				entries: {},
				declarations: { [entryKey]: declarations[entryKey] ?? [] },
				surfaces: { [entryKey]: surfaces },
			}),
		);
		process.env.MUSEPI_PLUGIN_ARTIFACTS = artifactDir;
		return entry;
	}

	it("treats an empty declarations row as known-empty and skips the slot load", async () => {
		const entry = await manifestFixture(
			{
				toolViews: false,
				widgets: false,
				statusBar: false,
				skins: false,
				destinations: false,
				markdownBlocks: false,
			},
			{},
		);
		resetExtensionArtifactStats();
		const components = await collectSlotComponents(
			[{ kind: PLUGIN_MODULE_KIND, state: "active", path: entry }],
			pluginDir!,
		);
		expect(components).toEqual([]);
		expect(extensionArtifactStats().loadMisses).toBe(0);
	});

	it("skips the markdown-block collector when the manifest says the plugin has none", async () => {
		const entry = await manifestFixture(
			{
				toolViews: false,
				widgets: false,
				statusBar: false,
				skins: false,
				destinations: false,
				markdownBlocks: false,
			},
			{},
		);
		resetExtensionArtifactStats();
		const views = await collectMarkdownBlockViews(
			[{ kind: PLUGIN_MODULE_KIND, state: "active", path: entry }],
			pluginDir!,
		);
		expect(views).toEqual([]);
		expect(extensionArtifactStats().loadMisses).toBe(0);
	});
});
