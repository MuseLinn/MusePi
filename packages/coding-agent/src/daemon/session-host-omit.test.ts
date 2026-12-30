import { describe, expect, it } from "bun:test";
import { applyTailWindow, OMIT_TEXT_CHARS, omitHeavyEntryPayloads } from "./session-host";

/**
 * Payload omission contracts (opencode omitToolFileData parity):
 * - heavy text/image blocks ship as empty shells with an `omitted` marker
 *   naming the entry and byte count (the restore key);
 * - small blocks and untouched entries keep their identity (no copies);
 * - live objects are never mutated.
 */

const big = "x".repeat(OMIT_TEXT_CHARS + 1);

function msgEntry(id: string, content: unknown[]) {
	return { type: "message", id, message: { role: "assistant", content } };
}

describe("omitHeavyEntryPayloads", () => {
	it("omits oversized text blocks and keeps small ones intact by reference", () => {
		const small = { type: "text", text: "hello" };
		const entry = msgEntry("e1", [small, { type: "text", text: big }]);
		const [out] = omitHeavyEntryPayloads([entry]);
		const blocks = (out as { message: { content: Array<Record<string, unknown>> } }).message.content;
		expect(blocks[0]).toBe(small);
		expect(blocks[1].text).toBe("");
		expect(blocks[1].omitted).toEqual({ entryId: "e1", bytes: big.length });
		// Original untouched.
		expect((entry.message.content[1] as { text: string }).text).toBe(big);
	});

	it("omits image data regardless of size (base64 is never small)", () => {
		const entry = msgEntry("e2", [{ type: "image", data: "QUJD", mimeType: "image/png" }]);
		const [out] = omitHeavyEntryPayloads([entry]);
		const block = (out as { message: { content: Array<Record<string, unknown>> } }).message.content[0];
		expect(block.data).toBe("");
		expect(block.mimeType).toBe("image/png");
		expect(block.omitted).toEqual({ entryId: "e2", bytes: 4 });
	});

	it("keeps blob:sha256: image refs intact instead of omitting them", () => {
		const ref = `blob:sha256:${"a".repeat(64)}`;
		const entry = msgEntry("e2b", [{ type: "image", data: ref, mimeType: "image/png" }]);
		const [out] = omitHeavyEntryPayloads([entry]);
		expect(out).toBe(entry);
	});

	it("omits oversized thinking blocks and string-carried entry content", () => {
		const thinking = msgEntry("e3", [{ type: "thinking", thinking: big }]);
		const [outThinking] = omitHeavyEntryPayloads([thinking]);
		const tBlock = (outThinking as { message: { content: Array<Record<string, unknown>> } }).message.content[0];
		expect(tBlock.thinking).toBe("");
		expect(tBlock.omitted).toEqual({ entryId: "e3", bytes: big.length });

		const bash = { type: "bashExecution", id: "e4", content: big };
		const [outBash] = omitHeavyEntryPayloads([bash]);
		expect((outBash as { content: string }).content).toBe("");
		expect((outBash as { omittedPayload?: unknown }).omittedPayload).toEqual({ entryId: "e4", bytes: big.length });
		expect(bash.content).toBe(big);
	});

	it("returns entries without heavy blocks by reference", () => {
		const entry = msgEntry("e5", [{ type: "text", text: "short" }]);
		const [out] = omitHeavyEntryPayloads([entry]);
		expect(out).toBe(entry);
	});
});

describe("applyTailWindow with omission", () => {
	it("slices to the tail and omits heavy payloads inside the kept window only", () => {
		const entries = [
			msgEntry("e0", [{ type: "text", text: big }]),
			msgEntry("e1", [{ type: "text", text: "keep me" }]),
			msgEntry("e2", [{ type: "image", data: "QUJD", mimeType: "image/png" }]),
		];
		const snap = applyTailWindow({ entries }, 2);
		expect(snap.tail).toEqual({ hasMore: true, beforeId: "e1" });
		expect(snap.entries?.map(e => (e as { id: string }).id)).toEqual(["e1", "e2"]);
		const kept = snap.entries ?? [];
		const img = (kept[1] as { message: { content: Array<Record<string, unknown>> } }).message.content[0];
		expect(img.data).toBe("");
		expect(img.omitted).toEqual({ entryId: "e2", bytes: 4 });
	});
});
