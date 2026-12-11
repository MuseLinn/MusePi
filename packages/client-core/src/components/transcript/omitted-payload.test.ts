import { describe, expect, test } from "bun:test";
import type { SessionEntry } from "@musepi/pi-wire";
import { entryHasOmittedPayload } from "./omitted-payload";

const asEntry = (value: unknown): SessionEntry => value as SessionEntry;

describe("entryHasOmittedPayload", () => {
	test("detects a block-level omitted marker", () => {
		expect(
			entryHasOmittedPayload(
				asEntry({
					type: "message",
					id: "e1",
					message: {
						role: "assistant",
						content: [{ type: "text", text: "", omitted: { entryId: "e1", bytes: 99 } }],
					},
				}),
			),
		).toBe(true);
	});

	test("detects an entry-level omittedPayload marker", () => {
		expect(
			entryHasOmittedPayload(
				asEntry({ type: "bashExecution", id: "e2", content: "", omittedPayload: { entryId: "e2", bytes: 99 } }),
			),
		).toBe(true);
	});

	test("plain entries report no omission", () => {
		expect(
			entryHasOmittedPayload(asEntry({ type: "message", id: "e3", message: { role: "user", content: "hi" } })),
		).toBe(false);
		expect(entryHasOmittedPayload(asEntry({ type: "model_change", id: "e4", model: "m" }))).toBe(false);
	});
});
