import { describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as path from "node:path";

/**
 * The bottom tab and the visible destination have one owner each, and every
 * path that changes the destination must tell both.
 *
 * The tab lives in `App` (`mobileTab`), the destination lives in `Session`
 * (`activePanel`). The back stack closed the panel and stopped there. Measured
 * on an API 36 emulator: press back on the Settings destination and the screen
 * dropped to the transcript while the pill still showed Settings as active —
 * the app claimed one destination and displayed another.
 */

const APP = fs.readFileSync(path.resolve(import.meta.dir, "../src/app.tsx"), "utf8");

/** Body of the `Session` function, so App-side matches cannot satisfy these. */
function sessionBody(): string {
	const start = APP.indexOf("function Session(");
	expect(start).toBeGreaterThan(-1);
	// Session is the last big component; take to the next top-level `function `.
	const next = APP.indexOf("\nfunction ", start + 1);
	return next === -1 ? APP.slice(start) : APP.slice(start, next);
}

/** Code with comments removed, so a claim written in prose cannot satisfy an
 *  assertion about behaviour. Two guards below were caught passing on their own
 *  explanatory comments during mutation testing. */
function stripComments(src: string): string {
	return src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");
}

describe("closing a destination closes it in both owners", () => {
	const session = stripComments(sessionBody());

	test("Session can report a destination change upward", () => {
		expect(APP).toMatch(/onMobileTabChange\?\(tab: MobileTab\): void/);
		// And App passes its setter, so the pill follows.
		expect(APP).toMatch(/onMobileTabChange=\{setMobileTab\}/);
	});

	test("the back layer that closes a panel reports the destination", () => {
		// The exact bug: `setActivePanel(null)` with no matching tab change.
		// Scoped to the priority-60 registration so the backdrop's own report
		// (which has different text) cannot stand in for it.
		const layer60 = /useBackLayer\(\s*\n\s*60,[\s\S]{0,600}?\n\t\);/.exec(session)?.[0] ?? "";
		expect(layer60).toContain("setActivePanel(null)");
		expect(layer60).toContain('onMobileTabChange?.("chat")');
	});

	test("the inner-screen backdrop reports it too", () => {
		const backdrop = /sh-panel-modal-backdrop[\s\S]{0,300}?\/>/.exec(session)?.[0] ?? "";
		expect(backdrop).toContain("setActivePanel(null)");
		expect(backdrop).toContain('onMobileTabChange?.("chat")');
	});

	test("starting a new session reports it", () => {
		const newSession =
			/const newSession = useCallback\(\(\): void => \{[\s\S]{0,600}?\n\t\}, \[[^\]]*\]\);/.exec(session)?.[0] ?? "";
		expect(newSession).toContain("setActivePanel(null)");
		expect(newSession).toContain('onMobileTabChange?.("chat")');
	});

	test("no bare panel close is left behind", () => {
		// Every `setActivePanel(null)` in Session must be followed, before the
		// end of its statement block, by the tab report. A new one that forgets
		// it re-introduces the split. The window reaches past the comments that
		// explain each site, so this measures behaviour, not prose length.
		const closes = [...session.matchAll(/setActivePanel\(null\)/g)];
		expect(closes.length).toBeGreaterThan(0);
		for (const close of closes) {
			const after = session.slice(close.index!, close.index! + 900);
			expect(after).toContain('onMobileTabChange?.("chat")');
		}
	});
});
