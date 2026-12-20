import { afterEach, describe, expect, it } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { loadCapability, reset as resetCapabilities } from "../../src/capability";
import { type Skill, skillCapability } from "../../src/capability/skill";
import { type SlashCommand, slashCommandCapability } from "../../src/capability/slash-command";
import "../../src/discovery";
import { expandSlashCommand, loadSlashCommands } from "../../src/extensibility/slash-commands";

const REPO_ROOT = path.resolve(import.meta.dir, "../../../..");
const VALIDATOR_PATH = path.join(REPO_ROOT, "packages/client/ui-theme/skills/theme/scripts/validate-theme.ts");

const tempDirs: string[] = [];

afterEach(() => {
	resetCapabilities();
	for (const dir of tempDirs.splice(0)) {
		fs.rmSync(dir, { recursive: true, force: true });
	}
});

function makeTempDir(): string {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "musepi-theme-cmd-test-"));
	tempDirs.push(dir);
	return dir;
}

async function runValidator(themePath: string): Promise<{ code: number; stdout: string; stderr: string }> {
	const proc = Bun.spawn(["bun", "run", VALIDATOR_PATH, themePath], {
		stdout: "pipe",
		stderr: "pipe",
	});
	const [stdout, stderr, code] = await Promise.all([
		new Response(proc.stdout).text(),
		new Response(proc.stderr).text(),
		proc.exited,
	]);
	return { code, stdout, stderr };
}

describe("Cordis plugin theme skill & /theme command", () => {
	it("discovers the theme skill from @musepi/client-ui-theme via musepi-plugins", async () => {
		resetCapabilities();
		const loaded = await loadCapability<Skill>(skillCapability.id, { cwd: REPO_ROOT });
		const themeSkill = loaded.items.find(skill => skill.name === "theme");
		expect(themeSkill).toBeDefined();
		expect(themeSkill?.pluginId).toBe("@musepi/client-ui-theme");
		expect(themeSkill?._source.provider).toBe("musepi-plugins");
		expect(themeSkill?._source.level).toBe("native");
	});

	it("discovers /theme from @musepi/client-ui-theme and expands arguments", async () => {
		resetCapabilities();
		const loaded = await loadCapability<SlashCommand>(slashCommandCapability.id, { cwd: REPO_ROOT });
		const themeCmd = loaded.items.find(cmd => cmd.name === "theme");
		expect(themeCmd).toBeDefined();
		expect(themeCmd?.pluginId).toBe("@musepi/client-ui-theme");
		expect(themeCmd?.level).toBe("native");
		expect(themeCmd?._source.provider).toBe("musepi-plugins");
		expect(themeCmd?._source.level).toBe("native");

		const commands = await loadSlashCommands({ cwd: REPO_ROOT });
		const expanded = expandSlashCommand("/theme cyberpunk neon", commands);
		expect(expanded).not.toBe("/theme cyberpunk neon");
		expect(expanded).toContain("skill://theme/SKILL.md");
		expect(expanded).toContain("cyberpunk neon");
	});

	it("validates a good JSONC theme with a safe animated SVG wallpaper", async () => {
		const dir = makeTempDir();
		fs.mkdirSync(path.join(dir, "assets"), { recursive: true });
		fs.writeFileSync(
			path.join(dir, "assets/home.svg"),
			`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100">
				<style>
					@keyframes pulse { from { opacity: 0.2; } to { opacity: 0.4; } }
					.orb { animation: pulse 4s ease-in-out infinite alternate; }
					@media (prefers-reduced-motion: reduce) { .orb { animation: none; } }
				</style>
				<circle class="orb" cx="50" cy="50" r="30" fill="#5eead4" />
			</svg>`,
		);
		const themePath = path.join(dir, "aurora-pine.jsonc");
		fs.writeFileSync(
			themePath,
			`{
				// JSONC comment allowed
				"id": "aurora-pine",
				"label": "Aurora Pine",
				"mode": "dark",
				"seeds": {
					"background": "#0f1715",
					"card": "#16211e",
					"foreground": "#e4f0ec",
					"primary": "#5eead4",
				},
				"syntax": {
					"comment": "#6d8880",
					"keyword": "#a78bfa",
				},
				"wallpapers": {
					"home": { "src": "assets/home.svg", "rendering": "auto", "opacity": 0.9 }
				}
			}`,
		);
		const result = await runValidator(themePath);
		expect(result.code).toBe(0);
		expect(result.stdout).toContain("OK:");
	});

	it("rejects reserved built-in theme IDs", async () => {
		const dir = makeTempDir();
		const themePath = path.join(dir, "nord.json");
		fs.writeFileSync(
			themePath,
			JSON.stringify({
				id: "nord",
				label: "Custom Nord Clone",
				mode: "dark",
				seeds: { background: "#111827", foreground: "#f3f4f6", primary: "#60a5fa" },
			}),
		);
		const result = await runValidator(themePath);
		expect(result.code).toBe(1);
		expect(result.stderr).toContain("Reserved built-in theme id");
	});

	it("rejects low contrast foreground/background pairs", async () => {
		const dir = makeTempDir();
		const themePath = path.join(dir, "low-contrast.json");
		fs.writeFileSync(
			themePath,
			JSON.stringify({
				id: "low-contrast-demo",
				label: "Low Contrast",
				mode: "dark",
				seeds: { background: "#222222", foreground: "#444444", primary: "#60a5fa" },
			}),
		);
		const result = await runValidator(themePath);
		expect(result.code).toBe(1);
		expect(result.stderr).toContain("Low contrast");
	});

	it("rejects SVG wallpapers containing <script>", async () => {
		const dir = makeTempDir();
		fs.writeFileSync(
			path.join(dir, "bad.svg"),
			`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><script>alert(1)</script></svg>`,
		);
		const themePath = path.join(dir, "bad-svg.json");
		fs.writeFileSync(
			themePath,
			JSON.stringify({
				id: "bad-svg-demo",
				label: "Bad SVG",
				mode: "dark",
				seeds: { background: "#0f1715", foreground: "#e4f0ec", primary: "#5eead4" },
				wallpapers: { home: { src: "bad.svg" } },
			}),
		);
		const result = await runValidator(themePath);
		expect(result.code).toBe(1);
		expect(result.stderr).toContain("forbidden active element");
	});

	it("rejects .gif wallpapers", async () => {
		const dir = makeTempDir();
		fs.writeFileSync(path.join(dir, "anim.gif"), "GIF89a");
		const themePath = path.join(dir, "bad-gif.json");
		fs.writeFileSync(
			themePath,
			JSON.stringify({
				id: "bad-gif-demo",
				label: "Bad GIF",
				mode: "dark",
				seeds: { background: "#0f1715", foreground: "#e4f0ec", primary: "#5eead4" },
				wallpapers: { home: { src: "anim.gif" } },
			}),
		);
		const result = await runValidator(themePath);
		expect(result.code).toBe(1);
		expect(result.stderr).toContain(".gif wallpapers are not supported");
	});
});
