import { describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as path from "node:path";

/**
 * One press response for the phone surface (docs/mobile-design.md §5.2).
 *
 * A phone has no hover, so the press is the only proof a tap landed. Before
 * this contract the shell declared it inline per control and had drifted to six
 * scales over the same gesture — 0.92 / 0.94 / 0.96 / 0.97 / 0.98 / 0.99 — with
 * the connect screen's saved-computer row and skip link carrying none at all.
 */

const SHELL_CSS = fs.readFileSync(path.resolve(import.meta.dir, "../src/components/shell/shell.css"), "utf8");
const CONNECT = fs.readFileSync(path.resolve(import.meta.dir, "../src/components/shell/ConnectScreen.tsx"), "utf8");

const stripComments = (src: string): string => src.replace(/\/\*[\s\S]*?\*\//g, "");

describe("the press primitive is the only press scale", () => {
	const css = stripComments(SHELL_CSS);

	test("the default scale is 0.97 and it eases", () => {
		// The rule the attribute keys off, with its own transition — without the
		// transition the scale jumps, which is what made the old per-control
		// presses feel like nothing at all.
		const block = /\[data-pressable\]\s*\{([^}]*)\}/.exec(css)?.[1] ?? "";
		expect(block).toMatch(/transition:\s*transform\s+200ms/);
		expect(block).toContain("cubic-bezier(0.22, 1, 0.36, 1)");
		expect(css).toMatch(/\[data-pressable\]:active[^{]*\{[^}]*scale\(0\.97\)/);
	});

	test("a press never reflows the row it sits in", () => {
		// Transform only. A paddings/width change on press forces a layout pass
		// per frame and shifts every sibling.
		const block = /\[data-pressable\]\s*\{([^}]*)\}/.exec(css)?.[1] ?? "";
		for (const property of ["padding", "margin", "width:", "height:"]) {
			expect(block).not.toContain(property);
		}
	});

	test("motion off drops the transform entirely", () => {
		// `transform: none` rather than a smaller scale: a reduced-motion user
		// asked for no movement, not for less movement.
		expect(css).toMatch(/\.gui-motion-off[^{]*\[data-pressable\][^{]*\{[^}]*transform:\s*none/);
		expect(css).toMatch(/prefers-reduced-motion[\s\S]*?\[data-pressable\][\s\S]*?transform:\s*none/);
	});

	test("the connect screen is not exempt from its own conscription", () => {
		// The old sheet carried `.sh-connect-method:active { scale(0.98) }`, a
		// second scale for one control. It must not come back.
		expect(css).not.toMatch(/\.sh-connect-method:active\s*\{/);
	});

	test("the geometry group no longer steals the press transition", () => {
		// `.sh-connect-method` sat in the shared geometry-transition group, which
		// declared `padding/gap/…` and therefore outranked the control's own
		// `transform 120ms` — the pressed scale landed with no easing whatsoever.
		//
		// Scope this to the group whose transition is the geometry curve. The
		// reduced-motion block lists the SAME selectors to clear those
		// transitions, and that membership is correct — a naive
		// `not.toContain(".sh-connect-method")` over the whole sheet would fail on
		// it, and a naive "first match" search would land there instead and pass
		// regardless of the real group.
		const groups = [...css.matchAll(/[^{}]*\{\s*transition:\s*\n\s*padding 320ms[^}]*font-size 320ms[^}]*\}/g)].map(
			m => m[0],
		);
		// `.sh-composer` and `.sh-ws-card` re-declare the same curve for their
		// own reasons; the six-property block is the shared geometry group.
		const geometryGroup = groups.find(g => g.includes(".sh-connect-card"));
		expect(geometryGroup).toBeDefined();
		expect(geometryGroup).not.toContain(".sh-connect-method");
	});
});

describe("every tappable control on the connect screen presses", () => {
	const methods = [...CONNECT.matchAll(/className="sh-connect-method[^"]*"[^>]*?\{\.\.\.pressableProps\(\)\}/gs)];
	// The three method entries are the primary action of the screen.
	test("all three connection methods carry the press", () => {
		const methodButtons = [...CONNECT.matchAll(/className="sh-connect-method[^"]*"/g)].length;
		expect(methodButtons).toBeGreaterThanOrEqual(3);
		// One `pressableProps` per block that opens a method entry.
		expect(CONNECT.match(/pressableProps\(\)/g)?.length ?? 0).toBeGreaterThanOrEqual(3);
	});

	test("the two rows that had no press state at all now have one", () => {
		// Measured before the change: `sh-connect-recent-main` and
		// `sh-connect-skip` were the only tappable elements in the screen's
		// cascade with no `:active` rule of any kind.
		expect(CONNECT).toMatch(/sh-connect-recent-main[\s\S]{0,220}pressableProps\(\{\s*tone:\s*"strong"\s*\}\)/);
		expect(CONNECT).toMatch(/className="sh-connect-skip"[^>]*pressableProps\(\)/);
	});

	test("the pulse rides the press, not the action", () => {
		// `onPointerDown` is the press; `click` fires after release, too late to
		// feel attached to the finger.
		const pressable = fs.readFileSync(path.resolve(import.meta.dir, "../src/components/shell/Pressable.tsx"), "utf8");
		expect(pressable).toMatch(/onPointerDown/);
		expect(pressable).toMatch(/hapticSemantic\("tap"\)/);
		// A disabled control must stay silent.
		expect(pressable).toMatch(/if\s*\(!disabled\)\s*hapticSemantic\("tap"\)/);
	});
});
