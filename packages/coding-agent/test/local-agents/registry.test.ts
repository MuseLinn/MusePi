import { describe, expect, it } from "bun:test";
import { bindableEngines, DRIVABLE_KINDS, validateEngineBinding } from "../../src/local-agents/binding";
import { badgeOf, BUILTIN_LOCAL_AGENTS } from "../../src/local-agents/registry";

describe("builtin registry contract (25 CLIs including dsh)", () => {
	it("carries all 25 builtin CLIs with unique ids", () => {
		expect(BUILTIN_LOCAL_AGENTS).toHaveLength(25);
		const ids = BUILTIN_LOCAL_AGENTS.map(engine => engine.id);
		expect(new Set(ids).size).toBe(25);
		expect(ids).toEqual(
			expect.arrayContaining([
				"claude",
				"codex",
				"devin",
				"cursor",
				"copilot",
				"gemini",
				"antigravity",
				"opencode",
				"cline",
				"kilo",
				"goose",
				"grok",
				"kimi",
				"qwen",
				"codebuddy",
				"qoder",
				"minimax",
				"glm",
				"kiro",
				"factory-droid",
				"auggie",
				"mistral-vibe",
				"junie",
				"iflow",
				"dsh",
			]),
		);
	});

	it("every entry has a probe command, a driver attribution, and a badge", () => {
		for (const engine of BUILTIN_LOCAL_AGENTS) {
			expect(engine.command.length).toBeGreaterThan(0);
			expect(["acp", "native", "none"]).toContain(engine.driver);
			expect(engine.badge.glyph.length).toBeGreaterThanOrEqual(2);
			expect(["accent", "success", "warning", "danger", "muted"]).toContain(engine.badge.ink);
		}
	});

	it("native drivers are exactly claude and codex; the long tail rides ACP", () => {
		const native = BUILTIN_LOCAL_AGENTS.filter(engine => engine.driver === "native").map(engine => engine.id);
		expect(native.sort()).toEqual(["claude", "codex"]);
		for (const engine of BUILTIN_LOCAL_AGENTS) {
			if (engine.driver === "acp") expect(engine.kind).toBe("acp");
		}
	});

	it("badgeOf covers the whole registry (dsbot badgeOf caliber)", () => {
		for (const engine of BUILTIN_LOCAL_AGENTS) {
			expect(badgeOf(engine.id)).toEqual(engine.badge);
		}
		expect(badgeOf("nope")).toBeUndefined();
	});

	it("acp entries declare their ACP server-mode spawn args (bare ACP binaries declare [])", () => {
		for (const engine of BUILTIN_LOCAL_AGENTS) {
			if (engine.driver === "acp") expect(engine.args).toBeDefined();
			if (engine.driver === "native") expect(engine.args).toBeUndefined();
		}
	});

	it("binding admits every detected drivable entry and refuses driver=none", () => {
		const engines = bindableEngines({ builtinExecutable: () => true });
		for (const engine of BUILTIN_LOCAL_AGENTS) {
			if (DRIVABLE_KINDS.includes(engine.kind) && engine.driver !== "none") {
				expect(validateEngineBinding(`local:${engine.id}`, engines).engineId).toBe(engine.id);
			}
		}
		const withNone = [
			...engines,
			{ id: "display-only", name: "Display Only", kind: "acp" as const, driver: "none" as const, detected: true },
		];
		expect(() => validateEngineBinding("local:display-only", withNone)).toThrow(/no driver yet/);
	});

	it("login command probes are declared only where a status subcommand exists (dsbot signedIn.args caliber)", () => {
		const withLogin = Object.fromEntries(
			BUILTIN_LOCAL_AGENTS.filter(engine => engine.loginArgs).map(engine => [engine.id, engine.loginArgs]),
		);
		expect(withLogin).toEqual({
			claude: ["auth", "status"],
			codex: ["login", "status"],
			devin: ["auth", "status"],
			cursor: ["status"],
		});
		for (const engine of BUILTIN_LOCAL_AGENTS) {
			if (engine.loginArgs) expect(engine.loginArgs.every(arg => arg.length > 0)).toBe(true);
		}
	});

	it("signIn copy strings match the dsbot engines.js table entry for entry", () => {
		// Expected table transcribed from dsbot engines.js `signIn` fields
		// (references/ds-bot/.../engines.js, line per entry in the W317
		// report). Every builtin declares one; changing either side reds.
		const expected: Record<string, string> = {
			claude: "claude",
			codex: "codex login",
			devin: "devin auth login",
			cursor: "cursor-agent login",
			copilot: "copilot",
			gemini: "gemini",
			antigravity: "agy acp --login",
			opencode: "opencode auth login",
			cline: "cline auth",
			kilo: "kilo auth",
			goose: "goose configure",
			grok: "grok",
			kimi: "kimi login",
			qwen: "qwen",
			codebuddy: "codebuddy",
			qoder: "qodercli",
			minimax: "mcode",
			glm: "glm-acp-agent --setup",
			kiro: "kiro-cli login",
			"factory-droid": "droid",
			auggie: "auggie login",
			"mistral-vibe": "vibe",
			junie: "junie",
			iflow: "iflow",
			dsh: "dsh web",
		};
		expect(BUILTIN_LOCAL_AGENTS).toHaveLength(25);
		for (const engine of BUILTIN_LOCAL_AGENTS) {
			expect(engine.signIn, engine.id).toBe(expected[engine.id]);
		}
	});

	it("every entry is enumerable through detect without throwing", async () => {
		const { detectLocalAgent } = await import("../../src/local-agents/detect");
		for (const engine of BUILTIN_LOCAL_AGENTS) {
			const row = await detectLocalAgent(engine, {
				pathEnv: "",
				homeDir: "/nonexistent-home-for-registry-test",
				platform: "linux",
				fileExists: () => false,
				runVersion: async () => ({ stdout: "", stderr: "", ok: false }),
			});
			expect(row.id).toBe(engine.id);
			expect(typeof row.detected).toBe("boolean");
			expect([true, false, null]).toContain(row.loginState);
			expect(row.driver).toBe(engine.driver);
		}
	});
});
