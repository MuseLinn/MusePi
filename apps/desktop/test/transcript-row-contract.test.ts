import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";

/**
 * The transcript window's row contract, held as a source invariant.
 *
 * The window mounts a slice of the render list, so a mounted row carries its
 * absolute index in that list (`windowed.startIndex + offset`) rather than a
 * slice-local one; the find, jump and outline paths map a DOM row back through
 * that index. The virtualizer's measure hook is gone — nothing measures rows
 * anymore, so a scroll step never corrects an estimate.
 */
const TRANSCRIPT = new URL("../../../packages/client-core/src/components/transcript/Transcript.tsx", import.meta.url);
const source = readFileSync(TRANSCRIPT, "utf8");

describe("transcript window rows", () => {
	test("every mounted row carries its absolute row index and no measure hook", () => {
		const indexes = source.match(/data-row-index=\{windowed\.startIndex \+ offset\}/g) ?? [];
		expect(indexes.length).toBe(1);
		expect(source).not.toContain("measureVirtualRow");
		expect(source).not.toContain("data-index={vi.index}");
	});

	test("the row key is the view key, and no other entry id reaches the DOM", () => {
		// A stray `data-entry-id` on the row would tempt selectors back to the
		// ack-swapped entry id; the flight targets `data-entry-key`.
		const rowTags = source.match(/<div\s+key=\{row\.key\}[\s\S]{0,900}?className="tr-vrow"/g) ?? [];
		expect(rowTags.length).toBeGreaterThan(0);
		for (const tag of rowTags) {
			expect(tag).toContain("data-entry-key={row.key}");
			expect(tag).not.toContain("data-entry-id");
		}
	});
});
