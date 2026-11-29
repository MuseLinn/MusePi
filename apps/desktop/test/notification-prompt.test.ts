import { describe, expect, test } from "bun:test";
import { notificationPrompt } from "../src/lib/notification-format";

describe("notificationPrompt", () => {
	const entry = {
		kind: "error",
		title: "Reload failed",
		message: "The session could not be reloaded",
		details: "TypeError: cannot read properties of undefined",
		source: "session:notice:daemon",
		createdAt: Date.UTC(2026, 10, 29, 4, 30),
	};

	test("carries everything the reader can see", () => {
		const text = notificationPrompt(entry);
		expect(text).toContain("- Title: Reload failed");
		expect(text).toContain("- Kind: error");
		expect(text).toContain("- Source: session:notice:daemon");
		expect(text).toContain("- Time: 2026-11-29T04:30:00.000Z");
		expect(text).toContain("The session could not be reloaded");
		// The stack is the part a reader cannot retype, so it must travel.
		expect(text).toContain("TypeError: cannot read properties of undefined");
	});

	test("a message-only note falls back to its kind for the title", () => {
		const text = notificationPrompt({ kind: "warning", message: "Dictation is off", createdAt: 0 });
		expect(text).toContain("- Title: warning");
		expect(text).not.toContain("- Source:");
	});

	test("an unparseable timestamp says so instead of printing Invalid Date", () => {
		const text = notificationPrompt({ kind: "info", message: "x", createdAt: Number.NaN });
		expect(text).toContain("- Time: unknown");
		expect(text).not.toContain("Invalid Date");
	});
});
