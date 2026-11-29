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
import { PresetsService } from "./presets-service";
import { collectProfilePresetDefinitions } from "../../extensibility/plugins/profile/profile-presets";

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
