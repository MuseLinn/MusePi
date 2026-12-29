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

/**
 * Contract: `cLive` cannot outlive its session.
 *
 * The shell's disconnected layer and native composer row both read the
 * composer's `live` mirror. That mirror used to be write-only on the way
 * up: the push effect had no unmount path, so after `leave()` (or the
 * Connect destination unmounting Session) the shell kept `cLive === true`
 * forever and the disconnected layer never appeared. A page reload is
 * the same shape from the shell side — the old document dies without
 * cleanup — so `onPageEnd` clears it until the new page's first push.
 * The settle timer carries a generation for the same reason: a reload
 * inside the beat must not inherit the previous load's timer.
 */
const COMPOSER = readFileSync(join(import.meta.dir, "../src/components/shell/Composer.tsx"), "utf8");
const HARMONY = join(import.meta.dir, "../../../apps/harmony");
const INDEX = readFileSync(join(HARMONY, "entry/src/main/ets/pages/Index.ets"), "utf8");

describe("the composer live mirror ends with the session", () => {
	test("composer unmount pushes live:false to the shell", () => {
		const at = COMPOSER.indexOf("harmonyComposerBridge()?.setComposerState?.(");
		expect(at).toBeGreaterThan(-1);
		// The cleanup is its own effect, after the push effect: it must
		// carry the not-live payload in a returned teardown, not in the
		// per-keystroke effect above (whose cleanup would fire constantly).
		// The brace pins the search to the payload literal, not the prose.
		const cleanup = COMPOSER.indexOf("{ live: false", at);
		expect(cleanup).toBeGreaterThan(at);
		const between = COMPOSER.slice(at, cleanup);
		expect(between).toContain("return () =>");
		expect(between).toContain("setComposerState");
	});

	test("composer live mirror requires an active connection (phase === 'live')", () => {
		const at = COMPOSER.indexOf("harmonyComposerBridge()?.setComposerState?.(");
		expect(at).toBeGreaterThan(-1);
		const end = COMPOSER.indexOf("]);", at);
		expect(end).toBeGreaterThan(at);
		const block = COMPOSER.slice(at, end + 3);
		expect(block).toContain("live: live && (focusedSessionId !== null || draftSession)");
		expect(block).toContain("\n\t\tlive,\n");
	});

	test("a page load clears cLive and generation-guards the settle timer", () => {
		const at = INDEX.indexOf(".onPageEnd(");
		expect(at).toBeGreaterThan(-1);
		const block = INDEX.slice(at, at + 2400);
		expect(block).toContain("++this.connectSettleGen");
		expect(block).toContain("settleGen === this.connectSettleGen");
		expect(block).toContain("this.cLive = false");
		expect(block).toContain("this.connectSettled = false");
	});

	test("pushSessionAction preserves camelCase action types like markRead and markAllRead", () => {
		const at = INDEX.indexOf("private pushSessionAction(");
		expect(at).toBeGreaterThan(-1);
		const block = INDEX.slice(at, at + 420);
		expect(block).toContain("[^a-zA-Z]");
		expect(block).not.toContain("replace(/[^a-z]/g");
	});
});
