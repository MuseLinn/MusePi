import { afterEach, describe, expect, it } from "bun:test";
import { dismissActionToastSource, getToasts } from "../src/lib/action-toast";
import { isCompactSlot, summarizeSlotError } from "../src/lib/slot-host-engine";

afterEach(() => {
	dismissActionToastSource("slot-load-error:demo-plugin:conversation.input.right");
});

describe("slot error compact handling", () => {
	it("treats inline conversation.input.* seats (except dock) as compact slots", () => {
		expect(isCompactSlot("conversation.input.right")).toBe(true);
		expect(isCompactSlot("conversation.input.left")).toBe(true);
		expect(isCompactSlot("conversation.input.model")).toBe(true);
		expect(isCompactSlot("conversation.input.dock")).toBe(false);
		expect(isCompactSlot("panel.tab.browser")).toBe(false);
		expect(isCompactSlot("sidebar.panel.capability")).toBe(false);
	});

	it("summarizes multi-line errors cleanly within the budget", () => {
		expect(summarizeSlotError("\n  SyntaxError: Unexpected token\n    at foo.js:12:3")).toBe(
			"SyntaxError: Unexpected token",
		);
		const long = `Error: ${"x".repeat(200)}`;
		const summary = summarizeSlotError(long, 60);
		expect(summary.length).toBe(60);
		expect(summary.endsWith("…")).toBe(true);
	});

	it("keeps toast store clean after dismissing slot error source", () => {
		dismissActionToastSource("slot-load-error:demo-plugin:conversation.input.right");
		expect(getToasts().some(t => t.dedupeKey === "slot-load-error:demo-plugin:conversation.input.right")).toBe(false);
	});
});
