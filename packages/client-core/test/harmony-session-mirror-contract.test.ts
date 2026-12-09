import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * Contract: the native session mirror is always current.
 *
 * `harmonyNative.setSessions` has two consumers — the native session switcher
 * and the desktop card — and only one of them is on screen when it is called.
 * The push used to be gated on `nativeSheetOpen`, which was right while the
 * sheet was the only reader: pushing into a closed sheet was wasted work. With
 * a card on the desktop that gate became a defect, because the card is always
 * live and would show "0 sessions" for as long as the user never opened the
 * switcher.
 *
 * The gate cannot come back silently, so it is asserted at the source: the
 * effect that pushes the mirror must not depend on the sheet's open state.
 */
const HEADER = readFileSync(join(import.meta.dir, "../src/components/shell/HeaderBar.tsx"), "utf8");

/** The effect that calls `setSessions`, as one block of source. */
function mirrorEffect(): string {
	const at = HEADER.indexOf("setSessions?.(");
	expect(at).toBeGreaterThan(-1);
	// Walk back to the enclosing `useEffect(` so the block includes the guard
	// and the dependency array — the gate lives in the guard, the staleness in
	// the deps, and both are what this asserts.
	const start = HEADER.lastIndexOf("useEffect(", at);
	expect(start).toBeGreaterThan(-1);
	const end = HEADER.indexOf("}, [", at);
	expect(end).toBeGreaterThan(-1);
	const close = HEADER.indexOf("]);", end);
	return HEADER.slice(start, close + 3);
}

describe("the native session mirror is not gated on the sheet", () => {
	test("the push does not require the switcher to be open", () => {
		const block = mirrorEffect();
		// The exact defect: `!nativeSheetOpen` in the early-return guard.
		expect(block).not.toContain("nativeSheetOpen");
	});

	test("the effect re-runs when the session list or focus changes", () => {
		const block = mirrorEffect();
		// Without these in the deps the mirror freezes at whatever the first
		// render saw, which reads as "the card never updates".
		expect(block).toContain("sessions");
		expect(block).toContain("focusedSessionId");
	});
});
