import { describe, expect, it } from "bun:test";
import { railItemsFrom } from "../src/lib/rail-destinations";

describe("rail items", () => {
	it("keeps a plugin destination that names a panel", () => {
		const items = railItemsFrom([{ id: "bot", label: "rail bot", icon: "robot-2", panelId: "bot" }]);
		expect(items[0]?.panelId).toBe("bot");
	});

	it("keeps a plugin destination without a panel", () => {
		const items = railItemsFrom([{ id: "bot", label: "rail bot", icon: "robot-2" }]);
		expect(items[0]?.panelId).toBeUndefined();
	});
});
