import { describe, expect, it } from "bun:test";
import { resolveActiveSection, SECTION_ALIAS } from "../src/lib/settings-nav";

/**
 * MCP servers and connectors were unified into the Extensions & Plugins hub
 * (`skills` in `SettingsNav`).
 *
 * The retired `mcp` page id still appears in saved deep links; this pins that
 * it resolves to the unified hub rather than falling back to the default page.
 */
const NAV_IDS = new Set(["overview", "appearance", "skills", "subagents", "commands", "hooks", "modes", "browser"]);

describe("settings navigation", () => {
	it("routes the retired MCP page id to the unified plugins hub", () => {
		expect(SECTION_ALIAS.mcp).toBe("skills");
		expect(resolveActiveSection("mcp", NAV_IDS)).toBe("skills");
		expect(resolveActiveSection("skills", NAV_IDS)).toBe("skills");
	});

	it("keeps an unknown section landing on the default page", () => {
		expect(resolveActiveSection("no-such-section", NAV_IDS)).toBe("overview");
	});
});
