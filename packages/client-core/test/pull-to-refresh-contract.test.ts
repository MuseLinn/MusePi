import { describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as path from "node:path";

/**
 * Pull-to-refresh must only arm at the top of the real scroller.
 *
 * The gesture is a convenience; the failure mode is that it STEALS a normal
 * scroll. It did: the guard read `el.closest(".sh-transcript")`, an ancestor
 * that never scrolls (the transcript's scroll container is `.tr-root`, a
 * descendant), so `scrollTop` was always 0 and a downward drag anywhere in a
 * conversation was captured — `preventDefault()` on the move, then a refresh on
 * release. Reported as "scrolling accidentally refreshes".
 *
 * These tests pin the shape of the fix, because the bug was a plausible-looking
 * line rather than an obviously wrong one: it is easy to write the guard
 * against a wrapper again.
 */

const SRC = path.resolve(import.meta.dir, "../src");
const read = (rel: string): string => fs.readFileSync(path.join(SRC, rel), "utf8");
const stripComments = (src: string): string => src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");

const PULL = stripComments(read("components/shell/PullToRefresh.tsx"));
const TRANSCRIPT_CSS = stripComments(read("components/transcript/transcript.css"));

describe("the pull arms only at the top of the element that scrolls", () => {
	test("it does not read the scroll position of a wrapper", () => {
		// The exact defect: `.sh-transcript` never scrolls, so this check passed
		// unconditionally.
		expect(PULL).not.toContain('closest(".sh-transcript")');
	});

	test("it finds the scroller by its overflow and its overflowed height", () => {
		// Both halves matter: an element with `overflow-y: auto` that does not
		// overflow is not the scroller a finger is moving.
		expect(PULL).toContain("scrollHeight > node.clientHeight");
		expect(PULL).toMatch(/overflowY === "auto"/);
	});

	test("the guard is applied before the gesture is armed", () => {
		// Ordering is the contract: `activeRef` set before the check would let
		// `onMove` call preventDefault on a scroll that should have been normal.
		const onStart = /const onStart = \(event: TouchEvent\): void => \{([\s\S]*?)\n\t\t\};/.exec(PULL)?.[1] ?? "";
		const check = onStart.indexOf("scrollTop > 0");
		const arm = onStart.indexOf("activeRef.current = true");
		expect(check).toBeGreaterThan(-1);
		expect(arm).toBeGreaterThan(-1);
		expect(check).toBeLessThan(arm);
	});
});

describe("the transcript does not chain its overscroll outward", () => {
	test("the scroller contains the gesture", () => {
		// Without this the gesture leaves the transcript, reaches the document and
		// then the WebView's own overscroll — the Android pull-to-refresh
		// affordance, which reads as "the app is reloading".
		const root = /\.tr-root\s*\{([^}]*)\}/.exec(TRANSCRIPT_CSS)?.[1] ?? "";
		expect(root).toContain("overscroll-behavior-y: contain");
	});
});
