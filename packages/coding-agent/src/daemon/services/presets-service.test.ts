/**
 * `PresetsService.save` writes one declaration row into the profile patch.
 *
 * That is the path creator mode now uses through `plugin_manager save_preset`,
 * the same one the agent preset settings page uses through `presets.save`. The
 * regression this pins: a save that lands somewhere the reader does not look
 * would make a preset look saved and never reach a session.
 *
 * `homeDir` is injected, so this suite writes into its own tree instead of the
 * developer's profile.
 */
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { collectProfilePresetDefinitions } from "../../extensibility/plugins/profile/profile-presets";
import { PresetsService } from "./presets-service";

let home: string;
let cwd: string;
let broadcast: number;

function service(): PresetsService {
	// `PresetsService` reads the working directory off the daemon host, which is
	// where a relative extension id resolves; the test host only needs that one
	// method plus the injected preset dependencies.
	return new PresetsService({
		cwd: () => cwd,
		get: () => undefined,
		persistHeaderPatch: async () => {},
		modesDir: () => path.join(home, ".musepi", "presets"),
		homeDir: () => home,
		knownExtensions: async () => [],
		broadcastModesChanged: () => {
			broadcast += 1;
		},
	} as never);
}

beforeEach(() => {
	home = fs.mkdtempSync(path.join(os.tmpdir(), "musepi-presets-save-"));
	cwd = fs.mkdtempSync(path.join(os.tmpdir(), "musepi-presets-cwd-"));
	broadcast = 0;
});

afterEach(() => {
	fs.rmSync(home, { recursive: true, force: true });
	fs.rmSync(cwd, { recursive: true, force: true });
});

describe("PresetsService.save", () => {
	it("writes a declaration row the profile reader projects back", async () => {
		const presets = service();
		await presets.save({
			id: "review",
			label: "Review",
			description: "Reviews changes only.",
			extensions: [],
			settings: { "tools.todo": false },
		});

		// Find where the write landed instead of assuming one path shape.
		const found: string[] = [];
		const walk = (dir: string): void => {
			if (!fs.existsSync(dir)) return;
			for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
				const full = path.join(dir, entry.name);
				if (entry.isDirectory()) walk(full);
				else if (entry.name.endsWith(".yml")) {
					const text = fs.readFileSync(full, "utf8");
					if (text.includes("preset-review")) found.push(full);
				}
			}
		};
		walk(home);
		// A save that silently lands nowhere would pass a weaker check.
		expect(found.length).toBe(1);
		expect(fs.readFileSync(found[0]!, "utf8")).toContain("id: review");

		const definitions = await collectProfilePresetDefinitions(cwd, home);
		expect(definitions.map(def => def.id)).toContain("review");
		expect(broadcast).toBeGreaterThan(0);
	});

	it("refuses to overwrite a built-in preset", async () => {
		await expect(service().save({ id: "creator", label: "Mine" })).rejects.toThrow(/built-in/);
	});

	it("reports validation errors instead of writing a broken declaration", async () => {
		await expect(service().save({ id: "bad id!", label: "Bad" })).rejects.toThrow();
	});
});

describe("PresetsService.agentPresets discovery", () => {
	it("surfaces workspace .agents/agents/*.md and installed plugin agents cleanly", async () => {
		const wsAgents = path.join(cwd, ".agents", "agents");
		fs.mkdirSync(wsAgents, { recursive: true });
		fs.writeFileSync(
			path.join(wsAgents, "local-reviewer.md"),
			"---\nname: local-reviewer\ndescription: Reviews workspace PRs.\n---\n\nFocus on correctness.\n",
		);
		// Non-markdown files in the directory must never be surfaced.
		fs.writeFileSync(path.join(wsAgents, ".env"), "SECRET_TOKEN=should-not-leak\n");

		const geminiPluginAgents = path.join(home, ".gemini", "config", "plugins", "re-craft-studio", "agents");
		fs.mkdirSync(geminiPluginAgents, { recursive: true });
		fs.writeFileSync(
			path.join(geminiPluginAgents, "reverse-investigator.md"),
			"---\nname: reverse-investigator\ndescription: Read-only reverse-engineering specialist.\n---\n\nInvestigate binaries.\n",
		);
		fs.writeFileSync(
			path.join(geminiPluginAgents, "fidelity-auditor.md"),
			"---\nname: fidelity-auditor\ndescription: Independent acceptance auditor.\n---\n\nAudit thoroughly.\n",
		);
		// Duplicate id colliding with workspace agent must be deduped (workspace wins).
		fs.writeFileSync(
			path.join(geminiPluginAgents, "local-reviewer.md"),
			"---\nname: local-reviewer\ndescription: Plugin shadow that must not win.\n---\n\nShadow body.\n",
		);

		const musepiPluginAgents = path.join(
			home,
			".musepi",
			"plugins",
			"cache",
			"plugins",
			"acme___design-helper___1.0.0",
			"agents",
		);
		fs.mkdirSync(musepiPluginAgents, { recursive: true });
		fs.writeFileSync(
			path.join(musepiPluginAgents, "token-checker.md"),
			"---\nname: token-checker\ndescription: Audits CSS design tokens.\n---\n\nCheck tokens.\n",
		);

		const presets = service();
		const res = (await presets.agentPresets({})) as {
			presets: Array<{ id: string; name: string; description?: string; source: string; builtin?: boolean }>;
		};

		const byId = new Map(res.presets.map(p => [p.id, p]));
		expect(byId.get("work")?.builtin).toBe(true);
		expect(byId.get("work")?.source).toBe("file");

		const local = byId.get("local-reviewer");
		expect(local?.source).toBe("workspace");
		expect(local?.description).toBe("Reviews workspace PRs.");

		const rev = byId.get("reverse-investigator");
		expect(rev?.source).toBe("plugin:re-craft-studio");
		expect(rev?.name).toBe("reverse-investigator");
		expect(rev?.description).toBe("Read-only reverse-engineering specialist.");

		const auditor = byId.get("fidelity-auditor");
		expect(auditor?.source).toBe("plugin:re-craft-studio");

		const checker = byId.get("token-checker");
		expect(checker?.source).toBe("plugin:design-helper");

		// Deduplication: local-reviewer appears only once.
		expect(res.presets.filter(p => p.id === "local-reviewer").length).toBe(1);
		// Secrets / non-md files never surfaced.
		expect(res.presets.some(p => p.id.includes("env"))).toBe(false);

		// agentPresets.read reads discovered markdown agent verbatim.
		const doc = (await presets.agentPreset({ id: "reverse-investigator" })) as {
			id: string;
			source: string;
			document: string;
		};
		expect(doc.id).toBe("reverse-investigator");
		expect(doc.source).toBe("plugin:re-craft-studio");
		expect(doc.document).toContain("Investigate binaries.");
	});

	it("succeeds gracefully when workspace and plugin directories do not exist", async () => {
		const presets = service();
		const res = (await presets.agentPresets({})) as {
			presets: Array<{ id: string; source: string; builtin?: boolean }>;
		};
		expect(res.presets.some(p => p.id === "work" && p.builtin === true)).toBe(true);
	});
});
