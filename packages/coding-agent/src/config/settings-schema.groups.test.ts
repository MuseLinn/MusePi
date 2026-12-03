import { describe, expect, it } from "bun:test";

/**
 * The group lane's two decision settings must reach the model tab.
 *
 * These were once a setting with a reader and no reader-visible UI: the daemon
 * honoured `groups.deciderEndpoint` while the settings page never showed it.
 * The schema metadata is what puts a row on that page, so the contract worth
 * pinning is the metadata itself — the `model` tab, the `Groups` group, a
 * string control, and a label the renderer can translate.
 *
 * The GUI probe renders these rows; this test keeps the probe's copy honest by
 * asserting that the real schema still declares exactly this shape.
 */
describe("group decision settings", () => {
	const DECIDER_KEYS = ["groups.deciderModel", "groups.deciderEndpoint"] as const;

	it("puts both on the model tab, in their own group, as text fields", async () => {
		const { SETTINGS_SCHEMA } = await import("../config/settings-schema");
		for (const key of DECIDER_KEYS) {
			const entry = (
				SETTINGS_SCHEMA as Record<string, { type?: string; default?: unknown; ui?: Record<string, unknown> }>
			)[key];
			expect({ key, present: entry !== undefined }).toEqual({ key, present: true });
			expect({ key, type: entry?.type }).toEqual({ key, type: "string" });
			// Empty means "not configured", so the default must be the empty string
			// rather than a placeholder that would look like a chosen value.
			expect({ key, default: entry?.default }).toEqual({ key, default: "" });
			expect({ key, tab: entry?.ui?.tab }).toEqual({ key, tab: "model" });
			expect({ key, group: entry?.ui?.group }).toEqual({ key, group: "Groups" });
			// The label is what the page prints and what the probe matches on, so a
			// missing one would render the raw key instead.
			expect(typeof entry?.ui?.label).toBe("string");
			expect(String(entry?.ui?.label ?? "").length).toBeGreaterThan(0);
		}
	});

	it("carries a description on both, because neither is self-explanatory", async () => {
		const { SETTINGS_SCHEMA } = await import("../config/settings-schema");
		for (const key of DECIDER_KEYS) {
			const entry = (SETTINGS_SCHEMA as Record<string, { ui?: Record<string, unknown> }>)[key];
			// The endpoint notes that its key comes from the environment, and the
			// model notes that empty falls back to that endpoint. Without those two
			// sentences a person cannot tell which one wins.
			expect({ key, hasDescription: typeof entry?.ui?.description === "string" }).toEqual({
				key,
				hasDescription: true,
			});
		}
	});
});

/**
 * The bot lane's own tool-activity switch.
 *
 * `tool-activity-policy.ts` has read `display.hideToolActivity.bot` since the
 * lane was introduced, and the transcript has accepted it as a prop all along —
 * but no setting ever carried it, so the lane was permanently hidden and the
 * key could never be set. That is the shape of a defect this test exists for:
 * a preference the renderer honours and the app cannot reach.
 */
describe("the bot lane's tool activity switch", () => {
	it("exists as an appearance setting whose default is the lane's own", async () => {
		const { SETTINGS_SCHEMA } = await import("../config/settings-schema");
		const entry = (
			SETTINGS_SCHEMA as Record<string, { type?: string; default?: unknown; ui?: Record<string, unknown> }>
		)["display.hideToolActivity.bot"];
		expect(entry !== undefined).toBe(true);
		expect(entry?.type).toBe("boolean");
		// Hidden unless the person asks: a bot conversation is the product.
		expect(entry?.default).toBe(true);
		expect(entry?.ui?.tab).toBe("appearance");
		// One group with the workbench's switch, so the two opposites read as a
		// pair rather than as two unrelated preferences.
		expect(entry?.ui?.group).toBe("Display");
		expect(typeof entry?.ui?.label).toBe("string");
		expect(typeof entry?.ui?.description).toBe("string");
	});
});
