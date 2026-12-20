import { afterEach, describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { PLUGIN_MODULE_KIND } from "../../capability/extension-module";
import {
	collectUiThemes,
	extensionArtifactStats,
	invalidateExtensionCaches,
	invalidateExtensionPaths,
	resetExtensionArtifactStats,
} from "../extension-artifact-compiler";
import { UiThemeService } from "./ui-theme-service";

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
	tempDirs.push(dir);
	return dir;
}

function writeFile(filePath: string, content: string): void {
	fs.mkdirSync(path.dirname(filePath), { recursive: true });
	fs.writeFileSync(filePath, content, "utf8");
}

afterEach(() => {
	invalidateExtensionCaches();
	resetExtensionArtifactStats();
	while (tempDirs.length > 0) {
		fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
	}
});

describe("Cordis UI theme plugins & artifact compiler optimizations", () => {
	test("collects ctx.ui.theme with sanitized wallpaper and merges through UiThemeService.list()", async () => {
		const pluginsDir = makeTempDir("musepi-cordis-theme-plugins-");
		const agentDir = makeTempDir("musepi-cordis-theme-agent-");
		const pluginDir = path.join(pluginsDir, "velvet-pack");
		writeFile(
			path.join(pluginDir, "assets", "home.svg"),
			`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 400"><circle cx="400" cy="200" r="100" fill="#c084fc"/></svg>`,
		);
		const entryPath = path.join(pluginDir, "index.ts");
		writeFile(
			entryPath,
			`
export const name = "velvet-pack";
export const inject = ["ui"] as const;
export function apply(ctx: { ui: { theme(def: unknown): void } }) {
	ctx.ui.theme({
		id: "velvet-dark",
		label: "Velvet Night",
		mode: "dark",
		seeds: { background: "#14101a", foreground: "#f0eaf7", primary: "#c084fc" },
		syntax: { className: "#7dd3fc" },
		wallpapers: { home: { src: "assets/home.svg", opacity: 0.8 } },
	});
}
`,
		);

		resetExtensionArtifactStats();
		const rows = [{ kind: PLUGIN_MODULE_KIND, state: "active", path: entryPath }];
		const first = await collectUiThemes(rows, pluginDir);
		expect(first.errors).toEqual([]);
		expect(first.themes).toHaveLength(1);
		expect(first.themes[0]?.label).toBe("Velvet Night");
		expect(first.themes[0]?.syntax?.type).toBe("#7dd3fc");
		expect(first.themes[0]?.wallpapers?.home?.kind).toBe("svg");

		// Second call must hit the in-memory declaration cache without re-importing.
		const beforeMemHits = extensionArtifactStats().declarationMemHits;
		const second = await collectUiThemes(rows, pluginDir);
		expect(second.themes).toHaveLength(1);
		expect(extensionArtifactStats().declarationMemHits).toBeGreaterThan(beforeMemHits);

		// UiThemeService.list() merges Cordis themes with declarative/user themes.
		const service = new UiThemeService({
			pluginsDir: () => pluginsDir,
			agentDir: () => agentDir,
			cordisThemes: async () => first,
		});
		const merged = await service.list();
		expect(merged.themes.some(t => t.label === "Velvet Night")).toBe(true);
	});

	test("invalidateExtensionPaths evicts only the edited plugin and preserves unrelated cached plugins", async () => {
		const root = makeTempDir("musepi-hmr-scope-");
		const entryA = path.join(root, "plugin-a", "index.ts");
		const entryB = path.join(root, "plugin-b", "index.ts");
		writeFile(
			entryA,
			`
export const name = "plugin-a";
export const inject = ["ui"] as const;
export function apply(ctx: { ui: { theme(def: unknown): void } }) {
	ctx.ui.theme({ id: "alpha", label: "Alpha Theme", mode: "dark", seeds: { background: "#111111", primary: "#ff5500" } });
}
`,
		);
		writeFile(
			entryB,
			`
export const name = "plugin-b";
export const inject = ["ui"] as const;
export function apply(ctx: { ui: { theme(def: unknown): void } }) {
	ctx.ui.theme({ id: "beta", label: "Beta Theme", mode: "dark", seeds: { background: "#101820", primary: "#00b4d8" } });
}
`,
		);
		const rows = [
			{ kind: PLUGIN_MODULE_KIND, state: "active", path: entryA },
			{ kind: PLUGIN_MODULE_KIND, state: "active", path: entryB },
		];
		await collectUiThemes(rows, root);
		resetExtensionArtifactStats();

		// Evict ONLY plugin-a.
		invalidateExtensionPaths([path.join(root, "plugin-a", "styles.css")]);
		await collectUiThemes(rows, root);
		const stats = extensionArtifactStats();
		// plugin-b still hit memory cache; plugin-a reloaded.
		expect(stats.declarationMemHits).toBe(1);
		expect(stats.loadMisses).toBe(1);
	});
});
