import { afterEach, describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { strToU8, zipSync } from "fflate";
import { UiThemeService } from "./ui-theme-service";

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
	tempDirs.push(dir);
	return dir;
}

function writeFile(filePath: string, content: string | Buffer): void {
	fs.mkdirSync(path.dirname(filePath), { recursive: true });
	fs.writeFileSync(filePath, content);
}

afterEach(() => {
	while (tempDirs.length > 0) {
		const dir = tempDirs.pop()!;
		fs.rmSync(dir, { recursive: true, force: true });
	}
});

describe("UiThemeService", () => {
	test("loads Antigravity plugin bundles with paired dark/light labels and sanitized wallpapers", async () => {
		const pluginsDir = makeTempDir("musepi-themes-plugins-");
		const agentDir = makeTempDir("musepi-themes-agent-");
		const pluginDir = path.join(pluginsDir, "aurora-suite");
		writeFile(path.join(pluginDir, "plugin.json"), JSON.stringify({ name: "aurora-suite", description: "Test" }));
		writeFile(
			path.join(pluginDir, "assets", "home.svg"),
			`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 600">
				<style>@keyframes glow { 0% { opacity: 0.4; } 100% { opacity: 0.9; } } .c { animation: glow 6s infinite; }</style>
				<circle class="c" cx="400" cy="300" r="120" fill="#7aa2f7"/>
			</svg>`,
		);
		// Minimal valid 1x1 PNG header + body bytes for magic-byte verification.
		const pngBytes = Buffer.from([
			0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
		]);
		writeFile(path.join(pluginDir, "assets", "chat.png"), pngBytes);
		writeFile(
			path.join(pluginDir, "themes", "aurora-dark.json"),
			`{
				// JSONC comment
				"id": "aurora-dark",
				"label": "Aurora Mist",
				"mode": "dark",
				"seeds": { "background": "#101420", "foreground": "#eef2ff", "primary": "#7aa2f7", },
				"syntax": { "className": "#7dcfff", "keyword": "#bb9af7" },
				"wallpapers": {
					"home": { "src": "assets/home.svg", "opacity": 0.7 },
					"chat": { "src": "assets/chat.png", "rendering": "pixelated" }
				}
			}`,
		);
		writeFile(
			path.join(pluginDir, "themes", "aurora-light.json"),
			JSON.stringify({
				id: "aurora-light",
				label: "Aurora Mist",
				mode: "light",
				seeds: { background: "#f5f7ff", foreground: "#1e2433", primary: "#3b5bdb" },
			}),
		);

		const service = new UiThemeService({ pluginsDir: () => pluginsDir, agentDir: () => agentDir });
		const { themes, errors } = await service.list();
		expect(errors).toEqual([]);
		expect(themes).toHaveLength(2);
		const dark = themes.find(t => t.mode === "dark")!;
		const light = themes.find(t => t.mode === "light")!;
		expect(dark.label).toBe("Aurora Mist");
		expect(light.label).toBe("Aurora Mist");
		expect(dark.syntax?.type).toBe("#7dcfff");
		expect(dark.syntax?.keyword).toBe("#bb9af7");
		expect(dark.wallpapers?.home?.kind).toBe("svg");
		expect(dark.wallpapers?.home?.opacity).toBe(0.7);
		expect(dark.wallpapers?.chat?.kind).toBe("raster");
		expect(dark.wallpapers?.chat?.rendering).toBe("pixelated");
	});

	test("supports MusePi package.json musepi.themes inside node_modules", async () => {
		const pluginsDir = makeTempDir("musepi-themes-plugins-");
		const agentDir = makeTempDir("musepi-themes-agent-");
		const pkgDir = path.join(pluginsDir, "node_modules", "@acme", "theme-cobalt");
		writeFile(
			path.join(pkgDir, "package.json"),
			JSON.stringify({ name: "@acme/theme-cobalt", musepi: { label: "Cobalt Pack", themes: "palettes" } }),
		);
		writeFile(
			path.join(pkgDir, "palettes", "cobalt.jsonc"),
			JSON.stringify({
				id: "cobalt",
				label: "Cobalt Drift",
				mode: "dark",
				seeds: { background: "#0d1b2a", foreground: "#e0e1dd", primary: "#48cae4" },
			}),
		);

		const service = new UiThemeService({ pluginsDir: () => pluginsDir, agentDir: () => agentDir });
		const { themes, errors } = await service.list();
		expect(errors).toEqual([]);
		expect(themes).toHaveLength(1);
		expect(themes[0]!.pluginName).toBe("Cobalt Pack");
		expect(themes[0]!.label).toBe("Cobalt Drift");
	});

	test("rejects reserved built-in names, malicious SVGs, path traversal, gif, and spoofed PNGs", async () => {
		const pluginsDir = makeTempDir("musepi-themes-sec-");
		const agentDir = makeTempDir("musepi-themes-agent-");
		const pluginDir = path.join(pluginsDir, "bad-pack");
		writeFile(path.join(pluginDir, "plugin.json"), JSON.stringify({ name: "bad-pack" }));
		writeFile(path.join(pluginDir, "assets", "evil.svg"), '<svg viewBox="0 0 10 10"><script>alert(1)</script></svg>');
		writeFile(path.join(pluginDir, "assets", "fake.png"), "not actually a png");
		writeFile(path.join(pluginDir, "assets", "anim.gif"), "GIF89a");
		writeFile(
			path.join(pluginDir, "themes", "reserved.json"),
			JSON.stringify({ id: "my-cat", label: "Catppuccin", mode: "dark", seeds: { background: "#000000" } }),
		);
		writeFile(
			path.join(pluginDir, "themes", "unsafe-assets.json"),
			JSON.stringify({
				id: "unsafe-assets",
				label: "Unsafe Assets",
				mode: "dark",
				seeds: { background: "#111111", foreground: "#eeeeee", primary: "#ffaa00" },
				wallpapers: {
					home: { src: "../outside.svg" },
					chat: { src: "assets/evil.svg" },
					chatColumn: { src: "assets/fake.png" },
				},
			}),
		);
		writeFile(
			path.join(pluginDir, "themes", "gif-theme.json"),
			JSON.stringify({
				id: "gif-theme",
				label: "Gif Theme",
				mode: "dark",
				wallpapers: { home: { src: "assets/anim.gif" } },
			}),
		);

		const service = new UiThemeService({ pluginsDir: () => pluginsDir, agentDir: () => agentDir });
		const { themes, errors } = await service.list();
		expect(themes.some(t => t.label === "Catppuccin")).toBe(false);
		const unsafe = themes.find(t => t.rawId === "unsafe-assets");
		expect(unsafe).toBeTruthy();
		expect(unsafe?.wallpapers).toBeUndefined();
		expect(errors.some(e => e.error.includes("reserved"))).toBe(true);
		expect(errors.some(e => e.error.includes("invalid relative path"))).toBe(true);
		expect(errors.some(e => e.error.includes("rejected SVG"))).toBe(true);
		expect(errors.some(e => e.error.includes("invalid image signature"))).toBe(true);
		expect(errors.some(e => e.error.includes(".gif"))).toBe(true);
	});

	test("imports and removes standalone user themes and emits onChanged", async () => {
		const pluginsDir = makeTempDir("musepi-themes-plugins-");
		const agentDir = makeTempDir("musepi-themes-agent-");
		let changed = 0;
		const service = new UiThemeService({
			pluginsDir: () => pluginsDir,
			agentDir: () => agentDir,
			onChanged: () => {
				changed++;
			},
		});

		const imp = service.importTheme({
			filename: "ember.jsonc",
			content: `{
				// user imported theme
				"id": "ember-night",
				"label": "Ember Night",
				"mode": "dark",
				"seeds": { "background": "#1b1412", "foreground": "#f5ebe0", "primary": "#f08a5d" },
			}`,
		});
		expect(imp.ok).toBe(true);
		expect(imp.theme?.id).toBe("user:ember-night");
		expect(changed).toBe(1);
		expect((await service.list()).themes.map(t => t.id)).toContain("user:ember-night");

		const rem = service.removeTheme({ id: "user:ember-night" });
		expect(rem.ok).toBe(true);
		expect(changed).toBe(2);
		expect((await service.list()).themes.map(t => t.id)).not.toContain("user:ember-night");
	});

	test("enforces 32-theme cap per plugin and later-plugin override per (mode, label)", async () => {
		const pluginsDir = makeTempDir("musepi-themes-cap-");
		const agentDir = makeTempDir("musepi-themes-agent-");
		const aDir = path.join(pluginsDir, "a-first");
		writeFile(path.join(aDir, "plugin.json"), JSON.stringify({ name: "a-first" }));
		for (let i = 0; i < 34; i++) {
			const id = `t${String(i).padStart(2, "0")}`;
			writeFile(
				path.join(aDir, "themes", `${id}.json`),
				JSON.stringify({
					id,
					label: `Theme ${id}`,
					mode: "dark",
					seeds: { background: "#111111", primary: "#112233" },
				}),
			);
		}
		const bDir = path.join(pluginsDir, "b-second");
		writeFile(path.join(bDir, "plugin.json"), JSON.stringify({ name: "b-second" }));
		writeFile(
			path.join(bDir, "themes", "override.json"),
			JSON.stringify({
				id: "override",
				label: "Theme t00",
				mode: "dark",
				seeds: { background: "#222222", primary: "#ff5500" },
			}),
		);

		const service = new UiThemeService({ pluginsDir: () => pluginsDir, agentDir: () => agentDir });
		const { themes, errors } = await service.list();
		expect(themes).toHaveLength(32);
		expect(themes.find(t => t.label === "Theme t00")?.seeds.primary).toBe("#ff5500");
		expect(errors.some(e => e.error.includes("32 themes"))).toBe(true);
	});

	test("preserves declarative wallpaper interaction on plugin themes and warns on standalone JSONC wallpapers", async () => {
		const pluginsDir = makeTempDir("musepi-themes-int-");
		const agentDir = makeTempDir("musepi-themes-agent-");
		const pluginDir = path.join(pluginsDir, "flux-pack");
		writeFile(path.join(pluginDir, "plugin.json"), JSON.stringify({ name: "flux-pack" }));
		writeFile(
			path.join(pluginDir, "assets", "home.svg"),
			`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><circle cx="50" cy="50" r="30" fill="#7aa2f7"/></svg>`,
		);
		writeFile(
			path.join(pluginDir, "themes", "flux.json"),
			JSON.stringify({
				id: "flux",
				label: "Flux Studio",
				mode: "dark",
				seeds: { background: "#11131a", foreground: "#eceff4", primary: "#7aa2f7" },
				wallpapers: {
					home: {
						src: "assets/home.svg",
						opacity: 0.85,
						interaction: { parallax: 14, spotlight: true, asciiField: true, rippleOnClick: false },
					},
				},
			}),
		);
		const service = new UiThemeService({ pluginsDir: () => pluginsDir, agentDir: () => agentDir });
		const { themes, errors } = await service.list();
		expect(errors).toEqual([]);
		expect(themes[0]?.wallpapers?.home?.interaction).toEqual({
			parallax: 14,
			spotlight: true,
			asciiField: true,
		});

		const imp = service.importTheme({
			filename: "with-wp.json",
			content: JSON.stringify({
				id: "with-wp",
				label: "With Wallpaper",
				mode: "dark",
				wallpapers: { home: { src: "assets/home.svg" } },
			}),
		});
		expect(imp.ok).toBe(true);
		expect(imp.warning).toContain(".zip");
	});

	test("importBundle unpacks wrapped zip with paired themes + assets and rejects unsafe entries", async () => {
		const pluginsDir = makeTempDir("musepi-themes-zip-p-");
		const agentDir = makeTempDir("musepi-themes-zip-a-");
		let changed = 0;
		const service = new UiThemeService({
			pluginsDir: () => pluginsDir,
			agentDir: () => agentDir,
			onChanged: () => {
				changed++;
			},
		});

		const pngBytes = new Uint8Array([
			0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
		]);
		const goodZip = zipSync({
			"my-suite-main/plugin.json": strToU8(JSON.stringify({ name: "My Suite" })),
			"my-suite-main/themes/suite-light.json": strToU8(
				JSON.stringify({
					id: "suite-light",
					label: "Harbor Glow",
					mode: "light",
					seeds: { background: "#faf8f4", foreground: "#1e1b18", primary: "#2b6cb0" },
					wallpapers: {
						home: {
							src: "assets/home.svg",
							interaction: { parallax: 10, spotlight: true },
						},
					},
				}),
			),
			"my-suite-main/themes/suite-dark.json": strToU8(
				JSON.stringify({
					id: "suite-dark",
					label: "Harbor Glow",
					mode: "dark",
					seeds: { background: "#111520", foreground: "#edf2f7", primary: "#63b3ed" },
					wallpapers: { chat: { src: "assets/chat.png" } },
				}),
			),
			"my-suite-main/assets/home.svg": strToU8(
				`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 100"><rect width="200" height="100" fill="#abc"/></svg>`,
			),
			"my-suite-main/assets/chat.png": pngBytes,
			"my-suite-main/assets/evil.svg": strToU8(`<svg viewBox="0 0 10 10"><script>alert(1)</script></svg>`),
			"my-suite-main/assets/anim.gif": strToU8("GIF89a"),
		});
		const res = service.importBundle({
			filename: "harbor.zip",
			zipBase64: Buffer.from(goodZip).toString("base64"),
		});
		expect(res.ok).toBe(true);
		expect(res.bundleId).toBe("my-suite");
		expect(res.themes).toHaveLength(2);
		expect(res.warnings?.some(w => w.includes("evil.svg"))).toBe(true);
		expect(res.warnings?.some(w => w.includes(".gif"))).toBe(true);
		const light = res.themes?.find(t => t.mode === "light");
		expect(light?.wallpapers?.home?.interaction).toEqual({ parallax: 10, spotlight: true });
		expect(changed).toBe(1);

		const slipZip = zipSync({
			"../escape.json": strToU8(JSON.stringify({ id: "bad", label: "Bad" })),
		});
		const slipRes = service.importBundle({
			filename: "slip.zip",
			zipBase64: Buffer.from(slipZip).toString("base64"),
		});
		expect(slipRes.ok).toBe(false);
		expect(slipRes.error).toContain("Unsafe path");

		// removeTheme deletes one variant leaving the bundle intact, then deletes the bundle when emptied.
		const bundleDir = path.join(agentDir, "themes", "gui", "my-suite");
		expect(fs.existsSync(bundleDir)).toBe(true);
		expect(service.removeTheme({ id: "user:suite-light" }).ok).toBe(true);
		expect(fs.existsSync(bundleDir)).toBe(true);
		expect(service.removeTheme({ id: "user:suite-dark" }).ok).toBe(true);
		expect(fs.existsSync(bundleDir)).toBe(false);
		expect(changed).toBe(3);
	});

	test("removeTheme deletes paired user bundle themes in one call and removes standalone themes", () => {
		const pluginsDir = makeTempDir("musepi-themes-rem-p-");
		const agentDir = makeTempDir("musepi-themes-rem-a-");
		const service = new UiThemeService({ pluginsDir: () => pluginsDir, agentDir: () => agentDir });

		const zip = zipSync({
			"plugin.json": strToU8(JSON.stringify({ name: "pair-pack" })),
			"themes/p-light.json": strToU8(JSON.stringify({ id: "p-light", label: "Pair Pack", mode: "light" })),
			"themes/p-dark.json": strToU8(JSON.stringify({ id: "p-dark", label: "Pair Pack", mode: "dark" })),
		});
		const imported = service.importBundle({ filename: "pair.zip", zipBase64: Buffer.from(zip).toString("base64") });
		expect(imported.ok).toBe(true);
		const bundleDir = path.join(agentDir, "themes", "gui", "pair-pack");
		expect(fs.existsSync(bundleDir)).toBe(true);
		expect(service.removeTheme({ ids: ["user:p-light", "user:p-dark"] }).ok).toBe(true);
		expect(fs.existsSync(bundleDir)).toBe(false);
		expect(service.removeTheme({ id: "plugin:foo:bar" }).ok).toBe(false);
	});

	test("persists and validates synced theme preferences while keeping .preference.json invisible in themes.list", async () => {
		const pluginsDir = makeTempDir("musepi-themes-pref-p-");
		const agentDir = makeTempDir("musepi-themes-pref-a-");
		const broadcasted: unknown[] = [];
		const service = new UiThemeService({
			pluginsDir: () => pluginsDir,
			agentDir: () => agentDir,
			onPreferenceChanged: pref => {
				broadcasted.push(pref);
			},
		});

		expect(service.getPreference()).toBeNull();

		// Invalid payloads are rejected without persisting or broadcasting.
		expect(service.setPreference(null).ok).toBe(false);
		expect(service.setPreference([]).ok).toBe(false);
		expect(service.setPreference({ unifiedMode: "yes" }).ok).toBe(false);
		expect(service.setPreference({ wallpaperVeilMode: "opaque" }).ok).toBe(false);
		expect(service.setPreference({ accent: "neon" }).ok).toBe(false);
		expect(service.setPreference({ customAccent: "red" }).ok).toBe(false);
		expect(service.setPreference({ customAccent: "#12345" }).ok).toBe(false);
		expect(service.setPreference({ darkThemeId: "x".repeat(129) }).ok).toBe(false);
		expect(service.setPreference({ lightThemeId: "bad\u0000id" }).ok).toBe(false);
		expect(broadcasted).toHaveLength(0);
		expect(service.getPreference()).toBeNull();

		const saved = service.setPreference({
			unifiedMode: true,
			unifiedThemeId: "pair:aurora mist",
			lightThemeId: "default",
			darkThemeId: "user:ember-night",
			strongContrast: true,
			wallpapersEnabled: false,
			wallpaperVeilMode: "subtle",
			accent: "custom",
			customAccent: "#AABBCC",
		});
		expect(saved.ok).toBe(true);
		expect(saved.preference).toMatchObject({
			unifiedMode: true,
			unifiedThemeId: "pair:aurora mist",
			lightThemeId: "default",
			darkThemeId: "user:ember-night",
			strongContrast: true,
			wallpapersEnabled: false,
			wallpaperVeilMode: "subtle",
			accent: "custom",
			customAccent: "#aabbcc",
		});
		expect(typeof saved.preference?.updatedAt).toBe("number");
		expect(broadcasted).toHaveLength(1);

		// A fresh service instance reads the persisted preference from disk.
		const reader = new UiThemeService({ pluginsDir: () => pluginsDir, agentDir: () => agentDir });
		expect(reader.getPreference()).toEqual(saved.preference!);

		// .preference.json is a dotfile and must not appear as a discovered theme.
		const listed = await reader.list({ force: true });
		expect(listed.themes).toEqual([]);
		expect(listed.errors).toEqual([]);
	});

	test("startWatcher detects direct .json writes, ignores dotfiles, and stopWatcher cleans up", async () => {
		const pluginsDir = makeTempDir("musepi-themes-watch-p-");
		const agentDir = makeTempDir("musepi-themes-watch-a-");
		const guiDir = path.join(agentDir, "themes", "gui");
		let changed = 0;
		const service = new UiThemeService({
			pluginsDir: () => pluginsDir,
			agentDir: () => agentDir,
			onChanged: () => {
				changed++;
			},
		});

		service.startWatcher();
		service.startWatcher(); // idempotent
		try {
			// Prime the cache before writing directly to disk.
			expect((await service.list()).themes).toEqual([]);
			await Bun.sleep(150);

			// Dotfiles and staging directories must be ignored.
			service.setPreference({ strongContrast: true });
			writeFile(path.join(guiDir, ".import-staging", "draft.json"), JSON.stringify({ id: "draft", label: "Draft" }));
			await Bun.sleep(450);
			expect(changed).toBe(0);

			// Direct theme file write must invalidate cache and fire onChanged after debounce.
			writeFile(
				path.join(guiDir, "live-night.json"),
				JSON.stringify({
					id: "live-night",
					label: "Live Night",
					mode: "dark",
					seeds: { background: "#101218", foreground: "#edf2f7", primary: "#63b3ed" },
				}),
			);

			const deadline = Date.now() + 5_000;
			while (changed === 0 && Date.now() < deadline) {
				await Bun.sleep(50);
			}
			expect(changed).toBeGreaterThanOrEqual(1);
			const after = await service.list();
			expect(after.themes.map(t => t.id)).toContain("user:live-night");

			// Stopping clears any pending debounce timer and prevents subsequent callbacks.
			const countBeforeStop = changed;
			writeFile(
				path.join(guiDir, "after-stop.json"),
				JSON.stringify({ id: "after-stop", label: "After Stop", mode: "dark" }),
			);
			await service.stopWatcher();
			await service.stopWatcher(); // idempotent
			await Bun.sleep(400);
			expect(changed).toBe(countBeforeStop);
		} finally {
			await service.stopWatcher();
		}
	});
});
