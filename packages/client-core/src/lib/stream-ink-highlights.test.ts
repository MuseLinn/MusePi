import { describe, expect, test } from "bun:test";
import {
	ensureStreamHighlightStyles,
	STREAM_FADE_DURATION_MS,
	STREAM_HIGHLIGHT_NAMES,
	streamHighlightBucket,
} from "./stream-ink-highlights";

describe("stream-ink-highlights", () => {
	test("advances across all five opacity buckets and expires after full duration", () => {
		expect(STREAM_HIGHLIGHT_NAMES.length).toBe(5);
		expect(streamHighlightBucket(0)).toBe(0);
		expect(streamHighlightBucket(61)).toBe(1);
		expect(streamHighlightBucket(125)).toBe(2);
		expect(streamHighlightBucket(185)).toBe(3);
		expect(streamHighlightBucket(245)).toBe(4);
		expect(streamHighlightBucket(STREAM_FADE_DURATION_MS)).toBe(-1);
		expect(streamHighlightBucket(Number.NaN)).toBe(0);
	});

	test("injects runtime ::highlight rules idempotently without static CSS bundling", () => {
		const nodes = new Map<string, { id: string; textContent: string }>();
		const prevDoc = (globalThis as { document?: unknown }).document;
		(globalThis as { document?: unknown }).document = {
			getElementById: (id: string) => nodes.get(id) ?? null,
			createElement: () => ({ id: "", textContent: "" }),
			head: {
				appendChild: (el: { id: string; textContent: string }) => {
					nodes.set(el.id, el);
				},
			},
		};
		try {
			ensureStreamHighlightStyles();
			ensureStreamHighlightStyles();
			expect(nodes.size).toBe(1);
			const sheet = nodes.get("musepi-stream-highlights");
			for (const name of STREAM_HIGHLIGHT_NAMES) {
				expect(sheet?.textContent).toContain(`::highlight(${name})`);
			}
		} finally {
			if (prevDoc === undefined) {
				delete (globalThis as { document?: unknown }).document;
			} else {
				(globalThis as { document?: unknown }).document = prevDoc;
			}
		}
	});
});
