import { describe, expect, it } from "bun:test";
import { createReactTool, type ReactHandle } from "../../src/tools/react";

/**
 * Model-side react tool contract (W372): emoji validation, explicit
 * targeting default, idempotent add/remove reporting, quiet semantics.
 */

function runTool(tool: ReturnType<typeof createReactTool>, params: unknown) {
	const execute = tool.execute as unknown as (
		toolCallId: string,
		params: unknown,
		onUpdate: unknown,
		ctx: unknown,
		signal: unknown,
	) => Promise<{ content: Array<{ text: string }> }>;
	return execute("call-1", params, undefined, undefined, undefined);
}

function bodyOf(result: { content: Array<{ text: string }> }): Record<string, unknown> {
	return JSON.parse(result.content[0].text) as Record<string, unknown>;
}

describe("react tool", () => {
	it("records a reaction (changed) with the quiet-feedback note", async () => {
		const calls: Array<Parameters<ReactHandle["react"]>[0]> = [];
		const tool = createReactTool({
			react: async input => {
				calls.push(input);
				return { ok: true, entryId: "e9", changed: true, ownEmoji: "👍" };
			},
		});
		const body = bodyOf(await runTool(tool, { emoji: "👍🏽", on: true }));
		// Skin tone normalized before the host seam.
		expect(calls).toEqual([{ emoji: "👍", on: true }]);
		expect(body).toMatchObject({ ok: true, entryId: "e9", changed: true, ownEmoji: "👍" });
		expect(String(body.note)).toContain("Reaction recorded.");
		expect(String(body.note)).toContain("not an approval");
	});

	it("repeat add reports already-recorded; remove of nothing reports remains", async () => {
		const tool = createReactTool({
			react: async input =>
				input.on
					? { ok: true, entryId: "e9", changed: false, ownEmoji: "❤️" }
					: { ok: true, entryId: "e9", changed: false, ownEmoji: "❤️" },
		});
		const added = bodyOf(await runTool(tool, { emoji: "❤️", on: true, messageId: "e9" }));
		expect(String(added.note)).toContain("already recorded");
		const removed = bodyOf(await runTool(tool, { emoji: "😂", on: false }));
		expect(String(removed.note)).toContain("no reaction was removed");
		expect(String(removed.note)).toContain("Your ❤️ reaction remains.");
	});

	it("rejects structurally invalid emoji before calling the host", async () => {
		let called = false;
		const tool = createReactTool({
			react: async () => {
				called = true;
				return { ok: true, entryId: "e9", changed: true };
			},
		});
		const body = bodyOf(await runTool(tool, { emoji: "ab", on: true }));
		expect(body.ok).toBe(false);
		expect(String(body.error)).toContain("unsupported reaction emoji");
		expect(called).toBe(false);
	});

	it("surfaces host targeting errors", async () => {
		const tool = createReactTool({
			react: async () => ({ ok: false, error: 'no message "x" in this session' }),
		});
		const body = bodyOf(await runTool(tool, { emoji: "👍", on: true, messageId: "x" }));
		expect(body).toEqual({ ok: false, error: 'no message "x" in this session' });
	});
});
