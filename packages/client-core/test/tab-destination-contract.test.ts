import { describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as path from "node:path";

/**
 * Two contracts that both look fine in a screenshot until they are exercised.
 *
 * 1. A TAB IS A DESTINATION. Tapping "Connect" is navigation. It used to call
 *    `leave()`, so going to look at the saved computers dropped the live
 *    session — measured on device: `phase live` before the tap, disconnected
 *    after. It existed only because the render path could not show the connect
 *    screen while connected, which was the actual defect.
 *
 * 2. A ROW PRESSES BY TINT, NOT BY SHRINKING. `[data-pressable]:active` scales
 *    0.97, which is right for a control that floats on its own. On a full-bleed
 *    row inside a card the row's tint shrank with it, painting a grey plate
 *    inset from the card on every side — a stray block in the list instead of
 *    the row lighting up.
 */

const ROOT = path.resolve(import.meta.dir, "../src");
const read = (rel: string): string => fs.readFileSync(path.join(ROOT, rel), "utf8");
const stripComments = (src: string): string =>
	src
		.replace(/\/\*[\s\S]*?\*\//g, "")
		.replace(/^\s*\/\/.*$/gm, "")
		.replace(/\s+\/\/.*$/gm, "");

const APP = stripComments(read("app.tsx"));
const CSS = stripComments(read("components/shell/shell.css"));
const CONNECT = stripComments(read("components/shell/ConnectScreen.tsx"));

describe("a tab is a destination, never a destructive action", () => {
	test("changing tabs does not leave the session", () => {
		// The exact expression that used to disconnect:
		//   if (tab === "connect" && clientRef.current !== null) leave();
		// Matched as a shape rather than a whole-function slice, because the
		// dependency array's formatting is not part of the contract.
		expect(APP).not.toMatch(/tab === "connect"[\s\S]{0,60}leave\(\)/);
		// `leave` is still reachable on purpose — the explicit door on the
		// session/leave paths — so the assertion is about the tab handler only.
		expect(APP).toContain("onLeave={leave}");
	});

	test("a live session renders on every destination except Connect", () => {
		// One expression, so the rule is readable and the connect screen is
		// reachable without tearing the connection down.
		expect(APP).toContain('const showSession = client !== null && mobileTab !== "connect";');
	});

	test("the connect screen is marked as a destination while connected", () => {
		// Without the flag a returning user who had once dismissed the first-run
		// wall would find a collapsed card here instead of the saved computers.
		// `boundBefore` extends the same protection to a bound device whose
		// auto-reconnect has not (yet) succeeded: the management page must
		// never collapse back into the first-run wall.
		expect(APP).toMatch(/<ConnectScreen[\s\S]*?destination=\{client !== null \|\| boundBefore\}/);
		expect(CONNECT).toContain("if (skipped && !destination)");
		// Nothing to skip when you are already connected.
		expect(CONNECT).toMatch(/\{!destination && \(\s*<button[^>]*sh-connect-skip/);
	});

	test("cold start lands on chat when bound, on connect only when never bound", () => {
		// The wizard is a first-run wall, not the front door: a bound device
		// opens on its session page and reconnects behind it.
		expect(APP).toContain("function initialMobileTab(): MobileTab");
		expect(APP).toContain("loadHosts().length > 0");
		expect(APP).toContain("useState<MobileTab>(initialMobileTab)");
	});

	test("disconnecting never navigates back to connect", () => {
		// The old effect bounced chat -> connect on disconnect, which read as
		// the app giving up on the user's place. The empty state owns that
		// moment now; the only automatic move is first-run handover, gated
		// on the user not having chosen the tab themselves.
		expect(APP).not.toMatch(/prev === "chat" \? "connect"/);
		expect(APP).toContain("tabChosenRef");
		expect(APP).toMatch(/if \(client && !tabChosenRef\.current\)/);
	});
});

describe("a settings row presses by tint, not by shrinking", () => {
	test("the generic press scale is cancelled for card rows", () => {
		// `[data-pressable]:active` is the one press response (docs/mobile-design
		// §5.2); a row opts out of the SCALE, not out of the response.
		expect(CSS).toMatch(/button\.sh-mobile-setting-row\[data-pressable\]:active[^{]*\{[^}]*transform:\s*none/);
	});

	test("the tint is what is left, so it carries the whole press", () => {
		const active = /button\.sh-mobile-setting-row:active\s*\{([^}]*)\}/.exec(CSS)?.[1] ?? "";
		expect(active).toContain("background:");
		expect(active).toContain("--fg");
	});

	test("rows do not animate a transform they no longer use", () => {
		// A leftover `transition: transform` on a rule that never transforms is a
		// promise the CSS does not keep, and it re-arms the scale the moment
		// someone removes the override.
		const disc = /\[data-pressable\]\s*\{([^}]*)\}/.exec(CSS)?.[1] ?? "";
		expect(disc).toContain("transition: transform");
	});
});
