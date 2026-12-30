import { describe, expect, test } from "bun:test";
import type { SessionEntry } from "@musepi/pi-wire";
import { entryHasOmittedPayload, omittedEntryIdsForRow } from "./omitted-payload";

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

describe("omittedEntryIdsForRow", () => {
	test("collects paired omitted toolResult entry ids for assistant toolCall rows", () => {
		const omittedByCall = new Map([
			["c1", "r1"],
			["c2", "r2"],
		]);
		const assistant = asEntry({
			type: "message",
			id: "a1",
			message: {
				role: "assistant",
				content: [
					{ type: "toolCall", id: "c1", name: "browser", arguments: {} },
					{ type: "toolCall", id: "c2", name: "generate_image", arguments: {} },
					{ type: "toolCall", id: "c3", name: "read", arguments: {} },
				],
			},
		});
		expect(omittedEntryIdsForRow(assistant, omittedByCall)).toEqual(["r1", "r2"]);
	});

	test("includes the row's own id without duplicating paired ids", () => {
		const assistant = asEntry({
			type: "message",
			id: "a2",
			message: {
				role: "assistant",
				content: [
					{ type: "text", text: "", omitted: { entryId: "a2", bytes: 20_000 } },
					{ type: "toolCall", id: "c1", name: "browser", arguments: {} },
				],
			},
		});
		expect(omittedEntryIdsForRow(assistant, new Map([["c1", "r1"]]))).toEqual(["a2", "r1"]);
	});
});
