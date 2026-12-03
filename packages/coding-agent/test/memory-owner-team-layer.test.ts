import { describe, expect, it } from "bun:test";
import type { Settings } from "@musepi/pi-coding-agent/config/settings";
import { isGlobalMemoryScopeAvailable } from "@musepi/pi-coding-agent/memory-backend/global-scope";
import { loadMnemopiConfig } from "@musepi/pi-coding-agent/mnemopi/config";

/**
 * The team layer for an identity-owned session.
 *
 * A bot's memory lives in its own bank, so `retain scope: global` needs a
 * destination that every identity can read — the shared bank. Both halves are
 * asserted here because either one alone is a silent failure: a write target
 * without the availability gate means the tool refuses a scope that would have
 * worked, and the gate without the target means the tool accepts one that
 * throws.
 */

/** The narrow slice these two functions read. */
function fakeSettings(value: unknown): Settings {
	return {
		getCwd: () => "/work/project",
		get: (key: string) => {
			if (key === "mnemopi.scoping") return value;
			if (key === "memory.backend") return "mnemopi";
			return undefined;
		},
		getExtension: (key: string) => (key === "mnemopi.scoping" ? value : undefined),
	} as unknown as Settings;
}

describe("identity-owned memory scope", () => {
	it("keeps the shared bank writable for a bot, whatever the scoping says", () => {
		// The default scoping is `per-project`, which for a folder means "do not
		// touch the shared bank". A bot is not a folder: its shared bank IS the
		// team layer, so the write target must be open.
		const config = loadMnemopiConfig(fakeSettings("per-project"), "/agent", "bot:hagen");
		expect(config.ownerScoped).toBe(true);
		expect(config.retainBank).toBe("owner-bot-hagen");
		expect(config.recallBanks).toContain("default");
	});

	it("offers global scope on a bot session", () => {
		const settings = fakeSettings("per-project");
		// Without the scope: the folder rule — per-project has no shared destination.
		expect(isGlobalMemoryScopeAvailable({ settings })).toBe(false);
		expect(isGlobalMemoryScopeAvailable({ settings, getMemoryScope: () => "bot:hagen" })).toBe(true);
	});

	it("keeps a project session on the folder rule", () => {
		const config = loadMnemopiConfig(fakeSettings("per-project"), "/agent");
		expect(config.ownerScoped).toBeUndefined();
		expect(config.retainBank).not.toStartWith("owner-");
	});
});
