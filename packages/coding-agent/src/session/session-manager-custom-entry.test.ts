import { describe, expect, it } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SessionManager } from "./session-manager";

/**
 * appendCustomEntry timestamp override: a clean-dispose session_exit is
 * stamped with the last activity time instead of now, so routine
 * activate→dispose cycles never advance last-activity (sidebar rows used
 * to jump to "just now" on dispose).
 */

describe("SessionManager.appendCustomEntry timestamp override", () => {
	it("stamps the override when given, wall-clock otherwise", () => {
		const dir = mkdtempSync(join(tmpdir(), "session-manager-custom-"));
		const manager = SessionManager.create(dir, dir);

		const stampedId = manager.appendCustomEntry(
			"session_exit",
			{ reason: "dispose" },
			{
				timestamp: "2026-01-01T00:00:00.000Z",
			},
		);
		const stamped = manager.getEntries().find(e => e.id === stampedId);
		expect(stamped?.timestamp).toBe("2026-01-01T00:00:00.000Z");

		const nowId = manager.appendCustomEntry("session_exit", { reason: "dispose" });
		const unstamped = manager.getEntries().find(e => e.id === nowId);
		expect(unstamped?.timestamp).not.toBe("2026-01-01T00:00:00.000Z");
	});
});
