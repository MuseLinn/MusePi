import { describe, expect, test } from "bun:test";
import { STREAM_FADE_DURATION_MS, STREAM_HIGHLIGHT_NAMES, streamHighlightBucket } from "./stream-ink-highlights";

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
});
